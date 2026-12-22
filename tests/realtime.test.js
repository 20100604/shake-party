import assert from "node:assert/strict";
import test from "node:test";
import WebSocket from "ws";

import { api, createRoomAsHost, login, sleep, startTestApp, waitFor } from "./helpers.js";

async function connectRoom(ctx, token, roomCode) {
  const ticketRes = await api(ctx.baseUrl, "POST", "/api/realtime/ticket", { token, body: { roomCode } });
  assert.equal(ticketRes.status, 200, JSON.stringify(ticketRes.data));
  const ws = new WebSocket(`${ctx.baseUrl.replace(/^http/, "ws")}${ticketRes.data.path}`);
  const events = [];
  const waiters = [];
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString("utf8"));
    events.push(msg);
    for (const waiter of [...waiters]) {
      if (waiter.type === msg.type && (!waiter.predicate || waiter.predicate(msg))) {
        clearTimeout(waiter.timer);
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve(msg);
      }
    }
  });
  const waitEvent = (type, { predicate = null, timeoutMs = 5000 } = {}) => {
    const existing = events.find((e) => e.type === type && (!predicate || predicate(e)));
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const waiter = { type, predicate, resolve, timer: null };
      waiter.timer = setTimeout(() => {
        const i = waiters.indexOf(waiter);
        if (i >= 0) waiters.splice(i, 1);
        reject(new Error(`timeout waiting for ${type}; got ${events.map((e) => e.type).join(",")}`));
      }, timeoutMs);
      waiters.push(waiter);
    });
  };
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  await waitEvent("room.snapshot");
  return {
    ws,
    events,
    ticket: ticketRes.data.ticket,
    waitEvent,
    send(message) {
      ws.send(JSON.stringify(message));
    },
    async close() {
      if (ws.readyState === WebSocket.OPEN) {
        await new Promise((resolve) => {
          ws.once("close", resolve);
          ws.close();
        });
      }
    },
  };
}

test("实时抽奖：两个客户端收到同一轮 draw.started 与 draw.settled，seq 单调递增", async (t) => {
  const ctx = await startTestApp();
  const setup = await createRoomAsHost(ctx.baseUrl, {
    prizes: [{ name: "大奖", quantity: 1 }],
    joinerDevIds: ["guest_01", "guest_02"],
  });
  const c1 = await connectRoom(ctx, setup.joiners[0].token, setup.room.code);
  const c2 = await connectRoom(ctx, setup.host.token, setup.room.code);
  t.after(async () => {
    await c1.close();
    await c2.close();
    await ctx.close();
  });
  const snap = c1.events.find((e) => e.type === "room.snapshot");
  assert.equal(snap.payload.members.length, 3);
  assert.equal(snap.payload.you.role, "member");
  assert.ok(snap.payload.members.find((m) => m.id === setup.joiners[0].member.id).online);

  const started = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/draws`, {
    token: setup.host.token,
    body: { prizeId: setup.prizes[0].id },
  });
  assert.equal(started.status, 201);
  const drawId = started.data.draw.id;

  const [e1, e2] = await Promise.all([
    c1.waitEvent("draw.started", { predicate: (e) => e.payload.draw.id === drawId }),
    c2.waitEvent("draw.started", { predicate: (e) => e.payload.draw.id === drawId }),
  ]);
  assert.equal(e1.payload.draw.winnerId, started.data.draw.winnerId);
  assert.equal(e2.payload.draw.winnerId, started.data.draw.winnerId);
  const [s1, s2] = await Promise.all([
    c1.waitEvent("draw.settled", { predicate: (e) => e.payload.drawId === drawId }),
    c2.waitEvent("draw.settled", { predicate: (e) => e.payload.drawId === drawId }),
  ]);
  assert.equal(s1.payload.winner.id, started.data.draw.winnerId);
  assert.equal(s2.payload.status, "settled");

  for (const client of [c1, c2]) {
    const seqs = client.events.filter((e) => e.type !== "pong").map((e) => e.seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
    assert.equal(new Set(seqs).size, seqs.length);
  }
});

test("WSS 游戏全流程：ticket 鉴权、lobby、倒计时、10Hz tick、输入限速与权威结算", async (t) => {
  const ctx = await startTestApp();
  const setup = await createRoomAsHost(ctx.baseUrl, {
    prizes: [{ name: "奖品", quantity: 1 }],
    joinerDevIds: ["guest_01", "guest_02", "guest_03"],
  });
  const p1 = setup.joiners[0];
  const p2 = setup.joiners[1];
  const c1 = await connectRoom(ctx, p1.token, setup.room.code);
  const c2 = await connectRoom(ctx, p2.token, setup.room.code);
  let timer = null;
  t.after(async () => {
    if (timer) clearInterval(timer);
    await c1.close();
    await c2.close();
    await ctx.close();
  });

  const created = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/games`, {
    token: setup.host.token,
    body: { type: "horse" },
  });
  assert.equal(created.status, 201);
  const gameId = created.data.game.id;
  assert.equal(created.data.game.status, "lobby");
  await Promise.all([
    c1.waitEvent("game.lobby", { predicate: (e) => e.payload.game.id === gameId }),
    c2.waitEvent("game.lobby", { predicate: (e) => e.payload.game.id === gameId }),
  ]);

  const j1 = await api(ctx.baseUrl, "POST", `/api/games/${gameId}/join`, { token: p1.token });
  assert.equal(j1.status, 200);
  const j2 = await api(ctx.baseUrl, "POST", `/api/games/${gameId}/join`, { token: p2.token });
  assert.equal(j2.status, 200);
  assert.deepEqual(j2.data.game.participants.map((p) => p.slotNo), [1, 2]);
  await c1.waitEvent("game.lobby", { predicate: (e) => e.payload.game.id === gameId && e.payload.game.participants.length === 2 });

  const start = await api(ctx.baseUrl, "POST", `/api/games/${gameId}/start`, { token: setup.host.token });
  assert.equal(start.status, 200, JSON.stringify(start.data));
  const countdown1 = await c1.waitEvent("game.countdown", { predicate: (e) => e.payload.game.id === gameId });
  assert.equal(countdown1.payload.game.status, "countdown");
  assert.ok(countdown1.payload.game.startsAt > Date.now() - 50);
  const running1 = await c1.waitEvent("game.running", { predicate: (e) => e.payload.game.id === gameId, timeoutMs: 2500 });
  assert.equal(running1.payload.game.status, "running");

  // 第一位玩家通过 WSS 持续上报聚合摇动次数；第二位玩家不操作。
  let seq = 0;
  timer = setInterval(() => {
    seq += 1;
    c1.send({ type: "game.input", payload: { gameId, seq, count: 4 } });
  }, 80);
  const finished = await c1.waitEvent("game.finished", { predicate: (e) => e.payload.game.id === gameId, timeoutMs: 4500 });
  clearInterval(timer);
  const game = finished.payload.game;
  assert.equal(game.status, "finished");
  const ranked = [...game.participants].sort((a, b) => a.finalRank - b.finalRank);
  assert.equal(ranked[0].memberId, p1.member.id);
  assert.equal(ranked[0].finalRank, 1);
  assert.ok(ranked[0].finishMs !== null);
  assert.equal(ranked[1].memberId, p2.member.id);
  assert.equal(ranked[1].finalRank, 2);

  const ticks = c2.events.filter((e) => e.type === "game.tick" && e.payload.gameId === gameId);
  assert.ok(ticks.length >= 2, `expected ticks, got ${ticks.length}`);
  assert.ok(ticks.every((e, i) => i === 0 || e.seq > ticks[i - 1].seq));
  assert.ok(ticks.some((e) => e.payload.players.some((p) => p.memberId === p1.member.id && p.progress > 0)));

  const detail = await api(ctx.baseUrl, "GET", `/api/games/${gameId}`, { token: p2.token });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.game.status, "finished");
  assert.equal(detail.data.game.participants.find((p) => p.memberId === p1.member.id).finalRank, 1);
  const results = await api(ctx.baseUrl, "GET", `/api/rooms/${setup.room.id}/results`, { token: p2.token });
  assert.equal(results.data.games[0].id, gameId);
  assert.equal(results.data.games[0].status, "finished");
  const records = await api(ctx.baseUrl, "GET", "/api/me/records", { token: p1.token });
  assert.ok(records.data.games.some((g) => g.gameId === gameId && g.finalRank === 1));
});

test("WSS ticket 一次性使用；未带 ticket 的连接被拒绝", async (t) => {
  const ctx = await startTestApp();
  t.after(() => ctx.close());
  const setup = await createRoomAsHost(ctx.baseUrl, { joinerDevIds: ["guest_01"] });
  const ticketRes = await api(ctx.baseUrl, "POST", "/api/realtime/ticket", {
    token: setup.host.token,
    body: { roomCode: setup.room.code },
  });
  assert.equal(ticketRes.status, 200);
  const wsUrl = `${ctx.baseUrl.replace(/^http/, "ws")}${ticketRes.data.path}`;
  const ws1 = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws1.once("open", resolve);
    ws1.once("error", reject);
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const second = new WebSocket(wsUrl);
  const outcome = await new Promise((resolve) => {
    second.once("open", () => resolve("open"));
    second.once("unexpected-response", (_req, res) => resolve(`http-${res.statusCode}`));
    second.once("error", () => resolve("error"));
    setTimeout(() => resolve("timeout"), 1000);
  });
  assert.ok(outcome !== "open", `reused ticket should fail, got ${outcome}`);
  ws1.close();
  const unauthorized = new WebSocket(`${ctx.baseUrl.replace(/^http/, "ws")}/ws`);
  const outcome2 = await new Promise((resolve) => {
    unauthorized.once("open", () => resolve("open"));
    unauthorized.once("unexpected-response", (_req, res) => resolve(`http-${res.statusCode}`));
    unauthorized.once("error", () => resolve("error"));
    setTimeout(() => resolve("timeout"), 1000);
  });
  assert.notEqual(outcome2, "open");
});

test("13 人自动分为 7+6 两组，WSS 下发完整分组且赢家映射一致", async (t) => {
  const ctx = await startTestApp();
  const joiners = Array.from({ length: 12 }, (_, i) => `guest_${String(i + 1).padStart(2, "0")}`);
  const setup = await createRoomAsHost(ctx.baseUrl, {
    prizes: [{ name: "团队奖", quantity: 1 }],
    settings: { ruleType: "none", hostEligible: true },
    joinerDevIds: joiners,
  });
  const c = await connectRoom(ctx, setup.host.token, setup.room.code);
  t.after(async () => {
    await c.close();
    await ctx.close();
  });
  const res = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/draws`, {
    token: setup.host.token,
    body: { prizeId: setup.prizes[0].id },
  });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  const draw = res.data.draw;
  assert.equal(draw.candidateCount, 13);
  assert.deepEqual(draw.groups.map((g) => g.members.length), [7, 6]);
  assert.ok(draw.durationMs === 120);
  const evt = await c.waitEvent("draw.started", { predicate: (e) => e.payload.draw.id === draw.id });
  const startedDraw = evt.payload.draw;
  assert.equal(startedDraw.groups[startedDraw.winningGroupIndex].members[startedDraw.winnerIndexInGroup].id, startedDraw.winnerId);
  const settled = await c.waitEvent("draw.settled", { predicate: (e) => e.payload.drawId === draw.id });
  assert.equal(settled.payload.winner.id, startedDraw.winnerId);
});

test("房主结束活动会取消进行中的游戏，广播 game.finished(cancelled)", async (t) => {
  const ctx = await startTestApp();
  const setup = await createRoomAsHost(ctx.baseUrl, {
    joinerDevIds: ["guest_01", "guest_02"],
  });
  const c = await connectRoom(ctx, setup.host.token, setup.room.code);
  t.after(async () => {
    await c.close();
    await ctx.close();
  });
  const created = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/games`, { token: setup.host.token, body: { type: "tree" } });
  const gameId = created.data.game.id;
  await api(ctx.baseUrl, "POST", `/api/games/${gameId}/join`, { token: setup.joiners[0].token });
  await api(ctx.baseUrl, "POST", `/api/games/${gameId}/join`, { token: setup.joiners[1].token });
  const started = await api(ctx.baseUrl, "POST", `/api/games/${gameId}/start`, { token: setup.host.token });
  assert.equal(started.status, 200);
  await c.waitEvent("game.running", { predicate: (e) => e.payload.game.id === gameId, timeoutMs: 2000 });
  const ended = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/end`, { token: setup.host.token });
  assert.equal(ended.status, 200);
  assert.equal(ended.data.room.status, "ended");
  const finished = await c.waitEvent("game.finished", { predicate: (e) => e.payload.game.id === gameId });
  assert.equal(finished.payload.game.status, "cancelled");
  const detail = await api(ctx.baseUrl, "GET", `/api/games/${gameId}`, { token: setup.host.token });
  assert.equal(detail.data.game.status, "cancelled");
});
