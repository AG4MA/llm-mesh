import path from "node:path";

function asBoolean(value, fallback = false) {
  if (value === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

function asPositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function getConfig(overrides = {}) {
  const host = overrides.host ?? process.env.LLM_MESH_HOST ?? "127.0.0.1";
  const port = overrides.port ?? asPositiveInteger(process.env.LLM_MESH_PORT, 8787);
  const publicUrl = (overrides.publicUrl ?? process.env.LLM_MESH_PUBLIC_URL ?? `http://${host}:${port}`).replace(/\/$/, "");

  const databaseValue = overrides.databasePath ?? process.env.LLM_MESH_DATABASE ?? "./data/mesh.db";

  return {
    host,
    port,
    publicUrl,
    databasePath: databaseValue === ":memory:" ? databaseValue : path.resolve(databaseValue),
    allowSignup: overrides.allowSignup ?? asBoolean(process.env.LLM_MESH_ALLOW_SIGNUP, false),
    devBypassAuth: overrides.devBypassAuth ?? asBoolean(process.env.LLM_MESH_DEV_BYPASS_AUTH, false),
    accessTokenTtlSeconds: overrides.accessTokenTtlSeconds ?? asPositiveInteger(process.env.LLM_MESH_ACCESS_TOKEN_TTL_SECONDS, 3600),
    refreshTokenTtlSeconds: overrides.refreshTokenTtlSeconds ?? asPositiveInteger(process.env.LLM_MESH_REFRESH_TOKEN_TTL_SECONDS, 2_592_000),
    presenceTtlSeconds: overrides.presenceTtlSeconds ?? 90,
    maxWaitSeconds: overrides.maxWaitSeconds ?? 25,
    maxMessageLength: overrides.maxMessageLength ?? 20_000,
  };
}
