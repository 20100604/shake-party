import assert from "node:assert/strict";
import test from "node:test";

import { GameEngine } from "../server/src/game-engine.js";

const RULES = {
  countdownMs: 1000,
  durationMs: 3000,
  targetProgress: 10,
  refillPerSec: 8,
  bucketCapacity: 2,
  minPlayers: 2,
  maxPlayers: 8,
  tickMs: 50,
  broadcastMs: 100,
  persistMs: 500,
};

const PLAYERS = [
  { memberId: "m1", slotNo: 1, displayName: "甲", avatarUrl: null },
  { memberId: "m2", slotNo: 2, displayName: "乙", avatarUrl: null },
  { memberId: "m3", slotNo: 3, displayName: "丙", avatarUrl: null },
];

function makeEngine(extraRules = {}) {
  const events = [];
  const persisted = [];
  const finished = [];
  const engine = new GameEngine({
    rules: { ...RULES, ...extraRules },
    onBroadcast: (type, payload) => events.push({ type, payload }),
    onPersist: (gameId, players) => persisted.push({ gameId, players: players.map((p) => ({ id: p.memberId, progress: p.progress, finishMs: p.finishMs })) }),
    onFinished: (payload) => finished.push(payload),
  });
  return { engine, events, persisted, finished };
}

function addCountdown(engine, startsAt = 1000, endsAt = 4000) {
  return engine.addGame({ id: "g1", roomId: "r1", type: "horse", status: "countdown", startsAt, endsAt, rules: engine.rules, maxPlayers: 8 }, PLAYERS);
}

test("倒计时结束前不计分，开始后令牌桶限制速率并忽略重复 seq", () => {
  const { engine, events } = makeEngine();
  addCountdown(engine);
  assert.equal(engine.submitInput({ gameId: "g1", memberId: "m1", seq: 1, count: 1, now: 500 }).accepted, 0);
  engine.tick(500);
  assert.equal(events.length, 0);
  engine.tick(1000);
  assert.equal(events.filter((e) => e.type === "game.running").length, 1);

  const first = engine.submitInput({ gameId: "g1", memberId: "m1", seq: 1, count: 2, now: 1100 });
  assert.equal(first.accepted, 2);
  assert.equal(first.progress, 2);
  const duplicate = engine.submitInput({ gameId: "g1", memberId: "m1", seq: 1, count: 2, now: 1150 });
  assert.equal(duplicate.accepted, 0);
  assert.equal(duplicate.reason, "stale_seq");

  // 令牌上限为 2：100ms 回充 0.8 个，不足以再接受一次；再来 100ms 才可接受 1 次
  const second = engine.submitInput({ gameId: "g1", memberId: "m1", seq: 2, count: 2, now: 1200 });
  assert.equal(second.accepted, 0);
  assert.equal(second.progress, 2);
  const third = engine.submitInput({ gameId: "g1", memberId: "m1", seq: 3, count: 2, now: 1300 });
  assert.equal(third.accepted, 1);
  assert.equal(third.progress, 3);

  assert.equal(engine.submitInput({ gameId: "g1", memberId: "m1", seq: 3, count: -1, now: 1300 }).accepted, 0);
  assert.equal(engine.submitInput({ gameId: "g1", memberId: "m1", seq: 4, count: 51, now: 1300 }).accepted, 0);
  assert.equal(engine.submitInput({ gameId: "g1", memberId: "m9", seq: 1, count: 1, now: 1300 }).reason, "not_player");
});

test("持续超速上报会被限速并打异常标记，但不会突破目标进度", () => {
  const { engine } = makeEngine();
  addCountdown(engine, 1000, 20000);
  engine.tick(1000);
  let now = 1000;
  let seq = 0;
  let acceptedTotal = 0;
  for (let i = 0; i < 20; i += 1) {
    now += 50;
    seq += 1;
    const result = engine.submitInput({ gameId: "g1", memberId: "m1", seq, count: 10, now });
    acceptedTotal += result.accepted;
  }
  const state = engine.getState("g1");
  const p1 = state.players.find((p) => p.memberId === "m1");
  assert.ok(acceptedTotal <= Math.ceil((20 * 50 / 1000) * 8) + 2 + 1);
  assert.ok(p1.progress <= 10);
  assert.ok(p1.anomalyFlags & 1);
  assert.equal(engine.submitInput({ gameId: "g1", memberId: "m1", seq: seq + 1, count: 1, now: 2000 }).accepted, 0);
});

test("先完成目标者名次靠前；全部完成时立即结算并广播最终名单", () => {
  const { engine, events, finished } = makeEngine({ targetProgress: 6, refillPerSec: 20, bucketCapacity: 4 });
  addCountdown(engine, 1000, 10000);
  engine.tick(1000);
  // 甲先完成
  let r = engine.submitInput({ gameId: "g1", memberId: "m1", seq: 1, count: 4, now: 1100 });
  assert.equal(r.progress, 4);
  r = engine.submitInput({ gameId: "g1", memberId: "m1", seq: 2, count: 4, now: 1250 });
  assert.equal(r.finishMs, 250);
  // 乙随后完成
  engine.submitInput({ gameId: "g1", memberId: "m2", seq: 1, count: 4, now: 1300 });
  r = engine.submitInput({ gameId: "g1", memberId: "m2", seq: 2, count: 4, now: 1450 });
  assert.equal(r.finishMs, 450);
  // 丙未完成，到时后按进度排名
  engine.submitInput({ gameId: "g1", memberId: "m3", seq: 1, count: 3, now: 1500 });
  engine.tick(1500);
  assert.equal(finished.length, 0);
  engine.tick(10000);
  assert.equal(finished.length, 1);
  const final = finished[0];
  assert.equal(final.status, "finished");
  assert.deepEqual(final.participants.map((p) => [p.memberId, p.finalRank]), [
    ["m1", 1],
    ["m2", 2],
    ["m3", 3],
  ]);
  assert.equal(final.participants[0].finishMs, 250);
  assert.equal(events.at(-1).type, "game.finished");
  assert.equal(engine.getState("g1"), null);
});

test("计时到点时未完赛者按进度降序；同进度按先达到该进度者优先", () => {
  const { engine, finished } = makeEngine({ targetProgress: 10, refillPerSec: 10, bucketCapacity: 4, durationMs: 1000 });
  addCountdown(engine, 1000, 2000);
  engine.tick(1000);
  // A、B 都到 4；A 先到。C 只到 2。
  engine.submitInput({ gameId: "g1", memberId: "m1", seq: 1, count: 4, now: 1100 });
  engine.submitInput({ gameId: "g1", memberId: "m2", seq: 1, count: 4, now: 1200 });
  engine.submitInput({ gameId: "g1", memberId: "m3", seq: 1, count: 2, now: 1300 });
  engine.tick(1999);
  assert.equal(finished.length, 0);
  engine.tick(2000);
  assert.equal(finished.length, 1);
  assert.deepEqual(finished[0].participants.map((p) => [p.memberId, p.finalRank]), [
    ["m1", 1],
    ["m2", 2],
    ["m3", 3],
  ]);
  assert.ok(finished[0].participants.every((p) => p.finishMs === null));
});

test("tick 按 broadcastMs 节流广播并按 persistMs 节流持久化；结束时可取消", () => {
  const { engine, events, persisted } = makeEngine();
  addCountdown(engine, 1000, 4000);
  engine.tick(1000);
  for (let now = 1000; now <= 1500; now += 50) engine.tick(now);
  const ticks = events.filter((e) => e.type === "game.tick");
  assert.ok(ticks.length >= 4 && ticks.length <= 7, `ticks=${ticks.length}`);
  assert.ok(persisted.length >= 1);
  const cancelled = engine.cancelGame("g1", 1600);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.endedAt, 1600);
  assert.equal(engine.getState("g1"), null);
  assert.ok(cancelled.participants.every((p) => Number.isInteger(p.finalRank)));
});

test("崩溃恢复后可从已有进度继续，注入的 now 保持一致", () => {
  let clock = 5000;
  const { engine, finished } = makeEngine({ targetProgress: 10, refillPerSec: 20, bucketCapacity: 4 });
  engine.now = () => clock;
  engine.addGame(
    { id: "g2", roomId: "r1", type: "tree", status: "running", startsAt: 4000, endsAt: 8000, rules: { ...engine.rules, durationMs: 4000 } },
    [{ ...PLAYERS[0], progress: 6 }, { ...PLAYERS[1], progress: 2, acceptedShakes: 2 }],
  );
  clock = 5100;
  engine.tick(clock);
  let r = engine.submitInput({ gameId: "g2", memberId: "m1", seq: 1, count: 4, now: 5150 });
  assert.equal(r.progress, 10);
  assert.equal(r.finishMs, 1150);
  engine.tick(8000);
  assert.equal(finished.length, 1);
  assert.equal(finished[0].participants.find((p) => p.memberId === "m1").finalRank, 1);
});
