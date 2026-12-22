import assert from "node:assert/strict";
import test from "node:test";

import { buildGroupSizes, drawWithSeed, planDraw } from "../server/src/draw-core.js";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededRandomInt(seed) {
  const rng = mulberry32(seed);
  return (max) => Math.floor(rng() * max);
}

test("buildGroupSizes 保持每组不超过 12 人、组数最少且大小最多差 1", () => {
  assert.deepEqual(buildGroupSizes(2), [2]);
  assert.deepEqual(buildGroupSizes(12), [12]);
  assert.deepEqual(buildGroupSizes(13), [7, 6]);
  assert.deepEqual(buildGroupSizes(24), [12, 12]);
  assert.deepEqual(buildGroupSizes(25), [9, 8, 8]);
  for (const n of [2, 3, 11, 12, 13, 24, 25, 57, 100]) {
    const sizes = buildGroupSizes(n);
    assert.equal(sizes.reduce((a, b) => a + b, 0), n);
    assert.ok(Math.max(...sizes) <= 12, `n=${n}`);
    assert.equal(sizes.length, Math.ceil(n / 12), `n=${n} group count`);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, `n=${n} balance`);
    assert.ok(sizes.every((s) => s >= 1));
  }
  assert.throws(() => buildGroupSizes(1));
  assert.throws(() => buildGroupSizes(12.5));
});

test("对 2–100 人，每个可能的均匀索引 k 都准确映射到中奖者、中奖组和组内索引", () => {
  for (const n of [2, 12, 13, 24, 25, 57, 100]) {
    const candidates = Array.from({ length: n }, (_, i) => ({ id: `m${i}` }));
    const sizes = buildGroupSizes(n);
    for (let k = 0; k < n; k += 1) {
      let calls = 0;
      const randomIntFn = (max) => {
        calls += 1;
        // 前 n-1 次返回 max-1，使 Fisher–Yates 成为恒等置换
        if (calls <= n - 1) return max - 1;
        return k;
      };
      const plan = planDraw(candidates, { randomIntFn });
      assert.equal(plan.winner.id, `m${k}`, `n=${n}, k=${k}`);
      assert.equal(plan.candidateCount, n);
      let offset = 0;
      let expectedGroup = 0;
      let expectedInGroup = 0;
      for (let gi = 0; gi < sizes.length; gi += 1) {
        if (k >= offset && k < offset + sizes[gi]) {
          expectedGroup = gi;
          expectedInGroup = k - offset;
          break;
        }
        offset += sizes[gi];
      }
      assert.equal(plan.winningGroupIndex, expectedGroup);
      assert.equal(plan.winnerIndexInGroup, expectedInGroup);
      assert.equal(plan.groups[expectedGroup].members[expectedInGroup].id, `m${k}`);
      assert.equal(plan.groups.reduce((sum, g) => sum + g.members.length, 0), n);
      assert.deepEqual(plan.groups.map((g) => g.members.length), sizes);
      assert.equal(new Set(plan.groups.flatMap((g) => g.members.map((m) => m.id))).size, n);
    }
  }
});

test("分组后整体分布均匀（25 人，固定随机种子，30000 次模拟）", () => {
  const n = 25;
  const candidates = Array.from({ length: n }, (_, i) => ({ id: `m${i}` }));
  const randomIntFn = seededRandomInt(20261221);
  const counts = new Map(candidates.map((c) => [c.id, 0]));
  const groupCounts = [0, 0, 0];
  const runs = 30000;
  for (let i = 0; i < runs; i += 1) {
    const plan = planDraw(candidates, { randomIntFn });
    counts.set(plan.winner.id, counts.get(plan.winner.id) + 1);
    groupCounts[plan.winningGroupIndex] += 1;
  }
  const expected = runs / n;
  for (const count of counts.values()) {
    assert.ok(Math.abs(count - expected) < expected * 0.18, `winner count out of tolerance: ${count} vs ${expected}`);
  }
  // 9/8/8 组被选中的概率分别约为 0.36 / 0.32 / 0.32
  assert.ok(Math.abs(groupCounts[0] / runs - 9 / 25) < 0.025);
  assert.ok(Math.abs(groupCounts[1] / runs - 8 / 25) < 0.025);
  assert.ok(Math.abs(groupCounts[2] / runs - 8 / 25) < 0.025);
});

test("planDraw 不修改入参；同一种子可复现，不同种子产生差异", () => {
  const candidates = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}` }));
  const before = JSON.stringify(candidates);
  planDraw(candidates, { randomIntFn: seededRandomInt(7) });
  assert.equal(JSON.stringify(candidates), before);
  const a = drawWithSeed(candidates, "seed-alpha");
  const b = drawWithSeed(candidates, "seed-alpha");
  const c = drawWithSeed(candidates, "seed-beta");
  assert.equal(a.winner.id, b.winner.id);
  assert.deepEqual(a.groups, b.groups);
  assert.notEqual(a.winner.id + a.groups.map((g) => g.members.map((m) => m.id).join()).join(""), c.winner.id + c.groups.map((g) => g.members.map((m) => m.id).join()).join(""));
});

test("少于 2 位候选人不能发起抽奖；非法随机数被拒绝", () => {
  assert.throws(() => planDraw([{ id: "a" }]));
  const candidates = [{ id: "a" }, { id: "b" }];
  assert.throws(() => planDraw(candidates, { randomIntFn: () => 2 }));
});
