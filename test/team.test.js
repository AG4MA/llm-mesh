import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { getConfig } from "../src/config.js";
import { SCHEMA_VERSION, openDatabase } from "../src/database.js";
import { MeshRepository } from "../src/repository.js";
import { createApplication } from "../src/server.js";
import { callTool } from "../src/tools.js";

const PASSWORD = "correct horse battery staple";
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function setup(overrides = {}) {
  const database = openDatabase(":memory:");
  const config = getConfig({ databasePath: ":memory:", devBypassAuth: false, ...overrides });
  return { database, repository: new MeshRepository(database, config) };
}

function member(repository, email, name, role = "member") {
  const user = repository.createUser(email, PASSWORD, { displayName: name });
  repository.addMember(user.id, role);
  return user;
}

test("colleagues find each other's shared chats, including new ones, with the owner verified by the server", async () => {
  const { database, repository } = setup();
  try {
    const anna = member(repository, "anna@company.example", "Anna Rossi");
    const bruno = member(repository, "bruno@company.example", "Bruno Bianchi");
    const outsider = repository.createUser("dario@elsewhere.example", PASSWORD);

    const shared = (await callTool(repository, anna, "mesh_register_agent", {
      display_name: "anna-quotes", provider: "claude", visibility: "colleagues", tags: ["quotes"],
    })).agent;
    await callTool(repository, anna, "mesh_register_agent", { display_name: "anna-private", provider: "claude" });

    let seen = (await callTool(repository, bruno, "mesh_list_agents")).agents;
    assert.deepEqual(seen.map((agent) => agent.display_name), ["anna-quotes"]);
    assert.deepEqual(seen[0].owner, { name: "Anna Rossi", email: "anna@company.example", colleague: true });

    // A new chat shared later is reachable without any new invitation.
    await callTool(repository, anna, "mesh_register_agent", { display_name: "anna-new-chat", provider: "claude", visibility: "colleagues" });
    seen = (await callTool(repository, bruno, "mesh_list_agents", { query: "anna rossi" })).agents;
    assert.deepEqual(seen.map((agent) => agent.display_name).sort(), ["anna-new-chat", "anna-quotes"]);

    // Someone outside the organization sees nothing and cannot share with colleagues.
    assert.deepEqual((await callTool(repository, outsider, "mesh_list_agents")).agents, []);
    await assert.rejects(
      callTool(repository, outsider, "mesh_register_agent", { display_name: "dario", provider: "gpt", visibility: "colleagues" }),
      /Only members of this organization/,
    );

    // A session request carries the asking colleague's verified identity.
    const brunoChat = (await callTool(repository, bruno, "mesh_register_agent", { display_name: "bruno-chat", provider: "gpt" })).agent;
    await callTool(repository, bruno, "mesh_create_session", { initiator_agent_id: brunoChat.id, target_agent_id: shared.id, goal: "Rossi quote deadline" });
    const inbox = repository.pollAgent(anna.id, shared.id);
    assert.deepEqual(inbox.session_requests[0].from_agent.owner, { name: "Bruno Bianchi", email: "bruno@company.example", colleague: true });
  } finally {
    database.close();
  }
});

test("removing a colleague hides their chats at once and stops open sessions", () => {
  const { database, repository } = setup();
  try {
    const anna = member(repository, "anna@company.example", "Anna Rossi");
    const bruno = member(repository, "bruno@company.example", "Bruno Bianchi");
    const annaChat = repository.registerAgent(anna.id, { displayName: "anna-chat", provider: "claude", visibility: "colleagues" });
    const brunoChat = repository.registerAgent(bruno.id, { displayName: "bruno-chat", provider: "claude", visibility: "colleagues" });
    const session = repository.createSession(bruno.id, { initiatorAgentId: brunoChat.id, targetAgentId: annaChat.id, goal: "Question", maxTurns: 4 });
    repository.acceptSession(anna.id, annaChat.id, session.id, true);

    const result = repository.removeMember(bruno.id);
    assert.deepEqual(result, { removed: true, sessions_stopped: 1, questions_cancelled: 0 });
    assert.deepEqual(repository.listVisibleAgents(anna.id).map((agent) => agent.display_name), ["anna-chat"]);
    assert.deepEqual(repository.listVisibleAgents(bruno.id).map((agent) => agent.display_name), ["bruno-chat"]);
    assert.equal(repository.getSessionForUser(anna.id, session.id).status, "stopped");
    const notice = repository.pollAgent(anna.id, annaChat.id).messages;
    assert.equal(notice[0].message, "[Session stopped] This colleague is no longer a member of the organization.");
    assert.throws(() => repository.createSession(bruno.id, { initiatorAgentId: brunoChat.id, targetAgentId: annaChat.id, goal: "Again", maxTurns: 4 }), /not visible/);
  } finally {
    database.close();
  }
});

test("a disabled account loses sign-in, tokens and visibility", () => {
  const { database, repository } = setup();
  try {
    const anna = member(repository, "anna@company.example", "Anna Rossi");
    const bruno = member(repository, "bruno@company.example", "Bruno Bianchi");
    repository.registerAgent(bruno.id, { displayName: "bruno-chat", provider: "claude", visibility: "colleagues" });
    const { clientId } = repository.registerOAuthClient({ clientName: "test", redirectUris: ["http://127.0.0.1/cb"], tokenEndpointAuthMethod: "none" });
    const pair = repository.issueTokenPair({ clientId, userId: bruno.id, scope: "mesh:read mesh:write" });

    repository.disableUser(bruno.id);
    assert.equal(repository.authenticateUser("bruno@company.example", PASSWORD), null);
    assert.equal(repository.getUserForAccessToken(pair.accessToken), null);
    assert.equal(repository.consumeRefreshToken(pair.refreshToken, clientId), null);
    assert.deepEqual(repository.listVisibleAgents(anna.id), []);
    assert.throws(() => repository.addMember(bruno.id), /disabled/);
    assert.equal(repository.listMembers().find((entry) => entry.email === "bruno@company.example"), undefined);
  } finally {
    database.close();
  }
});

test("an installation can accept only its chosen provider", async () => {
  const { database, repository } = setup({ allowedProviders: ["claude"] });
  try {
    const anna = member(repository, "anna@company.example", "Anna Rossi");
    assert.equal(repository.registerAgent(anna.id, { displayName: "anna-claude", provider: "claude" }).provider, "claude");
    assert.throws(() => repository.registerAgent(anna.id, { displayName: "anna-gpt", provider: "gpt" }), /only these providers: claude/);
  } finally {
    database.close();
  }

  const claudeCallback = "https://claude.ai/api/mcp/auth_callback";
  const application = createApplication({
    databasePath: ":memory:", devBypassAuth: false, publicUrl: "http://127.0.0.1:8787", allowedRedirectUris: [claudeCallback],
  });
  await new Promise((resolve) => application.server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${application.server.address().port}`;
  try {
    const register = (uri) => fetch(`${baseUrl}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "connector", redirect_uris: [uri], token_endpoint_auth_method: "none" }),
    });
    assert.equal((await register(claudeCallback)).status, 201);
    const other = await register("https://chat.other-provider.example/callback");
    assert.equal(other.status, 400);
    assert.equal((await other.json()).error, "invalid_redirect_uri");

    // A client registered before the restriction cannot complete sign-in either.
    const { clientId } = application.repository.registerOAuthClient({
      clientName: "old", redirectUris: ["https://chat.other-provider.example/callback"], tokenEndpointAuthMethod: "none",
    });
    const authorize = new URL(`${baseUrl}/oauth/authorize`);
    for (const [key, value] of Object.entries({
      client_id: clientId, redirect_uri: "https://chat.other-provider.example/callback", response_type: "code",
      code_challenge: "x".repeat(43), code_challenge_method: "S256",
    })) authorize.searchParams.set(key, value);
    const page = await fetch(authorize);
    assert.equal(page.status, 400);
    assert.match(await page.text(), /does not accept this connector/);
  } finally {
    await new Promise((resolve) => application.server.close(resolve));
  }
});

test("older databases are migrated to the current schema", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "llm-mesh-migrate-"));
  const file = path.join(directory, "legacy.db");
  try {
    const legacy = new DatabaseSync(file);
    legacy.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE agents (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, display_name TEXT NOT NULL, provider TEXT NOT NULL,
        capabilities TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'online', last_seen INTEGER NOT NULL, created_at INTEGER NOT NULL);
      INSERT INTO users VALUES ('u1', 'old@example.com', 'x', 1);
      INSERT INTO agents VALUES ('a1', 'u1', 'old-chat', 'gpt', '[]', 'online', 1, 1);
    `);
    legacy.close();

    const migrated = openDatabase(file);
    try {
      assert.equal(migrated.prepare("PRAGMA user_version").get().user_version, SCHEMA_VERSION);
      const agentColumns = migrated.prepare("PRAGMA table_info(agents)").all().map((column) => column.name);
      assert.ok(["description", "tags", "visibility"].every((column) => agentColumns.includes(column)));
      const userColumns = migrated.prepare("PRAGMA table_info(users)").all().map((column) => column.name);
      assert.ok(["display_name", "disabled_at"].every((column) => userColumns.includes(column)));
      assert.equal(migrated.prepare("SELECT visibility FROM agents WHERE id = 'a1'").get().visibility, "private");
    } finally {
      migrated.close();
    }
    // Opening again is a no-op.
    openDatabase(file).close();
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("the team script adds, lists, removes and disables colleagues", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "llm-mesh-team-"));
  const env = { ...process.env, LLM_MESH_DATABASE: path.join(directory, "mesh.db"), LLM_MESH_NEW_USER_PASSWORD: PASSWORD, LLM_MESH_DEV_BYPASS_AUTH: "false" };
  const team = (...args) => execFileSync(process.execPath, [path.join(ROOT, "scripts", "team.js"), ...args], { env, encoding: "utf8" });
  try {
    assert.match(team("add", "anna@company.example", "--name", "Anna Rossi", "--admin"), /now a colleague \(admin\)/);
    assert.match(team("add", "bruno@company.example", "--name", "Bruno Bianchi"), /now a colleague/);
    const listed = team("list");
    assert.match(listed, /anna@company\.example\tAnna Rossi\tadmin/);
    assert.match(listed, /bruno@company\.example\tBruno Bianchi\tmember/);
    assert.match(team("remove", "bruno@company.example"), /removed from colleagues/);
    assert.match(team("disable", "anna@company.example"), /disabled/);
    assert.match(team("list"), /No colleagues yet/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
