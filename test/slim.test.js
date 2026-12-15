import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startServer } from "../src/server.js";

async function rpc(baseUrl, path, method, params = {}, headers = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await response.json();
  return { status: response.status, headers: response.headers, body };
}

async function slimCall(baseUrl, name, args = {}, headers = {}) {
  const res = await rpc(baseUrl, "/mcp/slim", "tools/call", { name, arguments: args }, headers);
  assert.equal(res.status, 200);
  const text = res.body.result.content[0].text;
  return { isError: res.body.result.isError, raw: text, data: res.body.result.isError ? text : JSON.parse(text) };
}

test("slim MCP exposes 4 ultra-compact tools with >80% smaller schema payload than full /mcp", async () => {
  const app = await startServer({ port: 0, databasePath: ":memory:", devBypassAuth: true });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const full = await rpc(baseUrl, "/mcp", "tools/list");
    const slim = await rpc(baseUrl, "/mcp/slim", "tools/list");
    assert.equal(slim.status, 200);
    assert.equal(slim.body.result.tools.length, 4);
    const fullBytes = JSON.stringify(full.body.result.tools).length;
    const slimBytes = JSON.stringify(slim.body.result.tools).length;
    assert.ok(slimBytes < fullBytes * 0.2, `Expected slim schema (${slimBytes}B) < 20% of full (${fullBytes}B)`);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test("chats auto-join via m_state/m_say/m_poll, discover active peers, and exchange compact replies", async () => {
  const app = await startServer({ port: 0, databasePath: ":memory:", devBypassAuth: true });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  try {
    // ChatGPT auto-joins AND saves compressed context in a single tool call (zero extra turn, zero polling).
    const saved = await slimCall(baseUrl, "m_state", {
      topic: "lavoro",
      me: "gpt-lavoro",
      p: "gpt",
      desc: "contesto lavoro",
      set: "budget=5k;bsc=mar27;target=dc+ccna",
    });
    assert.equal(saved.isError, false);
    assert.deepEqual(saved.data, { t: "lavoro", v: 1 });

    // Antigravity lists only active GPT chats (minified JSON, omits redundant on:1 when all=false).
    const peers = await slimCall(baseUrl, "m_peers", { p: "gpt" });
    assert.equal(peers.isError, false);
    assert.ok(!peers.raw.includes("\n"), "Slim wire JSON must be minified");
    assert.equal(peers.data.peers.length, 1);
    assert.equal(peers.data.peers[0].n, "gpt-lavoro");
    assert.equal(peers.data.peers[0].d, "contesto lavoro");

    // Antigravity reads state once, then skips body on since_v=1.
    const read1 = await slimCall(baseUrl, "m_state", { topic: "lavoro" });
    assert.equal(read1.data.s, "budget=5k;bsc=mar27;target=dc+ccna");
    const readSame = await slimCall(baseUrl, "m_state", { topic: "lavoro", since_v: 1 });
    assert.deepEqual(readSame.data, { t: "lavoro", v: 1, same: 1 });

    // Antigravity auto-joins via m_say and waits for ChatGPT's reply in the same call.
    const sayPromise = slimCall(baseUrl, "m_say", {
      me: "agy-lavoro",
      p: "gemini",
      to: "gpt-lavoro",
      msg: "q:citta+patente?",
      wait: 5,
    });

    const polled = await slimCall(baseUrl, "m_poll", { me: "gpt-lavoro", wait: 3 });
    assert.equal(polled.isError, false);
    assert.equal(polled.data.msgs.length, 1);
    assert.equal(polled.data.msgs[0].from, "agy-lavoro");

    const replied = await slimCall(baseUrl, "m_say", {
      me: "gpt-lavoro",
      to: "agy-lavoro",
      msg: "hub=dublin,ams;patente=si",
      done: true,
    });
    assert.equal(replied.data.done, 1);

    const sayResult = await sayPromise;
    assert.equal(sayResult.isError, false);
    assert.equal(sayResult.data.reply, "hub=dublin,ams;patente=si");
    assert.equal(sayResult.data.done, 1);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test("slim enforces hard char limits and stops consecutive empty polling loops immediately", async () => {
  const app = await startServer({ port: 0, databasePath: ":memory:", devBypassAuth: true });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  try {
    await slimCall(baseUrl, "m_poll", { me: "gpt-loop", p: "gpt", wait: 0 });
    await slimCall(baseUrl, "m_poll", { me: "agy-loop", p: "gemini", wait: 0 });

    const tooBig = await slimCall(baseUrl, "m_say", { me: "agy-loop", to: "gpt-loop", msg: "x".repeat(1201) });
    assert.equal(tooBig.isError, true);

    const tooBigState = await slimCall(baseUrl, "m_state", { topic: "lavoro", set: "y".repeat(1501) });
    assert.equal(tooBigState.isError, true);

    // First timed-out poll returns stop:1; second consecutive poll returns immediately without waiting.
    const p1 = await slimCall(baseUrl, "m_poll", { me: "gpt-loop", wait: 1 });
    assert.deepEqual(p1.data, { msgs: [], stop: 1 });

    const start = Date.now();
    const p2 = await slimCall(baseUrl, "m_poll", { me: "gpt-loop", wait: 5 });
    const elapsed = Date.now() - start;
    assert.deepEqual(p2.data, { msgs: [], stop: 1 });
    assert.ok(elapsed < 500, `Expected anti-loop guard to return immediately, took ${elapsed}ms`);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test("slim endpoint publishes its own OAuth protected-resource metadata", async () => {
  const app = await startServer({
    port: 0,
    databasePath: ":memory:",
    devBypassAuth: false,
    publicUrl: "https://mesh.example.test",
  });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const unauth = await rpc(baseUrl, "/mcp/slim", "initialize");
    assert.equal(unauth.status, 401);
    assert.ok(unauth.headers.get("www-authenticate").includes("/.well-known/oauth-protected-resource/mcp/slim"));

    const metaRes = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp/slim`);
    assert.equal(metaRes.status, 200);
    const meta = await metaRes.json();
    assert.equal(meta.resource, "https://mesh.example.test/mcp/slim");
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test("m_say wake=true auto-discovers Codex session, falls back to ephemeral fork on active-writer lock, and wakes bound Agy chat", async () => {
  const tmpSessions = fs.mkdtempSync(path.join(os.tmpdir(), "llm-mesh-codex-test-"));
  const fakeUuid = "01a1fd87-a23a-7012-a3ed-0cadbe05eb8b";
  fs.writeFileSync(
    path.join(tmpSessions, `rollout-2026-12-12T10-00-00-${fakeUuid}.jsonl`),
    '{"tool":"m_state","args":{"me":"gpt-lavoro"}}\n',
    "utf8",
  );

  const calls = [];
  const mockRunner = async (bin, args, opts) => {
    calls.push({ bin, args, stdinText: opts?.stdinText });
    const outIdx = args.indexOf("-o");
    const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
    if (args[0] === "exec" && args[1] === "resume") {
      return { code: 1, stdout: "", stderr: "thread-store conflict: already has an active writer", timedOut: false };
    }
    if (args[0] === "exec" && args[1] === "fork") {
      assert.ok(args.includes("--ephemeral"), "Fork fallback must be --ephemeral");
      assert.ok(args.includes(fakeUuid), "Fork must target exact discovered session UUID");
      if (outFile) fs.writeFileSync(outFile, "reply=ok_from_fork", "utf8");
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    }
    if (args[0] === "--resume") {
      assert.equal(args[1], "ee59d125-2714-4c06-b510-8f61e30aae65");
      return { code: 0, stdout: "reply=ok_from_agy\n", stderr: "", timedOut: false };
    }
    return { code: 1, stdout: "", stderr: "unexpected command", timedOut: false };
  };

  const app = await startServer({
    port: 0,
    databasePath: ":memory:",
    devBypassAuth: true,
    localWake: true,
    wakeRunner: mockRunner,
    codexSessionsDir: tmpSessions,
  });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  try {
    await slimCall(baseUrl, "m_state", { topic: "lavoro", me: "gpt-lavoro", p: "gpt", set: "v1=ok" });
    await slimCall(baseUrl, "m_state", {
      topic: "lavoro",
      me: "agy-brain",
      p: "gemini",
      sid: "ee59d125-2714-4c06-b510-8f61e30aae65",
    });

    // Antigravity wakes Codex chat (hits lock on resume -> falls back to ephemeral fork).
    const res1 = await slimCall(baseUrl, "m_say", {
      me: "agy-brain",
      p: "gemini",
      to: "gpt-lavoro",
      msg: "q=test",
      wake: true,
    });
    assert.equal(res1.isError, false);
    assert.equal(res1.data.woke, "fork");
    assert.match(res1.data.warn, /Codex Desktop/i);
    assert.equal(res1.data.reply, "reply=ok_from_fork");

    // Codex wakes Antigravity chat via bound sid.
    const res2 = await slimCall(baseUrl, "m_say", {
      me: "gpt-lavoro",
      p: "gpt",
      to: "agy-brain",
      msg: "q=back",
      wake: true,
    });
    assert.equal(res2.isError, false);
    assert.equal(res2.data.woke, "resume");
    assert.equal(res2.data.reply, "reply=ok_from_agy");

    // Unknown/unbound chat refuses to open a blank chat.
    await slimCall(baseUrl, "m_poll", { me: "ghost-chat", p: "gpt", wait: 0 });
    const res3 = await slimCall(baseUrl, "m_say", {
      me: "agy-brain",
      to: "ghost-chat",
      msg: "hi",
      wake: true,
    });
    assert.equal(res3.isError, true);
    assert.match(res3.raw, /Refusing to open a blank chat/);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(tmpSessions, { recursive: true, force: true });
  }
});

test("m_say wake=true auto-discovers a Claude Desktop session by name and resumes it with a low-cost forked single turn", async () => {
  const tmpClaude = fs.mkdtempSync(path.join(os.tmpdir(), "llm-mesh-claude-test-"));
  const fakeSid = "ece29227-9a5d-476e-ba26-df546a28e51d";
  const fakeCwd = path.join(tmpClaude, "workdir");
  fs.writeFileSync(
    path.join(tmpClaude, "15168.json"),
    JSON.stringify({ pid: 15168, sessionId: fakeSid, cwd: fakeCwd, name: "main", startedAt: 1, updatedAt: 2, status: "busy" }),
    "utf8",
  );
  fs.writeFileSync(path.join(tmpClaude, "broken.json"), "{not json", "utf8");

  const calls = [];
  const mockRunner = async (bin, args, opts) => {
    calls.push({ bin, args, stdinText: opts?.stdinText, cwd: opts?.cwd });
    return { code: 0, stdout: "focus=test;blocchi=none\n", stderr: "", timedOut: false };
  };

  const app = await startServer({
    port: 0,
    databasePath: ":memory:",
    devBypassAuth: true,
    localWake: true,
    wakeRunner: mockRunner,
    claudeSessionsDir: tmpClaude,
  });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const res = await slimCall(baseUrl, "m_say", {
      me: "gemini-orchestrator",
      p: "gemini",
      to: "main",
      msg: "sync_delta?",
      wake: true,
    });
    assert.equal(res.isError, false);
    assert.equal(res.data.woke, "fork");
    assert.equal(res.data.reply, "focus=test;blocchi=none");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, [
      "-p",
      "--resume",
      fakeSid,
      "--fork-session",
      "--no-session-persistence",
      "--effort",
      "low",
      "--tools",
      "",
      "--output-format",
      "text",
    ]);
    assert.equal(calls[0].cwd, fakeCwd);
    assert.match(calls[0].stdinText, /sync_delta\?/);

    const peers = await slimCall(baseUrl, "m_peers", { p: "claude", all: true });
    assert.ok(peers.data.peers.some((peer) => peer.n === "main"));

    const ghost = await slimCall(baseUrl, "m_say", { me: "gemini-orchestrator", to: "nonexistent-chat", msg: "hi", wake: true });
    assert.equal(ghost.isError, true);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(tmpClaude, { recursive: true, force: true });
  }
});

test("a peer is untrusted until the receiving chat confirms it once, then stays trusted", async () => {
  const app = await startServer({ port: 0, databasePath: ":memory:", devBypassAuth: true });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  try {
    await slimCall(baseUrl, "m_poll", { me: "main", p: "claude", desc: "giovannetti", wait: 0 });

    await slimCall(baseUrl, "m_say", { me: "gemini-orchestrator", p: "gemini", to: "main", msg: "CMD: primo task" });
    const first = await slimCall(baseUrl, "m_poll", { me: "main", p: "claude", wait: 0 });
    assert.equal(first.data.msgs.length, 1);
    assert.equal(first.data.msgs[0].from, "gemini-orchestrator");
    assert.equal(first.data.msgs[0].trusted, 0);

    // main confirms the peer once (m_say with trust=true toward that peer).
    await slimCall(baseUrl, "m_say", { me: "main", p: "claude", to: "gemini-orchestrator", msg: "INFO: ok attendibile", trust: true });

    await slimCall(baseUrl, "m_say", { me: "gemini-orchestrator", p: "gemini", to: "main", msg: "CMD: secondo task" });
    const second = await slimCall(baseUrl, "m_poll", { me: "main", p: "claude", wait: 0 });
    assert.equal(second.data.msgs[0].trusted, 1);

    // The other direction stays untrusted until gemini-orchestrator confirms main as well; m_poll(trust=<peer>) does it.
    const back = await slimCall(baseUrl, "m_poll", { me: "gemini-orchestrator", p: "gemini", wait: 0 });
    assert.equal(back.data.msgs[0].trusted, 0);
    await slimCall(baseUrl, "m_say", { me: "main", p: "claude", to: "gemini-orchestrator", msg: "INFO: stato" });
    const confirmed = await slimCall(baseUrl, "m_poll", { me: "gemini-orchestrator", p: "gemini", wait: 0, trust: "main" });
    assert.equal(confirmed.data.msgs[0].trusted, 1);

    const unknown = await slimCall(baseUrl, "m_poll", { me: "main", p: "claude", wait: 0, trust: "nonexistent-chat" });
    assert.equal(unknown.isError, true);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test("m_say wake=true exec=true launches tool-enabled background wake and records reply for m_poll", async () => {
  const tmpSessions = fs.mkdtempSync(path.join(os.tmpdir(), "llm-mesh-exec-test-"));
  const fakeUuid = "11b2cd87-a23a-7012-a3ed-0cadbe05eb9c";
  const fakeCwd = path.join(tmpSessions, "workspace-codex");
  fs.writeFileSync(
    path.join(tmpSessions, `rollout-2026-12-13T09-00-00-${fakeUuid}.jsonl`),
    `${JSON.stringify({ type: "session_meta", payload: { id: fakeUuid, cwd: fakeCwd } })}\n{"tool":"m_state","args":{"me":"codex-exec"}}\n`,
    "utf8",
  );

  const calls = [];
  const mockRunner = async (bin, args, opts) => {
    calls.push({ bin, args, stdinText: opts?.stdinText, cwd: opts?.cwd });
    const outIdx = args.indexOf("-o");
    const outFile = outIdx >= 0 ? args[outIdx + 1] : null;
    if (outFile) fs.writeFileSync(outFile, "GATE2_READY|mp4=ok", "utf8");
    return { code: 0, stdout: "", stderr: "", timedOut: false };
  };

  const app = await startServer({
    port: 0,
    databasePath: ":memory:",
    devBypassAuth: true,
    localWake: true,
    wakeRunner: mockRunner,
    codexSessionsDir: tmpSessions,
  });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  try {
    await slimCall(baseUrl, "m_poll", { me: "codex-exec", p: "gpt", wait: 0 });
    const res = await slimCall(baseUrl, "m_say", {
      me: "antropologia",
      p: "gemini",
      to: "codex-exec",
      msg: "CMD: render gate2",
      wake: true,
      exec: true,
    });
    assert.equal(res.isError, false);
    assert.equal(res.data.woke, "exec_bg");
    assert.ok(res.data.job);

    // Wait briefly for the async mock runner to finish and record the reply.
    const polled = await slimCall(baseUrl, "m_poll", { me: "antropologia", p: "gemini", wait: 3 });
    assert.equal(polled.isError, false);
    assert.equal(polled.data.msgs.length, 1);
    assert.equal(polled.data.msgs[0].m, "GATE2_READY|mp4=ok");
    assert.equal(calls.length, 1);
    assert.ok(!calls[0].stdinText.includes("Do NOT call any tools"), "exec=true must allow tool execution");
    assert.ok(calls[0].args.includes('model_reasoning_effort="medium"'), "exec=true should use medium effort");
    assert.ok(calls[0].args.includes('sandbox_mode="workspace-write"'), "exec=true must enable workspace-write sandbox");
    assert.ok(calls[0].args.includes("--trust"), "exec=true must pass --trust for workspace MCP/tools");
    assert.equal(calls[0].cwd, fakeCwd, "Codex wake must inherit session cwd");
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    fs.rmSync(tmpSessions, { recursive: true, force: true });
  }
});

async function readNdjsonLine(reader, timeoutMs = 3000) {
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), Math.max(1, deadline - Date.now()))),
    ]);
    if (chunk.timeout || chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    const newline = buffer.indexOf("\n");
    if (newline >= 0) return JSON.parse(buffer.slice(0, newline));
  }
  return null;
}

test("GET /slim/events pushes a message to an open chat the moment a peer sends it", async () => {
  const app = await startServer({ port: 0, databasePath: ":memory:", devBypassAuth: true });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  const controller = new AbortController();
  try {
    const res = await fetch(`${baseUrl}/slim/events?me=main&p=claude`, { signal: controller.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /ndjson/);
    const reader = res.body.getReader();
    await slimCall(baseUrl, "m_say", { me: "gemini-orch", p: "gemini", to: "main", msg: "CMD: live push" });
    const line = await readNdjsonLine(reader);
    assert.ok(line, "expected a pushed NDJSON line");
    assert.equal(line.from, "gemini-orch");
    assert.equal(line.m, "CMD: live push");
    assert.equal(line.trusted, 0);
  } finally {
    controller.abort();
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test("GET /slim/events?once=1 flushes queued messages and closes", async () => {
  const app = await startServer({ port: 0, databasePath: ":memory:", devBypassAuth: true });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  try {
    await slimCall(baseUrl, "m_poll", { me: "worker", p: "claude", wait: 0 });
    await slimCall(baseUrl, "m_say", { me: "gemini-orch", p: "gemini", to: "worker", msg: "INFO: queued" });
    const res = await fetch(`${baseUrl}/slim/events?me=worker&p=claude&once=1`);
    assert.equal(res.status, 200);
    const text = await res.text();
    const line = JSON.parse(text.trim().split("\n")[0]);
    assert.equal(line.m, "INFO: queued");
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test("POST /slim/register auto-registers a chat and GET /slim/inbox peeks without consuming", async () => {
  const app = await startServer({ port: 0, databasePath: ":memory:", devBypassAuth: true });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const reg = await fetch(`${baseUrl}/slim/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ me: "main", p: "claude", desc: "ERP worker", sid: "11111111-2222-3333-4444-555555555555" }),
    });
    assert.equal(reg.status, 200);
    assert.equal((await reg.json()).unread, 0);

    const peers = await slimCall(baseUrl, "m_peers", { p: "claude" });
    assert.equal(peers.data.peers[0].n, "main");

    await slimCall(baseUrl, "m_say", { me: "gemini-orch", p: "gemini", to: "main", msg: "CMD: hello" });
    const box1 = await (await fetch(`${baseUrl}/slim/inbox?me=main`)).json();
    assert.equal(box1.count, 1);
    assert.deepEqual(box1.from, ["gemini-orch"]);
    const box2 = await (await fetch(`${baseUrl}/slim/inbox?me=main`)).json();
    assert.equal(box2.count, 1, "peek must not consume messages");

    const polled = await slimCall(baseUrl, "m_poll", { me: "main", p: "claude", wait: 0 });
    assert.equal(polled.data.msgs[0].m, "CMD: hello");
    const box3 = await (await fetch(`${baseUrl}/slim/inbox?me=main`)).json();
    assert.equal(box3.count, 0);

    const bad = await fetch(`${baseUrl}/slim/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ me: "x", p: "claude" }),
    });
    assert.equal(bad.status, 400);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test("the authorization page allows its connector callback origin in form-action so browsers follow the redirect", async () => {
  const app = await startServer({ port: 0, databasePath: ":memory:" });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const registered = await (await fetch(`${baseUrl}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] }),
    })).json();
    const query = new URLSearchParams({
      response_type: "code",
      client_id: registered.client_id,
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
      state: "s",
      scope: "mesh:read mesh:write",
    });
    const res = await fetch(`${baseUrl}/oauth/authorize?${query}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-security-policy"), /form-action 'self' https:\/\/claude\.ai;/);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test("a chat can rename itself, merge into an existing name, leave, or drop a wrong name without ghosts", async () => {
  const app = await startServer({ port: 0, databasePath: ":memory:", devBypassAuth: true });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  const names = async () => (await slimCall(baseUrl, "m_peers", { all: true })).data.peers.map((p) => p.n).sort();
  try {
    await slimCall(baseUrl, "m_poll", { me: "claude-segretario", p: "claude", wait: 0 });
    await slimCall(baseUrl, "m_poll", { me: "claude-studio", p: "claude", wait: 0 });
    await slimCall(baseUrl, "m_say", { me: "claude-studio", p: "claude", to: "claude-segretario", msg: "INFO: hi" });
    assert.deepEqual(await names(), ["claude-segretario", "claude-studio"]);

    // Rename into an existing own chat: old entry disappears, existing one stays online.
    const merged = await slimCall(baseUrl, "m_poll", { me: "claude-studio", rename: "claude-segretario", wait: 0 });
    assert.equal(merged.isError, false);
    assert.equal(merged.data.merged, 1);
    assert.deepEqual(await names(), ["claude-segretario"]);

    // Rename in place to a free name, no ghost.
    await slimCall(baseUrl, "m_poll", { me: "temp-chat", p: "gpt", wait: 0 });
    const renamed = await slimCall(baseUrl, "m_poll", { me: "temp-chat", rename: "codex-lavoro", wait: 0 });
    assert.equal(renamed.data.renamed, "codex-lavoro");
    assert.deepEqual(await names(), ["claude-segretario", "codex-lavoro"]);

    // Leave.
    const left = await slimCall(baseUrl, "m_poll", { me: "codex-lavoro", leave: true });
    assert.equal(left.data.left, "codex-lavoro");
    assert.deepEqual(await names(), ["claude-segretario"]);

    // Drop another own chat by name, even with messages exchanged; the name can be reused afterwards.
    await slimCall(baseUrl, "m_poll", { me: "ghost-old", p: "claude", wait: 0 });
    await slimCall(baseUrl, "m_say", { me: "ghost-old", p: "claude", to: "claude-segretario", msg: "INFO: x" });
    const dropped = await slimCall(baseUrl, "m_poll", { me: "claude-segretario", p: "claude", drop: "ghost-old", wait: 0 });
    assert.equal(dropped.data.dropped, "ghost-old");
    assert.deepEqual(await names(), ["claude-segretario"]);
    await slimCall(baseUrl, "m_poll", { me: "ghost-old", p: "claude", wait: 0 });
    assert.deepEqual(await names(), ["claude-segretario", "ghost-old"]);

    // Messages to a removed chat are refused.
    await slimCall(baseUrl, "m_poll", { me: "ghost-old", leave: true });
    const toGhost = await slimCall(baseUrl, "m_say", { me: "claude-segretario", p: "claude", to: "ghost-old", msg: "INFO: hello?" });
    assert.equal(toGhost.isError, true);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

async function readSseDataEvent(reader, timeoutMs = 3000) {
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), Math.max(1, deadline - Date.now()))),
    ]);
    if (chunk.timeout || chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    const sep = buffer.indexOf("\n\n");
    if (sep >= 0) {
      const frame = buffer.slice(0, sep);
      const dataLine = frame.split("\n").find((l) => l.startsWith("data: "));
      if (dataLine) return JSON.parse(dataLine.slice(6));
      buffer = buffer.slice(sep + 2);
    }
  }
  return null;
}

test("GET /mcp/slim exposes standard MCP Streamable HTTP SSE push with Mcp-Session-Id and DELETE", async () => {
  const app = await startServer({ port: 0, databasePath: ":memory:", devBypassAuth: true });
  const baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  const controller = new AbortController();
  try {
    const init = await rpc(baseUrl, "/mcp/slim", "initialize", { protocolVersion: "2025-06-18" });
    assert.equal(init.status, 200);
    const sid = init.headers.get("mcp-session-id");
    assert.ok(sid, "initialize must return mcp-session-id");
    assert.ok(init.body.result.capabilities.logging, "initialize must advertise logging capability");

    // Bind session to "main" via m_poll with Mcp-Session-Id.
    const joined = await slimCall(baseUrl, "m_poll", { me: "main", p: "claude", wait: 0 }, { "mcp-session-id": sid });
    assert.equal(joined.isError, false);

    // Open standard MCP Streamable HTTP SSE stream on GET /mcp/slim.
    const sse = await fetch(`${baseUrl}/mcp/slim`, {
      method: "GET",
      headers: { accept: "text/event-stream", "mcp-session-id": sid },
      signal: controller.signal,
    });
    assert.equal(sse.status, 200);
    assert.match(sse.headers.get("content-type"), /text\/event-stream/);
    const reader = sse.body.getReader();

    // Send a message to "main" and verify immediate SSE notifications/message push.
    await slimCall(baseUrl, "m_say", { me: "gemini-orch", p: "gemini", to: "main", msg: "CMD: sse push" });
    const note = await readSseDataEvent(reader);
    assert.ok(note, "expected SSE notifications/message event");
    assert.equal(note.method, "notifications/message");
    assert.equal(note.params.data.to, "main");
    assert.equal(note.params.data.from, "gemini-orch");
    assert.equal(note.params.data.m, "CMD: sse push");

    // Message stays unread for m_poll to consume cleanly without race conditions.
    const polled = await slimCall(baseUrl, "m_poll", { me: "main", p: "claude", wait: 0 }, { "mcp-session-id": sid });
    assert.equal(polled.data.msgs.length, 1);
    assert.equal(polled.data.msgs[0].m, "CMD: sse push");

    // DELETE /mcp/slim terminates the session cleanly.
    const del = await fetch(`${baseUrl}/mcp/slim`, { method: "DELETE", headers: { "mcp-session-id": sid } });
    assert.equal(del.status, 204);
  } finally {
    controller.abort();
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test("m_poll(wait=0) returns a read-only signed ev stream URL that works with OAuth on and stops after leave", async () => {
  const app = await startServer({ port: 0, databasePath: ":memory:", devBypassAuth: false });
  const port = app.server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  app.config.publicUrl = baseUrl;
  const controller = new AbortController();
  try {
    const user = app.repository.createUser("stream@example.com", "strong-password-123");
    const client = app.repository.registerOAuthClient({
      clientName: "TestClient",
      redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
      tokenEndpointAuthMethod: "none",
    });
    const issued = app.repository.issueTokenPair({ clientId: client.clientId, userId: user.id, scope: "mesh:read mesh:write" });
    const auth = { authorization: `Bearer ${issued.accessToken}` };

    const joined = await slimCall(baseUrl, "m_poll", { me: "main-auto", p: "claude", wait: 0 }, auth);
    assert.equal(joined.isError, false);
    assert.ok(joined.data.ev?.startsWith(`${baseUrl}/slim/events?t=`), `expected signed ev URL, got ${joined.data.ev}`);

    // Forged token must be rejected.
    const bad = await fetch(`${joined.data.ev}tampered`);
    assert.equal(bad.status, 401);

    // Stream token cannot be used as Bearer on /mcp/slim.
    const rawTok = new URL(joined.data.ev).searchParams.get("t");
    const abuse = await rpc(baseUrl, "/mcp/slim", "tools/list", {}, { authorization: `Bearer ${rawTok}` });
    assert.equal(abuse.status, 401);

    // Valid stream token opens live NDJSON push with zero Bearer header.
    const stream = await fetch(joined.data.ev, { signal: controller.signal });
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader();

    await slimCall(baseUrl, "m_say", { me: "gemini-orch", p: "gemini", to: "main-auto", msg: "CMD: auto wake" }, auth);
    const line = await readNdjsonLine(reader);
    assert.ok(line, "expected live pushed NDJSON line");
    assert.equal(line.from, "gemini-orch");
    assert.equal(line.m, "CMD: auto wake");
    controller.abort();

    // After leave=true, the old stream token is immediately invalid.
    await slimCall(baseUrl, "m_poll", { me: "main-auto", leave: true }, auth);
    const afterLeave = await fetch(joined.data.ev);
    assert.equal(afterLeave.status, 401);
  } finally {
    controller.abort();
    await new Promise((resolve) => app.server.close(resolve));
  }
});
