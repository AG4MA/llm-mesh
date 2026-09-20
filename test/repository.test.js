import test from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../src/database.js";
import { MeshRepository } from "../src/repository.js";

function setup() {
  const database = openDatabase(":memory:");
  const config = {
    accessTokenTtlSeconds: 3600,
    refreshTokenTtlSeconds: 3600,
    presenceTtlSeconds: 90,
    maxWaitSeconds: 1,
    maxMessageLength: 20_000,
  };
  return { database, repository: new MeshRepository(database, config) };
}

test("two agents can accept a bounded session and alternate turns", () => {
  const { database, repository } = setup();
  try {
    const user = repository.createUser("owner@example.com", "correct horse battery staple");
    const gpt = repository.registerAgent(user.id, { displayName: "gpt-planner", provider: "gpt", capabilities: ["planning"] });
    const claude = repository.registerAgent(user.id, { displayName: "claude-reviewer", provider: "claude", capabilities: ["review"] });

    const pending = repository.createSession(user.id, {
      initiatorAgentId: gpt.id,
      targetAgentId: claude.id,
      goal: "Review a launch plan",
      maxTurns: 3,
    });
    assert.equal(pending.status, "pending");

    const accepted = repository.acceptSession(user.id, claude.id, pending.id, true);
    assert.equal(accepted.status, "active");
    assert.equal(accepted.current_agent_id, gpt.id);

    assert.throws(() => repository.sendMessage(user.id, {
      agentId: claude.id,
      sessionId: pending.id,
      message: "Speaking out of turn",
    }), /not this agent's turn/);

    repository.sendMessage(user.id, { agentId: gpt.id, sessionId: pending.id, message: "Please review this plan." });
    const inbox = repository.pollAgent(user.id, claude.id);
    assert.equal(inbox.messages.length, 1);
    assert.equal(inbox.messages[0].message, "Please review this plan.");

    repository.sendMessage(user.id, { agentId: claude.id, sessionId: pending.id, message: "It needs a rollback step." });
    const result = repository.sendMessage(user.id, { agentId: gpt.id, sessionId: pending.id, message: "Added. Complete.", done: true });
    assert.equal(result.session_status, "completed");
    assert.equal(repository.getSessionForUser(user.id, pending.id).messages.length, 3);
  } finally {
    database.close();
  }
});

test("an invitation exposes only the selected remote agents", () => {
  const { database, repository } = setup();
  try {
    const firstUser = repository.createUser("one@example.com", "correct horse battery staple");
    const secondUser = repository.createUser("two@example.com", "correct horse battery staple");
    const firstAgent = repository.registerAgent(firstUser.id, { displayName: "gpt", provider: "gpt" });
    const secondAgent = repository.registerAgent(secondUser.id, { displayName: "gemini", provider: "gemini" });

    assert.equal(repository.listVisibleAgents(firstUser.id).length, 1);
    const invite = repository.createInvite(firstUser.id, firstAgent.id, 15);
    repository.redeemInvite(secondUser.id, secondAgent.id, invite.invite_code);

    const firstVisible = repository.listVisibleAgents(firstUser.id);
    const secondVisible = repository.listVisibleAgents(secondUser.id);
    assert.deepEqual(firstVisible.map((agent) => agent.display_name).sort(), ["gemini", "gpt"]);
    assert.deepEqual(secondVisible.map((agent) => agent.display_name).sort(), ["gemini", "gpt"]);
    assert.throws(() => repository.redeemInvite(secondUser.id, secondAgent.id, invite.invite_code), /invalid, expired, or already used/);
  } finally {
    database.close();
  }
});

test("every chat gets a distinct identity and the directory is searchable", () => {
  const { database, repository } = setup();
  try {
    const user = repository.createUser("directory@example.com", "correct horse battery staple");
    const checkoutChat = repository.registerAgent(user.id, {
      displayName: "gpt-checkout",
      provider: "gpt",
      description: "Investigates payment and session failures",
      tags: ["checkout", "payments"],
      capabilities: ["backend-debugging"],
    });
    const researchChat = repository.registerAgent(user.id, {
      displayName: "gemini-research",
      provider: "gemini",
      description: "Finds supporting documentation",
      tags: ["research"],
    });

    assert.notEqual(checkoutChat.id, researchChat.id);
    assert.match(checkoutChat.address, /^@gpt-checkout#[0-9a-f]{8}$/);
    assert.throws(() => repository.registerAgent(user.id, {
      displayName: "gpt-checkout",
      provider: "gpt",
    }), /already in use/);

    const searchByTag = repository.listVisibleAgents(user.id, { query: "payments" });
    assert.deepEqual(searchByTag.map((agent) => agent.id), [checkoutChat.id]);
    const searchByProvider = repository.listVisibleAgents(user.id, { provider: "gemini" });
    assert.deepEqual(searchByProvider.map((agent) => agent.id), [researchChat.id]);

    const resumed = repository.registerAgent(user.id, {
      displayName: "gpt-checkout",
      provider: "gpt",
      description: "Updated exact conversation",
      resumeAgentId: checkoutChat.id,
    });
    assert.equal(resumed.id, checkoutChat.id);
    assert.equal(resumed.description, "Updated exact conversation");
  } finally {
    database.close();
  }
});
