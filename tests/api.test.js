import assert from "node:assert/strict";
import test from "node:test";

import { api, createRoomAsHost, login, sleep, startTestApp, waitFor } from "./helpers.js";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function waitSettled(baseUrl, token, roomId, drawId, timeoutMs = 3000) {
  return waitFor(
    async () => {
      const res = await api(baseUrl, "GET", `/api/rooms/${roomId}/results`, { token });
      if (res.status !== 200) return null;
      return res.data.draws.find((d) => d.id === drawId && d.status !== "spinning") || null;
    },
    { timeoutMs, label: `draw ${drawId} settled` },
  );
}

test("完整主流程：建房、四人入场、开奖落库、库存扣减与候选人数", async (t) => {
  const ctx = await startTestApp();
  t.after(() => ctx.close());
  const setup = await createRoomAsHost(ctx.baseUrl, {
    title: "年度晚会",
    prizes: [{ name: "投影仪", quantity: 2, description: "一等奖" }],
    joinerDevIds: ["guest_01", "guest_02", "guest_03"],
  });
  assert.equal(setup.joiners.length, 3);
  assert.equal(setup.state.members.length, 4);
  assert.equal(setup.state.prizes[0].remainingQty, 2);
  assert.equal(setup.state.you.role, "host");

  const preview = await api(ctx.baseUrl, "GET", `/api/rooms/code/${setup.room.code}/preview`);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.room.memberCount, 4);
  assert.equal(preview.data.members, undefined);
  assert.equal(preview.data.prizes[0].name, "投影仪");

  const started = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/draws`, {
    token: setup.host.token,
    body: { prizeId: setup.prizes[0].id },
  });
  assert.equal(started.status, 201);
  const draw = started.data.draw;
  assert.equal(draw.candidateCount, 4);
  assert.equal(draw.groups.length, 1);
  assert.equal(draw.groups[0].members.length, 4);
  assert.equal(draw.groups[draw.winningGroupIndex].members[draw.winnerIndexInGroup].id, draw.winnerId);
  assert.equal(draw.algorithmVersion, "draw-v1");
  assert.equal(started.data.prize.remainingQty, 1);

  const busy = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/draws`, {
    token: setup.host.token,
    body: { prizeId: setup.prizes[0].id },
  });
  assert.equal(busy.status, 409);
  assert.equal(busy.data.error.code, "ROOM_BUSY");

  const settled = await waitSettled(ctx.baseUrl, setup.host.token, setup.room.id, draw.id);
  assert.equal(settled.status, "settled");
  assert.equal(settled.winner.id, draw.winnerId);
  assert.ok(settled.settledAt >= draw.startedAt);

  const state = await api(ctx.baseUrl, "GET", `/api/rooms/${setup.room.id}/state`, { token: setup.host.token });
  assert.equal(state.data.activeStage.type, "idle");
  assert.equal(state.data.prizes[0].remainingQty, 1);

  const records = await api(ctx.baseUrl, "GET", "/api/me/records", { token: setup.host.token });
  assert.equal(records.status, 200);
});

test("抽奖资格排除：每人限中一次、撤销回补库存并恢复候选资格、库存耗尽拦截", async (t) => {
  const ctx = await startTestApp();
  t.after(() => ctx.close());
  const setup = await createRoomAsHost(ctx.baseUrl, {
    prizes: [
      { name: "一等奖", quantity: 1 },
      { name: "二等奖", quantity: 1 },
      { name: "三等奖", quantity: 2 },
    ],
    joinerDevIds: ["guest_01", "guest_02", "guest_03"],
  });
  const [p1, p2, p3] = setup.prizes;
  const counts = [];
  let lastDraw;
  for (const prize of [p1, p2, p3]) {
    const res = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/draws`, {
      token: setup.host.token,
      body: { prizeId: prize.id },
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    counts.push(res.data.draw.candidateCount);
    lastDraw = res.data.draw;
    const settled = await waitSettled(ctx.baseUrl, setup.host.token, setup.room.id, lastDraw.id);
    assert.equal(settled.status, "settled");
  }
  assert.deepEqual(counts, [4, 3, 2]);

  const noCandidates = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/draws`, {
    token: setup.host.token,
    body: { prizeId: p3.id },
  });
  assert.equal(noCandidates.status, 409);
  assert.equal(noCandidates.data.error.code, "NOT_ENOUGH_CANDIDATES");
  assert.equal(noCandidates.data.error.details.candidateCount, 1);

  // 撤销第三轮：库存恢复、候选人恢复为 2 人
  const voided = await api(ctx.baseUrl, "POST", `/api/draws/${lastDraw.id}/void`, {
    token: setup.host.token,
    body: { reason: "中奖者已离场，经现场确认重抽" },
  });
  assert.equal(voided.status, 200);
  assert.equal(voided.data.draw.status, "voided");
  assert.equal(voided.data.draw.voidReason, "中奖者已离场，经现场确认重抽");
  const stateAfterVoid = await api(ctx.baseUrl, "GET", `/api/rooms/${setup.room.id}/state`, { token: setup.host.token });
  assert.equal(stateAfterVoid.data.prizes[2].remainingQty, 2);
  const redraw = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/draws`, {
    token: setup.host.token,
    body: { prizeId: p3.id },
  });
  assert.equal(redraw.status, 201, JSON.stringify(redraw.data));
  assert.equal(redraw.data.draw.candidateCount, 2);
  await waitSettled(ctx.baseUrl, setup.host.token, setup.room.id, redraw.data.draw.id);

  const invalidReason = await api(ctx.baseUrl, "POST", `/api/draws/${redraw.data.draw.id}/void`, {
    token: setup.host.token,
    body: { reason: " " },
  });
  assert.equal(invalidReason.status, 400);
});

test("规则 none：同一奖品库存抽完后返回 NO_STOCK；同一轮不能重复撤销", async (t) => {
  const ctx = await startTestApp();
  t.after(() => ctx.close());
  const setup = await createRoomAsHost(ctx.baseUrl, {
    prizes: [{ name: "唯一奖品", quantity: 1 }],
    settings: { ruleType: "none", hostEligible: true },
    joinerDevIds: ["guest_01", "guest_02"],
  });
  const first = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/draws`, {
    token: setup.host.token,
    body: { prizeId: setup.prizes[0].id },
  });
  assert.equal(first.status, 201);
  await waitSettled(ctx.baseUrl, setup.host.token, setup.room.id, first.data.draw.id);
  const exhausted = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/draws`, {
    token: setup.host.token,
    body: { prizeId: setup.prizes[0].id },
  });
  assert.equal(exhausted.status, 409);
  assert.equal(exhausted.data.error.code, "NO_STOCK");
  const v1 = await api(ctx.baseUrl, "POST", `/api/draws/${first.data.draw.id}/void`, {
    token: setup.host.token,
    body: { reason: "测试撤销" },
  });
  assert.equal(v1.status, 200);
  const v2 = await api(ctx.baseUrl, "POST", `/api/draws/${first.data.draw.id}/void`, {
    token: setup.host.token,
    body: { reason: "重复撤销" },
  });
  assert.equal(v2.status, 409);
  assert.equal(v2.data.error.code, "DRAW_NOT_SETTLED");
});

test("并发与幂等：10 个并发请求仅 1 次成功；相同 Idempotency-Key 返回同一轮", async (t) => {
  const ctx = await startTestApp();
  t.after(() => ctx.close());
  const setup = await createRoomAsHost(ctx.baseUrl, {
    prizes: [{ name: "咖啡卡", quantity: 5 }],
    settings: { ruleType: "none", hostEligible: true },
    joinerDevIds: ["guest_01", "guest_02", "guest_03"],
  });
  const requests = Array.from({ length: 10 }, () =>
    api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/draws`, {
      token: setup.host.token,
      body: { prizeId: setup.prizes[0].id },
    }),
  );
  const results = await Promise.all(requests);
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(results.filter((r) => r.status === 409 && r.data.error.code === "ROOM_BUSY").length, 9);
  const first = results.find((r) => r.status === 201).data.draw;
  await waitSettled(ctx.baseUrl, setup.host.token, setup.room.id, first.id);

  const key = `idem-${Date.now()}`;
  const [a, b] = await Promise.all([
    api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/draws`, {
      token: setup.host.token,
      body: { prizeId: setup.prizes[0].id },
      headers: { "idempotency-key": key },
    }),
    api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/draws`, {
      token: setup.host.token,
      body: { prizeId: setup.prizes[0].id },
      headers: { "idempotency-key": key },
    }),
  ]);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal(a.data.draw.id, b.data.draw.id);
  await waitSettled(ctx.baseUrl, setup.host.token, setup.room.id, a.data.draw.id);
  const resultsAfter = await api(ctx.baseUrl, "GET", `/api/rooms/${setup.room.id}/results`, { token: setup.host.token });
  assert.equal(resultsAfter.data.draws.length, 2);
  assert.equal(resultsAfter.data.draws.find((d) => d.id === first.id).status, "settled");
});

test("权限、锁定入场、重置房间码、移除成员与结束活动", async (t) => {
  const ctx = await startTestApp();
  t.after(() => ctx.close());
  const setup = await createRoomAsHost(ctx.baseUrl, {
    prizes: [{ name: "礼品", quantity: 1 }],
    joinerDevIds: ["guest_01", "guest_02"],
  });
  const guest = setup.joiners[0];
  const denied = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/draws`, {
    token: guest.token,
    body: { prizeId: setup.prizes[0].id },
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.data.error.code, "NOT_HOST");

  const qr = await api(ctx.baseUrl, "GET", `/api/rooms/${setup.room.id}/qrcode`, { token: setup.host.token });
  assert.equal(qr.status, 200);
  assert.equal(qr.data.mode, "demo");
  assert.match(qr.data.imageDataUrl, /^data:image\/png;base64,/);
  assert.match(qr.data.demoUrl, /\/demo\/\?room=/);

  const qrForbidden = await api(ctx.baseUrl, "GET", `/api/rooms/${setup.room.id}/qrcode`, { token: guest.token });
  assert.equal(qrForbidden.status, 403);

  const lock = await api(ctx.baseUrl, "PATCH", `/api/rooms/${setup.room.id}`, {
    token: setup.host.token,
    body: { allowJoin: false },
  });
  assert.equal(lock.status, 200);
  assert.equal(lock.data.room.allowJoin, false);
  const late = await login(ctx.baseUrl, "guest_03", "迟到者");
  const closed = await api(ctx.baseUrl, "POST", `/api/rooms/code/${setup.room.code}/join`, {
    token: late.token,
    body: { displayName: "迟到者" },
  });
  assert.equal(closed.status, 409);
  assert.equal(closed.data.error.code, "JOIN_CLOSED");
  await api(ctx.baseUrl, "PATCH", `/api/rooms/${setup.room.id}`, { token: setup.host.token, body: { allowJoin: true } });
  const joined = await api(ctx.baseUrl, "POST", `/api/rooms/code/${setup.room.code}/join`, { token: late.token, body: { displayName: "迟到者" } });
  assert.equal(joined.status, 201);

  const oldCode = setup.room.code;
  const reset = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/reset-code`, { token: setup.host.token });
  assert.equal(reset.status, 200);
  assert.notEqual(reset.data.code, oldCode);
  assert.equal((await api(ctx.baseUrl, "GET", `/api/rooms/code/${oldCode}/preview`)).status, 404);
  assert.equal((await api(ctx.baseUrl, "GET", `/api/rooms/code/${reset.data.code}/preview`)).status, 200);

  const state = await api(ctx.baseUrl, "GET", `/api/rooms/${setup.room.id}/state`, { token: setup.host.token });
  const target = state.data.members.find((m) => m.id === guest.member.id);
  assert.ok(target);
  const removed = await api(ctx.baseUrl, "DELETE", `/api/rooms/${setup.room.id}/members/${guest.member.id}`, { token: setup.host.token });
  assert.equal(removed.status, 200);
  const guestState = await api(ctx.baseUrl, "GET", `/api/rooms/${setup.room.id}/state`, { token: guest.token });
  assert.equal(guestState.status, 403);
  const rejoin = await api(ctx.baseUrl, "POST", `/api/rooms/code/${reset.data.code}/join`, { token: guest.token, body: { displayName: "想回来" } });
  assert.equal(rejoin.status, 403);
  assert.equal(rejoin.data.error.code, "MEMBER_REMOVED");
  const hostRemoveSelf = await api(ctx.baseUrl, "DELETE", `/api/rooms/${setup.room.id}/members/${state.data.you.memberId}`, { token: setup.host.token });
  assert.equal(hostRemoveSelf.status, 400);

  const ended = await api(ctx.baseUrl, "POST", `/api/rooms/${setup.room.id}/end`, { token: setup.host.token });
  assert.equal(ended.status, 200);
  assert.equal(ended.data.room.status, "ended");
  const afterEnded = await api(ctx.baseUrl, "GET", `/api/rooms/code/${reset.data.code}/preview`);
  assert.equal(afterEnded.data.room.status, "ended");
  const tooLate = await login(ctx.baseUrl, "guest_04", "太晚");
  const joinEnded = await api(ctx.baseUrl, "POST", `/api/rooms/code/${reset.data.code}/join`, { token: tooLate.token, body: { displayName: "太晚" } });
  assert.equal(joinEnded.status, 409);
});

test("头像上传校验、资料更新、成员列表脱敏与 preview 不泄露成员信息", async (t) => {
  const ctx = await startTestApp();
  t.after(() => ctx.close());
  const host = await login(ctx.baseUrl, "host_avatar", "房主");
  const bad = await api(ctx.baseUrl, "POST", "/api/media/avatar", {
    token: host.token,
    body: { dataUrl: "data:image/png;base64,QUJDREVGR0hJSktMTU5P" },
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error.code, "INVALID_AVATAR");

  const uploaded = await api(ctx.baseUrl, "POST", "/api/media/avatar", {
    token: host.token,
    body: { dataUrl: `data:image/png;base64,${TINY_PNG_BASE64}` },
  });
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.data));
  assert.match(uploaded.data.url, /^\/uploads\/avatars\/[a-f0-9]{64}\.png$/);
  const imageRes = await fetch(ctx.baseUrl + uploaded.data.url);
  assert.equal(imageRes.status, 200);
  assert.equal(imageRes.headers.get("content-type"), "image/png");

  const created = await api(ctx.baseUrl, "POST", "/api/rooms", {
    token: host.token,
    body: { title: "头像测试", prizes: [{ name: "奖品", quantity: 1 }] },
  });
  const room = created.data.room;
  await api(ctx.baseUrl, "POST", `/api/rooms/${room.id}/open`, { token: host.token });
  const state0 = await api(ctx.baseUrl, "GET", `/api/rooms/${room.id}/state`, { token: host.token });
  const hostMemberId = state0.data.you.memberId;
  const patched = await api(ctx.baseUrl, "PATCH", `/api/rooms/${room.id}/me`, {
    token: host.token,
    body: { displayName: "金牌主持", avatarUrl: uploaded.data.url },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.member.displayName, "金牌主持");
  assert.equal(patched.data.member.avatarUrl, uploaded.data.url);

  const guest = await login(ctx.baseUrl, "guest_avatar", "来宾");
  const badAvatarJoin = await api(ctx.baseUrl, "POST", `/api/rooms/code/${room.code}/join`, {
    token: guest.token,
    body: { displayName: "来宾", avatarUrl: "https://evil.example/x.png" },
  });
  assert.equal(badAvatarJoin.status, 400);
  const joined = await api(ctx.baseUrl, "POST", `/api/rooms/code/${room.code}/join`, {
    token: guest.token,
    body: { displayName: "来宾", avatarUrl: uploaded.data.url },
  });
  assert.equal(joined.status, 201);
  const state = await api(ctx.baseUrl, "GET", `/api/rooms/${room.id}/state`, { token: guest.token });
  assert.equal(state.status, 200);
  assert.ok(state.data.members.every((m) => !("openid" in m) && !("userId" in m) && !("user_id" in m)));
  assert.equal(state.data.you.memberId, joined.data.member.id);
  const preview = await api(ctx.baseUrl, "GET", `/api/rooms/code/${room.code}/preview`);
  assert.equal(preview.data.members, undefined);
  assert.ok(!JSON.stringify(preview.data).includes("金牌主持"));
  assert.ok(state.data.members.some((m) => m.avatarUrl === uploaded.data.url));
  assert.ok(!JSON.stringify(state.data).includes(guest.token));
});

test("房间人数上限与开发登录开关", async (t) => {
  const ctx = await startTestApp({ maxRoomMembers: 2 });
  t.after(() => ctx.close());
  const setup = await createRoomAsHost(ctx.baseUrl, { joinerDevIds: ["guest_01"] });
  const third = await login(ctx.baseUrl, "guest_02", "第三人");
  const full = await api(ctx.baseUrl, "POST", `/api/rooms/code/${setup.room.code}/join`, { token: third.token, body: { displayName: "第三人" } });
  assert.equal(full.status, 409);
  assert.equal(full.data.error.code, "ROOM_FULL");

  const prodLike = await startTestApp({ devMode: false });
  t.after(() => prodLike.close());
  const disabled = await api(prodLike.baseUrl, "POST", "/api/auth/dev-login", { body: { devId: "dev_user", nickname: "测试" } });
  assert.equal(disabled.status, 403);
  const wx = await api(prodLike.baseUrl, "POST", "/api/auth/wx-login", { body: { code: "fake" } });
  assert.equal(wx.status, 503);
});
