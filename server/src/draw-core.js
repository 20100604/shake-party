import crypto from "node:crypto";

export const DRAW_ALGORITHM_VERSION = "draw-v1";
export const MAX_WHEEL_DIRECT = 12;
export const RULE_TYPES = ["once_per_event", "once_per_prize", "none"];

/**
 * 返回每组人数，保证：组数尽量少、每组 <= 12、组大小最多相差 1。
 * 例：25 -> [9,8,8]；13 -> [7,6]；100 -> 9 组（8 个 11 + 1 个 12）。
 */
export function buildGroupSizes(n) {
  if (!Number.isInteger(n) || n < 2) throw new Error("candidate count must be an integer >= 2");
  if (n <= MAX_WHEEL_DIRECT) return [n];
  const groupCount = Math.ceil(n / MAX_WHEEL_DIRECT);
  const base = Math.floor(n / groupCount);
  const remainder = n % groupCount;
  return Array.from({ length: groupCount }, (_, i) => base + (i < remainder ? 1 : 0));
}

/** Fisher–Yates，使用传入的均匀随机整数函数，不修改入参。 */
export function shuffleCopy(items, randomIntFn = crypto.randomInt) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = randomIntFn(i + 1);
    if (j < 0 || j >= i + 1) throw new Error("randomInt out of range");
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * 一次确定中奖结果。候选人先被均匀洗牌，再取一个均匀索引 k。
 * 当 n > 12 时，按连续分组映射到「中奖组 + 组内索引」，保证每人总概率为 1/n。
 */
export function planDraw(candidates, { randomIntFn = crypto.randomInt } = {}) {
  if (!Array.isArray(candidates)) throw new Error("candidates must be an array");
  const n = candidates.length;
  const sizes = buildGroupSizes(n);
  const shuffled = shuffleCopy(candidates, randomIntFn);
  const k = randomIntFn(n);
  if (!Number.isInteger(k) || k < 0 || k >= n) throw new Error("randomInt out of range");

  let offset = 0;
  let winningGroupIndex = 0;
  let winnerIndexInGroup = 0;
  const groups = sizes.map((size, index) => {
    const members = shuffled.slice(offset, offset + size);
    if (k >= offset && k < offset + size) {
      winningGroupIndex = index;
      winnerIndexInGroup = k - offset;
    }
    const group = {
      index,
      label: sizes.length === 1 ? "全部候选" : `第 ${index + 1} 组`,
      members,
    };
    offset += size;
    return group;
  });

  return {
    algorithmVersion: DRAW_ALGORITHM_VERSION,
    candidateCount: n,
    shuffled,
    groups,
    winningGroupIndex,
    winnerIndexInGroup,
    winnerIndexOverall: k,
    winner: shuffled[k],
  };
}

/** 供测试/审计使用：验证给定随机序列能否复现同一次抽选。 */
export function drawWithSeed(candidates, seed) {
  const hash = crypto.createHash("sha256").update(String(seed)).digest();
  let counter = 0;
  const randomIntFn = (max) => {
    const block = crypto.createHash("sha256").update(hash).update(String(counter++)).digest();
    // 拒绝采样，避免取模偏差
    const limit = Math.floor(0x100000000 / max) * max;
    let value;
    do {
      value = block.readUInt32BE(0);
    } while (value >= limit);
    return value % max;
  };
  return planDraw(candidates, { randomIntFn });
}
