import test from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../src/config.js";
import { openDatabase } from "../src/database.js";
import { handleMcpMessage } from "../src/mcp.js";
import { MeshRepository } from "../src/repository.js";
import { callTool, requiredScope } from "../src/tools.js";

const PASSWORD = "correct horse battery staple";

function setup() {
  const database = openDatabase(":memory:");
  const config = getConfig({ databasePath: ":memory:", devBypassAuth: false });
  return { database, repository: new MeshRepository(database, config) };
}

function member(repository, email, name) {
  const user = repository.createUser(email, PASSWORD, { displayName: name });
  repository.addMember(user.id);
  return user;
}

function office(repository) {
  const anna = member(repository, "anna@company.example", "Anna Rossi");
  const bruno = member(repository, "bruno@company.example", "Bruno Bianchi");
  const carla = member(repository, "carla@company.example", "Carla Verdi");
  const dario = member(repository, "dario@company.example", "Dario Neri");
  repository.updateProfile(anna.id, { title: "Sales", skills: ["quotes", "customers"] });
  repository.updateProfile(bruno.id, { title: "Accounting", skills: ["invoices"], about: "Knows every customer payment term" });
  repository.updateProfile(carla.id, { skills: ["quotes"] });
  const annaChat = repository.registerAgent(anna.id, { displayName: "anna-chat", provider: "claude", visibility: "colleagues" });
  const brunoChat = repository.registerAgent(bruno.id, { displayName: "bruno-chat", provider: "claude", visibility: "colleagues" });
  return { anna, bruno, carla, dario, annaChat, brunoChat };
}

test("an AI can suggest which colleagues to ask about a topic", async () => {
  const { database, repository } = setup();
  try {
    const { dario, annaChat } = office(repository);
    const result = await callTool(repository, dario, "mesh_find_colleagues", { topic: "Rossi quotes" });

    assert.deepEqual(result.colleagues.map((colleague) => [colleague.name, colleague.status]), [
      ["Anna Rossi", "reachable"],
      ["Carla Verdi", "no_shared_chat"],
    ]);
    assert.deepEqual(result.colleagues[0].matched_terms.sort(), ["quotes", "rossi"]);
    assert.equal(result.colleagues[0].shared_chats[0].id, annaChat.id);
    assert.equal(result.suggestion, "Colleagues who could help: Anna Rossi.");
    assert.match(result.instruction, /ask before contacting anyone/);

    // Search also covers the profile description; without a topic everyone except the caller is listed.
    assert.deepEqual((await callTool(repository, dario, "mesh_find_colleagues", { topic: "payment" })).colleagues.map((entry) => entry.name), ["Bruno Bianchi"]);
    const everyone = (await callTool(repository, dario, "mesh_find_colleagues")).colleagues.map((entry) => entry.name);
    assert.deepEqual(everyone, ["Anna Rossi", "Bruno Bianchi", "Carla Verdi"]);
  } finally {
    database.close();
  }
});

test("online status is shown only with the colleague's consent", async () => {
  const { database, repository } = setup();
  try {
    const { anna, dario } = office(repository);

    // Both shared chats are online, but nobody consented yet.
    let found = (await callTool(repository, dario, "mesh_find_colleagues")).colleagues;
    assert.ok(found.filter((entry) => entry.status !== "no_shared_chat").every((entry) => entry.status === "reachable"));
    let listed = (await callTool(repository, dario, "mesh_list_agents")).agents;
    assert.ok(listed.every((agent) => agent.online === null && agent.last_seen === null));
    assert.deepEqual((await callTool(repository, dario, "mesh_list_agents", { online_only: true })).agents, []);

    // Anna allows presence through her own profile, which every chat of hers shares.
    const profile = (await callTool(repository, anna, "mesh_update_profile", { share_presence: true })).profile;
    assert.equal(profile.share_presence, true);
    found = (await callTool(repository, dario, "mesh_find_colleagues", { online_only: true })).colleagues;
    assert.deepEqual(found.map((entry) => [entry.name, entry.status]), [["Anna Rossi", "online_now"]]);
    assert.equal((await callTool(repository, dario, "mesh_find_colleagues", { topic: "quotes" })).suggestion, "Colleagues who could help: Anna Rossi (online now).");
    listed = (await callTool(repository, dario, "mesh_list_agents")).agents;
    assert.equal(listed.find((agent) => agent.display_name === "anna-chat").online, true);
    assert.equal(listed.find((agent) => agent.display_name === "bruno-chat").online, null);

    // Withdrawing consent hides presence again; no presence history table exists.
    await callTool(repository, anna, "mesh_update_profile", { share_presence: false });
    found = (await callTool(repository, dario, "mesh_find_colleagues", { topic: "quotes" })).colleagues;
    assert.equal(found[0].status, "reachable");
    assert.deepEqual(database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%presence%'").all(), []);
  } finally {
    database.close();
  }
});

test("only active members can search colleagues, and removed or disabled people disappear", async () => {
  const { database, repository } = setup();
  try {
    const { bruno, carla, dario } = office(repository);
    const outsider = repository.createUser("eva@elsewhere.example", PASSWORD);
    await assert.rejects(callTool(repository, outsider, "mesh_find_colleagues", { topic: "quotes" }), /not a member/);

    repository.removeMember(carla.id);
    repository.disableUser(bruno.id);
    const names = (await callTool(repository, dario, "mesh_find_colleagues")).colleagues.map((entry) => entry.name);
    assert.deepEqual(names, ["Anna Rossi"]);
  } finally {
    database.close();
  }
});

test("searching colleagues needs only the read scope, changing the profile needs write", async () => {
  assert.equal(requiredScope("mesh_find_colleagues"), "mesh:read");
  assert.equal(requiredScope("mesh_update_profile"), "mesh:write");

  const { database, repository } = setup();
  try {
    const { dario } = office(repository);
    const reader = { ...dario, scope: "mesh:read" };
    const call = (name, args) => handleMcpMessage(repository, reader, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    assert.equal((await call("mesh_find_colleagues", { topic: "quotes" })).result.isError, false);
    const denied = await call("mesh_update_profile", { share_presence: true });
    assert.equal(denied.result.isError, true);
    assert.equal(repository.getProfile(dario.id).share_presence, false);

    const prompt = await handleMcpMessage(repository, reader, { jsonrpc: "2.0", id: 2, method: "prompts/get", params: { name: "ask-colleagues", arguments: { topic: "Rossi quote" } } });
    assert.match(prompt.result.messages[0].content.text, /Do not contact anyone until I answer/);
  } finally {
    database.close();
  }
});
