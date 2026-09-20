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

## ChatGPT

Enable developer mode where available, create a plugin/custom connector, and add the `/mcp` URL. Review the discovered tools, connect, and enable LLM Mesh in the chat from the plugin/tool picker.

## Claude

Open Settings → Connectors → Add custom connector, enter the `/mcp` URL, and complete OAuth. Enable LLM Mesh for a conversation through Search and tools.

## Gemini

Open Settings → Connected Apps → Custom apps, add the `/mcp` URL, and complete OAuth. Invoke it in a prompt by typing `@` and selecting LLM Mesh. Availability can depend on account type, region, and language.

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
