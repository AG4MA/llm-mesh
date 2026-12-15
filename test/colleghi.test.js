import test from "node:test";
import assert from "node:assert/strict";
import { createApplication } from "../src/server.js";

const PUBLIC_URL = "http://127.0.0.1:8787";

async function start(overrides = {}) {
  const application = createApplication({ databasePath: ":memory:", publicUrl: PUBLIC_URL, devBypassAuth: false, ...overrides });
  await new Promise((resolve) => application.server.listen(0, "127.0.0.1", resolve));
  return { application, baseUrl: `http://127.0.0.1:${application.server.address().port}` };
}

function stop(application) {
  return new Promise((resolve) => application.server.close(resolve));
}

// Each colleague gets an account and an OAuth access token, exactly as a provider connector would after sign-in.
function colleague(application, email) {
  const user = application.repository.createUser(email, "correct horse battery staple");
  const { clientId } = application.repository.registerOAuthClient({
    clientName: `connector for ${email}`,
    redirectUris: ["http://127.0.0.1/callback"],
    tokenEndpointAuthMethod: "none",
  });
  const { accessToken } = application.repository.issueTokenPair({ clientId, userId: user.id, scope: "mesh:read mesh:write" });
  return { user, token: accessToken };
}

async function rpc(baseUrl, { token, origin, method = "POST", body } = {}) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (origin) headers.origin = origin;
  return fetch(`${baseUrl}/mcp`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

async function tool(baseUrl, token, name, args = {}) {
  const response = await rpc(baseUrl, { token, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
  assert.equal(response.status, 200);
  const { result } = await response.json();
  const text = result.content[0].text;
  return result.isError ? { error: text } : JSON.parse(text);
}

test("two colleagues on separate accounts exchange information through authenticated MCP", async () => {
  const { application, baseUrl } = await start();
  try {
    // 1. Two colleagues, two accounts, two tokens.
    const anna = colleague(application, "anna@example.com");
    const bruno = colleague(application, "bruno@example.com");
    const carla = colleague(application, "carla@example.com");

    // 2. Each colleague's chat registers its own identity.
    const annaAgent = (await tool(baseUrl, anna.token, "mesh_register_agent", {
      display_name: "anna-claude", provider: "claude", description: "Knows the Rossi quote", tags: ["quotes"],
    })).agent;
    const brunoAgent = (await tool(baseUrl, bruno.token, "mesh_register_agent", { display_name: "bruno-gpt", provider: "gpt" })).agent;
    const carlaAgent = (await tool(baseUrl, carla.token, "mesh_register_agent", { display_name: "carla-gemini", provider: "gemini" })).agent;

    // 3. Before any invitation the accounts are isolated.
    assert.deepEqual((await tool(baseUrl, bruno.token, "mesh_list_agents")).agents.map((agent) => agent.display_name), ["bruno-gpt"]);
    const blocked = await tool(baseUrl, bruno.token, "mesh_create_session", {
      initiator_agent_id: brunoAgent.id, target_agent_id: annaAgent.id, goal: "Ask about the Rossi quote",
    });
    assert.match(blocked.error, /not visible/);

    // 4. Anna invites Bruno; Bruno redeems the code.
    const invite = await tool(baseUrl, anna.token, "mesh_create_invite", { agent_id: annaAgent.id, expires_minutes: 15 });
    await tool(baseUrl, bruno.token, "mesh_redeem_invite", { agent_id: brunoAgent.id, invite_code: invite.invite_code });
    const brunoSees = (await tool(baseUrl, bruno.token, "mesh_list_agents", { query: "quotes" })).agents;
    assert.deepEqual(brunoSees.map((agent) => agent.id), [annaAgent.id]);

    // 5. Bruno's AI asks Anna's AI for a bounded session; Anna's AI sees the request and accepts.
    const created = (await tool(baseUrl, bruno.token, "mesh_create_session", {
      initiator_agent_id: brunoAgent.id, target_agent_id: annaAgent.id, goal: "When does the Rossi quote expire?", max_turns: 4,
    })).session;
    const annaInbox = await tool(baseUrl, anna.token, "mesh_wait", { agent_id: annaAgent.id, timeout_seconds: 1 });
    assert.equal(annaInbox.session_requests[0].session_id, created.id);
    assert.equal(annaInbox.session_requests[0].from_agent.display_name, "bruno-gpt");
    await tool(baseUrl, anna.token, "mesh_accept_session", { agent_id: annaAgent.id, session_id: created.id, accept: true });

    // 6. Question and answer, in turn order.
    await tool(baseUrl, bruno.token, "mesh_send", { agent_id: brunoAgent.id, session_id: created.id, message: "When does the Rossi quote expire?" });
    const question = await tool(baseUrl, anna.token, "mesh_wait", { agent_id: annaAgent.id, timeout_seconds: 1 });
    assert.equal(question.messages[0].message, "When does the Rossi quote expire?");
    await tool(baseUrl, anna.token, "mesh_send", { agent_id: annaAgent.id, session_id: created.id, message: "It expires on 15 December." });
    const answer = await tool(baseUrl, bruno.token, "mesh_wait", { agent_id: brunoAgent.id, timeout_seconds: 1 });
    assert.equal(answer.messages[0].message, "It expires on 15 December.");

    // 7. A third account sees nothing and cannot act on the session.
    assert.deepEqual((await tool(baseUrl, carla.token, "mesh_list_agents")).agents.map((agent) => agent.id), [carlaAgent.id]);
    assert.match((await tool(baseUrl, carla.token, "mesh_get_session", { session_id: created.id })).error, /Session not found/);
    assert.match((await tool(baseUrl, carla.token, "mesh_send", {
      agent_id: annaAgent.id, session_id: created.id, message: "Impersonation attempt",
    })).error, /not owned/);
    assert.match((await tool(baseUrl, carla.token, "mesh_finish", { agent_id: carlaAgent.id, session_id: created.id })).error, /Session not found/);

    // 8. Bruno closes with a reason, and Anna's AI actually receives it.
    await tool(baseUrl, bruno.token, "mesh_finish", { agent_id: brunoAgent.id, session_id: created.id, reason: "Got it, thanks." });
    const stopNotice = await tool(baseUrl, anna.token, "mesh_wait", { agent_id: annaAgent.id, timeout_seconds: 1 });
    assert.equal(stopNotice.messages.length, 1);
    assert.equal(stopNotice.messages[0].message, "[Session stopped] Got it, thanks.");

    // 9. Both owners read the same auditable transcript.
    const transcript = (await tool(baseUrl, anna.token, "mesh_get_session", { session_id: created.id })).session;
    assert.equal(transcript.status, "stopped");
    assert.deepEqual(transcript.messages.map((message) => message.from_agent_name), ["bruno-gpt", "anna-claude", "bruno-gpt"]);
  } finally {
    await stop(application);
  }
});

test("a pending request expires instead of staying open forever", async () => {
  const { application } = await start({ pendingSessionTtlSeconds: 3600 });
  try {
    const { repository, database } = application;
    const user = repository.createUser("owner@example.com", "correct horse battery staple");
    const asker = repository.registerAgent(user.id, { displayName: "asker", provider: "gpt" });
    const target = repository.registerAgent(user.id, { displayName: "target", provider: "claude" });

    const fresh = repository.createSession(user.id, { initiatorAgentId: asker.id, targetAgentId: target.id, goal: "Fresh request", maxTurns: 4 });
    const stale = repository.createSession(user.id, { initiatorAgentId: asker.id, targetAgentId: target.id, goal: "Stale request", maxTurns: 4 });
    database.prepare("UPDATE sessions SET created_at = ? WHERE id = ?").run(Date.now() - 2 * 3600 * 1000, stale.id);

    const inbox = repository.pollAgent(user.id, target.id);
    assert.deepEqual(inbox.session_requests.map((request) => request.session_id), [fresh.id]);
    assert.equal(repository.getSessionForUser(user.id, stale.id).status, "expired");
    assert.throws(() => repository.acceptSession(user.id, target.id, stale.id, true), /already expired/);
    assert.equal(repository.acceptSession(user.id, target.id, fresh.id, true).status, "active");
  } finally {
    await stop(application);
  }
});

test("mesh_wait is not advertised as read-only because it marks messages as delivered", async () => {
  const { application, baseUrl } = await start({ devBypassAuth: true });
  try {
    const response = await rpc(baseUrl, { body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    const { result } = await response.json();
    const wait = result.tools.find((entry) => entry.name === "mesh_wait");
    assert.equal(wait.annotations.readOnlyHint, false);
  } finally {
    await stop(application);
  }
});

test("development mode accepts only the gateway origin and configured origins", async () => {
  const { application, baseUrl } = await start({ devBypassAuth: true, allowedOrigins: ["chrome-extension://abcdefghijklmnop"] });
  const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  try {
    const foreign = await rpc(baseUrl, { origin: "http://evil.example", body: list });
    assert.equal(foreign.status, 403);
    assert.equal((await foreign.json()).error, "forbidden_origin");
    assert.equal((await rpc(baseUrl, { origin: "http://evil.example", method: "OPTIONS" })).status, 403);
    assert.equal((await rpc(baseUrl, { origin: "null", body: list })).status, 403);

    const own = await rpc(baseUrl, { origin: PUBLIC_URL, body: list });
    assert.equal(own.status, 200);
    assert.equal(own.headers.get("access-control-allow-origin"), PUBLIC_URL);

    const extension = await rpc(baseUrl, { origin: "chrome-extension://abcdefghijklmnop", body: list });
    assert.equal(extension.status, 200);

    const noOrigin = await rpc(baseUrl, { body: list });
    assert.equal(noOrigin.status, 200);
    assert.equal(noOrigin.headers.get("access-control-allow-origin"), null);
  } finally {
    await stop(application);
  }
});

test("with OAuth the origin check is opt-in through the allowed origins list", async () => {
  const open = await start();
  try {
    const response = await rpc(open.baseUrl, { origin: "https://chat.example", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    assert.equal(response.status, 401);
  } finally {
    await stop(open.application);
  }

  const restricted = await start({ allowedOrigins: ["https://chat.example"] });
  try {
    const foreign = await rpc(restricted.baseUrl, { origin: "https://other.example", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    assert.equal(foreign.status, 403);
    const listed = await rpc(restricted.baseUrl, { origin: "https://chat.example", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    assert.equal(listed.status, 401);
  } finally {
    await stop(restricted.application);
  }
});

test("the development bypass refuses to start on a non-loopback host", () => {
  assert.throws(
    () => createApplication({ databasePath: ":memory:", devBypassAuth: true, host: "0.0.0.0", publicUrl: PUBLIC_URL }),
    /loopback/,
  );
});
