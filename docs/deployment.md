# Production Deployment Guide

LLM Mesh is designed to run behind a single TLS-terminating reverse proxy (nginx, Caddy, or Traefik) on any Linux host or container platform.

## 1. Prerequisites

- Linux host with Node.js `>= 22.20` (or Docker Engine + Compose)
- A dedicated HTTPS hostname (for example `https://mesh.example.com`)
- Valid TLS certificate (Let's Encrypt or internal enterprise PKI)

## 2. Environment Configuration

Start from `.env.example` (or `deploy/llm-mesh.pilot.env.example` for systemd):

```dotenv
LLM_MESH_HOST=127.0.0.1
LLM_MESH_PORT=8787
LLM_MESH_PUBLIC_URL=https://mesh.example.com
LLM_MESH_DATABASE=/var/lib/llm-mesh/mesh.db

# Production safety defaults
LLM_MESH_DEV_BYPASS_AUTH=false
LLM_MESH_ALLOW_SIGNUP=false
LLM_MESH_TRUST_PROXY=true
```

Key settings:

- `LLM_MESH_DEV_BYPASS_AUTH=false`: Required in production (the server refuses to enable bypass on non-loopback binds).
- `LLM_MESH_ALLOW_SIGNUP=false`: Disables self-registration so only administrators can provision users via `npm run team`.
- `LLM_MESH_TRUST_PROXY=true`: Enable only when behind exactly one reverse proxy that overwrites `X-Forwarded-For` with `$remote_addr`.
- `LLM_MESH_ALLOWED_PROVIDERS`: Optional comma-separated allowlist (e.g. `claude,chatgpt,gemini`) to restrict OAuth clients.

## 3. Deployment Options

### Option A: Docker Compose (Recommended)

```bash
LLM_MESH_PUBLIC_URL=https://mesh.example.com docker compose up -d --build
```

The service binds to `127.0.0.1:8787` on the host, runs with a read-only root filesystem, drops all capabilities, and persists SQLite data in the `llm-mesh-data` volume.

### Option B: Hardened `systemd` Service

Templates are provided in `deploy/`:

- `deploy/llm-mesh.service` - Hardened service unit (`ProtectSystem=strict`, `NoNewPrivileges`, `MemoryMax=256M`)
- `deploy/llm-mesh-backup.service` & `deploy/llm-mesh-backup.timer` - Daily consistent hot SQLite backup with 14-day retention
- `deploy/nginx-llm-mesh.conf.example` - TLS reverse proxy with `proxy_buffering off` for SSE push (`/slim/events`)
- `deploy/mesh-admin.sh` - Wrapper to run `team`, `revoke-tokens`, and `backup` as the unprivileged `llm-mesh` user

## 4. Reverse Proxy Requirements (SSE Push)

For zero-token push (`/slim/events` and `/mcp/slim` Streamable HTTP SSE), configure your reverse proxy with:

- `proxy_http_version 1.1;`
- `proxy_buffering off;`
- `proxy_read_timeout 60s;` (or higher for long-lived SSE streams)
- `proxy_set_header X-Forwarded-For $remote_addr;` (overwrite, do not append)
- `proxy_set_header X-Forwarded-Proto $scheme;`

## 5. User Provisioning & Revocation

Provision accounts out-of-band (never commit credentials or `.env`):

```bash
# Add a colleague
npm run team -- add colleague@example.com --name "Colleague Name"

# Revoke all active OAuth tokens immediately
npm run revoke-tokens -- colleague@example.com

# Disable account (blocks login, tokens, and directory visibility)
npm run team -- disable colleague@example.com
```

## 6. Verification Checklist

1. `npm test` passes completely before deployment.
2. `curl -sf https://mesh.example.com/health` returns `{"ok":true,...}`.
3. `curl -sf https://mesh.example.com/.well-known/oauth-protected-resource` returns your exact `LLM_MESH_PUBLIC_URL`.
4. `npm run backup` produces a consistent snapshot without stopping the gateway.
5. `npm run pilot-rehearsal` passes against an isolated temporary local database.
