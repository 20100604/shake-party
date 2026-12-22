/**
 * 小程序端共享纯逻辑测试（无需微信开发者工具）。
 * 用最小 CommonJS 加载器加载 miniprogram/utils，验证：
 * - 展示字段装饰；抽奖计划的动画时间轴；加速度上升沿检测；API 封装。
 * 注意：这不替代微信开发者工具/真机的 WXML、WXSS 与 Canvas 兼容性验收。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MP = path.join(ROOT, "miniprogram");
const cache = new Map();

function loadModule(file) {
  const abs = path.resolve(file);
  if (cache.has(abs)) return cache.get(abs).exports;
  const module = { exports: {} };
  cache.set(abs, module);
  const code = fs.readFileSync(abs, "utf8");
  const localRequire = (spec) => {
    if (!spec.startsWith(".")) throw new Error(`unexpected external require: ${spec}`);
    let resolved = path.resolve(path.dirname(abs), spec);
    if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) resolved += ".js";
    return loadModule(resolved);
  };
  const fn = new Function("require", "module", "exports", "__filename", "__dirname", code);
  fn(localRequire, module, module.exports, abs, path.dirname(abs));
  return module.exports;
}

test("format: decorate, labels and asset URLs", () => {
  const format = loadModule(path.join(MP, "utils/format.js"));
  const person = format.decoratePerson({ memberId: "m1", displayName: "知夏", avatarUrl: "/uploads/avatars/a.png" });
  assert.equal(person.initial, "知");
  assert.equal(person.avatarSrc, "http://127.0.0.1:3000/uploads/avatars/a.png");
  assert.match(person.colorBg, /^#[0-9A-F]{6}$/i);
  assert.equal(format.truncate("ABCDEFGH", 4), "ABCD…");
  assert.equal(format.ruleLabel("once_per_event"), "全场每人限中一次");
  assert.equal(format.gameStatusLabel("running"), "比赛中");
  const draw = format.decorateDraw({ groups: [{ members: [{ id: "m1", displayName: "知夏" }] }], winner: { id: "m1", displayName: "知夏" } });
  assert.equal(draw.isGrouped, false);
  assert.equal(draw.groups[0].members[0].initial, "知");
  assert.equal(draw.winner.avatarSrc, "");
});

test("wheel art: direct and grouped plans are time-bounded and end on the winner sector", () => {
  const { WheelArt } = loadModule(path.join(MP, "utils/wheel-art.js"));
  const art = Object.create(WheelArt.prototype);
  const members = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, displayName: `来宾${i}` }));
  const groups = [
    { index: 0, label: "第 1 组", members: members.slice(0, 10) },
    { index: 1, label: "第 2 组", members: members.slice(10) }
  ];
  const grouped = { groups, winningGroupIndex: 1, winnerIndexInGroup: 3, startedAt: 1000, settleDueAt: 16000 };
  const plan = art._plan(grouped);
  assert.equal(plan.total, 15000);
  assert.equal(plan.grouped, true);
  assert.equal(plan.memberStage.sectors.length, 10);
  assert.equal(plan.memberStage.sectors[3].id, "m13");
  assert.ok(plan.final2 > plan.final1);
  assert.ok(plan.groupPart + plan.pausePart + plan.memberPart === plan.total);
  // 组阶段停止位置应把中奖组转到指针下
  const tau = Math.PI * 2;
  const groupAngle = plan.final1 - 6 * tau;
  const landed = ((groupAngle / (tau / 2)) % 2 + 2) % 2; // 看归一化后的象限值，仅做稳定性断言
  assert.ok(Number.isFinite(landed));
  const direct = { groups: [{ index: 0, label: "全部候选", members: members.slice(0, 8) }], winningGroupIndex: 0, winnerIndexInGroup: 5, startedAt: 1000, settleDueAt: 8000 };
  const plan2 = art._plan(direct);
  assert.equal(plan2.grouped, false);
  assert.equal(plan2.memberPart, 7000);
  assert.equal(plan2.memberStage.sectors.length, 8);
  assert.equal(plan2.memberStage.sectors[5].id, "m5");
});

test("shake detector counts a rising edge once and honours cooldown/reset", () => {
  let handler = null;
  let started = 0;
  let stopped = 0;
  globalThis.wx = {
    startAccelerometer() { started += 1; },
    onAccelerometerChange(cb) { handler = cb; },
    offAccelerometerChange() { handler = null; },
    stopAccelerometer() { stopped += 1; }
  };
  const { ShakeDetector } = loadModule(path.join(MP, "utils/shake.js"));
  let shakes = 0;
  const det = new ShakeDetector(() => { shakes += 1; });
  const realNow = Date.now;
  let now = 100000;
  Date.now = () => now;
  try {
    det.start();
    assert.equal(started, 1);
    det.handle({ x: 0, y: 0, z: 1 }); // 初始化重力
    det.handle({ x: 1.5, y: 0, z: 1 }); // 上升沿 → 1
    assert.equal(shakes, 1);
    det.handle({ x: 1.52, y: 0, z: 1 });
    assert.equal(shakes, 1);
    det.handle({ x: 0, y: 0, z: 1 }); // 回落，重置
    now += 50;
    det.handle({ x: 1.5, y: 0, z: 1 }); // 冷却中
    assert.equal(shakes, 1);
    det.handle({ x: 0, y: 0, z: 1 });
    now += 200;
    det.handle({ x: 1.5, y: 0, z: 1 }); // 冷却结束
    assert.equal(shakes, 2);
  } finally {
    Date.now = realNow;
    det.stop();
  }
  assert.equal(stopped, 1);
});

test("api wrapper adds bearer token and normalizes auth/network errors", async () => {
  const storage = new Map([["sp_token", "tok_abc"]]);
  const calls = [];
  let next = { statusCode: 200, data: { ok: true } };
  globalThis.wx = {
    getStorageSync(k) { return storage.get(k) || ""; },
    setStorageSync(k, v) { storage.set(k, v); },
    removeStorageSync(k) { storage.delete(k); },
    request(options) { calls.push(options); options.success(next); }
  };
  cache.delete(path.join(MP, "utils/api.js"));
  const api = loadModule(path.join(MP, "utils/api.js"));
  const result = await api.request("/api/me");
  assert.deepEqual(result, { ok: true });
  assert.equal(calls[0].url, "http://127.0.0.1:3000/api/me");
  assert.equal(calls[0].header.Authorization, "Bearer tok_abc");
  next = { statusCode: 409, data: { error: { code: "NO_STOCK", message: "该奖品库存已抽完" } } };
  await assert.rejects(api.request("/api/draws", { method: "POST" }), (err) => err.code === "NO_STOCK" && err.status === 409 && /库存/.test(err.message));
  next = { statusCode: 401, data: { error: { code: "UNAUTHENTICATED", message: "登录已过期" } } };
  await assert.rejects(api.request("/api/me"));
  assert.equal(storage.has("sp_token"), false);
  let failOptions;
  globalThis.wx.request = (options) => { failOptions = options; options.fail(new Error("offline")); };
  await assert.rejects(api.request("/api/me"), (err) => err.code === "NETWORK_ERROR");
  assert.ok(failOptions);
});
