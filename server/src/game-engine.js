export const DEFAULT_GAME_RULES = Object.freeze({
  countdownMs: 3000,
  durationMs: 35000,
  targetProgress: 100,
  refillPerSec: 8,
  bucketCapacity: 2,
  minPlayers: 2,
  maxPlayers: 8,
  tickMs: 50,
  broadcastMs: 100,
  persistMs: 500,
});

const EPSILON = 1e-9;

function clampProgress(value, target) {
  return Math.max(0, Math.min(target, value));
}

/**
 * 权威竞速引擎：无定时器、可注入时钟，便于单元测试与崩溃恢复。
 * 客户端只能上报聚合摇动次数，所有进度、完赛与名次均在此判定。
 */
export class GameEngine {
  constructor({ rules = {}, now = () => Date.now(), onBroadcast = () => {}, onPersist = () => {}, onFinished = () => {} } = {}) {
    this.rules = { ...DEFAULT_GAME_RULES, ...rules };
    this.now = now;
    this.onBroadcast = onBroadcast;
    this.onPersist = onPersist;
    this.onFinished = onFinished;
    this.games = new Map();
  }

  /**
   * 注册/恢复一局游戏。participants 为数据库中的参赛者（含 memberId、slotNo 与展示资料）。
   * 状态为 countdown 或 running；running 恢复时保留已有进度。
   */
  addGame(game, participants = []) {
    const rules = { ...this.rules, ...(game.rules || {}) };
    const state = {
      id: game.id,
      roomId: game.roomId,
      type: game.type,
      status: game.status,
      maxPlayers: game.maxPlayers ?? rules.maxPlayers,
      startsAt: game.startsAt ?? null,
      endsAt: game.endsAt ?? null,
      startedAt: game.startedAt ?? null,
      endedAt: null,
      rules,
      players: participants.map((p) => ({
        memberId: p.memberId,
        slotNo: p.slotNo,
        displayName: p.displayName ?? "",
        avatarUrl: p.avatarUrl ?? null,
        progress: clampProgress(Number(p.progress ?? 0), rules.targetProgress),
        finishMs: p.finishMs ?? null,
        finalRank: p.finalRank ?? null,
        acceptedShakes: p.acceptedShakes ?? 0,
        anomalyFlags: p.anomalyFlags ?? 0,
        overRateReports: 0,
        lastSeq: 0,
        tokens: rules.bucketCapacity,
        lastTokenAt: game.status === "running" ? (this.now()) : (game.startsAt ?? 0),
        lastProgressAt: p.progress > 0 ? (game.startsAt ?? 0) : null,
      })),
      lastBroadcastAt: 0,
      lastPersistAt: 0,
    };
    this.games.set(state.id, state);
    return this.snapshot(state.id);
  }

  getState(gameId) {
    return this.games.get(gameId) || null;
  }

  _promoteIfDue(state, now) {
    if (state.status !== "countdown" || !state.startsAt || now < state.startsAt) return false;
    state.status = "running";
    state.startedAt = state.startsAt;
    for (const p of state.players) {
      p.tokens = state.rules.bucketCapacity;
      p.lastTokenAt = state.startsAt;
      p.lastSeq = 0;
      p.overRateReports = 0;
    }
    state.lastBroadcastAt = 0;
    this.onBroadcast("game.running", this.snapshot(state.id, now));
    return true;
  }

  /**
   * 收到一条聚合输入。返回 { accepted, progress, finishMs }，不抛业务错误。
   */
  submitInput({ gameId, memberId, seq, count, now = this.now() }) {
    const state = this.games.get(gameId);
    if (!state) return { accepted: 0, reason: "no_game" };
    this._promoteIfDue(state, now);
    if (state.status !== "running") return { accepted: 0, reason: "not_running" };
    if (now < state.startsAt) return { accepted: 0, reason: "not_started" };
    if (now >= state.endsAt) return { accepted: 0, reason: "ended" };

    const p = state.players.find((item) => item.memberId === memberId);
    if (!p) return { accepted: 0, reason: "not_player" };
    if (p.finishMs !== null) return { accepted: 0, reason: "finished" };
    if (!Number.isInteger(seq) || seq <= p.lastSeq) return { accepted: 0, reason: "stale_seq" };
    p.lastSeq = seq;

    if (!Number.isInteger(count) || count < 0 || count > 50) {
      return { accepted: 0, reason: "bad_count" };
    }
    if (count === 0) {
      return { accepted: 0, progress: p.progress, finishMs: p.finishMs };
    }

    const elapsed = Math.max(0, now - p.lastTokenAt);
    p.tokens = Math.min(state.rules.bucketCapacity, p.tokens + (elapsed / 1000) * state.rules.refillPerSec);
    p.lastTokenAt = now;
    const accepted = Math.min(count, Math.floor(p.tokens + EPSILON));
    if (accepted === 0) {
      p.overRateReports += 1;
      if (p.overRateReports > 5) p.anomalyFlags |= 1;
      return { accepted: 0, progress: p.progress, finishMs: p.finishMs };
    }
    p.tokens -= accepted;
    if (count > accepted) {
      p.overRateReports += 1;
      if (p.overRateReports > 5) p.anomalyFlags |= 1;
    } else if (p.overRateReports > 0) {
      p.overRateReports = Math.max(0, p.overRateReports - 1);
    }

    p.acceptedShakes += accepted;
    p.progress = clampProgress(p.progress + accepted, state.rules.targetProgress);
    p.lastProgressAt = now;
    if (p.progress >= state.rules.targetProgress && p.finishMs === null) {
      p.finishMs = Math.max(0, now - state.startsAt);
    }
    return { accepted, progress: p.progress, finishMs: p.finishMs };
  }

  _rankPlayers(players) {
    const finished = players
      .filter((p) => p.finishMs !== null)
      .sort((a, b) => a.finishMs - b.finishMs || a.slotNo - b.slotNo);
    const unfinished = players
      .filter((p) => p.finishMs === null)
      .sort((a, b) => {
        if (b.progress !== a.progress) return b.progress - a.progress;
        const at = a.lastProgressAt ?? Number.POSITIVE_INFINITY;
        const bt = b.lastProgressAt ?? Number.POSITIVE_INFINITY;
        if (at !== bt) return at - bt;
        return a.slotNo - b.slotNo;
      });
    return [...finished, ...unfinished].map((p, index) => ({ ...p, finalRank: index + 1 }));
  }

  _finalize(state, now) {
    state.status = "finished";
    state.endedAt = now;
    state.players = this._rankPlayers(state.players);
    const payload = this.snapshot(state.id, now);
    this.onPersist(state.id, state.players);
    this.onFinished(payload);
    this.onBroadcast("game.finished", payload);
    this.games.delete(state.id);
  }

  /** 由全局定时器驱动：推进倒计时、广播 tick、到时或全部完赛后结算。 */
  tick(now = this.now()) {
    for (const state of [...this.games.values()]) {
      this._promoteIfDue(state, now);
      if (state.status !== "running") continue;

      const everyoneFinished = state.players.length > 0 && state.players.every((p) => p.finishMs !== null);
      if (everyoneFinished || now >= state.endsAt) {
        this._finalize(state, now);
        continue;
      }

      if (state.lastBroadcastAt === 0 || now - state.lastBroadcastAt >= state.rules.broadcastMs) {
        state.lastBroadcastAt = now;
        this.onBroadcast("game.tick", {
          gameId: state.id,
          roomId: state.roomId,
          type: state.type,
          status: "running",
          startsAt: state.startsAt,
          endsAt: state.endsAt,
          serverNow: now,
          players: state.players.map((p) => ({
            memberId: p.memberId,
            progress: Number(p.progress.toFixed(4)),
            finishMs: p.finishMs,
          })),
        });
      }

      if (now - state.lastPersistAt >= state.rules.persistMs) {
        state.lastPersistAt = now;
        this.onPersist(state.id, state.players);
      }
    }
  }

  /** 客户端/接口使用的完整对局快照。 */
  snapshot(gameId, now = this.now()) {
    const state = this.games.get(gameId);
    if (!state) return null;
    return {
      id: state.id,
      roomId: state.roomId,
      type: state.type,
      status: state.status,
      maxPlayers: state.maxPlayers,
      targetProgress: state.rules.targetProgress,
      countdownMs: state.rules.countdownMs,
      durationMs: state.rules.durationMs,
      startsAt: state.startsAt,
      endsAt: state.endsAt,
      startedAt: state.startsAt,
      endedAt: state.endedAt,
      serverNow: now,
      participants: [...state.players]
        .sort((a, b) => a.slotNo - b.slotNo)
        .map((p) => ({
          memberId: p.memberId,
          slotNo: p.slotNo,
          displayName: p.displayName,
          avatarUrl: p.avatarUrl,
          progress: Number(p.progress.toFixed(4)),
          finishMs: p.finishMs,
          finalRank: p.finalRank,
        })),
    };
  }

  /** 取消一局（仅由房主结束活动时调用）。 */
  cancelGame(gameId, now = this.now()) {
    const state = this.games.get(gameId);
    if (!state) return null;
    state.status = "cancelled";
    state.endedAt = now;
    state.players = this._rankPlayers(state.players);
    const payload = this.snapshot(state.id, now);
    this.games.delete(gameId);
    return payload;
  }
}
