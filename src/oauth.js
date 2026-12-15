import { pkceChallenge, safeEqual, hashToken } from "./security.js";
import { escapeHtml, readForm, readJson, redirect, sendHtml, sendJson } from "./http.js";
import { RateLimiter } from "./ratelimit.js";

const ALLOWED_SCOPES = new Set(["mesh:read", "mesh:write"]);

function normalizeScope(value) {
  const scopes = String(value || "mesh:read mesh:write").split(/\s+/).filter(Boolean);
  if (scopes.some((scope) => !ALLOWED_SCOPES.has(scope))) throw new Error("Unsupported OAuth scope");
  return [...new Set(scopes)].join(" ");
}

function validRedirectUri(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
  } catch {
    return false;
  }
}

function hidden(name, value) {
  return `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value ?? "")}">`;
}

function page(title, content) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>
body{font-family:ui-sans-serif,system-ui,sans-serif;background:#0b1020;color:#eef2ff;margin:0;min-height:100vh;display:grid;place-items:center}
main{width:min(92vw,440px);background:#151c32;border:1px solid #2c365a;border-radius:18px;padding:28px;box-shadow:0 20px 70px #0008}
h1{margin:0 0 8px;font-size:1.6rem}p{color:#b9c2df;line-height:1.5}label{display:block;margin:16px 0 6px;font-weight:650}
input{box-sizing:border-box;width:100%;padding:12px;border-radius:10px;border:1px solid #465174;background:#0d1428;color:#fff}
button{width:100%;margin-top:20px;padding:12px;border:0;border-radius:10px;background:#7c5cff;color:white;font-weight:750;cursor:pointer}
.error{color:#ff9b9b}.muted{font-size:.88rem;color:#8f9aba}.divider{border-top:1px solid #2c365a;margin:26px 0}
</style></head><body><main>${content}</main></body></html>`;
}

function authorizationFields(params) {
  return ["client_id", "redirect_uri", "response_type", "scope", "state", "code_challenge", "code_challenge_method", "resource"]
    .map((name) => hidden(name, params[name])).join("");
}

function renderAuthorization(client, params, { allowSignup, error = "" } = {}) {
  const fields = authorizationFields(params);
  const signup = allowSignup ? `
    <div class="divider"></div><h1>Create an account</h1>
    <form method="post" action="/oauth/signup">${fields}
      <label>Email</label><input name="email" type="email" autocomplete="email" required>
      <label>Password</label><input name="password" type="password" minlength="10" autocomplete="new-password" required>
      <button type="submit">Create account and authorize</button>
    </form>` : "";
  return page("Authorize LLM Mesh", `
    <h1>Authorize LLM Mesh</h1>
    <p><strong>${escapeHtml(client.client_name)}</strong> is requesting access to your private agent mesh.</p>
    <p class="muted">Requested scope: ${escapeHtml(params.scope)}</p>
    ${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
    <form method="post" action="/oauth/authorize">${fields}
      <label>Email</label><input name="email" type="email" autocomplete="email" required>
      <label>Password</label><input name="password" type="password" autocomplete="current-password" required>
      <button type="submit">Sign in and authorize</button>
    </form>${signup}`);
}

function parseBasicAuthorization(request) {
  const header = request.headers.authorization;
  if (!header?.startsWith("Basic ")) return {};
  try {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    return { clientId: decodeURIComponent(decoded.slice(0, separator)), clientSecret: decodeURIComponent(decoded.slice(separator + 1)) };
  } catch {
    return {};
  }
}

export function sendRateLimitedPage(response, retryAfterSeconds) {
  return sendHtml(
    response,
    429,
    page("Too many attempts", `<h1>Too many attempts</h1><p class="error">Wait ${retryAfterSeconds} seconds and try again.</p>`),
    { "retry-after": String(retryAfterSeconds) },
  );
}

// Chromium enforces form-action on the redirect that follows a form POST, so the page must allow
// the (already validated) connector callback origin or the browser silently blocks the return trip.
function authorizeCsp(redirectUri) {
  let target = "";
  try {
    const parsed = new URL(redirectUri);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") target = ` ${parsed.origin}`;
  } catch {
    // Keep strict 'self' if redirect_uri cannot be parsed.
  }
  return {
    "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${target}; base-uri 'none'; frame-ancestors 'none'`,
  };
}

export class OAuthService {
  constructor(repository, config) {
    this.repository = repository;
    this.config = config;
    this.loginFailures = new RateLimiter(config.rateLimits.loginFailuresPerEmail);
  }

  metadata() {
    return {
      issuer: this.config.publicUrl,
      authorization_endpoint: `${this.config.publicUrl}/oauth/authorize`,
      token_endpoint: `${this.config.publicUrl}/oauth/token`,
      registration_endpoint: `${this.config.publicUrl}/oauth/register`,
      revocation_endpoint: `${this.config.publicUrl}/oauth/revoke`,
      revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: [...ALLOWED_SCOPES],
    };
  }

  protectedResourceMetadata(resourcePath = "/mcp") {
    return {
      resource: `${this.config.publicUrl}${resourcePath}`,
      authorization_servers: [this.config.publicUrl],
      bearer_methods_supported: ["header"],
      scopes_supported: [...ALLOWED_SCOPES],
    };
  }

  // LLM_MESH_ALLOWED_REDIRECT_URIS ties an installation to its provider's connector callback.
  // Entries ending in "*" are prefixes; an empty list accepts every valid redirect URI.
  redirectAllowed(uri) {
    const rules = this.config.allowedRedirectUris;
    if (rules.length === 0) return true;
    return rules.some((rule) => (rule.endsWith("*") ? String(uri).startsWith(rule.slice(0, -1)) : uri === rule));
  }

  validateAuthorizationParams(params) {
    const client = this.repository.getOAuthClient(params.client_id);
    if (!client) throw new Error("Unknown OAuth client");
    if (params.response_type !== "code") throw new Error("Only response_type=code is supported");
    if (!client.redirectUris.includes(params.redirect_uri)) throw new Error("redirect_uri is not registered");
    if (!this.redirectAllowed(params.redirect_uri)) throw new Error("This installation does not accept this connector");
    if (params.code_challenge_method !== "S256" || !params.code_challenge) throw new Error("PKCE with S256 is required");
    params.scope = normalizeScope(params.scope);
    return client;
  }

  completeAuthorization(params, user) {
    const client = this.validateAuthorizationParams(params);
    const code = this.repository.createAuthorizationCode({
      clientId: client.client_id,
      userId: user.id,
      redirectUri: params.redirect_uri,
      scope: params.scope,
      codeChallenge: params.code_challenge,
    });
    const destination = new URL(params.redirect_uri);
    destination.searchParams.set("code", code);
    if (params.state) destination.searchParams.set("state", params.state);
    return destination.toString();
  }

  async handleRegister(request, response) {
    const body = await readJson(request);
    const redirectUris = body.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.some((uri) => !validRedirectUri(uri))) {
      return sendJson(response, 400, { error: "invalid_client_metadata", error_description: "Valid HTTPS or loopback redirect_uris are required" });
    }
    if (redirectUris.some((uri) => !this.redirectAllowed(uri))) {
      return sendJson(response, 400, { error: "invalid_redirect_uri", error_description: "This installation accepts connectors only from its configured provider" });
    }
    const method = body.token_endpoint_auth_method ?? "none";
    if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) {
      return sendJson(response, 400, { error: "invalid_client_metadata", error_description: "Unsupported token_endpoint_auth_method" });
    }
    const registered = this.repository.registerOAuthClient({
      clientName: String(body.client_name || "MCP client").slice(0, 120),
      redirectUris,
      tokenEndpointAuthMethod: method,
    });
    return sendJson(response, 201, {
      client_id: registered.clientId,
      ...(registered.clientSecret ? { client_secret: registered.clientSecret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: String(body.client_name || "MCP client").slice(0, 120),
      redirect_uris: redirectUris,
      token_endpoint_auth_method: method,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    });
  }

  async handleAuthorizeGet(url, response) {
    const params = Object.fromEntries(url.searchParams);
    try {
      const client = this.validateAuthorizationParams(params);
      return sendHtml(response, 200, renderAuthorization(client, params, { allowSignup: this.config.allowSignup }), authorizeCsp(params.redirect_uri));
    } catch (error) {
      return sendHtml(response, 400, page("Invalid authorization request", `<h1>Invalid request</h1><p class="error">${escapeHtml(error.message)}</p>`));
    }
  }

  async handleAuthorizePost(request, response, signup = false) {
    const form = await readForm(request);
    try {
      const client = this.validateAuthorizationParams(form);
      let user;
      if (signup) {
        if (!this.config.allowSignup) throw new Error("Account creation is disabled");
        user = this.repository.createUser(form.email, form.password);
      } else {
        // Repeated failures lock the email for the window, even if the next password is correct.
        const emailKey = String(form.email ?? "").trim().toLowerCase();
        const locked = this.loginFailures.check(emailKey);
        if (!locked.allowed) return sendRateLimitedPage(response, locked.retryAfterSeconds);
        user = this.repository.authenticateUser(form.email, form.password);
        if (!user) {
          this.loginFailures.consume(emailKey);
          throw new Error("Invalid email or password");
        }
        this.loginFailures.reset(emailKey);
      }
      return redirect(response, this.completeAuthorization(form, user));
    } catch (error) {
      const client = this.repository.getOAuthClient(form.client_id) ?? { client_name: "MCP client" };
      return sendHtml(response, 400, renderAuthorization(client, form, { allowSignup: this.config.allowSignup, error: error.message }), authorizeCsp(form.redirect_uri));
    }
  }

  validateClient(request, form) {
    const basic = parseBasicAuthorization(request);
    const clientId = basic.clientId || form.client_id;
    const clientSecret = basic.clientSecret || form.client_secret;
    const client = this.repository.getOAuthClient(clientId);
    if (!client) return null;
    if (client.token_endpoint_auth_method === "none") return client;
    return clientSecret && client.client_secret_hash && safeEqual(hashToken(clientSecret), client.client_secret_hash) ? client : null;
  }

  async handleToken(request, response) {
    const form = await readForm(request);
    const client = this.validateClient(request, form);
    if (!client) return sendJson(response, 401, { error: "invalid_client" });

    if (form.grant_type === "authorization_code") {
      const code = this.repository.consumeAuthorizationCode(form.code);
      if (!code || code.client_id !== client.client_id || code.redirect_uri !== form.redirect_uri || !form.code_verifier) {
        return sendJson(response, 400, { error: "invalid_grant" });
      }
      if (!safeEqual(pkceChallenge(form.code_verifier), code.code_challenge)) {
        return sendJson(response, 400, { error: "invalid_grant", error_description: "PKCE verification failed" });
      }
      return this.sendTokenPair(response, this.repository.issueTokenPair({ clientId: client.client_id, userId: code.user_id, scope: code.scope }));
    }

    if (form.grant_type === "refresh_token") {
      const refresh = this.repository.consumeRefreshToken(form.refresh_token, client.client_id);
      if (!refresh) return sendJson(response, 400, { error: "invalid_grant" });
      return this.sendTokenPair(response, this.repository.issueTokenPair({ clientId: client.client_id, userId: refresh.user_id, scope: refresh.scope }));
    }

    return sendJson(response, 400, { error: "unsupported_grant_type" });
  }

  // RFC 7009 token revocation. The response is 200 even for unknown tokens, so it reveals nothing.
  async handleRevoke(request, response) {
    const form = await readForm(request);
    const client = this.validateClient(request, form);
    if (!client) return sendJson(response, 401, { error: "invalid_client" });
    if (!form.token) return sendJson(response, 400, { error: "invalid_request", error_description: "token is required" });
    this.repository.revokeToken(form.token, client.client_id);
    return sendJson(response, 200, {});
  }

  sendTokenPair(response, pair) {
    return sendJson(response, 200, {
      access_token: pair.accessToken,
      refresh_token: pair.refreshToken,
      token_type: "Bearer",
      expires_in: pair.expiresIn,
      scope: pair.scope,
    });
  }
}
