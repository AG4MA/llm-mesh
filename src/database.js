import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_secret_hash TEXT,
  client_name TEXT NOT NULL,
  redirect_uris TEXT NOT NULL,
  token_endpoint_auth_method TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS authorization_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  FOREIGN KEY (client_id) REFERENCES oauth_clients(client_id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS access_tokens (
  token_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (client_id) REFERENCES oauth_clients(client_id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (client_id) REFERENCES oauth_clients(client_id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  provider TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  capabilities TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'online',
  last_seen INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, display_name),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS contacts (
  user_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, agent_id),
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (agent_id) REFERENCES agents(id)
);

CREATE TABLE IF NOT EXISTS invitations (
  code_hash TEXT PRIMARY KEY,
  creator_user_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_by_user_id TEXT,
  used_at INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (creator_user_id) REFERENCES users(id),
  FOREIGN KEY (agent_id) REFERENCES agents(id),
  FOREIGN KEY (used_by_user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  initiator_agent_id TEXT NOT NULL,
  target_agent_id TEXT NOT NULL,
  goal TEXT NOT NULL,
  status TEXT NOT NULL,
  max_turns INTEGER NOT NULL,
  turn_count INTEGER NOT NULL DEFAULT 0,
  current_agent_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (initiator_agent_id) REFERENCES agents(id),
  FOREIGN KEY (target_agent_id) REFERENCES agents(id),
  FOREIGN KEY (current_agent_id) REFERENCES agents(id)
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  sender_agent_id TEXT NOT NULL,
  recipient_agent_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER,
  FOREIGN KEY (session_id) REFERENCES sessions(id),
  FOREIGN KEY (sender_agent_id) REFERENCES agents(id),
  FOREIGN KEY (recipient_agent_id) REFERENCES agents(id)
);

CREATE INDEX IF NOT EXISTS idx_agents_user ON agents(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_target_status ON sessions(target_agent_id, status);
CREATE INDEX IF NOT EXISTS idx_sessions_status_created ON sessions(status, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_recipient_delivery ON messages(recipient_agent_id, delivered_at);
`;

function addColumn(database, table, column, definition) {
  const columns = new Set(database.prepare(`PRAGMA table_info(${table})`).all().map((entry) => entry.name));
  if (!columns.has(column)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

// Ordered schema changes. PRAGMA user_version records the last one applied, and every step is
// written so that it is safe on databases created by any earlier version of the gateway.
const MIGRATIONS = [
  {
    version: 1,
    up(database) {
      addColumn(database, "agents", "description", "TEXT NOT NULL DEFAULT ''");
      addColumn(database, "agents", "tags", "TEXT NOT NULL DEFAULT '[]'");
    },
  },
  {
    version: 2,
    up(database) {
      addColumn(database, "users", "display_name", "TEXT NOT NULL DEFAULT ''");
      addColumn(database, "users", "disabled_at", "INTEGER");
      addColumn(database, "agents", "visibility", "TEXT NOT NULL DEFAULT 'private'");
      database.exec(`
        CREATE TABLE IF NOT EXISTS members (
          user_id TEXT PRIMARY KEY,
          role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
          added_at INTEGER NOT NULL,
          FOREIGN KEY (user_id) REFERENCES users(id)
        );
      `);
    },
  },
  {
    version: 3,
    up(database) {
      // Person-level profile shown to colleagues, and consent to show when shared chats are online.
      addColumn(database, "users", "profile_title", "TEXT NOT NULL DEFAULT ''");
      addColumn(database, "users", "profile_skills", "TEXT NOT NULL DEFAULT '[]'");
      addColumn(database, "users", "profile_about", "TEXT NOT NULL DEFAULT ''");
      addColumn(database, "users", "presence_consent", "INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    version: 4,
    up(database) {
      // A thread links two people, not two chats, so any chat of either person can resume it.
      // It keeps a short rolling summary written by the AIs, so each new question travels with
      // the summary instead of the whole conversation.
      database.exec(`
        CREATE TABLE IF NOT EXISTS threads (
          id TEXT PRIMARY KEY,
          user_a TEXT NOT NULL,
          user_b TEXT NOT NULL,
          topic TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'open',
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          FOREIGN KEY (user_a) REFERENCES users(id),
          FOREIGN KEY (user_b) REFERENCES users(id)
        );
        CREATE TABLE IF NOT EXISTS questions (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL,
          from_user_id TEXT NOT NULL,
          from_agent_id TEXT NOT NULL,
          to_user_id TEXT NOT NULL,
          body TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'waiting',
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          answer_body TEXT,
          answered_by_agent_id TEXT,
          answered_at INTEGER,
          FOREIGN KEY (thread_id) REFERENCES threads(id),
          FOREIGN KEY (from_user_id) REFERENCES users(id),
          FOREIGN KEY (from_agent_id) REFERENCES agents(id),
          FOREIGN KEY (to_user_id) REFERENCES users(id),
          FOREIGN KEY (answered_by_agent_id) REFERENCES agents(id)
        );
        CREATE INDEX IF NOT EXISTS idx_questions_recipient ON questions(to_user_id, status);
        CREATE INDEX IF NOT EXISTS idx_questions_asker ON questions(from_user_id, answered_at);
        CREATE INDEX IF NOT EXISTS idx_questions_thread ON questions(thread_id, created_at);
      `);
    },
  },
  {
    version: 5,
    up(database) {
      // Versioned compressed context snapshots shared across chats of the same user.
      database.exec(`
        CREATE TABLE IF NOT EXISTS topic_states (
          user_id TEXT NOT NULL,
          topic TEXT NOT NULL COLLATE NOCASE,
          version INTEGER NOT NULL DEFAULT 1,
          summary TEXT NOT NULL DEFAULT '',
          updated_by_agent_id TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, topic),
          FOREIGN KEY (user_id) REFERENCES users(id),
          FOREIGN KEY (updated_by_agent_id) REFERENCES agents(id)
        );
      `);
    },
  },
  {
    version: 6,
    up(database) {
      // Optional binding to an exact local Codex/Antigravity conversation ID for single-shot wake.
      addColumn(database, "agents", "external_session_id", "TEXT");
      addColumn(database, "agents", "wake_kind", "TEXT");
    },
  },
  {
    version: 7,
    up(database) {
      // Personal trust handshake: an agent confirms once that a peer of the same user may send it commands.
      database.exec(`
        CREATE TABLE IF NOT EXISTS agent_trust (
          user_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          trusted_peer_id TEXT NOT NULL,
          trusted_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, agent_id, trusted_peer_id),
          FOREIGN KEY (user_id) REFERENCES users(id),
          FOREIGN KEY (agent_id) REFERENCES agents(id),
          FOREIGN KEY (trusted_peer_id) REFERENCES agents(id)
        );
      `);
    },
  },
];

export const SCHEMA_VERSION = MIGRATIONS.at(-1).version;

function migrate(database) {
  const current = database.prepare("PRAGMA user_version").get().user_version;
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    database.exec("BEGIN IMMEDIATE");
    try {
      migration.up(database);
      database.exec(`PRAGMA user_version = ${migration.version}`);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
}

export function openDatabase(databasePath) {
  if (databasePath !== ":memory:") {
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  }
  const database = new DatabaseSync(databasePath);
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("PRAGMA busy_timeout = 5000");
  database.exec(SCHEMA);
  migrate(database);
  return database;
}
