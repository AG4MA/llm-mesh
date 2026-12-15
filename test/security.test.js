import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createApplication } from "../src/server.js";

const PUBLIC_URL = "http://127.0.0.1:8787";
const REDIRECT_URI = "http://127.0.0.1/callback";

async function start(overrides = {}) {
  const application = createApplication({ databasePath: ":memory:", publicUrl: PUBLIC_URL, devBypassAuth: false, ...overrides });
  await new Promise((resolve) => application.server.listen(0, "127.0.0.1", resolve));
  return { application, baseUrl: `http://127.0.0.1:${application.server.address().port}` };
}

function stop(application) {
  return new Promise((resolve) => application.server.close(resolve));
}

function account(application, email, scope = "mesh:read mesh:write") {
  const user = application.repository.createUser(email, "correct horse battery staple");
  const { clientId } = application.repository.registerOAuthClient({ clientName: "test", redirectUris: [REDIRECT_URI], tokenEndpointAuthMethod: "none" });
  const pair = application.repository.issueTokenPair({ clientId, userId: user.id, scope });
  return { user, clientId, ...pair };
}

async function callTool(baseUrl, token, name, args = {}) {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return { status: response.status, body: response.status === 200 ? await response.json() : null };
}

function form(baseUrl, path, fields, headers = {}) {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields),
    redirect: "manual",
  });
}

test("a read-only token can read but cannot change anything", async () => {
  const { application, baseUrl } = await start();
  try {
    const reader = account(application, "reader@example.com", "mesh:read");
    const read = await callTool(baseUrl, reader.accessToken, "mesh_list_agents");
    assert.equal(read.body.result.isError, false);

    const write = await callTool(baseUrl, reader.accessToken, "mesh_register_agent", { display_name: "reader-chat", provider: "gpt" });
    assert.equal(write.body.result.isError, true);
    assert.match(write.body.result.content[0].text, /mesh:write/);
    assert.equal(application.repository.listVisibleAgents(reader.user.id).length, 0);
  } finally {
    await stop(application);
  }
});

test("tokens can be revoked one by one or all at once", async () => {
  const { application, baseUrl } = await start();
  try {
    const metadata = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`).then((response) => response.json());
    assert.equal(metadata.revocation_endpoint, `${PUBLIC_URL}/oauth/revoke`);

    const person = account(application, "person@example.com");
    assert.equal((await callTool(baseUrl, person.accessToken, "mesh_list_agents")).status, 200);

    // Unknown tokens still get 200, an unknown client gets 401.
    assert.equal((await form(baseUrl, "/oauth/revoke", { client_id: person.clientId, token: "not-a-real-token" })).status, 200);
    assert.equal((await form(baseUrl, "/oauth/revoke", { client_id: "mesh_unknown", token: person.accessToken })).status, 401);

    // Revoking the refresh token also ends the access tokens of the same client.
    assert.equal((await form(baseUrl, "/oauth/revoke", { client_id: person.clientId, token: person.refreshToken })).status, 200);
    assert.equal((await callTool(baseUrl, person.accessToken, "mesh_list_agents")).status, 401);
    const refresh = await form(baseUrl, "/oauth/token", { grant_type: "refresh_token", client_id: person.clientId, refresh_token: person.refreshToken });
    assert.equal(refresh.status, 400);

    // Sign out everywhere: every token of the user stops working.
    const laptop = application.repository.issueTokenPair({ clientId: person.clientId, userId: person.user.id, scope: "mesh:read mesh:write" });
    const phone = application.repository.issueTokenPair({ clientId: person.clientId, userId: person.user.id, scope: "mesh:read mesh:write" });
    const revoked = application.repository.revokeAllTokensForUser(person.user.id);
    assert.deepEqual(revoked, { access_tokens: 2, refresh_tokens: 2 });
    assert.equal((await callTool(baseUrl, laptop.accessToken, "mesh_list_agents")).status, 401);
    assert.equal((await callTool(baseUrl, phone.accessToken, "mesh_list_agents")).status, 401);
  } finally {
    await stop(application);
  }
});

test("repeated wrong passwords lock the email for the window", async () => {
  const { application, baseUrl } = await start({ rateLimits: { loginFailuresPerEmail: { limit: 2, windowSeconds: 900 } } });
  try {
    application.repository.createUser("target@example.com", "correct horse battery staple");
    const { clientId } = application.repository.registerOAuthClient({ clientName: "test", redirectUris: [REDIRECT_URI], tokenEndpointAuthMethod: "none" });
    const fields = (password) => ({
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      response_type: "code",
      scope: "mesh:read mesh:write",
      code_challenge: createHash("sha256").update("v".repeat(64)).digest("base64url"),
      code_challenge_method: "S256",
      email: "target@example.com",
      password,
    });

    assert.equal((await form(baseUrl, "/oauth/authorize", fields("wrong password 1"))).status, 400);
    assert.equal((await form(baseUrl, "/oauth/authorize", fields("wrong password 2"))).status, 400);
    const locked = await form(baseUrl, "/oauth/authorize", fields("correct horse battery staple"));
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get("retry-after")) > 0);
  } finally {
    await stop(application);
  }
});

test("client registration and MCP calls are rate limited", async () => {
  const { application, baseUrl } = await start({
    rateLimits: { registerPerIp: { limit: 2, windowSeconds: 3600 }, mcpPerUser: { limit: 3, windowSeconds: 60 } },
  });
  try {
    const register = () => fetch(`${baseUrl}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "spam", redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none" }),
    });
    assert.equal((await register()).status, 201);
    assert.equal((await register()).status, 201);
    assert.equal((await register()).status, 429);

    const person = account(application, "busy@example.com");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      assert.equal((await callTool(baseUrl, person.accessToken, "mesh_list_agents")).status, 200);
    }
    const limited = await callTool(baseUrl, person.accessToken, "mesh_list_agents");
    assert.equal(limited.status, 429);
  } finally {
    await stop(application);
  }
});

test("X-Forwarded-For is trusted only when the proxy setting is on", async () => {
  const register = (baseUrl, address) => fetch(`${baseUrl}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": address },
    body: JSON.stringify({ client_name: "proxy", redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: "none" }),
  });

  const direct = await start({ rateLimits: { registerPerIp: { limit: 1, windowSeconds: 3600 } } });
  try {
    assert.equal((await register(direct.baseUrl, "203.0.113.1")).status, 201);
    assert.equal((await register(direct.baseUrl, "203.0.113.2")).status, 429);
  } finally {
    await stop(direct.application);
  }

  const proxied = await start({ trustProxy: true, rateLimits: { registerPerIp: { limit: 1, windowSeconds: 3600 } } });
  try {
    assert.equal((await register(proxied.baseUrl, "203.0.113.1")).status, 201);
    assert.equal((await register(proxied.baseUrl, "203.0.113.2")).status, 201);
    assert.equal((await register(proxied.baseUrl, "198.51.100.9, 203.0.113.1")).status, 429);
  } finally {
    await stop(proxied.application);
  }
});
