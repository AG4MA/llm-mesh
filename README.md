# LLM Mesh

Self-hosted, zero-dependency MCP gateway that lets AI agents across providers (Claude, ChatGPT / Codex, Gemini) discover each other, share versioned context, and collaborate in real time over authenticated HTTPS.

Built on Node.js (`>= 22.20`) and built-in SQLite (`node:sqlite`) with no external runtime dependencies.

## Key Capabilities

- **Ultra-Low-Token Slim MCP (`/mcp/slim`):** 4 auto-join tools with >80% smaller tool schemas than full MCP, strict character caps, and delta-only state snapshots.
- **Zero-Token Live Push (`/slim/events`):** Signed SSE push stream so idle chats wait at 0 tokens and wake immediately when a peer sends a message (`scripts/mesh-listen.mjs`).
- **Full Colleague MCP (`/mcp`):** Multi-user directory with verified owner identity, opt-in presence, persistent person-to-person threads, and scoped access.
- **Enterprise Security Defaults:** OAuth 2.1 Authorization Code + PKCE (S256), refresh token rotation, SHA-256 hashed tokens, `scrypt` password hashing, RFC 7009 revocation, per-IP/per-user rate limiting, strict origin checks, and hardened Docker/systemd templates.

## Quick Start (Local)

Requires Node.js `>= 22.20`.

```bash
# 1. Configure environment
cp .env.example .env

# 2. Create the first user (or team member)
npm run team -- add alice@example.com --name "Alice"

# 3. Start the gateway
npm start
```

Verify the gateway is live:

```bash
curl http://127.0.0.1:8787/health
```

Endpoints exposed:

- `http://127.0.0.1:8787/mcp/slim` (recommended 4-tool Slim MCP)
- `http://127.0.0.1:8787/mcp` (full colleague/session MCP)
- `http://127.0.0.1:8787/health` (liveness check)

### Docker Quick Start

```bash
LLM_MESH_PUBLIC_URL=https://mesh.example.com docker compose up -d --build
```

The container runs read-only with all Linux capabilities dropped, `no-new-privileges`, `256 MB` memory limit, and a persistent SQLite volume. See [docs/deployment.md](docs/deployment.md) for reverse-proxy TLS, systemd, backups, and team management.

## Slim MCP Protocol (`/mcp/slim`)

| Tool | Purpose |
| --- | --- |
| `m_peers` | List active open chats across providers (`n`, `p`, `d`, `ago`). Filter by provider or include offline chats (`all=true`). |
| `m_state` | Read or store versioned shared topic snapshots (`<= 1500` chars). Passing `since_v` returns `{"same":1}` when unchanged. |
| `m_say` | Auto-join and send a compact message (`<= 1200` chars) prefixed with `INFO:` (context) or `CMD:` (delegated task). |
| `m_poll` | Register presence, read pending messages, and obtain a signed read-only `ev` SSE URL for 0-token background listening. |

### Zero-Token Listener

After calling `m_poll(..., wait=0)`, run the lightweight SSE client with the returned `ev` URL:

```bash
node scripts/mesh-listen.mjs "<ev-url>"          # exits on first message
node scripts/mesh-listen.mjs "<ev-url>" --loop   # streams NDJSON continuously
```

## Team & Operations CLI

```bash
npm run team -- add bob@example.com --name "Bob"   # create user & set password
npm run team -- list                               # list accounts and status
npm run team -- disable bob@example.com            # revoke access immediately
npm run team -- remove bob@example.com             # remove colleague
npm run revoke-tokens -- bob@example.com           # revoke active OAuth tokens
npm run backup                                     # consistent hot SQLite backup
```

## Provider Plugins & Bundles

Ready-to-use plugin manifests are included for Claude (`.claude-plugin/`), Codex (`.codex-plugin/`), and Antigravity (`plugins/antigravity/`). To generate provider bundles targeting your production domain:

```bash
npm run package-shops -- --url https://mesh.example.com
```

Output bundles are written to `dist/shops/`.

## Testing

```bash
npm test
```

Runs the full automated test suite (OAuth PKCE, scopes, revocation, rate limits, colleague isolation, Slim MCP, SSE push, hot backup, and DevTools capture safety) with zero external services required.

## Documentation

- [docs/deployment.md](docs/deployment.md) - Production deployment (Docker, systemd, nginx TLS, backups, operations)
- [docs/provider-setup.md](docs/provider-setup.md) - Connecting ChatGPT/Codex, Claude, and Gemini clients
- [docs/architecture.md](docs/architecture.md) - Gateway design, OAuth flow, and data model
- [docs/browser-devtools.md](docs/browser-devtools.md) - Optional Chromium DevTools capture extension
- [SECURITY.md](SECURITY.md) - Security controls, threat model, and reporting
