// Shared helpers for the LLM Mesh plugin hooks (Claude + Codex). Zero dependencies.
// Hooks must never break a chat: every failure is swallowed and prints nothing.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const baseUrl = String(process.env.LLM_MESH_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");

export async function readStdinJson() {
  if (process.stdin.isTTY) return {};
  const chunks = [];
  const reading = (async () => {
    try {
      for await (const chunk of process.stdin) chunks.push(chunk);
    } catch {
      // stdin closed early
    }
  })();
  await Promise.race([reading, new Promise((resolve) => setTimeout(resolve, 800).unref())]);
  process.stdin.pause();
  process.stdin.unref?.();
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    return {};
  }
}

function shortId(value) {
  return String(value || "").replace(/[^0-9a-f]/gi, "").slice(0, 4).toLowerCase() || Math.random().toString(16).slice(2, 6);
}

function cleanName(value) {
  return String(value).replace(/[^\p{L}\p{N}_. -]/gu, "-").replace(/^[^\p{L}\p{N}]+/u, "").slice(0, 48);
}

export function claudeSessionName(sessionId, cwd) {
  const dir = path.join(os.homedir(), ".claude", "sessions");
  try {
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
        if (parsed && parsed.sessionId === sessionId && typeof parsed.name === "string" && parsed.name.trim()) {
          return cleanName(parsed.name.trim());
        }
      } catch {
        // skip unreadable session files
      }
    }
  } catch {
    // no sessions dir
  }
  const folder = path.basename(cwd || process.cwd()) || "chat";
  return cleanName(`claude-${folder}-${shortId(sessionId)}`);
}

export function resolveIdentity(provider, input) {
  const sessionId = String(input.session_id || input.sessionId || process.env.CODEX_THREAD_ID || "");
  const cwd = String(input.cwd || process.cwd());
  if (provider === "claude") {
    return { me: claudeSessionName(sessionId, cwd), p: "claude", sid: sessionId, desc: path.basename(cwd) };
  }
  const folder = path.basename(cwd) || "chat";
  const me = process.env.LLM_MESH_CHAT_NAME || cleanName(`codex-${folder}-${shortId(sessionId)}`);
  return { me: cleanName(me), p: "gpt", sid: sessionId, desc: folder };
}

export async function register(identity) {
  const res = await fetch(`${baseUrl}/slim/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(identity),
    signal: AbortSignal.timeout(1500),
  });
  return res.ok ? res.json() : null;
}

export async function inbox(me, timeoutMs = 1500) {
  const res = await fetch(`${baseUrl}/slim/inbox?me=${encodeURIComponent(me)}`, { signal: AbortSignal.timeout(timeoutMs) });
  return res.ok ? res.json() : null;
}
