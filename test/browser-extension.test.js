import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describeEvents, formatCapture, mcpRequest, normalizeBaseUrl, permissionPattern, redactUrl, sanitizeCapture, unwrapMcpResponse } from "../browser-extension/lib/core.js";
import { inspectSelectedElementExpression } from "../browser-extension/lib/inspect.js";

test("browser gateway origins are restricted to HTTPS or loopback HTTP", () => {
  assert.equal(normalizeBaseUrl(" http://127.0.0.1:8787/ "), "http://127.0.0.1:8787");
  assert.equal(normalizeBaseUrl("https://mesh.example.com/"), "https://mesh.example.com");
  assert.throws(() => normalizeBaseUrl("http://mesh.example.com"), /HTTPS/);
  assert.throws(() => normalizeBaseUrl("https://user:secret@mesh.example.com"), /credentials/);
  assert.throws(() => normalizeBaseUrl("https://mesh.example.com/mcp"), /origin/);
  assert.equal(permissionPattern("http://127.0.0.1:8787"), "http://127.0.0.1/*");
});

test("captured URLs redact credentials and sensitive query parameters", () => {
  const safe = redactUrl("https://user:password@app.example/path?token=abc&next=%2Fhome&session_id=xyz");
  assert.doesNotMatch(safe, /password|abc|xyz/);
  assert.match(safe, /next=%2Fhome/);
  const message = formatCapture({
    title: "Checkout",
    pageUrl: "https://app.example/path?access_token=secret&page=2",
    kind: "selection",
    selection: "Visible error message",
  });
  assert.match(message, /Checkout/);
  assert.match(message, /Visible error message/);
  assert.doesNotMatch(message, /secret/);
  assert.ok(message.length <= 19_000);
  const stored = sanitizeCapture({ pageUrl: "https://app.example/?code=private", selection: "visible" });
  assert.doesNotMatch(stored.pageUrl, /private/);
  assert.equal(stored.selection, "visible");
});

test("MCP browser requests and responses use the existing tool protocol", () => {
  const request = mcpRequest("mesh_list_agents", { query: "gpt" }, "fixed-id");
  assert.deepEqual(request, {
    jsonrpc: "2.0",
    id: "fixed-id",
    method: "tools/call",
    params: { name: "mesh_list_agents", arguments: { query: "gpt" } },
  });
  assert.deepEqual(unwrapMcpResponse({ result: { isError: false, structuredContent: { agents: [] } } }), { agents: [] });
  assert.throws(() => unwrapMcpResponse({ result: { isError: true, structuredContent: { error: "denied" } } }), /denied/);
});

test("wait results become actionable panel events", () => {
  const events = describeEvents({
    session_requests: [{ session_id: "one", goal: "Inspect page", from_agent: { display_name: "gpt" } }],
    messages: [{ session_id: "two", message: "Try the checkout" }],
    actionable_sessions: [{ session_id: "two", instruction: "It is your turn" }],
  });
  assert.deepEqual(events.map((event) => event.type), ["request", "message", "turn"]);
});

test("the manifest exposes DevTools and requests gateway hosts optionally", async () => {
  const manifest = JSON.parse(await readFile(new URL("../browser-extension/manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.devtools_page, "devtools.html");
  assert.ok(manifest.permissions.includes("contextMenus"));
  assert.ok(manifest.permissions.includes("identity"));
  assert.equal(manifest.host_permissions, undefined);
  assert.deepEqual(manifest.optional_host_permissions, ["http://*/*", "https://*/*"]);
});

test("selected-element capture is bounded and removes common credential surfaces", () => {
  assert.match(inspectSelectedElementExpression, /descendants <= 500/);
  assert.match(inspectSelectedElementExpression, /removeAttribute\("value"\)/);
  assert.match(inspectSelectedElementExpression, /token\|code\|password/);
  assert.match(inspectSelectedElementExpression, /slice\(0, 12000\)/);
  const inspect = new Function("$0", "document", "location", "getSelection", "URL", `return ${inspectSelectedElementExpression};`);
  const result = inspect(null, { title: "Test page" }, { href: "https://app.example/" }, () => "selected", URL);
  assert.equal(result.kind, "page");
  assert.equal(result.title, "Test page");
  assert.equal(result.selection, "selected");
});
