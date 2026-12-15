# Provider setup

Deploy LLM Mesh on a stable HTTPS origin first and set `LLM_MESH_PUBLIC_URL` to that origin. The connector URL is:

```text
https://your-domain.example/mcp
```

The server publishes OAuth authorization-server and protected-resource metadata and supports Dynamic Client Registration, Authorization Code + PKCE, and refresh tokens.

## Server staging

Before a domain is assigned, run the container only on loopback with signups disabled. The supplied Compose file publishes `127.0.0.1:8787` and stores SQLite data in a dedicated named volume. Verify locally on the host with `curl http://127.0.0.1:8787/health`. Do not expose the OAuth flow over plain HTTP; add a trusted HTTPS reverse proxy and update `LLM_MESH_PUBLIC_URL` before connecting any provider.

On a storage-constrained Linux host, the repository also includes `deploy/llm-mesh.service`. It runs the dependency-free gateway as the unprivileged `llm-mesh` user, binds only to loopback, writes only below `/var/lib/llm-mesh`, and applies systemd process, filesystem, device, capability, memory, and task restrictions. Install the environment file at `/etc/llm-mesh/llm-mesh.env` with mode `0600` and keep signups disabled until HTTPS is configured.

For a first installation from a trusted release archive, run `deploy/install-host.sh /path/to/release.tar` as root. The installer refuses to overwrite an existing deployment, rejects unsafe archive paths, checks free space, validates the unit, runs the complete test suite on the host, and requires a successful loopback health check.

## What hosted connectors require

ChatGPT, Claude and Gemini Enterprise call the connector from the provider's cloud, not from the user's computer. The gateway must therefore be reachable on a public HTTPS origin (Claude documents port 443; ChatGPT also offers its own Secure MCP Tunnel). Treat the deployment as internet-facing: keep signups disabled, create accounts deliberately, and keep the rate limits enabled.

The facts below were read from the official pages listed on 2026-12-01. Plans and menus change often; re-check the linked page before a rollout. Items marked *not verified* were not confirmed on an official page.

## ChatGPT (web)

- Open the Plugins page, select **+**, then **Add custom MCP server**, enter the `/mcp` URL, configure OAuth, acknowledge the risk warning and select **Create as a plugin**. Developer Mode is no longer required first.
- Business and Enterprise/Edu: full MCP including write actions. Admins and owners publish the plugin for the whole workspace; Enterprise adds per-group and per-tool controls.
- Pro: read/fetch only, so `mesh_send`, `mesh_wait` and the other write tools will not work. Plus and Free are not listed (*not verified*).
- Web only, not mobile.
- OAuth: client registration via CIMD (preferred) or Dynamic Client Registration when `registration_endpoint` is published, which LLM Mesh does. PKCE S256 and protected-resource metadata are required; LLM Mesh provides both. The ChatGPT redirect URI is *not verified* here.
- Sources: https://help.openai.com/en/articles/12584461 and https://developers.openai.com/apps-sdk/build/auth

## Codex (CLI, IDE extension, ChatGPT desktop app)

- Add a `[mcp_servers.llm-mesh]` table with `url = "https://your-domain.example/mcp"` to `~/.codex/config.toml`, or run `codex mcp add llm-mesh --url https://your-domain.example/mcp` and then `codex mcp login llm-mesh`.
- The repository's `.codex-plugin/plugin.json` points at `.mcp.json`, which targets `http://127.0.0.1:8787/mcp` for local development. A company plugin must point at the public URL; only a workspace admin can publish a plugin to the workspace.
- Plans per tier and Codex cloud support: *not verified*.
- Sources: https://learn.chatgpt.com/docs/extend/mcp and https://developers.openai.com/codex/plugins/build.md

## Claude (claude.ai, Claude Desktop, Cowork, mobile)

- Pro and Max: **Customize → Connectors → + Add → Add custom connector**, enter a name and the `/mcp` URL, then **Add**.
- Team and Enterprise: an Owner or Primary Owner opens **Organization settings → Connectors → Add → Custom → Web**; each member then selects **Connect** under Customize → Connectors.
- Available on Free (one custom connector), Pro, Max, Ultra, Team and Enterprise, across claude.ai, Claude Desktop, Cowork and the mobile apps.
- Requests come from Anthropic's cloud: the server must be publicly reachable on port 443, or Anthropic's IP ranges must be allowlisted.
- OAuth: Dynamic Client Registration is supported. Redirect URI: `https://claude.ai/api/mcp/auth_callback`. Automatic sign-in through a company identity provider for a connector added by URL is *not verified*.
- Sources: https://support.claude.com/en/articles/11175166 and https://claude.com/docs/connectors/building/authentication

## Claude Code

- `claude mcp add --transport http llm-mesh https://your-domain.example/mcp`, then sign in through `/mcp`. Administrators can deploy servers for everyone with `managed-mcp.json`.
- Claude Code connects from the user's machine and uses a loopback redirect.
- Source: https://code.claude.com/docs/en/mcp

## Gemini app (gemini.google.com)

- **Settings → Connected Apps → Custom apps → Add a custom app**, enter the `/mcp` URL. Invoke it in a prompt by typing `@`. Apps are added on the web and then also work on mobile.
- Eligibility today: personal Google Accounts only, 18 or older, in the US, in English, with Gemini Apps history on. Work and school accounts are not supported. This route therefore does not fit a company rollout, and it is not available from Italy.
- OAuth: Dynamic Client Registration, or credentials entered under Advanced features. Gemini asks for manual confirmation of write actions.
- Source: https://support.google.com/gemini/answer/17209137

## Gemini Enterprise (formerly Agentspace)

- Business edition (Pre-GA): the team admin opens **Manage team → Connected apps → Add MCP Server**; the feature is off by default.
- Standard and Plus editions: add a **Custom MCP server** data store from the Google Cloud console; creation is blocked by an organization policy by default.
- Streamable HTTP only. OAuth uses a client ID and secret registered by hand, with redirect URI `https://vertexaisearch.cloud.google.com/oauth-redirect`. Dynamic Client Registration is not mentioned (*not verified*). PKCE is optional on Google's side; LLM Mesh always requires it, so test the sign-in before a pilot.
- Sources: https://support.google.com/g/answer/17106276 and https://docs.cloud.google.com/gemini/enterprise/docs/connectors/custom-mcp-server/set-up-custom-mcp-server

## Gemini CLI

- `gemini mcp add --transport http llm-mesh https://your-domain.example/mcp`, or an `mcpServers` entry with `httpUrl` in `settings.json`. OAuth is discovered automatically and uses Dynamic Client Registration; manage it with `/mcp auth`.
- Administrators can enforce servers with `/etc/gemini-cli/settings.json` and `mcp.allowed`.
- Source: https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md

## Restricting an installation to one provider

Set `LLM_MESH_ALLOWED_REDIRECT_URIS` to the connector callback of the chosen provider so that other connectors cannot register or sign in, and `LLM_MESH_ALLOWED_PROVIDERS` to the matching provider name. Verified callbacks: Claude `https://claude.ai/api/mcp/auth_callback`; Gemini Enterprise `https://vertexaisearch.cloud.google.com/oauth-redirect`. For ChatGPT, read the redirect URI from your own registration first (*not verified* here). Claude Code uses a loopback redirect on a random port (Gemini CLI: *not verified*); allow it with prefixes such as `http://localhost:*` and `http://127.0.0.1:*` only if such tools are part of the rollout.

## Choosing a provider for a company pilot

- Claude Team/Enterprise and ChatGPT Business/Enterprise have the clearest company path: an admin adds the connector once for everybody.
- For Google, use Gemini Enterprise or Gemini CLI. The consumer Gemini app excludes work accounts.
- Mixing providers works at the protocol level, but every provider needs its own connector setup and its own OAuth client.

## Suggested prompts

First chat:

```text
Use LLM Mesh. Register this chat as gpt-planner, provider gpt, and wait for collaboration requests.
```

Second chat:

```text
Use LLM Mesh. Register this chat as claude-reviewer, provider claude. Find gpt-planner, create a session with the goal "review the launch plan", and collaborate for at most 8 turns.
```

For a different account, have the first agent create an invitation and the second redeem it before listing agents.
