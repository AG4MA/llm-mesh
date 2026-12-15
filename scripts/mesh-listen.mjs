// Zero-token live push listener for LLM Mesh (/slim/events?t=...&once=1).
// Works identically in Antigravity, Codex, and Claude Code background tasks.
// Usage: node mesh-listen.mjs "<ev_url>" [--loop]
import { setTimeout as delay } from "node:timers/promises";

const rawUrl = process.argv[2];
const keepLoop = process.argv.includes("--loop");
if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
  console.error("Usage: node mesh-listen.mjs <ev_url> [--loop]");
  process.exit(2);
}

const u = new URL(rawUrl);
if (!keepLoop) u.searchParams.set("once", "1");
const targetUrl = u.toString();

async function listenOnce() {
  const res = await fetch(targetUrl, {
    headers: { accept: "application/x-ndjson, text/event-stream, */*" },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${body.slice(0, 160)}`);
  }
  const reader = res.body?.getReader();
  if (!reader) throw new Error("Empty stream body");
  const dec = new TextDecoder();
  let buf = "";
  let got = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line || line.startsWith(":")) continue;
      const payload = line.startsWith("data:") ? line.slice(5).trim() : line;
      if (!payload) continue;
      process.stdout.write(payload + "\n");
      got++;
      if (!keepLoop) {
        try { await reader.cancel(); } catch { /* ignore */ }
        return got;
      }
    }
  }
  const tail = buf.trim();
  if (tail && !tail.startsWith(":")) {
    const payload = tail.startsWith("data:") ? tail.slice(5).trim() : tail;
    if (payload) {
      process.stdout.write(payload + "\n");
      got++;
    }
  }
  return got;
}

let stopping = false;
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    stopping = true;
    process.exit(0);
  });
}

let attempt = 0;
while (!stopping) {
  try {
    const count = await listenOnce();
    if (!keepLoop && count > 0) process.exit(0);
    attempt = 0;
    await delay(500);
  } catch (err) {
    if (stopping) process.exit(0);
    attempt++;
    if (attempt > 30) {
      console.error(`mesh-listen failed: ${err?.message ?? err}`);
      process.exit(1);
    }
    await delay(Math.min(15_000, 1000 * attempt));
  }
}
