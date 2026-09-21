const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function normalizeBaseUrl(value) {
  const url = new URL(String(value || "").trim());
  if (url.username || url.password) throw new Error("The gateway URL cannot contain credentials.");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))) {
    throw new Error("Use HTTPS, or HTTP only for a loopback gateway.");
  }
  if (url.pathname !== "/" || url.search || url.hash) throw new Error("Enter only the gateway origin, without a path, query, or fragment.");
  return url.origin;
}

export function permissionPattern(baseUrl) {
  const url = new URL(normalizeBaseUrl(baseUrl));
  return `${url.protocol}//${url.hostname}/*`;
}

export function mcpRequest(name, args = {}, id = crypto.randomUUID()) {
  return {
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  };
}

export function unwrapMcpResponse(payload) {
  if (payload?.error) throw new Error(payload.error.message || "MCP request failed.");
  const result = payload?.result;
  if (!result) throw new Error("The gateway returned an invalid MCP response.");
  if (result.isError) throw new Error(result.structuredContent?.error || result.content?.[0]?.text || "Mesh tool failed.");
  return result.structuredContent;
}

function clean(value, maxLength) {
  const text = String(value || "").trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}\n[truncated]` : text;
}

export function redactUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    const url = new URL(raw);
    if (url.username || url.password) {
      url.username = "[redacted]";
      url.password = "";
    }
    for (const key of [...url.searchParams.keys()]) {
      if (/token|code|password|secret|authorization|credential|session/i.test(key)) url.searchParams.set(key, "[redacted]");
    }
    return url.toString();
  } catch {
    return raw;
  }
}

export function sanitizeCapture(capture) {
  if (!capture) return null;
  return {
    ...capture,
    pageUrl: redactUrl(capture.pageUrl),
    linkUrl: redactUrl(capture.linkUrl),
    mediaUrl: redactUrl(capture.mediaUrl),
  };
}

export function formatCapture(capture) {
  if (!capture) return "";
  capture = sanitizeCapture(capture);
  const sections = ["Browser context shared explicitly from LLM Mesh DevTools:"];
  if (capture.title) sections.push(`Page: ${clean(capture.title, 300)}`);
  if (capture.pageUrl) sections.push(`URL: ${clean(redactUrl(capture.pageUrl), 2000)}`);
  if (capture.kind) sections.push(`Capture: ${clean(capture.kind, 80)}`);
  if (capture.selection) sections.push(`Selected text:\n${clean(capture.selection, 12000)}`);
  if (capture.linkUrl) sections.push(`Link: ${clean(redactUrl(capture.linkUrl), 2000)}`);
  if (capture.mediaUrl) sections.push(`Media: ${clean(redactUrl(capture.mediaUrl), 2000)}`);
  if (capture.element) sections.push(`Selected element HTML:\n${clean(capture.element, 12000)}`);
  return sections.join("\n\n").slice(0, 19000);
}

export function describeEvents(result) {
  const entries = [];
  for (const request of result?.session_requests || []) {
    entries.push({ type: "request", sessionId: request.session_id, text: `${request.from_agent.display_name}: ${request.goal}`, data: request });
  }
  for (const message of result?.messages || []) {
    entries.push({ type: "message", sessionId: message.session_id, text: message.message, data: message });
  }
  for (const session of result?.actionable_sessions || []) {
    entries.push({ type: "turn", sessionId: session.session_id, text: session.instruction, data: session });
  }
  return entries;
}
