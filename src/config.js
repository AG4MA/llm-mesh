import path from "node:path";
import { DEFAULT_RATE_LIMITS } from "./ratelimit.js";

function asBoolean(value, fallback = false) {
  if (value === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function asPositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function normalizeOrigin(value) {
  const trimmed = String(value).trim().replace(/\/+$/, "");
  if (/^https?:\/\//i.test(trimmed)) return new URL(trimmed).origin;
  return trimmed;
}

const PROVIDERS = ["gpt", "claude", "gemini", "other"];

function asList(value) {
  const list = Array.isArray(value) ? value : String(value ?? "").split(",");
  return list.map((entry) => String(entry).trim()).filter(Boolean);
}

function asProviderList(value) {
  const list = asList(value).map((entry) => entry.toLowerCase());
  if (list.length === 0) return [...PROVIDERS];
  const unknown = list.filter((entry) => !PROVIDERS.includes(entry));
  if (unknown.length > 0) throw new Error(`LLM_MESH_ALLOWED_PROVIDERS contains unknown providers: ${unknown.join(", ")}`);
  return list;
}

function asOriginList(value) {
  const list = Array.isArray(value) ? value : String(value ?? "").split(",");
  return list.map((entry) => String(entry).trim()).filter(Boolean).map(normalizeOrigin);
}

export function getConfig(overrides = {}) {
  const host = overrides.host ?? process.env.LLM_MESH_HOST ?? "127.0.0.1";
  const port = overrides.port ?? asPositiveInteger(process.env.LLM_MESH_PORT, 8787);
  const publicUrl = (overrides.publicUrl ?? process.env.LLM_MESH_PUBLIC_URL ?? `http://${host}:${port}`).replace(/\/$/, "");
  const devBypassAuth = overrides.devBypassAuth ?? asBoolean(process.env.LLM_MESH_DEV_BYPASS_AUTH, false);
  if (devBypassAuth && !LOOPBACK_HOSTS.has(String(host).toLowerCase())) {
    throw new Error("LLM_MESH_DEV_BYPASS_AUTH is allowed only when LLM_MESH_HOST is a loopback address");
  }

  const databaseValue = overrides.databasePath ?? process.env.LLM_MESH_DATABASE ?? "./data/mesh.db";

  return {
    host,
    port,
    publicUrl,
    databasePath: databaseValue === ":memory:" ? databaseValue : path.resolve(databaseValue),
    allowSignup: overrides.allowSignup ?? asBoolean(process.env.LLM_MESH_ALLOW_SIGNUP, false),
    devBypassAuth,
    allowedOrigins: asOriginList(overrides.allowedOrigins ?? process.env.LLM_MESH_ALLOWED_ORIGINS),
    allowedProviders: asProviderList(overrides.allowedProviders ?? process.env.LLM_MESH_ALLOWED_PROVIDERS),
    allowedRedirectUris: asList(overrides.allowedRedirectUris ?? process.env.LLM_MESH_ALLOWED_REDIRECT_URIS),
    defaultAgentVisibility: (overrides.defaultAgentVisibility ?? process.env.LLM_MESH_DEFAULT_AGENT_VISIBILITY ?? "private") === "colleagues" ? "colleagues" : "private",
    requestLogging: overrides.requestLogging ?? asBoolean(process.env.LLM_MESH_REQUEST_LOG, false),
    trustProxy: overrides.trustProxy ?? asBoolean(process.env.LLM_MESH_TRUST_PROXY, false),
    rateLimits: { ...DEFAULT_RATE_LIMITS, ...overrides.rateLimits },
    accessTokenTtlSeconds: overrides.accessTokenTtlSeconds ?? asPositiveInteger(process.env.LLM_MESH_ACCESS_TOKEN_TTL_SECONDS, 3600),
    refreshTokenTtlSeconds: overrides.refreshTokenTtlSeconds ?? asPositiveInteger(process.env.LLM_MESH_REFRESH_TOKEN_TTL_SECONDS, 2_592_000),
    pendingSessionTtlSeconds: overrides.pendingSessionTtlSeconds ?? asPositiveInteger(process.env.LLM_MESH_PENDING_SESSION_TTL_SECONDS, 86_400),
    questionTtlSeconds: overrides.questionTtlSeconds ?? asPositiveInteger(process.env.LLM_MESH_QUESTION_TTL_SECONDS, 604_800),
    // Short limits keep every hand-over cheap in tokens: a question travels with the summary only.
    maxQuestionLength: overrides.maxQuestionLength ?? asPositiveInteger(process.env.LLM_MESH_MAX_QUESTION_CHARS, 2_000),
    maxAnswerLength: overrides.maxAnswerLength ?? asPositiveInteger(process.env.LLM_MESH_MAX_ANSWER_CHARS, 4_000),
    maxSummaryLength: overrides.maxSummaryLength ?? asPositiveInteger(process.env.LLM_MESH_MAX_SUMMARY_CHARS, 800),
    threadHistoryLimit: overrides.threadHistoryLimit ?? 5,
    presenceTtlSeconds: overrides.presenceTtlSeconds ?? 90,
    maxWaitSeconds: overrides.maxWaitSeconds ?? 25,
    maxMessageLength: overrides.maxMessageLength ?? 20_000,
    slimMaxMsgChars: overrides.slimMaxMsgChars ?? asPositiveInteger(process.env.LLM_MESH_SLIM_MAX_MSG_CHARS, 1_200),
    slimMaxStateChars: overrides.slimMaxStateChars ?? asPositiveInteger(process.env.LLM_MESH_SLIM_MAX_STATE_CHARS, 1_500),
    slimPresenceTtlSeconds: overrides.slimPresenceTtlSeconds ?? asPositiveInteger(process.env.LLM_MESH_SLIM_PRESENCE_TTL_SECONDS, 600),
    localWake: overrides.localWake ?? asBoolean(process.env.LLM_MESH_LOCAL_WAKE, false),
    wakeTimeoutSeconds: overrides.wakeTimeoutSeconds ?? asPositiveInteger(process.env.LLM_MESH_WAKE_TIMEOUT_SECONDS, 60),
    wakeExecTimeoutSeconds: overrides.wakeExecTimeoutSeconds ?? asPositiveInteger(process.env.LLM_MESH_WAKE_EXEC_TIMEOUT_SECONDS, 600),
    codexBin: overrides.codexBin ?? process.env.LLM_MESH_CODEX_BIN ?? "",
    agyBin: overrides.agyBin ?? process.env.LLM_MESH_AGY_BIN ?? "",
    claudeBin: overrides.claudeBin ?? process.env.LLM_MESH_CLAUDE_BIN ?? "",
    wakeRunner: overrides.wakeRunner ?? null,
    codexSessionsDir: overrides.codexSessionsDir ?? null,
    claudeSessionsDir: overrides.claudeSessionsDir ?? null,
  };
}
