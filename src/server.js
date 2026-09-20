import http from "node:http";
import { pathToFileURL } from "node:url";
import { getConfig } from "./config.js";
import { openDatabase } from "./database.js";
import { readJson, sendHtml, sendJson } from "./http.js";
import { handleMcpMessage } from "./mcp.js";
import { OAuthService } from "./oauth.js";
import { MeshRepository } from "./repository.js";

function unauthorized(response, config) {
  return sendJson(response, 401, { error: "unauthorized", message: "Connect and authorize LLM Mesh before using MCP tools." }, {
    "www-authenticate": `Bearer resource_metadata="${config.publicUrl}/.well-known/oauth-protected-resource/mcp"`,
  });
}

function htmlHome(config) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>LLM Mesh</title></head>
  <body style="font-family:system-ui;max-width:720px;margin:10vh auto;padding:20px"><h1>LLM Mesh</h1>
  <p>Private agent-to-agent collaboration over MCP.</p><p>Connector URL: <code>${config.publicUrl}/mcp</code></p>
  <p><a href="/health">Health</a></p></body></html>`;
}

export function createApplication(overrides = {}) {
  const config = getConfig(overrides);
  const database = openDatabase(config.databasePath);
  const repository = new MeshRepository(database, config);
  const oauth = new OAuthService(repository, config);

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, config.publicUrl);
    try {
      if (request.method === "GET" && url.pathname === "/") return sendHtml(response, 200, htmlHome(config));
      if (request.method === "GET" && url.pathname === "/health") {
        return sendJson(response, 200, { status: "ok", service: "llm-mesh", version: "0.2.0" });
      }
      if (request.method === "GET" && ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"].includes(url.pathname)) {
        return sendJson(response, 200, oauth.metadata());
      }
      if (request.method === "GET" && ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"].includes(url.pathname)) {
        return sendJson(response, 200, oauth.protectedResourceMetadata());
      }
      if (request.method === "POST" && url.pathname === "/oauth/register") return oauth.handleRegister(request, response);
      if (request.method === "GET" && url.pathname === "/oauth/authorize") return oauth.handleAuthorizeGet(url, response);
      if (request.method === "POST" && url.pathname === "/oauth/authorize") return oauth.handleAuthorizePost(request, response, false);
      if (request.method === "POST" && url.pathname === "/oauth/signup") return oauth.handleAuthorizePost(request, response, true);
      if (request.method === "POST" && url.pathname === "/oauth/token") return oauth.handleToken(request, response);

      if (url.pathname === "/mcp") {
        if (request.method === "OPTIONS") {
          response.writeHead(204, {
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "POST, OPTIONS",
            "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
          });
          return response.end();
        }
        if (request.method !== "POST") {
          response.setHeader("allow", "POST, OPTIONS");
          return sendJson(response, 405, { error: "method_not_allowed" });
        }

        let user;
        if (config.devBypassAuth) {
          user = repository.ensureDevUser();
        } else {
          const authorization = request.headers.authorization;
          if (!authorization?.startsWith("Bearer ")) return unauthorized(response, config);
          user = repository.getUserForAccessToken(authorization.slice(7));
          if (!user) return unauthorized(response, config);
        }

        const payload = await readJson(request);
        const result = await handleMcpMessage(repository, user, payload);
        if (result === null) {
          response.writeHead(202, { "cache-control": "no-store" });
          return response.end();
        }
        return sendJson(response, 200, result, { "access-control-allow-origin": "*" });
      }

      return sendJson(response, 404, { error: "not_found" });
    } catch (error) {
      console.error(error);
      if (!response.headersSent) return sendJson(response, 500, { error: "internal_error", message: "The request could not be completed." });
      response.end();
    }
  });

  server.on("close", () => database.close());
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
  if (application.config.devBypassAuth) console.warn("WARNING: development authentication bypass is enabled");
  return application;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
