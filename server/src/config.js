import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, "..", "..");

function toInt(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : fallback;
}

function toFloat(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toBool(value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "boolean") return value;
  return !["false", "0", "off", "no"].includes(String(value).toLowerCase());
}

export function createConfig(overrides = {}) {
  const env = process.env;
  const appId = (overrides.appId ?? env.WECHAT_APPID ?? "").trim();
  const appSecret = (overrides.appSecret ?? env.WECHAT_SECRET ?? "").trim();
  const wechatEnabled = Boolean(appId && appSecret) && !overrides.forceDevMode;
  const devMode = overrides.devMode ?? toBool(env.DEV_MODE, !wechatEnabled);

  const host = overrides.host ?? env.HOST ?? "127.0.0.1";
  const port = toInt(overrides.port ?? env.PORT, 3000);
  const derivedBase = `http://${host === "0.0.0.0" ? "localhost" : host}:${port}`;
  const publicBaseUrl = String(overrides.publicBaseUrl ?? env.PUBLIC_BASE_URL ?? derivedBase).replace(/\/+$/, "");
  const dataDir = path.resolve(overrides.dataDir ?? env.DATA_DIR ?? path.join(PROJECT_ROOT, "data"));

  const gameDefaults = {
    countdownMs: toInt(env.GAME_COUNTDOWN_MS, 3000),
    durationMs: toInt(env.GAME_DURATION_MS, 35000),
    targetProgress: toFloat(env.GAME_TARGET_PROGRESS, 100),
    refillPerSec: toFloat(env.GAME_REFILL_PER_SEC, 8),
    bucketCapacity: toFloat(env.GAME_BUCKET_CAPACITY, 2),
    maxPlayers: 8,
    minPlayers: 2,
    tickMs: 50,
    broadcastMs: 100,
    persistMs: 500,
  };

  return {
    version: "1.0.0",
    host,
    port,
    publicBaseUrl,
    dataDir,
    dbPath: overrides.dbPath ?? env.DB_PATH ?? path.join(dataDir, "shake-party.sqlite"),
    devMode,
    allowSelfHost: overrides.allowSelfHost ?? toBool(env.ALLOW_SELF_HOST, true),
    maxRoomMembers: toInt(overrides.maxRoomMembers ?? env.MAX_ROOM_MEMBERS, 100),
    roomTtlMs: toInt(overrides.roomTtlMs ?? env.ROOM_TTL_MS, 24 * 60 * 60 * 1000),
    drawDurationMs: toInt(overrides.drawDurationMs ?? env.DRAW_DURATION_MS, 7000),
    drawGroupExtraMs: toInt(overrides.drawGroupExtraMs ?? env.DRAW_GROUP_EXTRA_MS, 4000),
    sessionTtlMs: toInt(overrides.sessionTtlMs, 30 * 24 * 60 * 60 * 1000),
    wsTicketTtlMs: 60 * 1000,
    expireSweepMs: toInt(overrides.expireSweepMs, 60 * 1000),
    wechat: {
      enabled: wechatEnabled,
      appId,
      appSecret,
      envVersion: (overrides.wechatEnvVersion ?? env.WECHAT_ENV_VERSION ?? "release").trim(),
      joinPage: "pages/join/join",
    },
    game: { ...gameDefaults, ...(overrides.game ?? {}) },
    logLevel: overrides.logLevel ?? env.LOG_LEVEL ?? "info",
  };
}
