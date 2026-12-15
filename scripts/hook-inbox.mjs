// UserPromptSubmit hook (Claude): zero output when the inbox is empty, one line when mail is waiting.
import { inbox, readStdinJson, register, resolveIdentity } from "./hook-lib.mjs";

try {
  const input = await readStdinJson();
  const identity = resolveIdentity("claude", input);
  let box = await inbox(identity.me, 1000);
  if (box && box.count === 0) {
    // Make sure this chat is registered/online even if SessionStart did not run (e.g. resumed chat).
    await register(identity).catch(() => null);
  } else if (!box) {
    process.exit(0);
  }
  if (box && box.count > 0) {
    process.stdout.write(`[LLM Mesh] ${box.count} nuovi messaggi per "${identity.me}" da ${box.from.join(", ")}. Leggili con m_poll(me="${identity.me}", wait=0) prima di rispondere.`);
  }
} catch {
  // never break prompt submission
}
process.exitCode = 0;
