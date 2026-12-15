import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const activeWakes = new Set();

function findCodexBin(config) {
  if (config.codexBin && fs.existsSync(config.codexBin)) return config.codexBin;
  try {
    const cfgPath = path.join(os.homedir(), ".codex", "config.toml");
    if (fs.existsSync(cfgPath)) {
      const cfg = fs.readFileSync(cfgPath, "utf8");
      const m = /CODEX_CLI_PATH\s*=\s*['"]([^'"]+)['"]/.exec(cfg);
      if (m && fs.existsSync(m[1])) return m[1];
    }
  } catch {
    // Ignore unreadable config.toml; fall through.
  }
  const winApps = "C:\\Program Files\\WindowsApps";
  try {
    if (fs.existsSync(winApps)) {
      const dirs = fs.readdirSync(winApps)
        .filter((name) => name.startsWith("OpenAI.Codex_"))
        .sort()
        .reverse();
      for (const dir of dirs) {
        const candidate = path.join(winApps, dir, "app", "resources", "codex.exe");
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  } catch {
    // Ignore permission errors on WindowsApps listing; fall back to PATH.
  }
  return "codex";
}

function findAgyBin(config) {
  if (config.agyBin && fs.existsSync(config.agyBin)) return config.agyBin;
  const localApp = path.join(os.homedir(), "AppData", "Local", "agy", "bin", "agy.exe");
  if (fs.existsSync(localApp)) return localApp;
  return "agy";
}

function findClaudeBin(config) {
  if (config.claudeBin && fs.existsSync(config.claudeBin)) return config.claudeBin;
  const nativeExe = path.join(
    os.homedir(),
    "AppData",
    "Roaming",
    "npm",
    "node_modules",
    "@anthropic-ai",
    "claude-code",
    "bin",
    "claude.exe",
  );
  if (fs.existsSync(nativeExe)) return nativeExe;
  const npmCmd = path.join(os.homedir(), "AppData", "Roaming", "npm", "claude.cmd");
  if (fs.existsSync(npmCmd)) return npmCmd;
  return "claude";
}

export function discoverClaudeSession(chatName, sessionsDir = path.join(os.homedir(), ".claude", "sessions")) {
  const target = String(chatName ?? "").trim().toLowerCase();
  if (!target || !fs.existsSync(sessionsDir)) return null;
  let entries;
  try {
    entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  const sessions = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(sessionsDir, entry.name), "utf8"));
      if (parsed && typeof parsed.sessionId === "string" && parsed.sessionId) sessions.push(parsed);
    } catch {
      // Ignore malformed or locked session metadata files.
    }
  }
  sessions.sort((a, b) => Number(b.updatedAt ?? b.startedAt ?? 0) - Number(a.updatedAt ?? a.startedAt ?? 0));
  for (const s of sessions) {
    const sName = String(s.name ?? "").trim().toLowerCase();
    const sId = String(s.sessionId).toLowerCase();
    if (sName === target || sId === target || (target.length >= 8 && sId.startsWith(target))) {
      return {
        sessionId: s.sessionId,
        cwd: typeof s.cwd === "string" && s.cwd ? s.cwd : undefined,
        name: typeof s.name === "string" && s.name.trim() ? s.name.trim() : s.sessionId.slice(0, 8),
        status: s.status ?? "",
      };
    }
  }
  return null;
}

function collectJsonlFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectJsonlFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      try {
        out.push({ path: full, mtimeMs: fs.statSync(full).mtimeMs });
      } catch {
        // Skip disappearing temp files.
      }
    }
  }
  return out;
}

function readTailUtf8(filePath, maxBytes = 1_048_576) {
  const fd = fs.openSync(filePath, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function readHeadUtf8(filePath, maxBytes = 8_192) {
  const fd = fs.openSync(filePath, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    return buf.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function extractCodexCwd(filePath) {
  try {
    const head = readHeadUtf8(filePath);
    const firstLine = head.split(/\r?\n/, 1)[0];
    if (!firstLine) return undefined;
    const parsed = JSON.parse(firstLine);
    const cwd = parsed?.payload?.cwd;
    return typeof cwd === "string" && cwd.trim() ? cwd.trim() : undefined;
  } catch {
    return undefined;
  }
}

export function discoverCodexSession(chatName, sessionsDir = path.join(os.homedir(), ".codex", "sessions")) {
  if (!chatName || !fs.existsSync(sessionsDir)) return null;
  const files = collectJsonlFiles(sessionsDir)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 15);
  for (const file of files) {
    const match = UUID_RE.exec(path.basename(file.path));
    if (!match) continue;
    try {
      const tail = readTailUtf8(file.path);
      if (tail.includes(chatName)) {
        return { sessionId: match[1], cwd: extractCodexCwd(file.path) };
      }
    } catch {
      // Ignore unreadable files.
    }
  }
  return null;
}

function findCodexSessionCwd(sessionId, sessionsDir = path.join(os.homedir(), ".codex", "sessions")) {
  if (!sessionId || !fs.existsSync(sessionsDir)) return undefined;
  const needle = `${String(sessionId).toLowerCase()}.jsonl`;
  const files = collectJsonlFiles(sessionsDir);
  for (const file of files) {
    if (path.basename(file.path).toLowerCase().endsWith(needle)) {
      return extractCodexCwd(file.path);
    }
  }
  return undefined;
}

export function discoverCodexSessionId(chatName, sessionsDir = path.join(os.homedir(), ".codex", "sessions")) {
  return discoverCodexSession(chatName, sessionsDir)?.sessionId ?? null;
}

function defaultSpawnRunner(bin, args, { stdinText = null, timeoutMs = 60_000, cwd = undefined } = {}) {
  return new Promise((resolve) => {
    const isCmd = /\.(cmd|bat)$/i.test(bin);
    const child = spawn(isCmd ? "cmd.exe" : bin, isCmd ? ["/c", bin, ...args] : args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: false,
      ...(cwd ? { cwd } : {}),
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
    }, timeoutMs);

    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}\n${err.message}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr, timedOut });
    });

    if (stdinText !== null) {
      child.stdin.write(stdinText, "utf8");
    }
    child.stdin.end();
  });
}

function buildWakePrompt({ fromName, toName, msg, maxChars, exec = false }) {
  if (exec) {
    return [
      `[LLM Mesh delegated CMD from ${fromName}]`,
      msg,
      "---",
      `You may use your tools (files, shell, MCP plugins) to execute this delegated task autonomously within workspace rules.`,
      `When done (or if blocked by auth/error), send a concise telegraph summary (<=${maxChars} chars, k=v or tight bullets, zero prose) back via m_say(me="${toName}", to="${fromName}", msg="...", wake=false) and output that same short telegraph summary as your final message.`,
    ].join("\n");
  }
  return [
    `[LLM Mesh telegraph from ${fromName}]`,
    msg,
    "---",
    `Reply in <=${maxChars} chars using strict telegraph format (k=v or tight bullets, zero greetings/prose). Do NOT call any tools; output ONLY the final telegraph reply text.`,
  ].join("\n");
}

async function runWakeTarget({ config, wakeKind, sessionId, targetCwd, prompt, timeoutMs, maxChars, exec, runner }) {
  if (wakeKind === "codex") {
    const bin = findCodexBin(config);
    const outFile = path.join(os.tmpdir(), `llm-mesh-wake-${randomUUID()}.txt`);
    const effort = exec ? "medium" : "low";
    const execFlags = exec ? ["-c", 'sandbox_mode="workspace-write"', "--trust"] : [];
    const common = ["--skip-git-repo-check", "-c", `model_reasoning_effort="${effort}"`, ...execFlags, "-o", outFile];
    const runOpts = { stdinText: prompt, timeoutMs, ...(targetCwd ? { cwd: targetCwd } : {}) };
    try {
      let res = await runner(bin, ["exec", "resume", ...common, sessionId, "-"], runOpts);
      let mode = "resume";
      let warn = null;
      const combinedErr = `${res.stderr}\n${res.stdout}`;
      if (res.code !== 0 && /already has an active writer|thread-store conflict/i.test(combinedErr)) {
        res = await runner(bin, ["exec", "fork", "--ephemeral", ...common, sessionId, "-"], runOpts);
        mode = "fork";
        warn = "Chat bloccata da Codex Desktop (eseguito in fork): chiudi Codex Desktop per scrivere nella cronologia reale.";
      }
      if (res.timedOut) throw new Error(`Wake timed out after ${Math.round(timeoutMs / 1000)}s`);
      if (res.code !== 0) {
        throw new Error(`Codex wake failed (exit ${res.code}): ${res.stderr.trim().slice(0, 240)}`);
      }
      let reply = "";
      if (fs.existsSync(outFile)) {
        reply = fs.readFileSync(outFile, "utf8").trim();
      } else {
        reply = res.stdout.trim();
      }
      if (!reply) throw new Error("Woken Codex chat returned empty reply");
      return { mode, reply: reply.slice(0, maxChars), ...(warn ? { warn } : {}) };
    } finally {
      try { fs.unlinkSync(outFile); } catch { /* ignore */ }
    }
  }

  if (wakeKind === "claude") {
    const bin = findClaudeBin(config);
    const args = exec
      ? ["-p", "--resume", sessionId, "--fork-session", "--no-session-persistence", "--effort", "medium", "--output-format", "text"]
      : ["-p", "--resume", sessionId, "--fork-session", "--no-session-persistence", "--effort", "low", "--tools", "", "--output-format", "text"];
    const res = await runner(bin, args, { stdinText: prompt, timeoutMs, ...(targetCwd ? { cwd: targetCwd } : {}) });
    if (res.timedOut) throw new Error(`Wake timed out after ${Math.round(timeoutMs / 1000)}s`);
    if (res.code !== 0) {
      throw new Error(`Claude wake failed (exit ${res.code}): ${(res.stderr.trim() || res.stdout.trim()).slice(0, 240)}`);
    }
    const reply = res.stdout.trim();
    if (!reply) throw new Error("Woken Claude chat returned empty reply");
    return { mode: "fork", reply: reply.slice(0, maxChars) };
  }

  if (wakeKind === "agy") {
    const bin = findAgyBin(config);
    const res = await runner(bin, ["--resume", sessionId, "--print", prompt], { timeoutMs });
    if (res.timedOut) throw new Error(`Wake timed out after ${Math.round(timeoutMs / 1000)}s`);
    if (res.code !== 0) {
      throw new Error(`Antigravity wake failed (exit ${res.code}): ${res.stderr.trim().slice(0, 240)}`);
    }
    const reply = res.stdout.trim();
    if (!reply) throw new Error("Woken Antigravity chat returned empty reply");
    return { mode: "resume", reply: reply.slice(0, maxChars) };
  }

  throw new Error(`Unsupported wake_kind: ${wakeKind}`);
}

export async function wakeLocalPeer({
  config,
  repository,
  userId,
  fromName,
  targetAgent,
  msg,
  exec = false,
  onComplete = null,
  runner = defaultSpawnRunner,
  codexSessionsDir,
  claudeSessionsDir,
}) {
  if (!config.localWake) {
    throw new Error("Local auto-wake is disabled (set LLM_MESH_LOCAL_WAKE=true on loopback)");
  }
  if (!LOOPBACK_HOSTS.has(String(config.host).toLowerCase())) {
    throw new Error("Local auto-wake is allowed only on loopback hosts");
  }
  if (targetAgent.user_id !== userId) {
    throw new Error("Local auto-wake is allowed only for your own chats");
  }
  if (activeWakes.has(targetAgent.id)) {
    throw new Error(`Chat "${targetAgent.display_name}" is already being woken`);
  }

  let wakeKind = targetAgent.wake_kind;
  let sessionId = targetAgent.external_session_id;
  let targetCwd;

  if (targetAgent.provider === "gpt" || wakeKind === "codex") {
    if (!sessionId) {
      const discovered = discoverCodexSession(targetAgent.display_name, codexSessionsDir);
      if (discovered) {
        sessionId = discovered.sessionId;
        targetCwd = discovered.cwd;
        wakeKind = "codex";
        repository.bindAgentSession(userId, targetAgent.id, { externalSessionId: sessionId, wakeKind });
      }
    } else {
      targetCwd = findCodexSessionCwd(sessionId, codexSessionsDir);
    }
  }

  if (targetAgent.provider === "claude" || wakeKind === "claude") {
    const discovered =
      (sessionId ? discoverClaudeSession(sessionId, claudeSessionsDir) : null) ??
      discoverClaudeSession(targetAgent.display_name, claudeSessionsDir);
    if (discovered) {
      if (!sessionId) {
        sessionId = discovered.sessionId;
        wakeKind = "claude";
        repository.bindAgentSession(userId, targetAgent.id, { externalSessionId: sessionId, wakeKind });
      }
      if (discovered.cwd) targetCwd = discovered.cwd;
    }
  }

  if (!sessionId || !wakeKind) {
    throw new Error(`No bound session for "${targetAgent.display_name}". Refusing to open a blank chat.`);
  }

  const maxChars = config.slimMaxMsgChars ?? 1_200;
  const timeoutMs = (exec ? (config.wakeExecTimeoutSeconds ?? 600) : (config.wakeTimeoutSeconds ?? 60)) * 1000;
  const prompt = buildWakePrompt({ fromName, toName: targetAgent.display_name, msg, maxChars, exec });

  activeWakes.add(targetAgent.id);
  if (exec) {
    const job = randomUUID().slice(0, 8);
    runWakeTarget({ config, wakeKind, sessionId, targetCwd, prompt, timeoutMs, maxChars, exec: true, runner })
      .then((res) => {
        if (typeof onComplete === "function") {
          const text = res.warn ? `[WARN: ${res.warn}]\n${res.reply}`.slice(0, maxChars) : res.reply;
          onComplete(text, { mode: res.mode, warn: res.warn ?? null });
        }
      })
      .catch((err) => {
        if (typeof onComplete === "function") {
          onComplete(`exec_err=${String(err?.message ?? err).slice(0, maxChars - 12)}`, { mode: "error", warn: null });
        }
      })
      .finally(() => {
        activeWakes.delete(targetAgent.id);
      });
    return { mode: "exec_bg", job };
  }

  try {
    return await runWakeTarget({ config, wakeKind, sessionId, targetCwd, prompt, timeoutMs, maxChars, exec: false, runner });
  } finally {
    activeWakes.delete(targetAgent.id);
  }
}
