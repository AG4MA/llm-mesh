import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createApplication } from "../src/server.js";

async function listen(application) {
  await new Promise((resolve) => application.server.listen(0, "127.0.0.1", resolve));
  const { port } = application.server.address();
  return `http://127.0.0.1:${port}`;
}

async function close(application) {
  await new Promise((resolve) => application.server.close(resolve));
}

test("MCP initialization and tool discovery work in local development mode", async () => {
  const application = createApplication({ databasePath: ":memory:", devBypassAuth: true, publicUrl: "http://127.0.0.1:8787" });
  const baseUrl = await listen(application);
  try {
    const health = await fetch(`${baseUrl}/health`).then((response) => response.json());
    assert.equal(health.status, "ok");

    const initialization = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }),
    }).then((response) => response.json());
    assert.equal(initialization.result.serverInfo.name, "llm-mesh");

    const tools = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    }).then((response) => response.json());
    assert.ok(tools.result.tools.some((tool) => tool.name === "mesh_send"));
    assert.ok(tools.result.tools.some((tool) => tool.name === "mesh_wait"));

    const prompts = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "prompts/list" }),
    }).then((response) => response.json());
    assert.ok(prompts.result.prompts.some((prompt) => prompt.name === "collaborate"));
  } finally {
    await close(application);
  }
});

test("local demo is isolated to development mode and exercises the real MCP endpoint", async () => {
  const application = createApplication({ databasePath: ":memory:", devBypassAuth: true, publicUrl: "http://127.0.0.1:8787" });
  const baseUrl = await listen(application);
  try {
    const page = await fetch(`${baseUrl}/demo`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Run live collaboration/);

    const script = await fetch(`${baseUrl}/demo.js`);
    assert.equal(script.status, 200);
    assert.match(await script.text(), /mesh_create_session/);
    assert.equal((await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`)).status, 404);
  } finally {
    await close(application);
  }

  const production = createApplication({ databasePath: ":memory:", devBypassAuth: false, publicUrl: "http://127.0.0.1:8787" });
  const productionUrl = await listen(production);
  try {
    assert.equal((await fetch(`${productionUrl}/demo`)).status, 404);
    assert.equal((await fetch(`${productionUrl}/demo.js`)).status, 404);
  } finally {
    await close(production);
  }
});

test("OAuth dynamic registration, PKCE, signup, and authenticated MCP work end to end", async () => {
  const application = createApplication({ databasePath: ":memory:", allowSignup: true, publicUrl: "http://127.0.0.1:8787" });
  const baseUrl = await listen(application);
  try {
    const redirectUri = "http://127.0.0.1/callback";
    const registration = await fetch(`${baseUrl}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Test MCP Client", redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
    }).then((response) => response.json());
    assert.ok(registration.client_id);

    const verifier = "a".repeat(64);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const form = new URLSearchParams({
      client_id: registration.client_id,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "mesh:read mesh:write",
      state: "state-123",
      code_challenge: challenge,
      code_challenge_method: "S256",
      email: "oauth@example.com",
      password: "correct horse battery staple",
    });
    const authorization = await fetch(`${baseUrl}/oauth/signup`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form,
      redirect: "manual",
    });
    assert.equal(authorization.status, 302);
    const callback = new URL(authorization.headers.get("location"));
    assert.equal(callback.searchParams.get("state"), "state-123");

    const token = await fetch(`${baseUrl}/oauth/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: registration.client_id,
        code: callback.searchParams.get("code"),
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
    }).then((response) => response.json());
    assert.ok(token.access_token);
    assert.ok(token.refresh_token);

    const toolCall = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token.access_token}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "mesh_register_agent", arguments: { display_name: "test-gpt", provider: "gpt" } },
      }),
    }).then((response) => response.json());
    assert.equal(toolCall.result.isError, false);
    const toolPayload = JSON.parse(toolCall.result.content[0].text);
    assert.equal(toolPayload.agent.display_name, "test-gpt");
  } finally {
    await close(application);
  }
});
