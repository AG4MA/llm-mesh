import { mcpRequest, normalizeBaseUrl, sanitizeCapture, unwrapMcpResponse } from "./lib/core.js";

const SETTINGS_KEY = "meshSettings";
const AUTH_KEY = "meshAuth";
const MENU_ID = "llm-mesh-capture";

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: "Invia contesto a LLM Mesh",
      contexts: ["page", "selection", "link", "image", "video", "audio"],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab?.id) return;
  const capture = sanitizeCapture({
    source: "context-menu",
    kind: info.selectionText ? "selection" : info.linkUrl ? "link" : info.mediaType || "page",
    title: tab.title || "",
    pageUrl: info.pageUrl || tab.url || "",
    selection: info.selectionText || "",
    linkUrl: info.linkUrl || "",
    mediaUrl: info.srcUrl || "",
    capturedAt: new Date().toISOString(),
  });
  await chrome.storage.session.set({ [`meshCapture:${tab.id}`]: capture });
  chrome.runtime.sendMessage({ type: "CAPTURE_UPDATED", tabId: tab.id, capture }).catch(() => {});
});

async function getSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return { baseUrl: "http://127.0.0.1:8787", ...(stored[SETTINGS_KEY] || {}) };
}

async function setSettings(input) {
  const settings = { baseUrl: normalizeBaseUrl(input.baseUrl) };
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  const current = (await chrome.storage.session.get(AUTH_KEY))[AUTH_KEY];
  if (current?.baseUrl !== settings.baseUrl) await chrome.storage.session.remove(AUTH_KEY);
  return settings;
}

async function getAuth() {
  return (await chrome.storage.session.get(AUTH_KEY))[AUTH_KEY] || null;
}

async function setAuth(auth) {
  await chrome.storage.session.set({ [AUTH_KEY]: auth });
  return auth;
}

function base64Url(bytes) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function randomValue(bytes = 32) {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function sha256(value) {
  return base64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

async function rpc(baseUrl, payload, accessToken = "") {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "mcp-protocol-version": "2025-06-18",
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify(payload),
  });
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

async function registerClient(baseUrl, redirectUri) {
  const key = `meshClient:${baseUrl}`;
  const stored = await chrome.storage.local.get(key);
  if (stored[key]?.clientId && stored[key]?.redirectUri === redirectUri) return stored[key];
  const response = await fetch(`${baseUrl}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "LLM Mesh DevTools",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
    }),
  });
  const result = await response.json();
  if (!response.ok || !result.client_id) throw new Error(result.error_description || "OAuth client registration failed.");
  const client = { clientId: result.client_id, redirectUri };
  await chrome.storage.local.set({ [key]: client });
  return client;
}

async function authorize(baseUrl) {
  const metadataResponse = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
  const metadata = await metadataResponse.json();
  if (!metadataResponse.ok || !metadata.authorization_endpoint || !metadata.token_endpoint) throw new Error("OAuth metadata is unavailable.");
  const redirectUri = chrome.identity.getRedirectURL("oauth2");
  const client = await registerClient(baseUrl, redirectUri);
  const verifier = randomValue(48);
  const state = randomValue(24);
  const authorization = new URL(metadata.authorization_endpoint);
  authorization.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "mesh:read mesh:write",
    state,
    code_challenge: await sha256(verifier),
    code_challenge_method: "S256",
    resource: `${baseUrl}/mcp`,
  });
  const callbackUrl = await chrome.identity.launchWebAuthFlow({ url: authorization.toString(), interactive: true });
  if (!callbackUrl) throw new Error("Authorization was cancelled.");
  const callback = new URL(callbackUrl);
  if (callback.searchParams.get("state") !== state) throw new Error("OAuth state validation failed.");
  if (callback.searchParams.get("error")) throw new Error(callback.searchParams.get("error_description") || callback.searchParams.get("error"));
  const code = callback.searchParams.get("code");
  if (!code) throw new Error("The authorization response did not contain a code.");
  const tokenResponse = await fetch(metadata.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: client.clientId,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  const token = await tokenResponse.json();
  if (!tokenResponse.ok || !token.access_token) throw new Error(token.error_description || token.error || "Token exchange failed.");
  return setAuth({
    mode: "oauth",
    baseUrl,
    clientId: client.clientId,
    redirectUri,
    tokenEndpoint: metadata.token_endpoint,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: Date.now() + Number(token.expires_in || 3600) * 1000,
  });
}

async function refresh(auth) {
  if (!auth?.refreshToken) throw new Error("Reconnect LLM Mesh to continue.");
  const response = await fetch(auth.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: auth.clientId, refresh_token: auth.refreshToken }),
  });
  const token = await response.json();
  if (!response.ok || !token.access_token) throw new Error(token.error_description || token.error || "Token refresh failed.");
  return setAuth({
    ...auth,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: Date.now() + Number(token.expires_in || 3600) * 1000,
  });
}

async function connect() {
  const { baseUrl } = await getSettings();
  const initialization = { jsonrpc: "2.0", id: crypto.randomUUID(), method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "llm-mesh-devtools", version: "0.1.0" } } };
  const anonymous = await rpc(baseUrl, initialization);
  if (anonymous.response.ok && anonymous.body?.result) return setAuth({ mode: "bypass", baseUrl });
  if (anonymous.response.status !== 401) throw new Error(anonymous.body?.message || "Cannot connect to the gateway.");
  const auth = await authorize(baseUrl);
  const authenticated = await rpc(baseUrl, initialization, auth.accessToken);
  if (!authenticated.response.ok || !authenticated.body?.result) throw new Error("The authenticated MCP handshake failed.");
  return auth;
}

async function callTool(name, args) {
  const { baseUrl } = await getSettings();
  let auth = await getAuth();
  if (!auth || auth.baseUrl !== baseUrl) throw new Error("Connect LLM Mesh first.");
  if (auth.mode === "oauth" && auth.expiresAt <= Date.now() + 15_000) auth = await refresh(auth);
  let result = await rpc(baseUrl, mcpRequest(name, args), auth.mode === "oauth" ? auth.accessToken : "");
  if (result.response.status === 401 && auth.mode === "oauth") {
    auth = await refresh(auth);
    result = await rpc(baseUrl, mcpRequest(name, args), auth.accessToken);
  }
  if (!result.response.ok) throw new Error(result.body?.message || `Gateway request failed (${result.response.status}).`);
  return unwrapMcpResponse(result.body);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    switch (message.type) {
      case "GET_SETTINGS": return { ok: true, settings: await getSettings(), auth: await getAuth() };
      case "SET_SETTINGS": return { ok: true, settings: await setSettings(message.settings) };
      case "CONNECT": return { ok: true, auth: await connect() };
      case "DISCONNECT": await chrome.storage.session.remove(AUTH_KEY); return { ok: true };
      case "MCP_CALL": return { ok: true, result: await callTool(message.name, message.args || {}) };
      default: throw new Error("Unknown extension request.");
    }
  })().then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});
