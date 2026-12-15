import { randomUUID } from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";
import { getConfig } from "./config.js";
import { openDatabase } from "./database.js";
import { demoHtml, demoJavaScript } from "./demo.js";
import { readJson, sendHtml, sendJavaScript, sendJson } from "./http.js";
import { handleMcpMessage } from "./mcp.js";
import { handleSlimMcpMessage } from "./slim.js";
import { OAuthService, sendRateLimitedPage } from "./oauth.js";
import { RateLimiter } from "./ratelimit.js";
import { MeshRepository } from "./repository.js";

function unauthorized(response, config, resourcePath = "/mcp") {
  return sendJson(response, 401, { error: "unauthorized", message: "Connect and authorize LLM Mesh before using MCP tools." }, {
    "www-authenticate": `Bearer resource_metadata="${config.publicUrl}/.well-known/oauth-protected-resource${resourcePath}"`,
  });
}

// Browsers always send Origin on cross-origin and POST requests; server-to-server MCP clients usually do not.
// In development (no authentication) only the gateway's own origin and the configured list may call /mcp,
// which blocks DNS rebinding and drive-by requests from other pages. With OAuth, bearer tokens already
// protect the endpoint, so the check applies only when LLM_MESH_ALLOWED_ORIGINS is configured.
function mcpOriginPolicy(request, config) {
  const origin = request.headers.origin;
  if (origin === undefined) return { allowed: true, corsHeaders: config.devBypassAuth ? {} : { "access-control-allow-origin": "*" } };
  const allowedOrigins = new Set([new URL(config.publicUrl).origin, ...config.allowedOrigins]);
  if (allowedOrigins.has(origin)) return { allowed: true, corsHeaders: { "access-control-allow-origin": origin, vary: "Origin" } };
  if (!config.devBypassAuth && config.allowedOrigins.length === 0) return { allowed: true, corsHeaders: { "access-control-allow-origin": "*" } };
  return { allowed: false, corsHeaders: {} };
}

// Behind exactly one trusted reverse proxy, the proxy appends the real client address as the last
// X-Forwarded-For entry. Without LLM_MESH_TRUST_PROXY the header is ignored, because clients can forge it.
function clientAddress(request, config) {
  if (config.trustProxy) {
    const forwarded = String(request.headers["x-forwarded-for"] ?? "").split(",").map((part) => part.trim()).filter(Boolean);
    if (forwarded.length > 0) return forwarded.at(-1);
  }
  return request.socket.remoteAddress ?? "unknown";
}

function rateLimited(response, retryAfterSeconds) {
  return sendJson(response, 429, { error: "rate_limited", message: `Too many requests. Retry in ${retryAfterSeconds} seconds.` }, {
    "retry-after": String(retryAfterSeconds),
  });
}

function htmlHome(config) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LLM Mesh</title></head>
  <body style="font-family:system-ui;max-width:720px;margin:10vh auto;padding:20px"><h1>LLM Mesh</h1>
  <p>Private agent-to-agent collaboration over MCP.</p><p>Connector URL: <code>${config.publicUrl}/mcp</code> · Low-token slim: <code>${config.publicUrl}/mcp/slim</code></p>
  <p><a href="/health">Health</a>${config.devBypassAuth ? ' · <a href="/demo">Live local test</a>' : ""}</p></body></html>`;
}

export function createApplication(overrides = {}) {
  const config = getConfig(overrides);
  const database = openDatabase(config.databasePath);
  const repository = new MeshRepository(database, config);
  const oauth = new OAuthService(repository, config);
  const limits = Object.fromEntries(Object.entries(config.rateLimits).map(([name, rule]) => [name, new RateLimiter(rule)]));
  const activeStreams = new Set();
  const mcpSessions = new Map();

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, config.publicUrl);
    if (config.requestLogging) console.log(`${request.method} ${url.pathname}`);
    const address = clientAddress(request, config);
    try {
      if (request.method === "GET" && url.pathname === "/") return sendHtml(response, 200, htmlHome(config));
      if (config.devBypassAuth && request.method === "GET" && url.pathname === "/demo") {
        return sendHtml(response, 200, demoHtml(), {
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
        });
      }
      if (config.devBypassAuth && request.method === "GET" && url.pathname === "/demo.js") {
        return sendJavaScript(response, 200, demoJavaScript);
      }
      if (request.method === "GET" && url.pathname === "/health") {
        return sendJson(response, 200, { status: "ok", service: "llm-mesh", version: "0.2.0" });
      }
      if (!config.devBypassAuth && request.method === "GET" && ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"].includes(url.pathname)) {
        return sendJson(response, 200, oauth.metadata());
      }
      if (!config.devBypassAuth && request.method === "GET" && ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"].includes(url.pathname)) {
        return sendJson(response, 200, oauth.protectedResourceMetadata("/mcp"));
      }
      if (!config.devBypassAuth && request.method === "GET" && url.pathname === "/.well-known/oauth-protected-resource/mcp/slim") {
        return sendJson(response, 200, oauth.protectedResourceMetadata("/mcp/slim"));
      }
      if (!config.devBypassAuth && request.method === "POST" && url.pathname === "/oauth/register") {
        const verdict = limits.registerPerIp.consume(address);
        if (!verdict.allowed) return rateLimited(response, verdict.retryAfterSeconds);
        return oauth.handleRegister(request, response);
      }
      if (!config.devBypassAuth && request.method === "GET" && url.pathname === "/oauth/authorize") return oauth.handleAuthorizeGet(url, response);
      if (!config.devBypassAuth && request.method === "POST" && ["/oauth/authorize", "/oauth/signup"].includes(url.pathname)) {
        const verdict = limits.loginPerIp.consume(address);
        if (!verdict.allowed) return sendRateLimitedPage(response, verdict.retryAfterSeconds);
        return oauth.handleAuthorizePost(request, response, url.pathname === "/oauth/signup");
      }
      if (!config.devBypassAuth && request.method === "POST" && ["/oauth/token", "/oauth/revoke"].includes(url.pathname)) {
        const verdict = limits.tokenPerIp.consume(address);
        if (!verdict.allowed) return rateLimited(response, verdict.retryAfterSeconds);
        return url.pathname === "/oauth/token" ? oauth.handleToken(request, response) : oauth.handleRevoke(request, response);
      }

      if ((request.method === "POST" && url.pathname === "/slim/register") || (request.method === "GET" && url.pathname === "/slim/inbox")) {
        const originPolicy = mcpOriginPolicy(request, config);
        if (!originPolicy.allowed) {
          return sendJson(response, 403, { error: "forbidden_origin", message: "This origin may not call the LLM Mesh MCP endpoint." });
        }
        let hookUser;
        if (config.devBypassAuth) {
          hookUser = repository.ensureDevUser();
        } else {
          const authorization = request.headers.authorization;
          if (!authorization?.startsWith("Bearer ")) return unauthorized(response, config, "/mcp/slim");
          hookUser = repository.getUserForAccessToken(authorization.slice(7));
          if (!hookUser) return unauthorized(response, config, "/mcp/slim");
        }
        const validMe = (value) => value.length >= 2 && value.length <= 48 && /^[\p{L}\p{N}][\p{L}\p{N}_. -]*$/u.test(value);
        if (request.method === "GET") {
          const me = String(url.searchParams.get("me") ?? "").trim();
          if (!validMe(me)) return sendJson(response, 400, { error: "bad_request", message: "me must be 2..48 valid chars" }, originPolicy.corsHeaders);
          try {
            const agent = repository.resolveOwnedAgent(hookUser.id, me);
            repository.touchSlimPresence(agent.id);
          } catch {
            // Unknown chat: report an empty inbox instead of failing the hook.
          }
          return sendJson(response, 200, repository.slimPeekInbox(hookUser.id, me), originPolicy.corsHeaders);
        }
        const body = (await readJson(request)) ?? {};
        const me = String(body.me ?? "").trim();
        const provider = String(body.p ?? "other").trim();
        if (!validMe(me)) return sendJson(response, 400, { error: "bad_request", message: "me must be 2..48 valid chars" }, originPolicy.corsHeaders);
        if (!["gpt", "claude", "gemini", "other"].includes(provider)) {
          return sendJson(response, 400, { error: "bad_request", message: "p must be gpt|claude|gemini|other" }, originPolicy.corsHeaders);
        }
        const joined = repository.slimJoin(hookUser.id, { name: me, provider, desc: String(body.desc ?? "").slice(0, 120) });
        const sid = String(body.sid ?? "").trim();
        if (sid) {
          const wakeKind = provider === "gemini" ? "agy" : provider === "gpt" ? "codex" : provider === "claude" ? "claude" : null;
          if (wakeKind) {
            const agent = repository.resolveOwnedAgent(hookUser.id, me);
            repository.bindAgentSession(hookUser.id, agent.id, { externalSessionId: sid, wakeKind });
          }
        }
        return sendJson(response, 200, { ok: 1, agent: joined, unread: repository.slimPeekInbox(hookUser.id, me).count }, originPolicy.corsHeaders);
      }

      if (request.method === "GET" && url.pathname === "/slim/events") {
        const originPolicy = mcpOriginPolicy(request, config);
        if (!originPolicy.allowed) {
          return sendJson(response, 403, { error: "forbidden_origin", message: "This origin may not call the LLM Mesh MCP endpoint." });
        }
        const once = url.searchParams.get("once") === "1";
        const streamToken = String(url.searchParams.get("t") ?? "").trim();
        let user;
        let agent;
        if (streamToken) {
          const verified = repository.verifySlimStreamToken(streamToken);
          if (!verified) return unauthorized(response, config, "/mcp/slim");
          user = verified.user;
          agent = verified.agent;
          repository.touchSlimPresence(agent.id);
        } else {
          if (config.devBypassAuth) {
            user = repository.ensureDevUser();
          } else {
            const authorization = request.headers.authorization;
            if (!authorization?.startsWith("Bearer ")) return unauthorized(response, config, "/mcp/slim");
            user = repository.getUserForAccessToken(authorization.slice(7));
            if (!user) return unauthorized(response, config, "/mcp/slim");
          }
          const me = String(url.searchParams.get("me") ?? "").trim();
          if (me.length < 2 || me.length > 48 || !/^[\p{L}\p{N}][\p{L}\p{N}_. -]*$/u.test(me)) {
            return sendJson(response, 400, { error: "bad_request", message: "me must be 2..48 valid chars" });
          }
          const provider = String(url.searchParams.get("p") ?? "other").trim();
          if (!["gpt", "claude", "gemini", "other"].includes(provider)) {
            return sendJson(response, 400, { error: "bad_request", message: "p must be gpt|claude|gemini|other" });
          }
          const desc = String(url.searchParams.get("desc") ?? "").trim().slice(0, 120);
          repository.slimJoin(user.id, { name: me, provider, desc });
          agent = repository.resolveOwnedAgent(user.id, me);
        }

        request.setTimeout(0);
        response.setTimeout(0);
        response.writeHead(200, {
          ...originPolicy.corsHeaders,
          "content-type": "application/x-ndjson; charset=utf-8",
          "cache-control": "no-store",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        response.flushHeaders();

        let closed = false;
        let unsub = null;
        let heartbeat = null;
        const cleanup = () => {
          if (closed) return;
          closed = true;
          try { unsub?.(); } catch { /* ignore */ }
          if (heartbeat) clearInterval(heartbeat);
          activeStreams.delete(cleanup);
          if (!response.writableEnded) response.end();
        };
        const drain = () => {
          if (closed || response.writableEnded) return;
          let msgs;
          try {
            msgs = repository.slimPoll(user.id, agent.id);
          } catch {
            cleanup();
            return;
          }
          for (const msg of msgs) response.write(`${JSON.stringify(msg)}\n`);
          if (once && msgs.length > 0) cleanup();
        };
        activeStreams.add(cleanup);
        request.on("close", cleanup);
        response.on("close", cleanup);
        drain();
        if (!closed) {
          unsub = repository.subscribeSlim(agent.id, drain);
          heartbeat = setInterval(() => {
            try { repository.touchSlimPresence(agent.id); } catch { cleanup(); }
          }, 60_000);
          heartbeat.unref?.();
        }
        return;
      }

      if (url.pathname === "/mcp" || url.pathname === "/mcp/slim") {
        const isSlim = url.pathname === "/mcp/slim";
        const originPolicy = mcpOriginPolicy(request, config);
        if (!originPolicy.allowed) {
          return sendJson(response, 403, { error: "forbidden_origin", message: "This origin may not call the LLM Mesh MCP endpoint." });
        }
        const ipVerdict = limits.mcpPerIp.consume(address);
        if (!ipVerdict.allowed) return rateLimited(response, ipVerdict.retryAfterSeconds);
        if (request.method === "OPTIONS") {
          response.writeHead(204, {
            ...originPolicy.corsHeaders,
            "access-control-allow-methods": isSlim ? "GET, POST, DELETE, OPTIONS" : "POST, OPTIONS",
            "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id",
            "access-control-expose-headers": "mcp-session-id",
          });
          return response.end();
        }
        if (!isSlim && request.method !== "POST") {
          response.setHeader("allow", "POST, OPTIONS");
          return sendJson(response, 405, { error: "method_not_allowed" });
        }
        if (isSlim && !["GET", "POST", "DELETE"].includes(request.method)) {
          response.setHeader("allow", "GET, POST, DELETE, OPTIONS");
          return sendJson(response, 405, { error: "method_not_allowed" });
        }

        let user;
        if (config.devBypassAuth) {
          user = repository.ensureDevUser();
        } else {
          const authorization = request.headers.authorization;
          if (!authorization?.startsWith("Bearer ")) return unauthorized(response, config, url.pathname);
          user = repository.getUserForAccessToken(authorization.slice(7));
          if (!user) return unauthorized(response, config, url.pathname);
        }
        const userVerdict = limits.mcpPerUser.consume(user.id);
        if (!userVerdict.allowed) return rateLimited(response, userVerdict.retryAfterSeconds);

        if (isSlim && request.method === "DELETE") {
          const sid = String(request.headers["mcp-session-id"] ?? "").trim();
          if (sid && mcpSessions.get(sid)?.userId === user.id) mcpSessions.delete(sid);
          response.writeHead(204, { ...originPolicy.corsHeaders, "cache-control": "no-store" });
          return response.end();
        }

        if (isSlim && request.method === "GET") {
          const accept = String(request.headers.accept ?? "");
          if (accept && !accept.includes("text/event-stream") && !accept.includes("*/*")) {
            return sendJson(response, 406, { error: "not_acceptable", message: "Accept: text/event-stream required." }, originPolicy.corsHeaders);
          }
          const sid = String(request.headers["mcp-session-id"] ?? "").trim();
          const session = sid && mcpSessions.get(sid)?.userId === user.id ? mcpSessions.get(sid) : null;
          request.setTimeout(0);
          response.setTimeout(0);
          response.writeHead(200, {
            ...originPolicy.corsHeaders,
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-store",
            connection: "keep-alive",
            "x-accel-buffering": "no",
            ...(session ? { "mcp-session-id": sid, "access-control-expose-headers": "mcp-session-id" } : {}),
          });
          response.flushHeaders();

          let closed = false;
          let unsub = null;
          let keepalive = null;
          const cleanup = () => {
            if (closed) return;
            closed = true;
            try { unsub?.(); } catch { /* ignore */ }
            if (keepalive) clearInterval(keepalive);
            activeStreams.delete(cleanup);
            if (!response.writableEnded) response.end();
          };
          activeStreams.add(cleanup);
          request.on("close", cleanup);
          response.on("close", cleanup);
          unsub = repository.subscribeSlimUser(user.id, (payload) => {
            if (closed || response.writableEnded || !payload) return;
            if (session?.agentId && payload.toId && payload.toId !== session.agentId) return;
            const notification = {
              jsonrpc: "2.0",
              method: "notifications/message",
              params: {
                level: "info",
                logger: "llm-mesh",
                data: {
                  to: payload.to,
                  from: payload.from,
                  p: payload.p,
                  m: payload.m,
                  trusted: payload.trusted,
                  ...(payload.done ? { done: 1 } : {}),
                },
              },
            };
            response.write(`event: message\ndata: ${JSON.stringify(notification)}\n\n`);
          });
          keepalive = setInterval(() => {
            if (closed || response.writableEnded) return cleanup();
            try {
              response.write(": keepalive\n\n");
              if (session?.agentId) repository.touchSlimPresence(session.agentId);
            } catch {
              cleanup();
            }
          }, 45_000);
          keepalive.unref?.();
          return;
        }

        const payload = await readJson(request);
        const result = isSlim
          ? await handleSlimMcpMessage(repository, user, payload)
          : await handleMcpMessage(repository, user, payload);
        const extraHeaders = { ...originPolicy.corsHeaders };
        if (isSlim && payload && !Array.isArray(payload)) {
          const reqSid = String(request.headers["mcp-session-id"] ?? "").trim();
          if (payload.method === "initialize") {
            const newSid = randomUUID();
            mcpSessions.set(newSid, { userId: user.id, agentId: null });
            extraHeaders["mcp-session-id"] = newSid;
            extraHeaders["access-control-expose-headers"] = "mcp-session-id";
          } else if (reqSid && mcpSessions.get(reqSid)?.userId === user.id && payload.method === "tools/call") {
            const meArg = payload.params?.arguments?.rename || payload.params?.arguments?.me;
            if (meArg && !payload.params?.arguments?.leave) {
              try {
                const ag = repository.resolveOwnedAgent(user.id, meArg);
                mcpSessions.get(reqSid).agentId = ag.id;
              } catch {
                // Ignore if agent not yet created.
              }
            }
          }
        }
        if (result === null) {
          response.writeHead(202, { ...extraHeaders, "cache-control": "no-store" });
          return response.end();
        }
        return sendJson(response, 200, result, extraHeaders);
      }

      return sendJson(response, 404, { error: "not_found" });
    } catch (error) {
      console.error(error);
      if (!response.headersSent) return sendJson(response, 500, { error: "internal_error", message: "The request could not be completed." });
      response.end();
    }
  });

  server.on("close", () => {
    for (const cleanup of [...activeStreams]) cleanup();
    mcpSessions.clear();
    database.close();
  });
  return { server, config, database, repository };
}

export async function startServer(overrides = {}) {
  const application = createApplication(overrides);
  await new Promise((resolve, reject) => {
    application.server.once("error", reject);
    application.server.listen(application.config.port, application.config.host, resolve);
  });
  const address = application.server.address();
  console.log(`LLM Mesh listening on http://${application.config.host}:${address.port}`);
  console.log(`MCP endpoint: ${application.config.publicUrl}/mcp`);
  console.log(`Slim MCP endpoint: ${application.config.publicUrl}/mcp/slim`);
  if (application.config.devBypassAuth) console.warn("WARNING: development authentication bypass is enabled");
  return application;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
