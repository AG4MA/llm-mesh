import { randomUUID } from "node:crypto";
import { hashPassword, hashToken, randomToken, verifyPassword } from "./security.js";

function now() {
  return Date.now();
}

function parseJson(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function publicAgent(row, presenceTtlSeconds) {
  return {
    id: row.id,
    address: `@${row.display_name}#${row.id.slice(0, 8)}`,
    display_name: row.display_name,
    provider: row.provider,
    description: row.description || "",
    tags: parseJson(row.tags, []),
    capabilities: parseJson(row.capabilities, []),
    online: row.status === "online" && row.last_seen >= now() - presenceTtlSeconds * 1000,
    last_seen: new Date(row.last_seen).toISOString(),
    owned: Boolean(row.owned),
  };
}

export class MeshRepository {
  constructor(database, config) {
    this.db = database;
    this.config = config;
  }

  createUser(email, password) {
    const normalizedEmail = String(email).trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(normalizedEmail)) throw new Error("A valid email is required");
    const id = randomUUID();
    this.db.prepare("INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)")
      .run(id, normalizedEmail, hashPassword(password), now());
    return { id, email: normalizedEmail };
  }

  ensureDevUser() {
    const existing = this.db.prepare("SELECT id, email FROM users WHERE email = ?").get("dev@llm-mesh.local");
    if (existing) return existing;
    const id = randomUUID();
    this.db.prepare("INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)")
      .run(id, "dev@llm-mesh.local", hashPassword(randomToken()), now());
    return { id, email: "dev@llm-mesh.local" };
  }

  authenticateUser(email, password) {
    const user = this.db.prepare("SELECT * FROM users WHERE email = ? COLLATE NOCASE").get(String(email).trim());
    return user && verifyPassword(password, user.password_hash) ? { id: user.id, email: user.email } : null;
  }

  registerOAuthClient({ clientName, redirectUris, tokenEndpointAuthMethod }) {
    const clientId = `mesh_${randomToken(18)}`;
    const usesSecret = tokenEndpointAuthMethod !== "none";
    const clientSecret = usesSecret ? randomToken(32) : undefined;
    this.db.prepare(`
      INSERT INTO oauth_clients
        (client_id, client_secret_hash, client_name, redirect_uris, token_endpoint_auth_method, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      clientId,
      clientSecret ? hashToken(clientSecret) : null,
      clientName,
      JSON.stringify(redirectUris),
      tokenEndpointAuthMethod,
      now(),
    );
    return { clientId, clientSecret };
  }

  getOAuthClient(clientId) {
    const client = this.db.prepare("SELECT * FROM oauth_clients WHERE client_id = ?").get(clientId);
    if (!client) return null;
    return { ...client, redirectUris: parseJson(client.redirect_uris, []) };
  }

  createAuthorizationCode({ clientId, userId, redirectUri, scope, codeChallenge }) {
    const code = randomToken(32);
    this.db.prepare(`
      INSERT INTO authorization_codes
        (code_hash, client_id, user_id, redirect_uri, scope, code_challenge, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(hashToken(code), clientId, userId, redirectUri, scope, codeChallenge, now() + 5 * 60_000);
    return code;
  }

  consumeAuthorizationCode(code) {
    const timestamp = now();
    const codeHash = hashToken(code);
    const record = this.db.prepare(`
      SELECT * FROM authorization_codes
      WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?
    `).get(codeHash, timestamp);
    if (!record) return null;
    this.db.prepare("UPDATE authorization_codes SET used_at = ? WHERE code_hash = ?").run(timestamp, codeHash);
    return record;
  }

  issueTokenPair({ clientId, userId, scope }) {
    const timestamp = now();
    const accessToken = randomToken(32);
    const refreshToken = randomToken(40);
    this.db.prepare(`
      INSERT INTO access_tokens
        (token_hash, client_id, user_id, scope, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(hashToken(accessToken), clientId, userId, scope, timestamp + this.config.accessTokenTtlSeconds * 1000, timestamp);
    this.db.prepare(`
      INSERT INTO refresh_tokens
        (token_hash, client_id, user_id, scope, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(hashToken(refreshToken), clientId, userId, scope, timestamp + this.config.refreshTokenTtlSeconds * 1000, timestamp);
    return { accessToken, refreshToken, expiresIn: this.config.accessTokenTtlSeconds, scope };
  }

  consumeRefreshToken(token, clientId) {
    const timestamp = now();
    const tokenHash = hashToken(token);
    const record = this.db.prepare(`
      SELECT * FROM refresh_tokens
      WHERE token_hash = ? AND client_id = ? AND revoked_at IS NULL AND expires_at > ?
    `).get(tokenHash, clientId, timestamp);
    if (!record) return null;
    this.db.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ?").run(timestamp, tokenHash);
    return record;
  }

  getUserForAccessToken(token) {
    const record = this.db.prepare(`
      SELECT users.id, users.email, access_tokens.scope
      FROM access_tokens JOIN users ON users.id = access_tokens.user_id
      WHERE access_tokens.token_hash = ?
        AND access_tokens.revoked_at IS NULL
        AND access_tokens.expires_at > ?
    `).get(hashToken(token), now());
    return record ?? null;
  }

  registerAgent(userId, { displayName, provider, description = "", tags = [], capabilities = [], resumeAgentId = null }) {
    const timestamp = now();
    if (resumeAgentId) {
      this.getOwnedAgent(userId, resumeAgentId);
      this.db.prepare(`
        UPDATE agents
        SET display_name = ?, provider = ?, description = ?, tags = ?, capabilities = ?, status = 'online', last_seen = ?
        WHERE id = ? AND user_id = ?
      `).run(displayName, provider, description, JSON.stringify(tags), JSON.stringify(capabilities), timestamp, resumeAgentId, userId);
      return this.getOwnedAgent(userId, resumeAgentId);
    }
    const existing = this.db.prepare("SELECT id FROM agents WHERE user_id = ? AND display_name = ?").get(userId, displayName);
    if (existing) throw new Error("This chat name is already in use. Choose a unique name, or pass its agent_id as resume_agent_id only when resuming that exact chat.");
    const id = randomUUID();
    this.db.prepare(`
      INSERT INTO agents (id, user_id, display_name, provider, description, tags, capabilities, status, last_seen, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'online', ?, ?)
    `).run(id, userId, displayName, provider, description, JSON.stringify(tags), JSON.stringify(capabilities), timestamp, timestamp);
    return this.getOwnedAgent(userId, id);
  }

  getOwnedAgent(userId, agentId) {
    const row = this.db.prepare("SELECT *, 1 AS owned FROM agents WHERE id = ? AND user_id = ?").get(agentId, userId);
    if (!row) throw new Error("Agent not found or not owned by this account");
    return publicAgent(row, this.config.presenceTtlSeconds);
  }

  touchOwnedAgent(userId, agentId) {
    this.getOwnedAgent(userId, agentId);
    this.db.prepare("UPDATE agents SET last_seen = ?, status = 'online' WHERE id = ?").run(now(), agentId);
  }

  listVisibleAgents(userId, { query = "", provider = "", onlineOnly = false } = {}) {
    const rows = this.db.prepare(`
      SELECT agents.*, CASE WHEN agents.user_id = ? THEN 1 ELSE 0 END AS owned
      FROM agents
      WHERE agents.user_id = ?
         OR agents.id IN (SELECT agent_id FROM contacts WHERE user_id = ?)
      ORDER BY owned DESC, agents.display_name COLLATE NOCASE
    `).all(userId, userId, userId);
    const normalizedQuery = String(query).trim().toLocaleLowerCase();
    return rows.map((row) => publicAgent(row, this.config.presenceTtlSeconds)).filter((agent) => {
      if (provider && agent.provider !== provider) return false;
      if (onlineOnly && !agent.online) return false;
      if (!normalizedQuery) return true;
      const index = [agent.id, agent.address, agent.display_name, agent.provider, agent.description, ...agent.tags, ...agent.capabilities]
        .join(" ").toLocaleLowerCase();
      return index.includes(normalizedQuery);
    });
  }

  createInvite(userId, agentId, expiresMinutes) {
    this.getOwnedAgent(userId, agentId);
    const code = randomToken(9).toUpperCase();
    const timestamp = now();
    this.db.prepare(`
      INSERT INTO invitations (code_hash, creator_user_id, agent_id, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(hashToken(code), userId, agentId, timestamp + expiresMinutes * 60_000, timestamp);
    return { invite_code: code, expires_at: new Date(timestamp + expiresMinutes * 60_000).toISOString() };
  }

  redeemInvite(userId, ownAgentId, code) {
    this.getOwnedAgent(userId, ownAgentId);
    const timestamp = now();
    const invite = this.db.prepare(`
      SELECT invitations.*, agents.display_name, agents.provider
      FROM invitations JOIN agents ON agents.id = invitations.agent_id
      WHERE invitations.code_hash = ? AND invitations.used_at IS NULL AND invitations.expires_at > ?
    `).get(hashToken(String(code).toUpperCase()), timestamp);
    if (!invite) throw new Error("Invitation is invalid, expired, or already used");
    if (invite.creator_user_id === userId) throw new Error("Use this invitation from a different account");

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT OR IGNORE INTO contacts (user_id, agent_id, created_at) VALUES (?, ?, ?)")
        .run(userId, invite.agent_id, timestamp);
      this.db.prepare("INSERT OR IGNORE INTO contacts (user_id, agent_id, created_at) VALUES (?, ?, ?)")
        .run(invite.creator_user_id, ownAgentId, timestamp);
      this.db.prepare("UPDATE invitations SET used_by_user_id = ?, used_at = ? WHERE code_hash = ?")
        .run(userId, timestamp, hashToken(String(code).toUpperCase()));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { connected_agent: { id: invite.agent_id, display_name: invite.display_name, provider: invite.provider } };
  }

  canSeeAgent(userId, agentId) {
    return Boolean(this.db.prepare(`
      SELECT 1 FROM agents
      WHERE id = ? AND (user_id = ? OR id IN (SELECT agent_id FROM contacts WHERE user_id = ?))
    `).get(agentId, userId, userId));
  }

  createSession(userId, { initiatorAgentId, targetAgentId, goal, maxTurns }) {
    this.getOwnedAgent(userId, initiatorAgentId);
    if (initiatorAgentId === targetAgentId) throw new Error("Choose a different target agent");
    if (!this.canSeeAgent(userId, targetAgentId)) throw new Error("Target agent is not visible to this account");
    const id = randomUUID();
    const timestamp = now();
    this.db.prepare(`
      INSERT INTO sessions
        (id, initiator_agent_id, target_agent_id, goal, status, max_turns, turn_count, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'pending', ?, 0, ?, ?)
    `).run(id, initiatorAgentId, targetAgentId, goal, maxTurns, timestamp, timestamp);
    return this.getSessionForUser(userId, id, false);
  }

  acceptSession(userId, agentId, sessionId, accept) {
    this.getOwnedAgent(userId, agentId);
    const session = this.db.prepare("SELECT * FROM sessions WHERE id = ? AND target_agent_id = ?").get(sessionId, agentId);
    if (!session) throw new Error("Pending session not found for this agent");
    if (session.status !== "pending") throw new Error(`Session is already ${session.status}`);
    const status = accept ? "active" : "rejected";
    this.db.prepare("UPDATE sessions SET status = ?, current_agent_id = ?, updated_at = ? WHERE id = ?")
      .run(status, accept ? session.initiator_agent_id : null, now(), sessionId);
    return this.getSessionForUser(userId, sessionId, false);
  }

  assertSessionParticipant(userId, agentId, sessionId) {
    this.getOwnedAgent(userId, agentId);
    const session = this.db.prepare(`
      SELECT * FROM sessions WHERE id = ? AND (initiator_agent_id = ? OR target_agent_id = ?)
    `).get(sessionId, agentId, agentId);
    if (!session) throw new Error("Session not found for this agent");
    return session;
  }

  sendMessage(userId, { agentId, sessionId, message, done = false }) {
    const session = this.assertSessionParticipant(userId, agentId, sessionId);
    if (session.status !== "active") throw new Error(`Session is ${session.status}, not active`);
    if (session.current_agent_id !== agentId) throw new Error("It is not this agent's turn");
    if (message.length > this.config.maxMessageLength) throw new Error(`Message exceeds ${this.config.maxMessageLength} characters`);
    const recipientAgentId = session.initiator_agent_id === agentId ? session.target_agent_id : session.initiator_agent_id;
    const messageId = randomUUID();
    const timestamp = now();
    const nextTurnCount = session.turn_count + 1;
    const nextStatus = done ? "completed" : nextTurnCount >= session.max_turns ? "turn_limit_reached" : "active";

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`
        INSERT INTO messages (id, session_id, sender_agent_id, recipient_agent_id, body, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(messageId, sessionId, agentId, recipientAgentId, message, timestamp);
      this.db.prepare(`
        UPDATE sessions SET status = ?, turn_count = ?, current_agent_id = ?, updated_at = ? WHERE id = ?
      `).run(nextStatus, nextTurnCount, nextStatus === "active" ? recipientAgentId : null, timestamp, sessionId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return {
      message_id: messageId,
      delivered_to_agent_id: recipientAgentId,
      session_status: nextStatus,
      turn_count: nextTurnCount,
      turns_remaining: Math.max(0, session.max_turns - nextTurnCount),
    };
  }

  pollAgent(userId, agentId) {
    this.touchOwnedAgent(userId, agentId);
    const sessionRequests = this.db.prepare(`
      SELECT sessions.id, sessions.goal, sessions.max_turns, sessions.created_at,
             agents.id AS from_agent_id, agents.display_name AS from_agent_name, agents.provider AS from_provider
      FROM sessions JOIN agents ON agents.id = sessions.initiator_agent_id
      WHERE sessions.target_agent_id = ? AND sessions.status = 'pending'
      ORDER BY sessions.created_at
    `).all(agentId).map((row) => ({
      session_id: row.id,
      goal: row.goal,
      max_turns: row.max_turns,
      from_agent: { id: row.from_agent_id, display_name: row.from_agent_name, provider: row.from_provider },
      created_at: new Date(row.created_at).toISOString(),
    }));

    const messages = this.db.prepare(`
      SELECT messages.*, agents.display_name AS sender_name, agents.provider AS sender_provider
      FROM messages JOIN agents ON agents.id = messages.sender_agent_id
      WHERE messages.recipient_agent_id = ? AND messages.delivered_at IS NULL
      ORDER BY messages.created_at
      LIMIT 20
    `).all(agentId);
    if (messages.length > 0) {
      const deliveredAt = now();
      const markDelivered = this.db.prepare("UPDATE messages SET delivered_at = ? WHERE id = ?");
      for (const message of messages) markDelivered.run(deliveredAt, message.id);
    }
    const actionableSessions = this.db.prepare(`
      SELECT id, goal, status, max_turns, turn_count
      FROM sessions
      WHERE current_agent_id = ? AND status = 'active'
      ORDER BY updated_at
    `).all(agentId).map((session) => ({
      session_id: session.id,
      goal: session.goal,
      status: session.status,
      turn_count: session.turn_count,
      turns_remaining: Math.max(0, session.max_turns - session.turn_count),
      instruction: "It is your turn. Use mesh_send when your response is ready.",
    }));
    return {
      session_requests: sessionRequests,
      actionable_sessions: actionableSessions,
      messages: messages.map((message) => ({
        id: message.id,
        session_id: message.session_id,
        from_agent: { id: message.sender_agent_id, display_name: message.sender_name, provider: message.sender_provider },
        message: message.body,
        created_at: new Date(message.created_at).toISOString(),
      })),
    };
  }

  getSessionForUser(userId, sessionId, includeMessages = true) {
    const session = this.db.prepare(`
      SELECT sessions.*,
             initiator.display_name AS initiator_name, initiator.provider AS initiator_provider, initiator.user_id AS initiator_user_id,
             target.display_name AS target_name, target.provider AS target_provider, target.user_id AS target_user_id
      FROM sessions
      JOIN agents initiator ON initiator.id = sessions.initiator_agent_id
      JOIN agents target ON target.id = sessions.target_agent_id
      WHERE sessions.id = ? AND (initiator.user_id = ? OR target.user_id = ?)
    `).get(sessionId, userId, userId);
    if (!session) throw new Error("Session not found");
    const result = {
      id: session.id,
      goal: session.goal,
      status: session.status,
      max_turns: session.max_turns,
      turn_count: session.turn_count,
      current_agent_id: session.current_agent_id,
      initiator: { id: session.initiator_agent_id, display_name: session.initiator_name, provider: session.initiator_provider },
      target: { id: session.target_agent_id, display_name: session.target_name, provider: session.target_provider },
      created_at: new Date(session.created_at).toISOString(),
      updated_at: new Date(session.updated_at).toISOString(),
    };
    if (includeMessages) {
      result.messages = this.db.prepare(`
        SELECT messages.*, agents.display_name AS sender_name
        FROM messages JOIN agents ON agents.id = messages.sender_agent_id
        WHERE messages.session_id = ? ORDER BY messages.created_at
      `).all(sessionId).map((message) => ({
        id: message.id,
        from_agent_id: message.sender_agent_id,
        from_agent_name: message.sender_name,
        message: message.body,
        created_at: new Date(message.created_at).toISOString(),
      }));
    }
    return result;
  }

  finishSession(userId, agentId, sessionId, reason) {
    const session = this.assertSessionParticipant(userId, agentId, sessionId);
    if (!["pending", "active"].includes(session.status)) return this.getSessionForUser(userId, sessionId);
    this.db.prepare("UPDATE sessions SET status = 'stopped', current_agent_id = NULL, updated_at = ? WHERE id = ?")
      .run(now(), sessionId);
    if (reason) {
      const recipient = session.initiator_agent_id === agentId ? session.target_agent_id : session.initiator_agent_id;
      this.db.prepare(`
        INSERT INTO messages (id, session_id, sender_agent_id, recipient_agent_id, body, created_at, delivered_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(randomUUID(), sessionId, agentId, recipient, `[Session stopped] ${reason}`, now(), now());
    }
    return this.getSessionForUser(userId, sessionId);
  }
}
