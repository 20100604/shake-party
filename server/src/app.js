import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import QRCode from "qrcode";

import { createConfig, PROJECT_ROOT } from "./config.js";
import { openDatabase, parseJson, tx } from "./db.js";
import { planDraw, RULE_TYPES } from "./draw-core.js";
import { GameEngine } from "./game-engine.js";
import { AppError, fail, getBearerToken, readJsonBody, sendError, sendJson } from "./http-utils.js";
import { RoomHub } from "./room-hub.js";
import { WechatClient, WechatError } from "./wechat.js";

const ROOM_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const AVATAR_URL_RE = /^\/uploads\/avatars\/[a-f0-9]{64}\.(png|jpg|webp)$/;
const DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const GAME_TYPES = new Set(["horse", "tree"]);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

function randomId(prefix) {
  return `${prefix}_${crypto.randomUUID()}`;
}

function newToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("hex");
}

function isLoopbackUrl(value) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "localhost" || host === "::1" || host === "[::1]" || /^127\./.test(host);
  } catch {
    return false;
  }
}

function charLength(value) {
  return Array.from(value).length;
}

function cleanText(value, { min = 0, max = 200, field = "文本" } = {}) {
  if (typeof value !== "string") fail(400, "INVALID_INPUT", `${field}格式不正确`);
  const text = value.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  const length = charLength(text);
  if (length < min) fail(400, "INVALID_INPUT", `${field}不能为空`);
  if (length > max) fail(400, "INVALID_INPUT", `${field}不能超过 ${max} 个字符`);
  return text;
}

function validateNickname(value) {
  return cleanText(value, { min: 1, max: 16, field: "昵称" });
}

function validateTitle(value) {
  return cleanText(value, { min: 1, max: 40, field: "活动名称" });
}

function normalizeRuleType(value, fallback = "once_per_event") {
  if (value === undefined || value === null) return fallback;
  if (!RULE_TYPES.includes(value)) fail(400, "INVALID_RULE", "抽奖资格规则不合法");
  return value;
}

function normalizeSettings(input = {}, base = { ruleType: "once_per_event", hostEligible: true }) {
  const out = { ...base };
  if (input.ruleType !== undefined) out.ruleType = normalizeRuleType(input.ruleType, base.ruleType);
  if (input.hostEligible !== undefined) {
    if (typeof input.hostEligible !== "boolean") fail(400, "INVALID_INPUT", "hostEligible 必须是布尔值");
    out.hostEligible = input.hostEligible;
  }
  return out;
}

function validatePrizeInput(input) {
  if (!input || typeof input !== "object") fail(400, "INVALID_PRIZE", "奖品信息格式不正确");
  const name = cleanText(input.name, { min: 1, max: 30, field: "奖品名称" });
  const description = input.description === undefined ? "" : cleanText(input.description, { min: 0, max: 200, field: "奖品说明" });
  const quantity = Number(input.quantity);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
    fail(400, "INVALID_PRIZE", "奖品数量必须是 1–999 的整数");
  }
  return { name, description, quantity };
}

function validatePrizeList(input) {
  if (input === undefined) return [];
  if (!Array.isArray(input)) fail(400, "INVALID_PRIZE", "prizes 必须是数组");
  if (input.length > 20) fail(400, "INVALID_PRIZE", "单个活动最多配置 20 种奖品");
  return input.map(validatePrizeInput);
}

async function serveStatic(req, res, url, config) {
  if (!["GET", "HEAD"].includes(req.method)) fail(405, "METHOD_NOT_ALLOWED", "不支持的请求方法");
  const pathname = url.pathname;
  if (pathname === "/" || pathname === "/demo") {
    res.writeHead(302, { Location: "/demo/" + url.search });
    res.end();
    return;
  }
  if (pathname === "/favicon.ico") {
    res.writeHead(204);
    res.end();
    return;
  }
  let baseDir;
  let rel;
  if (pathname.startsWith("/demo/")) {
    baseDir = path.join(PROJECT_ROOT, "server", "public", "demo");
    rel = pathname.slice("/demo/".length) || "index.html";
  } else if (pathname.startsWith("/uploads/")) {
    baseDir = path.join(config.dataDir, "uploads");
    rel = pathname.slice("/uploads/".length);
  } else {
    fail(404, "NOT_FOUND", "页面不存在");
  }
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    fail(400, "BAD_PATH", "路径格式不正确");
  }
  const full = path.resolve(baseDir, decoded);
  if (full !== baseDir && !full.startsWith(baseDir + path.sep)) fail(404, "NOT_FOUND", "文件不存在");
  let stat;
  try {
    stat = await fs.promises.stat(full);
  } catch {
    fail(404, "NOT_FOUND", "文件不存在");
  }
  if (!stat.isFile()) fail(404, "NOT_FOUND", "文件不存在");
  const data = await fs.promises.readFile(full);
  const ext = path.extname(full).toLowerCase();
  res.writeHead(200, {
    "content-type": MIME_TYPES[ext] || "application/octet-stream",
    "content-length": data.length,
    "cache-control": pathname.startsWith("/uploads/") ? "public, max-age=3600" : "no-cache",
    "x-content-type-options": "nosniff",
  });
  if (req.method === "HEAD") res.end();
  else res.end(data);
}

export function createApp(overrides = {}) {
  const config = createConfig(overrides);
  const db = openDatabase(config);
  const wechat = new WechatClient({
    appId: config.wechat.appId,
    appSecret: config.wechat.appSecret,
    envVersion: config.wechat.envVersion,
    joinPage: config.wechat.joinPage,
  });
  const drawTimers = new Map();
  const qrCache = new Map();
  const routes = [];
  let hub = null;
  let server = null;
  let ticker = null;
  let sweeper = null;
  let closed = false;

  function log(...args) {
    if (config.logLevel !== "silent") console.log(...args);
  }

  // ----------------------------------------------------------------------
  // Auth / users
  // ----------------------------------------------------------------------
  function publicUser(row) {
    return {
      id: row.id,
      nickname: row.nickname,
      avatarUrl: row.avatarUrl || row.avatar_url || null,
      canHost: Boolean(row.canHost ?? row.can_host),
    };
  }

  function createSession(userId) {
    const token = newToken(32);
    const ts = Date.now();
    db.prepare("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?,?,?,?)").run(
      token,
      userId,
      ts,
      ts + config.sessionTtlMs,
    );
    return token;
  }

  function requireAuth(ctx) {
    if (ctx.user) return ctx.user;
    const token = getBearerToken(ctx.req);
    if (!token) fail(401, "UNAUTHENTICATED", "请先登录");
    const row = db
      .prepare(
        `SELECT s.expires_at, u.id, u.openid, u.nickname, u.avatar_url, u.can_host
         FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
      )
      .get(token);
    if (!row) fail(401, "UNAUTHENTICATED", "登录已失效，请重新登录");
    if (Number(row.expires_at) <= Date.now()) {
      db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
      fail(401, "UNAUTHENTICATED", "登录已过期，请重新登录");
    }
    ctx.user = {
      id: row.id,
      openid: row.openid,
      nickname: row.nickname,
      avatarUrl: row.avatar_url || null,
      canHost: Boolean(row.can_host),
      token,
    };
    return ctx.user;
  }

  function getUserById(id) {
    return db.prepare("SELECT * FROM users WHERE id = ?").get(id) || null;
  }

  function upsertWechatUser({ openid, nickname }) {
    let user = db.prepare("SELECT * FROM users WHERE openid = ?").get(openid);
    if (!user) {
      const id = randomId("usr");
      const ts = Date.now();
      db.prepare("INSERT INTO users (id, openid, nickname, avatar_url, can_host, created_at) VALUES (?,?,?,?,?,?)").run(
        id,
        openid,
        nickname || "微信用户",
        null,
        config.allowSelfHost ? 1 : 0,
        ts,
      );
      user = getUserById(id);
    }
    return user;
  }

  // ----------------------------------------------------------------------
  // Room helpers
  // ----------------------------------------------------------------------
  function getRoomById(id) {
    return db.prepare("SELECT * FROM rooms WHERE id = ?").get(id) || null;
  }

  function requireRoom(id) {
    const room = getRoomById(id);
    if (!room) fail(404, "ROOM_NOT_FOUND", "活动房间不存在");
    return room;
  }

  function findRoomByCode(rawCode) {
    const code = String(rawCode || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(code)) return null;
    return db.prepare("SELECT * FROM rooms WHERE code = ?").get(code) || null;
  }

  function requireRoomByCode(rawCode) {
    const room = findRoomByCode(rawCode);
    if (!room) fail(404, "ROOM_NOT_FOUND", "房间码无效或活动已结束");
    return room;
  }

  function generateUniqueRoomCode() {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      let code = "";
      for (let i = 0; i < 8; i += 1) code += ROOM_CODE_ALPHABET[crypto.randomInt(ROOM_CODE_ALPHABET.length)];
      if (!db.prepare("SELECT 1 AS x FROM rooms WHERE code = ?").get(code)) return code;
    }
    fail(500, "CODE_GENERATION_FAILED", "房间码生成失败，请重试");
  }

  function settingsFromRoom(room) {
    return normalizeSettings(parseJson(room.settings_json, {}) || {});
  }

  function publicRoom(room) {
    return {
      id: room.id,
      code: room.code,
      title: room.title,
      status: room.status,
      allowJoin: Boolean(room.allow_join),
      settings: settingsFromRoom(room),
      createdAt: room.created_at,
      openedAt: room.opened_at || null,
      endedAt: room.ended_at || null,
      expiresAt: room.expires_at,
    };
  }

  function publicPrize(row) {
    return {
      id: row.id,
      name: row.name,
      description: row.description || "",
      totalQty: row.total_qty,
      remainingQty: row.remaining_qty,
      sortOrder: row.sort_order,
    };
  }

  function listPrizes(roomId) {
    return db
      .prepare("SELECT * FROM prizes WHERE room_id = ? ORDER BY sort_order ASC, created_at ASC")
      .all(roomId)
      .map(publicPrize);
  }

  function getMembership(roomId, userId) {
    return db.prepare("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?").get(roomId, userId) || null;
  }

  function requireActiveMember(roomId, user) {
    const member = getMembership(roomId, user.id);
    if (!member || member.status !== "active") fail(403, "NOT_MEMBER", "你不在该活动房间内");
    return member;
  }

  function assertHost(user, room) {
    if (room.host_user_id !== user.id) fail(403, "NOT_HOST", "只有房主可以执行此操作");
  }

  function publicMember(row, online = false) {
    return {
      id: row.id,
      role: row.role,
      displayName: row.display_name,
      avatarUrl: row.avatar_url || null,
      status: row.status,
      joinedAt: row.joined_at,
      online: Boolean(online),
    };
  }

  function listActiveMembers(roomId) {
    return db
      .prepare("SELECT * FROM room_members WHERE room_id = ? AND status = 'active' ORDER BY joined_at ASC, id ASC")
      .all(roomId);
  }

  function publicMembers(roomId) {
    return listActiveMembers(roomId).map((row) => publicMember(row, hub ? hub.isOnline(roomId, row.user_id) : false));
  }

  function audit(roomId, actorType, actorId, action, targetType = null, targetId = null, payload = null) {
    db.prepare(
      "INSERT INTO audit_logs (room_id, actor_type, actor_id, action, target_type, target_id, payload_json, created_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run(roomId || null, actorType, actorId || null, action, targetType, targetId, payload ? JSON.stringify(payload) : null, Date.now());
  }

  function broadcastRoom(roomId, type, payload) {
    hub?.broadcastRoom(roomId, type, payload);
  }

  function emitRoomUpdated(room, extra = {}) {
    if (!room) return;
    broadcastRoom(room.id, "room.updated", {
      room: publicRoom(room),
      prizes: listPrizes(room.id),
      ...extra,
    });
  }

  function idempotent(ctx, scope, fn) {
    const raw = ctx.req.headers["idempotency-key"];
    const key = Array.isArray(raw) ? raw[0] : raw;
    if (key !== undefined && (typeof key !== "string" || key.length < 8 || key.length > 128)) {
      fail(400, "INVALID_IDEMPOTENCY_KEY", "Idempotency-Key 长度应为 8–128 个字符");
    }
    if (!key) return fn();
    const userId = ctx.user.id;
    const existing = db
      .prepare("SELECT response_json, expires_at FROM idempotency_keys WHERE key = ? AND scope = ? AND user_id = ?")
      .get(key, scope, userId);
    if (existing && Number(existing.expires_at) > Date.now()) return parseJson(existing.response_json);
    const result = fn();
    db.prepare("INSERT OR REPLACE INTO idempotency_keys (key, scope, user_id, response_json, expires_at) VALUES (?,?,?,?,?)").run(
      key,
      scope,
      userId,
      JSON.stringify(result),
      Date.now() + 60 * 60 * 1000,
    );
    return result;
  }

  // ----------------------------------------------------------------------
  // Draw helpers
  // ----------------------------------------------------------------------
  function activeDrawRow(roomId) {
    return db.prepare("SELECT * FROM draws WHERE room_id = ? AND status = 'spinning'").get(roomId) || null;
  }

  function drawFromRow(row) {
    if (!row) return null;
    const payload = parseJson(row.payload_json, {}) || {};
    return {
      ...payload,
      id: row.id,
      roomId: row.room_id,
      prizeId: row.prize_id,
      ruleType: row.rule_type,
      candidateCount: row.candidate_count,
      status: row.status,
      startedAt: row.started_at,
      settleDueAt: row.settle_due_at,
      settledAt: row.settled_at || null,
      voidedAt: row.voided_at || null,
      voidReason: row.void_reason || null,
    };
  }

  function computeCandidates(room, prize, ruleType) {
    const settings = settingsFromRoom(room);
    let candidates = listActiveMembers(room.id);
    if (settings.hostEligible === false) candidates = candidates.filter((m) => m.role !== "host");
    if (ruleType === "once_per_event") {
      const won = new Set(
        db.prepare("SELECT winner_member_id FROM draws WHERE room_id = ? AND status = 'settled'").all(room.id).map((r) => r.winner_member_id),
      );
      candidates = candidates.filter((m) => !won.has(m.id));
    } else if (ruleType === "once_per_prize") {
      const won = new Set(
        db
          .prepare("SELECT winner_member_id FROM draws WHERE room_id = ? AND prize_id = ? AND status = 'settled'")
          .all(room.id, prize.id)
          .map((r) => r.winner_member_id),
      );
      candidates = candidates.filter((m) => !won.has(m.id));
    }
    return candidates.map((m) => ({
      id: m.id,
      displayName: m.display_name,
      avatarUrl: m.avatar_url || null,
    }));
  }

  function scheduleDrawSettlement(drawId, dueAt) {
    const old = drawTimers.get(drawId);
    if (old) clearTimeout(old);
    const delay = Math.max(0, Number(dueAt) - Date.now());
    const timer = setTimeout(() => {
      drawTimers.delete(drawId);
      try {
        settleDraw(drawId);
      } catch (err) {
        console.error("[draw] settle failed:", err);
      }
    }, delay);
    timer.unref?.();
    drawTimers.set(drawId, timer);
  }

  function settleDraw(drawId) {
    let event = null;
    tx(db, () => {
      const row = db.prepare("SELECT * FROM draws WHERE id = ?").get(drawId);
      if (!row || row.status !== "spinning") return;
      const ts = Date.now();
      const updated = db.prepare("UPDATE draws SET status = 'settled', settled_at = ? WHERE id = ? AND status = 'spinning'").run(ts, drawId);
      if (Number(updated.changes) !== 1) return;
      const payload = parseJson(row.payload_json, {}) || {};
      audit(row.room_id, "system", null, "draw.settled", "draw", drawId, { settledAt: ts });
      event = {
        drawId,
        roomId: row.room_id,
        prizeId: row.prize_id,
        prizeName: payload.prize?.name || "",
        winner: payload.winner || null,
        status: "settled",
        settledAt: ts,
        serverNow: ts,
      };
    });
    if (event) {
      const timer = drawTimers.get(drawId);
      if (timer) clearTimeout(timer);
      drawTimers.delete(drawId);
      broadcastRoom(event.roomId, "draw.settled", event);
    }
  }

  function recoverSpinningDraws() {
    const rows = db.prepare("SELECT * FROM draws WHERE status = 'spinning'").all();
    for (const row of rows) {
      if (Number(row.settle_due_at) <= Date.now()) settleDraw(row.id);
      else scheduleDrawSettlement(row.id, row.settle_due_at);
    }
  }

  // ----------------------------------------------------------------------
  // Game helpers
  // ----------------------------------------------------------------------
  const gameEngine = new GameEngine({
    rules: config.game,
    onBroadcast: (type, payload) => {
      if (!hub || !payload?.roomId) return;
      // 对外事件统一采用 { game: snapshot }，与 HTTP 触发的 game.lobby / game.countdown / game.finished(cancelled) 保持一致
      if (type === "game.running" || type === "game.finished") hub.broadcastRoom(payload.roomId, type, { game: payload });
      else hub.broadcastRoom(payload.roomId, type, payload);
    },
    onPersist: (gameId, players) => persistGamePlayers(gameId, players, false),
    onFinished: (payload) => finishGameInDb(payload),
  });

  function getGameRow(id) {
    return db.prepare("SELECT * FROM games WHERE id = ?").get(id) || null;
  }

  function requireGame(id) {
    const game = getGameRow(id);
    if (!game) fail(404, "GAME_NOT_FOUND", "小游戏不存在");
    return game;
  }

  function activeGameRow(roomId) {
    return db.prepare("SELECT * FROM games WHERE room_id = ? AND status IN ('lobby','countdown','running')").get(roomId) || null;
  }

  function persistGamePlayers(gameId, players, includeRanks = false) {
    const stmt = includeRanks
      ? db.prepare(
          "UPDATE game_participants SET progress = ?, finish_ms = ?, accepted_shakes = ?, anomaly_flags = ?, final_rank = ? WHERE game_id = ? AND member_id = ?",
        )
      : db.prepare("UPDATE game_participants SET progress = ?, finish_ms = ?, accepted_shakes = ?, anomaly_flags = ? WHERE game_id = ? AND member_id = ?");
    for (const p of players) {
      if (includeRanks) {
        stmt.run(Number(p.progress || 0), p.finishMs ?? null, p.acceptedShakes ?? 0, p.anomalyFlags ?? 0, p.finalRank ?? null, gameId, p.memberId);
      } else {
        stmt.run(Number(p.progress || 0), p.finishMs ?? null, p.acceptedShakes ?? 0, p.anomalyFlags ?? 0, gameId, p.memberId);
      }
    }
  }

  function finishGameInDb(payload) {
    tx(db, () => {
      const ts = payload.endedAt || Date.now();
      db.prepare("UPDATE games SET status = 'finished', ended_at = ? WHERE id = ? AND status IN ('countdown','running')").run(ts, payload.id);
      persistGamePlayers(payload.id, payload.participants, true);
      const game = getGameRow(payload.id);
      audit(game?.room_id || null, "system", null, "game.finished", "game", payload.id, {
        endedAt: ts,
        rankings: payload.participants.map((p) => ({ memberId: p.memberId, rank: p.finalRank, progress: p.progress, finishMs: p.finishMs })),
      });
    });
  }

  function buildGameSnapshot(gameId, now = Date.now()) {
    const game = getGameRow(gameId);
    if (!game) return null;
    const engineSnapshot = gameEngine.snapshot(gameId, now);
    if (engineSnapshot) return engineSnapshot;
    const parts = db
      .prepare(
        `SELECT gp.member_id, gp.slot_no, gp.progress, gp.finish_ms, gp.final_rank, gp.accepted_shakes, gp.anomaly_flags,
                rm.display_name, rm.avatar_url
         FROM game_participants gp JOIN room_members rm ON rm.id = gp.member_id
         WHERE gp.game_id = ? ORDER BY gp.slot_no ASC`,
      )
      .all(gameId);
    const rules = parseJson(game.config_json, {}) || {};
    return {
      id: game.id,
      roomId: game.room_id,
      type: game.type,
      status: game.status,
      maxPlayers: game.max_players,
      targetProgress: rules.targetProgress ?? config.game.targetProgress,
      countdownMs: rules.countdownMs ?? config.game.countdownMs,
      durationMs: game.starts_at && game.ends_at ? game.ends_at - game.starts_at : (rules.durationMs ?? config.game.durationMs),
      startsAt: game.starts_at || null,
      endsAt: game.ends_at || null,
      startedAt: game.starts_at || null,
      endedAt: game.ended_at || null,
      serverNow: now,
      participants: parts.map((p) => ({
        memberId: p.member_id,
        slotNo: p.slot_no,
        displayName: p.display_name,
        avatarUrl: p.avatar_url || null,
        progress: Number(p.progress || 0),
        finishMs: p.finish_ms ?? null,
        finalRank: p.final_rank ?? null,
      })),
    };
  }

  function recoverActiveGames() {
    const rows = db.prepare("SELECT * FROM games WHERE status IN ('countdown','running')").all();
    for (const game of rows) {
      const parts = db
        .prepare(
          `SELECT gp.member_id, gp.slot_no, gp.progress, gp.finish_ms, gp.final_rank, gp.accepted_shakes, gp.anomaly_flags,
                  rm.display_name, rm.avatar_url
           FROM game_participants gp JOIN room_members rm ON rm.id = gp.member_id
           WHERE gp.game_id = ? ORDER BY gp.slot_no ASC`,
        )
        .all(game.id);
      const rules = parseJson(game.config_json, {}) || {};
      gameEngine.addGame(
        {
          id: game.id,
          roomId: game.room_id,
          type: game.type,
          status: game.status,
          maxPlayers: game.max_players,
          startsAt: game.starts_at,
          endsAt: game.ends_at,
          rules,
        },
        parts.map((p) => ({
          memberId: p.member_id,
          slotNo: p.slot_no,
          displayName: p.display_name,
          avatarUrl: p.avatar_url || null,
          progress: p.progress,
          finishMs: p.finish_ms,
          finalRank: p.final_rank,
          acceptedShakes: p.accepted_shakes,
          anomalyFlags: p.anomaly_flags,
        })),
      );
    }
  }

  function cancelGameInternal(game, actorType, actorId) {
    if (!game || !["lobby", "countdown", "running"].includes(game.status)) return null;
    const ts = Date.now();
    const engineState = gameEngine.getState(game.id);
    const acceptedByMember = new Map();
    if (engineState) {
      for (const p of engineState.players) acceptedByMember.set(p.memberId, p.acceptedShakes || 0);
    }
    const engineSnap = engineState ? gameEngine.cancelGame(game.id, ts) : null;
    tx(db, () => {
      db.prepare("UPDATE games SET status = 'cancelled', ended_at = ? WHERE id = ? AND status IN ('lobby','countdown','running')").run(ts, game.id);
      if (engineSnap) {
        for (const p of engineSnap.participants) {
          db.prepare("UPDATE game_participants SET progress = ?, finish_ms = ?, final_rank = ?, accepted_shakes = ?, anomaly_flags = ? WHERE game_id = ? AND member_id = ?").run(
            p.progress ?? 0,
            p.finishMs ?? null,
            p.finalRank ?? null,
            acceptedByMember.get(p.memberId) ?? 0,
            0,
            game.id,
            p.memberId,
          );
        }
      }
      audit(game.room_id, actorType, actorId, "game.cancelled", "game", game.id, { endedAt: ts });
    });
    const finalSnap = buildGameSnapshot(game.id, ts);
    broadcastRoom(game.room_id, "game.finished", { game: finalSnap });
    return finalSnap;
  }

  // ----------------------------------------------------------------------
  // Snapshots
  // ----------------------------------------------------------------------
  function buildRoomSnapshot(roomId, viewerUserId = null) {
    const room = getRoomById(roomId);
    if (!room) fail(404, "ROOM_NOT_FOUND", "活动房间不存在");
    const members = publicMembers(roomId);
    const prizes = listPrizes(roomId);
    let activeStage = { type: "idle" };
    const drawRow = activeDrawRow(roomId);
    if (drawRow) {
      activeStage = { type: "draw", draw: drawFromRow(drawRow) };
    } else {
      const gameRow = activeGameRow(roomId);
      if (gameRow) activeStage = { type: "game", game: buildGameSnapshot(gameRow.id) };
    }
    let you = null;
    if (viewerUserId) {
      const membership = getMembership(roomId, viewerUserId);
      if (membership && membership.status === "active") you = { memberId: membership.id, role: membership.role };
    }
    return {
      room: publicRoom(room),
      members,
      prizes,
      activeStage,
      you,
      serverNow: Date.now(),
      maxMembers: config.maxRoomMembers,
    };
  }

  function buildDrawResult(row) {
    const d = drawFromRow(row);
    return {
      id: d.id,
      roomId: d.roomId,
      prizeId: row.prize_id,
      prize: d.prize || null,
      ruleType: d.ruleType,
      status: d.status,
      candidateCount: d.candidateCount,
      winner: d.winner || null,
      winningGroupIndex: row.winning_group_index ?? null,
      startedAt: d.startedAt,
      settleDueAt: d.settleDueAt,
      settledAt: d.settledAt,
      voidedAt: d.voidedAt,
      voidReason: d.voidReason,
      durationMs: d.durationMs,
    };
  }

  function buildGameResultSummary(gameId) {
    const snapshot = buildGameSnapshot(gameId);
    if (!snapshot) return null;
    return {
      id: snapshot.id,
      type: snapshot.type,
      status: snapshot.status,
      createdAt: null,
      startedAt: snapshot.startedAt,
      endedAt: snapshot.endedAt,
      participants: snapshot.participants.map((p) => ({
        memberId: p.memberId,
        slotNo: p.slotNo,
        displayName: p.displayName,
        avatarUrl: p.avatarUrl,
        finalRank: p.finalRank,
        progress: p.progress,
        finishMs: p.finishMs,
      })),
    };
  }

  function beginGameForRoom(room, user, type) {
    const ts = Date.now();
    const gameId = randomId("game");
    tx(db, () => {
      const current = getRoomById(room.id);
      if (current.status !== "open") fail(409, "ROOM_NOT_OPEN", "活动当前未开放");
      if (activeDrawRow(room.id) || activeGameRow(room.id)) fail(409, "ROOM_BUSY", "当前有抽奖或小游戏正在进行，请等待结束后再试");
      if (!GAME_TYPES.has(type)) fail(400, "INVALID_GAME_TYPE", "不支持的小游戏类型");
      db.prepare(
        "INSERT INTO games (id, room_id, type, status, max_players, config_json, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)",
      ).run(gameId, room.id, type, "lobby", config.game.maxPlayers, JSON.stringify({ ...config.game }), user.id, ts);
      audit(room.id, "host", user.id, "game.created", "game", gameId, { type });
    });
    return buildGameSnapshot(gameId);
  }

  function normalizeDisplayUpdate(body) {
    const out = {};
    if (body.displayName !== undefined) out.displayName = validateNickname(body.displayName);
    if (body.avatarUrl !== undefined && body.avatarUrl !== null) {
      if (typeof body.avatarUrl !== "string" || !AVATAR_URL_RE.test(body.avatarUrl)) fail(400, "INVALID_AVATAR_URL", "头像地址不合法");
      out.avatarUrl = body.avatarUrl;
    } else if (body.avatarUrl === null) {
      out.avatarUrl = null;
    }
    if (Object.keys(out).length === 0) fail(400, "INVALID_INPUT", "没有可更新的内容");
    return out;
  }

  function endRoomInternal(room, actorType, actorId) {
    if (room.status === "ended") return room;
    if (activeDrawRow(room.id)) fail(409, "STAGE_ACTIVE", "本轮抽奖尚未结算，请等待结果公布后再结束活动");
    const runningGame = activeGameRow(room.id);
    if (runningGame) cancelGameInternal(runningGame, actorType, actorId);
    const ts = Date.now();
    tx(db, () => {
      db.prepare("UPDATE rooms SET status = 'ended', allow_join = 0, ended_at = ? WHERE id = ? AND status != 'ended'").run(ts, room.id);
      audit(room.id, actorType, actorId, "room.ended", "room", room.id, { endedAt: ts });
    });
    const updated = getRoomById(room.id);
    emitRoomUpdated(updated);
    return updated;
  }

  function expireRooms() {
    const rows = db
      .prepare("SELECT * FROM rooms WHERE status = 'open' AND expires_at <= ?")
      .all(Date.now());
    for (const room of rows) {
      try {
        endRoomInternal(room, "system", null);
      } catch (err) {
        if (!(err instanceof AppError && err.code === "STAGE_ACTIVE")) console.error("[expire] failed:", err.message);
      }
    }
  }

  // ----------------------------------------------------------------------
  // HTTP routing
  // ----------------------------------------------------------------------
  function route(method, pattern, handler) {
    const keys = [];
    const regexSource = pattern
      .split("/")
      .map((segment) => {
        if (segment.startsWith(":")) {
          keys.push(segment.slice(1));
          return "([^/]+)";
        }
        return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      })
      .join("/");
    routes.push({ method, regex: new RegExp(`^${regexSource}$`), keys, handler });
  }

  // --- health & auth -----------------------------------------------------
  route("GET", "/api/health", (ctx) => {
    sendJson(ctx.res, 200, {
      ok: true,
      name: "shake-party",
      version: config.version,
      devMode: config.devMode,
      wechatEnabled: config.wechat.enabled,
      time: Date.now(),
    });
  });

  route("POST", "/api/auth/dev-login", (ctx) => {
    if (!config.devMode) fail(403, "DEV_LOGIN_DISABLED", "演示登录仅在开发模式可用");
    const devId = typeof ctx.body.devId === "string" ? ctx.body.devId.trim() : "";
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(devId)) fail(400, "INVALID_DEV_ID", "devId 格式不正确");
    const openid = `dev:${devId}`;
    const requestedNickname = ctx.body.nickname !== undefined ? validateNickname(ctx.body.nickname) : null;
    let user = db.prepare("SELECT * FROM users WHERE openid = ?").get(openid);
    if (!user) {
      const id = randomId("usr");
      db.prepare("INSERT INTO users (id, openid, nickname, avatar_url, can_host, created_at) VALUES (?,?,?,?,?,?)").run(
        id,
        openid,
        requestedNickname || `来宾${devId.slice(-4)}`,
        null,
        config.allowSelfHost ? 1 : 0,
        Date.now(),
      );
      user = getUserById(id);
    } else if (requestedNickname && requestedNickname !== user.nickname) {
      db.prepare("UPDATE users SET nickname = ? WHERE id = ?").run(requestedNickname, user.id);
      user = getUserById(user.id);
    }
    const token = createSession(user.id);
    sendJson(ctx.res, 200, { token, user: publicUser(user), devMode: true });
  });

  route("POST", "/api/auth/wx-login", async (ctx) => {
    if (!config.wechat.enabled) fail(503, "WECHAT_NOT_CONFIGURED", "服务端尚未配置微信小程序 AppID 与 AppSecret");
    const code = typeof ctx.body.code === "string" ? ctx.body.code.trim() : "";
    if (!code) fail(400, "CODE_REQUIRED", "缺少 wx.login 的 code");
    let session;
    try {
      session = await wechat.code2Session(code);
    } catch (err) {
      fail(502, "WECHAT_LOGIN_FAILED", err.message || "微信登录失败");
    }
    const user = upsertWechatUser({ openid: session.openid, nickname: "微信用户" });
    const token = createSession(user.id);
    sendJson(ctx.res, 200, { token, user: publicUser(user), devMode: false });
  });

  route("GET", "/api/me", (ctx) => {
    const user = requireAuth(ctx);
    sendJson(ctx.res, 200, { user: publicUser(user), devMode: config.devMode });
  });

  // --- media -------------------------------------------------------------
  route("POST", "/api/media/avatar", (ctx) => {
    const user = requireAuth(ctx);
    if (typeof ctx.body.dataUrl !== "string") fail(400, "INVALID_AVATAR", "缺少头像数据");
    const match = DATA_URL_RE.exec(ctx.body.dataUrl.trim());
    if (!match) fail(400, "INVALID_AVATAR", "仅支持 PNG、JPG、WEBP 图片");
    let buffer;
    try {
      buffer = Buffer.from(match[2], "base64");
    } catch {
      fail(400, "INVALID_AVATAR", "头像数据格式不正确");
    }
    if (buffer.length < 12 || buffer.length > MAX_AVATAR_BYTES) fail(400, "INVALID_AVATAR", "头像大小需在 5MB 以内");
    const mime = match[1];
    let ext = "png";
    let valid = false;
    if (mime === "image/png") {
      ext = "png";
      valid = buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    } else if (mime === "image/jpeg") {
      ext = "jpg";
      valid = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    } else {
      ext = "webp";
      valid = buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP";
    }
    if (!valid) fail(400, "INVALID_AVATAR", "图片内容与声明格式不一致");
    const hash = crypto.createHash("sha256").update(buffer).digest("hex");
    const dir = path.join(config.dataDir, "uploads", "avatars");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${hash}.${ext}`), buffer);
    const url = `/uploads/avatars/${hash}.${ext}`;
    db.prepare("UPDATE users SET avatar_url = ? WHERE id = ?").run(url, user.id);
    sendJson(ctx.res, 200, { url, approved: true, message: "头像已保存" });
  });

  // --- rooms -------------------------------------------------------------
  route("POST", "/api/rooms", (ctx) => {
    const user = requireAuth(ctx);
    if (!user.canHost) fail(403, "HOST_ONLY", "当前账号未开通房主权限");
    const title = validateTitle(ctx.body.title);
    const settings = normalizeSettings(ctx.body.settings || {});
    const prizeInputs = validatePrizeList(ctx.body.prizes);
    const roomId = randomId("room");
    const ts = Date.now();
    tx(db, () => {
      const code = generateUniqueRoomCode();
      db.prepare(
        "INSERT INTO rooms (id, code, host_user_id, title, status, allow_join, settings_json, created_at, opened_at, ended_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      ).run(roomId, code, user.id, title, "draft", 1, JSON.stringify(settings), ts, null, null, ts + config.roomTtlMs);
      db.prepare(
        "INSERT INTO room_members (id, room_id, user_id, role, display_name, avatar_url, status, joined_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ).run(randomId("mem"), roomId, user.id, "host", user.nickname, user.avatarUrl || null, "active", ts, ts);
      let order = 0;
      for (const prize of prizeInputs) {
        db.prepare("INSERT INTO prizes (id, room_id, name, description, total_qty, remaining_qty, sort_order, created_at) VALUES (?,?,?,?,?,?,?,?)").run(
          randomId("prize"),
          roomId,
          prize.name,
          prize.description,
          prize.quantity,
          prize.quantity,
          order,
          ts,
        );
        order += 1;
      }
      audit(roomId, "host", user.id, "room.created", "room", roomId, { title });
    });
    const room = requireRoom(roomId);
    sendJson(ctx.res, 201, { room: publicRoom(room), prizes: listPrizes(roomId) });
  });

  route("GET", "/api/me/rooms", (ctx) => {
    const user = requireAuth(ctx);
    const rows = db
      .prepare(
        `SELECT r.*, m.role AS my_role, m.id AS my_member_id,
           (SELECT COUNT(*) FROM room_members rm WHERE rm.room_id = r.id AND rm.status = 'active') AS member_count
         FROM room_members m JOIN rooms r ON r.id = m.room_id
         WHERE m.user_id = ? AND m.status = 'active' ORDER BY r.created_at DESC LIMIT 50`,
      )
      .all(user.id);
    sendJson(ctx.res, 200, {
      rooms: rows.map((r) => ({
        ...publicRoom(r),
        myRole: r.my_role,
        myMemberId: r.my_member_id,
        memberCount: Number(r.member_count || 0),
      })),
    });
  });

  route("GET", "/api/me/records", (ctx) => {
    const user = requireAuth(ctx);
    const draws = db
      .prepare(
        `SELECT d.id, d.status, d.started_at, d.settled_at, d.room_id, r.title AS room_title, r.code AS room_code,
                p.name AS prize_name, p.description AS prize_description
         FROM draws d JOIN room_members m ON m.id = d.winner_member_id
         JOIN rooms r ON r.id = d.room_id JOIN prizes p ON p.id = d.prize_id
         WHERE m.user_id = ? AND d.status = 'settled' ORDER BY d.started_at DESC LIMIT 100`,
      )
      .all(user.id);
    const games = db
      .prepare(
        `SELECT g.id AS game_id, g.type, g.status, g.ended_at, g.room_id, r.title AS room_title, r.code AS room_code,
                gp.final_rank, gp.progress
         FROM game_participants gp JOIN games g ON g.id = gp.game_id
         JOIN room_members m ON m.id = gp.member_id JOIN rooms r ON r.id = g.room_id
         WHERE m.user_id = ? AND g.status IN ('finished','cancelled') AND gp.final_rank IS NOT NULL
         ORDER BY g.ended_at DESC LIMIT 100`,
      )
      .all(user.id);
    sendJson(ctx.res, 200, {
      draws: draws.map((d) => ({
        id: d.id,
        status: d.status,
        roomId: d.room_id,
        roomTitle: d.room_title,
        roomCode: d.room_code,
        prizeName: d.prize_name,
        prizeDescription: d.prize_description,
        startedAt: d.started_at,
        settledAt: d.settled_at,
      })),
      games: games.map((g) => ({
        gameId: g.game_id,
        type: g.type,
        status: g.status,
        roomId: g.room_id,
        roomTitle: g.room_title,
        roomCode: g.room_code,
        finalRank: g.final_rank,
        progress: g.progress,
        endedAt: g.ended_at,
      })),
    });
  });

  route("GET", "/api/rooms/code/:code/preview", (ctx) => {
    const room = requireRoomByCode(ctx.params.code);
    const count = db.prepare("SELECT COUNT(*) AS c FROM room_members WHERE room_id = ? AND status = 'active'").get(room.id).c;
    sendJson(ctx.res, 200, {
      room: {
        id: room.id,
        code: room.code,
        title: room.title,
        status: room.status,
        allowJoin: Boolean(room.allow_join),
        memberCount: Number(count || 0),
        createdAt: room.created_at,
        openedAt: room.opened_at || null,
      },
      prizes: listPrizes(room.id).map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        totalQty: p.totalQty,
        remainingQty: p.remainingQty,
      })),
    });
  });

  route("GET", "/api/rooms/:id/state", (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoom(ctx.params.id);
    requireActiveMember(room.id, user);
    sendJson(ctx.res, 200, buildRoomSnapshot(room.id, user.id));
  });

  route("POST", "/api/rooms/code/:code/join", async (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoomByCode(ctx.params.code);
    const existing = getMembership(room.id, user.id);
    if (existing && existing.status === "active") {
      sendJson(ctx.res, 200, { room: publicRoom(room), member: publicMember(existing, hub.isOnline(room.id, user.id)), joined: false });
      return;
    }
    if (existing && existing.status === "removed") fail(403, "MEMBER_REMOVED", "你已被移出该房间");
    if (room.status !== "open") fail(409, "ROOM_NOT_OPEN", room.status === "draft" ? "活动尚未开始" : "活动已结束");
    if (!room.allow_join) fail(409, "JOIN_CLOSED", "入场已截止，请联系主持人");
    const displayName = validateNickname(ctx.body.displayName ?? user.nickname);
    let avatarUrl = null;
    if (ctx.body.avatarUrl !== undefined && ctx.body.avatarUrl !== null) {
      if (typeof ctx.body.avatarUrl !== "string" || !AVATAR_URL_RE.test(ctx.body.avatarUrl)) fail(400, "INVALID_AVATAR_URL", "头像地址不合法");
      avatarUrl = ctx.body.avatarUrl;
    } else {
      avatarUrl = user.avatarUrl || null;
    }
    if (config.wechat.enabled) {
      const check = await wechat.msgSecCheck({ content: displayName, openid: user.openid, scene: 1 });
      if (!check.allowed) fail(422, "CONTENT_REJECTED", "昵称未通过内容安全检测，请修改后重试");
    }
    let memberId;
    tx(db, () => {
      const currentRoom = requireRoom(room.id);
      if (currentRoom.status !== "open") fail(409, "ROOM_NOT_OPEN", "活动当前不可加入");
      if (!currentRoom.allow_join) fail(409, "JOIN_CLOSED", "入场已截止，请联系主持人");
      const again = getMembership(room.id, user.id);
      if (again) {
        if (again.status === "active") {
          memberId = again.id;
          return;
        }
        fail(403, "MEMBER_REMOVED", "你已被移出该房间");
      }
      const count = Number(db.prepare("SELECT COUNT(*) AS c FROM room_members WHERE room_id = ? AND status = 'active'").get(room.id).c || 0);
      if (count >= config.maxRoomMembers) fail(409, "ROOM_FULL", "房间人数已满");
      memberId = randomId("mem");
      const ts = Date.now();
      db.prepare(
        "INSERT INTO room_members (id, room_id, user_id, role, display_name, avatar_url, status, joined_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ).run(memberId, room.id, user.id, "member", displayName, avatarUrl, "active", ts, ts);
      db.prepare("UPDATE users SET nickname = ?, avatar_url = COALESCE(?, avatar_url) WHERE id = ?").run(displayName, avatarUrl, user.id);
      audit(room.id, "user", user.id, "member.joined", "member", memberId, { displayName });
    });
    const member = db.prepare("SELECT * FROM room_members WHERE id = ?").get(memberId);
    if (member) broadcastRoom(room.id, "room.member_joined", { member: publicMember(member, hub.isOnline(room.id, member.user_id)) });
    sendJson(ctx.res, 201, { room: publicRoom(room), member: publicMember(member, false), joined: true });
  });

  route("PATCH", "/api/rooms/:id/me", async (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoom(ctx.params.id);
    const member = requireActiveMember(room.id, user);
    if (room.status === "ended") fail(409, "ROOM_ENDED", "活动已结束，无法修改资料");
    const update = normalizeDisplayUpdate(ctx.body);
    const displayName = update.displayName ?? member.display_name;
    if (update.displayName !== undefined && config.wechat.enabled && displayName !== member.display_name) {
      const check = await wechat.msgSecCheck({ content: displayName, openid: user.openid, scene: 1 });
      if (!check.allowed) fail(422, "CONTENT_REJECTED", "昵称未通过内容安全检测，请修改后重试");
    }
    const avatarUrl = update.avatarUrl !== undefined ? update.avatarUrl : (member.avatar_url || null);
    db.prepare("UPDATE room_members SET display_name = ?, avatar_url = ?, updated_at = ? WHERE id = ?").run(displayName, avatarUrl, Date.now(), member.id);
    db.prepare("UPDATE users SET nickname = ?, avatar_url = COALESCE(?, avatar_url) WHERE id = ?").run(displayName, avatarUrl, user.id);
    audit(room.id, "user", user.id, "member.updated", "member", member.id, { displayName });
    const updated = db.prepare("SELECT * FROM room_members WHERE id = ?").get(member.id);
    broadcastRoom(room.id, "room.member_updated", { member: publicMember(updated, hub.isOnline(room.id, updated.user_id)) });
    sendJson(ctx.res, 200, { member: publicMember(updated, hub.isOnline(room.id, updated.user_id)) });
  });

  route("PATCH", "/api/rooms/:id", (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoom(ctx.params.id);
    assertHost(user, room);
    if (room.status === "ended") fail(409, "ROOM_ENDED", "活动已结束，无法修改");
    let title = room.title;
    let allowJoin = Boolean(room.allow_join);
    if (ctx.body.title !== undefined) title = validateTitle(ctx.body.title);
    if (ctx.body.allowJoin !== undefined) {
      if (typeof ctx.body.allowJoin !== "boolean") fail(400, "INVALID_INPUT", "allowJoin 必须是布尔值");
      allowJoin = ctx.body.allowJoin;
    }
    const settings = normalizeSettings(ctx.body, settingsFromRoom(room));
    db.prepare("UPDATE rooms SET title = ?, allow_join = ?, settings_json = ? WHERE id = ?").run(title, allowJoin ? 1 : 0, JSON.stringify(settings), room.id);
    audit(room.id, "host", user.id, "room.updated", "room", room.id, { title, allowJoin, settings });
    const updated = requireRoom(room.id);
    emitRoomUpdated(updated);
    sendJson(ctx.res, 200, { room: publicRoom(updated), prizes: listPrizes(room.id) });
  });

  route("POST", "/api/rooms/:id/open", (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoom(ctx.params.id);
    assertHost(user, room);
    if (room.status === "ended") fail(409, "ROOM_ENDED", "活动已结束，无法重新开放");
    if (room.status === "open") {
      sendJson(ctx.res, 200, { room: publicRoom(room), prizes: listPrizes(room.id) });
      return;
    }
    const ts = Date.now();
    db.prepare("UPDATE rooms SET status = 'open', allow_join = 1, opened_at = ?, expires_at = ? WHERE id = ?").run(ts, ts + config.roomTtlMs, room.id);
    audit(room.id, "host", user.id, "room.opened", "room", room.id);
    const updated = requireRoom(room.id);
    emitRoomUpdated(updated);
    sendJson(ctx.res, 200, { room: publicRoom(updated), prizes: listPrizes(room.id) });
  });

  route("POST", "/api/rooms/:id/end", (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoom(ctx.params.id);
    assertHost(user, room);
    const updated = endRoomInternal(room, "host", user.id);
    sendJson(ctx.res, 200, { room: publicRoom(updated), prizes: listPrizes(room.id) });
  });

  route("POST", "/api/rooms/:id/reset-code", (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoom(ctx.params.id);
    assertHost(user, room);
    if (room.status === "ended") fail(409, "ROOM_ENDED", "活动已结束，无法重置房间码");
    let newCode;
    tx(db, () => {
      newCode = generateUniqueRoomCode();
      db.prepare("UPDATE rooms SET code = ? WHERE id = ?").run(newCode, room.id);
      audit(room.id, "host", user.id, "room.code_reset", "room", room.id, { oldCode: room.code, newCode });
    });
    const updated = requireRoom(room.id);
    emitRoomUpdated(updated, { codeChanged: true });
    sendJson(ctx.res, 200, { room: publicRoom(updated), code: newCode });
  });

  route("GET", "/api/rooms/:id/qrcode", async (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoom(ctx.params.id);
    assertHost(user, room);
    const mode = config.wechat.enabled ? "wechat" : "demo";
    const envVersion = mode === "wechat" ? config.wechat.envVersion : null;
    const cacheKey = `${mode}:${envVersion || "demo"}:${room.code}`;
    let imageDataUrl = qrCache.get(cacheKey);
    let demoUrl = null;
    if (mode === "demo") {
      demoUrl = `${config.publicBaseUrl}/demo/?room=${encodeURIComponent(room.code)}`;
      if (!imageDataUrl) {
        imageDataUrl = await QRCode.toDataURL(demoUrl, {
          errorCorrectionLevel: "M",
          margin: 2,
          width: 430,
          color: { dark: "#0C3B30", light: "#FFFFFF" },
        });
        qrCache.set(cacheKey, imageDataUrl);
      }
    } else if (!imageDataUrl) {
      try {
        const buffer = await wechat.getUnlimitedQRCode({ scene: room.code, page: config.wechat.joinPage, envVersion });
        imageDataUrl = `data:image/png;base64,${buffer.toString("base64")}`;
        qrCache.set(cacheKey, imageDataUrl);
      } catch (err) {
        fail(502, "QR_GENERATION_FAILED", `小程序码生成失败：${err.message || "微信接口异常"}`);
      }
    }
    sendJson(ctx.res, 200, {
      mode,
      code: room.code,
      envVersion,
      page: mode === "wechat" ? config.wechat.joinPage : null,
      imageDataUrl,
      demoUrl,
      hint:
        mode === "wechat"
          ? "请用微信扫一扫打开小程序码；请确认小程序码版本与当前小程序版本一致。"
          : isLoopbackUrl(demoUrl)
            ? "当前链接是仅本机可访问的回环地址，手机扫码会打不开。请在 .env 设置 HOST=0.0.0.0，并把 PUBLIC_BASE_URL 设为 http://电脑的局域网IP:端口，重启服务后刷新本页重新生成二维码。"
            : "本地演示码会打开浏览器演示页；请确保手机能访问该地址：HTTPS 隧道地址无需同一 Wi-Fi，局域网 IP 则需要同一 Wi-Fi 并放行防火墙 TCP 端口。配置微信 AppID/AppSecret 后此处返回官方小程序码。",
    });
  });

  route("GET", "/api/rooms/:id/results", (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoom(ctx.params.id);
    requireActiveMember(room.id, user);
    const draws = db.prepare("SELECT * FROM draws WHERE room_id = ? ORDER BY started_at DESC LIMIT 100").all(room.id).map(buildDrawResult);
    const gameRows = db.prepare("SELECT id, created_at FROM games WHERE room_id = ? AND status IN ('finished','cancelled') ORDER BY ended_at DESC LIMIT 50").all(room.id);
    const games = gameRows.map((g) => {
      const summary = buildGameResultSummary(g.id);
      return summary ? { ...summary, createdAt: g.created_at } : null;
    }).filter(Boolean);
    sendJson(ctx.res, 200, { draws, games });
  });

  route("GET", "/api/rooms/:id/audit", (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoom(ctx.params.id);
    assertHost(user, room);
    const logs = db.prepare("SELECT id, actor_type, actor_id, action, target_type, target_id, payload_json, created_at FROM audit_logs WHERE room_id = ? ORDER BY id DESC LIMIT 200").all(room.id);
    sendJson(ctx.res, 200, {
      logs: logs.map((l) => ({
        id: l.id,
        actorType: l.actor_type,
        actorId: l.actor_id,
        action: l.action,
        targetType: l.target_type,
        targetId: l.target_id,
        payload: parseJson(l.payload_json, null),
        createdAt: l.created_at,
      })),
    });
  });

  route("POST", "/api/rooms/:id/prizes", (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoom(ctx.params.id);
    assertHost(user, room);
    if (room.status === "ended") fail(409, "ROOM_ENDED", "活动已结束，无法添加奖品");
    const prize = validatePrizeInput(ctx.body);
    const sortOrder = Number(db.prepare("SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM prizes WHERE room_id = ?").get(room.id).n || 0);
    const prizeId = randomId("prize");
    db.prepare("INSERT INTO prizes (id, room_id, name, description, total_qty, remaining_qty, sort_order, created_at) VALUES (?,?,?,?,?,?,?,?)").run(
      prizeId,
      room.id,
      prize.name,
      prize.description,
      prize.quantity,
      prize.quantity,
      sortOrder,
      Date.now(),
    );
    audit(room.id, "host", user.id, "prize.created", "prize", prizeId, prize);
    const updatedRoom = requireRoom(room.id);
    emitRoomUpdated(updatedRoom);
    sendJson(ctx.res, 201, { prize: publicPrize(db.prepare("SELECT * FROM prizes WHERE id = ?").get(prizeId)), prizes: listPrizes(room.id) });
  });

  route("DELETE", "/api/prizes/:prizeId", (ctx) => {
    const user = requireAuth(ctx);
    const prize = db.prepare("SELECT * FROM prizes WHERE id = ?").get(ctx.params.prizeId);
    if (!prize) fail(404, "PRIZE_NOT_FOUND", "奖品不存在");
    const room = requireRoom(prize.room_id);
    assertHost(user, room);
    if (room.status === "ended") fail(409, "ROOM_ENDED", "活动已结束，无法删除奖品");
    const used = Number(db.prepare("SELECT COUNT(*) AS c FROM draws WHERE prize_id = ?").get(prize.id).c || 0);
    if (used > 0) fail(409, "PRIZE_IN_USE", "该奖品已参与过抽奖，为保留审计记录不能删除");
    db.prepare("DELETE FROM prizes WHERE id = ?").run(prize.id);
    audit(room.id, "host", user.id, "prize.deleted", "prize", prize.id, { name: prize.name });
    emitRoomUpdated(requireRoom(room.id));
    sendJson(ctx.res, 200, { ok: true, prizes: listPrizes(room.id) });
  });

  route("DELETE", "/api/rooms/:id/members/:memberId", (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoom(ctx.params.id);
    assertHost(user, room);
    const member = db.prepare("SELECT * FROM room_members WHERE id = ? AND room_id = ?").get(ctx.params.memberId, room.id);
    if (!member) fail(404, "MEMBER_NOT_FOUND", "成员不存在");
    if (member.role === "host") fail(400, "CANNOT_REMOVE_HOST", "不能移除房主");
    if (member.status !== "active") {
      sendJson(ctx.res, 200, { ok: true });
      return;
    }
    const game = activeGameRow(room.id);
    if (game) {
      const participant = db.prepare("SELECT 1 AS x FROM game_participants WHERE game_id = ? AND member_id = ?").get(game.id, member.id);
      if (participant && game.status !== "lobby") fail(409, "MEMBER_IN_ACTIVE_GAME", "该成员正在比赛中，暂不能移除");
      if (participant) {
        db.prepare("DELETE FROM game_participants WHERE game_id = ? AND member_id = ?").run(game.id, member.id);
        broadcastRoom(room.id, "game.lobby", { game: buildGameSnapshot(game.id) });
      }
    }
    const ts = Date.now();
    db.prepare("UPDATE room_members SET status = 'removed', updated_at = ? WHERE id = ?").run(ts, member.id);
    audit(room.id, "host", user.id, "member.removed", "member", member.id, { displayName: member.display_name });
    broadcastRoom(room.id, "room.member_removed", { memberId: member.id });
    hub.kickUser(room.id, member.user_id);
    sendJson(ctx.res, 200, { ok: true, memberId: member.id });
  });

  // --- draws -------------------------------------------------------------
  route("POST", "/api/rooms/:id/draws", (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoom(ctx.params.id);
    assertHost(user, room);
    const result = idempotent(ctx, "draw.create", () => {
      const startedAt = Date.now();
      let created;
      tx(db, () => {
        const currentRoom = requireRoom(room.id);
        if (currentRoom.status !== "open") fail(409, "ROOM_NOT_OPEN", "活动尚未开放或已结束");
        if (activeDrawRow(room.id) || activeGameRow(room.id)) fail(409, "ROOM_BUSY", "当前有抽奖或小游戏正在进行，请等待结束后再试");
        const prize = db.prepare("SELECT * FROM prizes WHERE id = ? AND room_id = ?").get(String(ctx.body.prizeId || ""), room.id);
        if (!prize) fail(404, "PRIZE_NOT_FOUND", "奖品不存在或不属于当前活动");
        if (prize.remaining_qty <= 0) fail(409, "NO_STOCK", "该奖品库存已抽完");
        const ruleType = ctx.body.ruleType === undefined ? settingsFromRoom(currentRoom).ruleType : normalizeRuleType(ctx.body.ruleType);
        const candidates = computeCandidates(currentRoom, prize, ruleType);
        if (candidates.length < 2) {
          fail(409, "NOT_ENOUGH_CANDIDATES", `当前符合条件的候选人数为 ${candidates.length} 人，至少需要 2 人`, { candidateCount: candidates.length });
        }
        const plan = planDraw(candidates);
        const stockUpdate = db.prepare("UPDATE prizes SET remaining_qty = remaining_qty - 1 WHERE id = ? AND remaining_qty > 0").run(prize.id);
        if (Number(stockUpdate.changes) !== 1) fail(409, "NO_STOCK", "该奖品库存已抽完");
        const grouped = plan.groups.length > 1;
        const durationMs = config.drawDurationMs + (grouped ? config.drawGroupExtraMs : 0);
        const settleDueAt = startedAt + durationMs;
        const drawId = randomId("draw");
        const roundNo = Number(db.prepare("SELECT COUNT(*) AS c FROM draws WHERE room_id = ?").get(room.id).c || 0) + 1;
        const winner = { id: plan.winner.id, displayName: plan.winner.displayName, avatarUrl: plan.winner.avatarUrl || null };
        const payload = {
          id: drawId,
          roomId: room.id,
          prize: { id: prize.id, name: prize.name, description: prize.description || "" },
          ruleType,
          candidateCount: plan.candidateCount,
          groups: plan.groups.map((g) => ({
            index: g.index,
            label: g.label,
            members: g.members.map((m) => ({ id: m.id, displayName: m.displayName, avatarUrl: m.avatarUrl || null })),
          })),
          winningGroupIndex: plan.winningGroupIndex,
          winnerIndexInGroup: plan.winnerIndexInGroup,
          winnerId: winner.id,
          winner,
          algorithmVersion: plan.algorithmVersion,
          startedAt,
          settleDueAt,
          durationMs,
          status: "spinning",
        };
        db.prepare(
          `INSERT INTO draws (id, room_id, prize_id, round_no, rule_type, status, candidate_count, random_value, algorithm_version,
             winner_member_id, winning_group_index, payload_json, started_by, started_at, settle_due_at)
           VALUES (?,?,?,?,?,'spinning',?,?,?,?,?,?,?,?,?)`,
        ).run(
          drawId,
          room.id,
          prize.id,
          roundNo,
          ruleType,
          plan.candidateCount,
          plan.winnerIndexOverall,
          plan.algorithmVersion,
          winner.id,
          plan.winningGroupIndex,
          JSON.stringify(payload),
          user.id,
          startedAt,
          settleDueAt,
        );
        const insertCandidate = db.prepare("INSERT INTO draw_candidates (draw_id, member_id, display_name, avatar_url, join_order) VALUES (?,?,?,?,?)");
        candidates.forEach((m, index) => insertCandidate.run(drawId, m.id, m.displayName, m.avatarUrl || null, index));
        audit(room.id, "host", user.id, "draw.started", "draw", drawId, {
          prizeId: prize.id,
          ruleType,
          candidateCount: plan.candidateCount,
          winnerMemberId: winner.id,
          randomIndex: plan.winnerIndexOverall,
        });
        created = { draw: { ...payload, winnerIndexOverall: plan.winnerIndexOverall }, prize: publicPrize(db.prepare("SELECT * FROM prizes WHERE id = ?").get(prize.id)) };
      });
      scheduleDrawSettlement(created.draw.id, created.draw.settleDueAt);
      broadcastRoom(room.id, "draw.started", { draw: created.draw });
      return created;
    });
    sendJson(ctx.res, 201, result);
  });

  route("POST", "/api/draws/:id/void", (ctx) => {
    const user = requireAuth(ctx);
    const row = db.prepare("SELECT * FROM draws WHERE id = ?").get(ctx.params.id);
    if (!row) fail(404, "DRAW_NOT_FOUND", "抽奖记录不存在");
    const room = requireRoom(row.room_id);
    assertHost(user, room);
    if (row.status !== "settled") {
      fail(409, "DRAW_NOT_SETTLED", row.status === "spinning" ? "抽奖尚未结算，不能立即撤销" : "该轮抽奖已撤销");
    }
    const reason = cleanText(ctx.body.reason, { min: 1, max: 120, field: "撤销原因" });
    const ts = Date.now();
    tx(db, () => {
      const current = db.prepare("SELECT * FROM draws WHERE id = ?").get(row.id);
      if (!current || current.status !== "settled") fail(409, "DRAW_NOT_SETTLED", "该轮抽奖当前不可撤销");
      db.prepare("UPDATE draws SET status = 'voided', voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?").run(ts, user.id, reason, row.id);
      db.prepare("UPDATE prizes SET remaining_qty = remaining_qty + 1 WHERE id = ?").run(current.prize_id);
      audit(row.room_id, "host", user.id, "draw.voided", "draw", row.id, { reason, prizeId: current.prize_id });
    });
    const updated = db.prepare("SELECT * FROM draws WHERE id = ?").get(row.id);
    const summary = buildDrawResult(updated);
    broadcastRoom(room.id, "draw.voided", { ...summary, reason });
    sendJson(ctx.res, 200, { draw: summary });
  });

  // --- games -------------------------------------------------------------
  route("POST", "/api/rooms/:id/games", (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoom(ctx.params.id);
    assertHost(user, room);
    const type = String(ctx.body.type || "");
    const result = idempotent(ctx, "game.create", () => {
      if (!GAME_TYPES.has(type)) fail(400, "INVALID_GAME_TYPE", "type 只能是 horse 或 tree");
      const game = beginGameForRoom(room, user, type);
      broadcastRoom(room.id, "game.lobby", { game });
      return { game };
    });
    sendJson(ctx.res, 201, result);
  });

  route("GET", "/api/games/:id", (ctx) => {
    const user = requireAuth(ctx);
    const game = requireGame(ctx.params.id);
    const room = requireRoom(game.room_id);
    requireActiveMember(room.id, user);
    sendJson(ctx.res, 200, { game: buildGameSnapshot(game.id), room: publicRoom(room) });
  });

  // HTTP fallback for the browser demo when a tunnel/proxy does not forward WebSocket upgrades.
  // It shares the same server-authoritative token bucket and sequence validation as WS input.
  route("POST", "/api/games/:id/input", (ctx) => {
    const user = requireAuth(ctx);
    const game = requireGame(ctx.params.id);
    const room = requireRoom(game.room_id);
    const member = requireActiveMember(room.id, user);
    const result = gameEngine.submitInput({
      gameId: game.id,
      memberId: member.id,
      seq: ctx.body.seq,
      count: ctx.body.count,
      now: Date.now(),
    });
    sendJson(ctx.res, 200, { ok: true, ...result });
  });

  route("POST", "/api/games/:id/join", (ctx) => {
    const user = requireAuth(ctx);
    const game = requireGame(ctx.params.id);
    const room = requireRoom(game.room_id);
    const member = requireActiveMember(room.id, user);
    const existing = db.prepare("SELECT 1 AS x FROM game_participants WHERE game_id = ? AND member_id = ?").get(game.id, member.id);
    if (existing) {
      sendJson(ctx.res, 200, { game: buildGameSnapshot(game.id) });
      return;
    }
    if (game.status !== "lobby") fail(409, "GAME_NOT_LOBBY", "比赛已开始，无法加入，可继续观战");
    tx(db, () => {
      const current = requireGame(game.id);
      if (current.status !== "lobby") fail(409, "GAME_NOT_LOBBY", "比赛已开始，无法加入");
      const count = Number(db.prepare("SELECT COUNT(*) AS c FROM game_participants WHERE game_id = ?").get(game.id).c || 0);
      const exists = db.prepare("SELECT 1 AS x FROM game_participants WHERE game_id = ? AND member_id = ?").get(game.id, member.id);
      if (exists) return;
      if (count >= game.max_players) fail(409, "GAME_FULL", "本局参赛位已满，可继续观战或等待下一局");
      db.prepare("INSERT INTO game_participants (game_id, member_id, slot_no) VALUES (?,?,?)").run(game.id, member.id, count + 1);
      audit(room.id, "user", user.id, "game.joined", "game", game.id, { memberId: member.id, slotNo: count + 1 });
    });
    const snapshot = buildGameSnapshot(game.id);
    broadcastRoom(room.id, "game.lobby", { game: snapshot });
    sendJson(ctx.res, 200, { game: snapshot });
  });

  route("POST", "/api/games/:id/leave", (ctx) => {
    const user = requireAuth(ctx);
    const game = requireGame(ctx.params.id);
    const room = requireRoom(game.room_id);
    const member = requireActiveMember(room.id, user);
    const existing = db.prepare("SELECT 1 AS x FROM game_participants WHERE game_id = ? AND member_id = ?").get(game.id, member.id);
    if (!existing) {
      sendJson(ctx.res, 200, { game: buildGameSnapshot(game.id) });
      return;
    }
    if (game.status !== "lobby") fail(409, "GAME_ALREADY_STARTED", "比赛已开始，中途不能退出赛位");
    db.prepare("DELETE FROM game_participants WHERE game_id = ? AND member_id = ?").run(game.id, member.id);
    audit(room.id, "user", user.id, "game.left", "game", game.id, { memberId: member.id });
    const snapshot = buildGameSnapshot(game.id);
    broadcastRoom(room.id, "game.lobby", { game: snapshot });
    sendJson(ctx.res, 200, { game: snapshot });
  });

  route("POST", "/api/games/:id/start", (ctx) => {
    const user = requireAuth(ctx);
    const game = requireGame(ctx.params.id);
    const room = requireRoom(game.room_id);
    assertHost(user, room);
    const result = idempotent(ctx, "game.start", () => {
      if (game.status === "countdown" || game.status === "running") return { game: buildGameSnapshot(game.id) };
      if (game.status !== "lobby") fail(409, "GAME_NOT_LOBBY", "本局已结束，无法开始");
      if (room.status !== "open") fail(409, "ROOM_NOT_OPEN", "活动当前未开放");
      if (activeDrawRow(room.id)) fail(409, "ROOM_BUSY", "当前有抽奖正在进行");
      const participants = db
        .prepare(
          `SELECT gp.member_id, gp.slot_no, rm.display_name, rm.avatar_url
           FROM game_participants gp JOIN room_members rm ON rm.id = gp.member_id
           WHERE gp.game_id = ? ORDER BY gp.slot_no ASC`,
        )
        .all(game.id);
      if (participants.length < config.game.minPlayers) fail(409, "NOT_ENOUGH_PLAYERS", `至少需要 ${config.game.minPlayers} 位参赛者才能开始`);
      const ts = Date.now();
      const startsAt = ts + config.game.countdownMs;
      const endsAt = startsAt + config.game.durationMs;
      tx(db, () => {
        const updated = db.prepare("UPDATE games SET status = 'countdown', starts_at = ?, ends_at = ? WHERE id = ? AND status = 'lobby'").run(startsAt, endsAt, game.id);
        if (Number(updated.changes) !== 1) fail(409, "GAME_NOT_LOBBY", "本局状态已变化，请刷新");
        audit(room.id, "host", user.id, "game.started", "game", game.id, { type: game.type, participantCount: participants.length, startsAt, endsAt });
      });
      gameEngine.addGame(
        {
          id: game.id,
          roomId: room.id,
          type: game.type,
          status: "countdown",
          maxPlayers: game.max_players,
          startsAt,
          endsAt,
          rules: { ...config.game },
        },
        participants.map((p) => ({
          memberId: p.member_id,
          slotNo: p.slot_no,
          displayName: p.display_name,
          avatarUrl: p.avatar_url || null,
        })),
      );
      const snapshot = buildGameSnapshot(game.id);
      broadcastRoom(room.id, "game.countdown", { game: snapshot });
      return { game: snapshot };
    });
    sendJson(ctx.res, 200, result);
  });

  route("POST", "/api/games/:id/cancel", (ctx) => {
    const user = requireAuth(ctx);
    const game = requireGame(ctx.params.id);
    const room = requireRoom(game.room_id);
    assertHost(user, room);
    if (!["lobby", "countdown", "running"].includes(game.status)) fail(409, "GAME_NOT_ACTIVE", "本局已结束");
    const snapshot = cancelGameInternal(game, "host", user.id);
    sendJson(ctx.res, 200, { game: snapshot });
  });

  // --- realtime ticket ---------------------------------------------------
  route("POST", "/api/realtime/ticket", (ctx) => {
    const user = requireAuth(ctx);
    const room = requireRoomByCode(ctx.body.roomCode || ctx.body.code);
    const member = requireActiveMember(room.id, user);
    const ticket = hub.issueTicket({ userId: user.id, roomId: room.id, memberId: member.id });
    sendJson(ctx.res, 200, {
      ticket: ticket.ticket,
      path: `/ws?ticket=${ticket.ticket}`,
      expiresIn: ticket.expiresIn,
    });
  });

  // ----------------------------------------------------------------------
  // Hub / server / lifecycle
  // ----------------------------------------------------------------------
  hub = new RoomHub({
    buildSnapshot: (roomId, viewerUserId) => buildRoomSnapshot(roomId, viewerUserId),
    validateTicket: (data) =>
      db.prepare("SELECT * FROM room_members WHERE id = ? AND room_id = ? AND user_id = ? AND status = 'active'").get(data.memberId, data.roomId, data.userId) || null,
    onInput: ({ memberId, payload }) => {
      gameEngine.submitInput({ gameId: payload.gameId, memberId, seq: payload.seq, count: payload.count, now: Date.now() });
    },
    ticketTtlMs: config.wsTicketTtlMs,
    now: () => Date.now(),
  });

  async function handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      sendError(res, new AppError(400, "BAD_REQUEST", "请求地址不正确"));
      return;
    }
    if (!url.pathname.startsWith("/api/")) {
      await serveStatic(req, res, url, config);
      return;
    }
    let matched = null;
    let match = null;
    for (const candidate of routes) {
      if (candidate.method !== req.method) continue;
      const m = candidate.regex.exec(url.pathname);
      if (m) {
        matched = candidate;
        match = m;
        break;
      }
    }
    if (!matched) {
      sendError(res, new AppError(404, "NOT_FOUND", "接口不存在"));
      return;
    }
    const ctx = {
      req,
      res,
      url,
      params: {},
      query: Object.fromEntries(url.searchParams.entries()),
      body: {},
      user: null,
    };
    matched.keys.forEach((key, index) => {
      ctx.params[key] = decodeURIComponent(match[index + 1]);
    });
    try {
      if (!["GET", "HEAD"].includes(req.method)) {
        ctx.body = await readJsonBody(req);
      }
      await matched.handler(ctx);
    } catch (err) {
      if (!res.headersSent) sendError(res, err);
      else {
        console.error("[http] error after response sent:", err);
        res.end();
      }
    }
  }

  server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      console.error("[server] unhandled:", err);
      if (!res.headersSent) sendError(res, err);
      else res.end();
    });
  });
  server.on("upgrade", (req, socket, head) => hub.handleUpgrade(req, socket, head));

  // 启动（或恢复）后台循环
  ticker = setInterval(() => {
    try {
      gameEngine.tick(Date.now());
    } catch (err) {
      console.error("[game] tick failed:", err);
    }
  }, config.game.tickMs);
  ticker.unref?.();
  sweeper = setInterval(expireRooms, config.expireSweepMs);
  sweeper.unref?.();
  recoverSpinningDraws();
  recoverActiveGames();

  async function listen(port = config.port, host = config.host) {
    if (closed) throw new Error("app is closed");
    await new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      server.once("error", onError);
      server.listen(port, host, () => {
        server.off("error", onError);
        resolve();
      });
    });
    const address = server.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    return { port: actualPort, host, url: `http://${host === "0.0.0.0" ? "localhost" : host}:${actualPort}` };
  }

  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(ticker);
    clearInterval(sweeper);
    for (const timer of drawTimers.values()) clearTimeout(timer);
    drawTimers.clear();
    hub.close();
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
    try {
      db.close();
    } catch {
      // ignore
    }
  }

  return {
    config,
    db,
    hub,
    gameEngine,
    wechat,
    handleRequest,
    listen,
    close,
    _debug: { buildRoomSnapshot, buildGameSnapshot, settleDraw, endRoomInternal, recoverSpinningDraws },
  };
}
