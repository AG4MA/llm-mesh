// SessionStart hook: registers this chat on LLM Mesh and surfaces unread messages.
// Usage: node hook-session.mjs [--codex]   (default provider: claude)
import { inbox, readStdinJson, register, resolveIdentity } from "./hook-lib.mjs";

try {
  const codex = process.argv.includes("--codex") || process.env.LLM_MESH_PROVIDER === "gpt" || Boolean(process.env.CODEX_THREAD_ID);
  const input = await readStdinJson();
  const identity = resolveIdentity(codex ? "gpt" : "claude", input);
  await register(identity);
  const box = await inbox(identity.me);
  if (box && box.count > 0) {
    const line = `[LLM Mesh] ${box.count} unread msg(s) for ${identity.me} from ${box.from.join(", ")}. Call m_poll(me="${identity.me}", wait=0).`;
    process.stdout.write(codex ? JSON.stringify({ continue: true, systemMessage: line }) : line);
  }
} catch {
  // never break chat startup
}
process.exitCode = 0;
