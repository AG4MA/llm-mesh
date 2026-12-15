// Builds the three Shop bundles (OpenAI, Anthropic, Google) into dist/shops/.
// Usage: npm run package-shops -- [--url https://your-domain.example]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argIndex = process.argv.indexOf("--url");
const baseUrl = (argIndex > -1 ? process.argv[argIndex + 1] : "http://127.0.0.1:8787").replace(/\/+$/, "");
if (!/^https?:\/\//.test(baseUrl)) throw new Error("--url must start with http:// or https://");

const dist = path.join(root, "dist", "shops");
fs.rmSync(dist, { recursive: true, force: true });

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(root, file), "utf8").replace(/^\uFEFF/, ""));
}

function writeJson(dir, file, value) {
  const target = path.join(dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(value, null, 2)}\n`);
}

function copy(from, toDir, to) {
  const target = path.join(toDir, to ?? from);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(path.join(root, from), target, { recursive: true });
}

function mcpConfig() {
  return { mcpServers: { "llm-mesh": { url: `${baseUrl}/mcp/slim` } } };
}

function requireFields(name, manifest, fields) {
  for (const field of fields) {
    if (manifest[field] === undefined || manifest[field] === "") throw new Error(`${name}: missing "${field}"`);
  }
}

const summary = [];

// Shop 1: OpenAI (Codex + ChatGPT)
{
  const dir = path.join(dist, "openai");
  const manifest = readJson(".codex-plugin/plugin.json");
  requireFields("openai", manifest, ["name", "version", "description", "interface"]);
  writeJson(dir, ".codex-plugin/plugin.json", manifest);
  writeJson(dir, ".mcp.json", mcpConfig());
  copy("hooks/hooks.json", dir);
  copy("scripts/hook-session.mjs", dir);
  copy("scripts/hook-lib.mjs", dir);
  copy("skills", dir);
  copy("assets", dir);
  summary.push({ shop: "openai", dir: "dist/shops/openai", manifest: manifest.name + "@" + manifest.version });
}

// Shop 2: Anthropic (Claude Code, Claude Desktop, claude.ai)
{
  const dir = path.join(dist, "anthropic");
  const manifest = readJson(".claude-plugin/plugin.json");
  requireFields("anthropic", manifest, ["name", "version", "description"]);
  writeJson(dir, ".claude-plugin/plugin.json", manifest);
  writeJson(dir, ".claude-plugin/marketplace.json", readJson(".claude-plugin/marketplace.json"));
  writeJson(dir, ".mcp.json", mcpConfig());
  copy("hooks/claude-hooks.json", dir);
  copy("scripts/hook-session.mjs", dir);
  copy("scripts/hook-inbox.mjs", dir);
  copy("scripts/hook-lib.mjs", dir);
  copy("skills", dir);
  copy("assets", dir);
  summary.push({ shop: "anthropic", dir: "dist/shops/anthropic", manifest: manifest.name + "@" + manifest.version });
}

// Shop 3: Google (Antigravity Marketplace + Gemini)
{
  const dir = path.join(dist, "google");
  const manifest = readJson("plugins/antigravity/plugin.json");
  requireFields("google", manifest, ["name", "version", "description"]);
  copy("plugins/antigravity", dir, ".");
  writeJson(dir, "mcp_config.json", mcpConfig());
  summary.push({ shop: "google", dir: "dist/shops/google", manifest: manifest.name + "@" + manifest.version });
}

console.log(JSON.stringify({ url: baseUrl, bundles: summary }, null, 2));
if (!baseUrl.startsWith("https://")) {
  console.log("NOTE: browser/web chats need a public HTTPS url. Re-run with --url https://your-domain.example");
}
