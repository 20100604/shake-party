/**
 * 浏览器演示端的非安全上下文回归测试。
 * 手机通过 http://局域网IP:3000 访问时 isSecureContext=false，crypto.randomUUID 不存在。
 * 主持台“发起抽奖/开放小游戏”的 Idempotency-Key 不能依赖它，否则按钮会报：
 * "crypto.randomUUID is not a function"。
 */
import test from "node:test";
import assert from "node:assert/strict";

test("demo makeIdempotencyKey works when crypto.randomUUID is unavailable", async () => {
  const { makeIdempotencyKey } = await import("../server/public/demo/js/api.js");
  const hadOwn = Object.prototype.hasOwnProperty.call(globalThis.crypto, "randomUUID");
  const ownDescriptor = hadOwn ? Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID") : null;
  try {
    Object.defineProperty(globalThis.crypto, "randomUUID", { value: undefined, configurable: true, writable: true });
    assert.equal(typeof globalThis.crypto.randomUUID, "undefined");
    const first = makeIdempotencyKey("game");
    const second = makeIdempotencyKey("game");
    assert.match(first, /^game-[0-9a-f]{32}$/);
    assert.notEqual(first, second);
    assert.ok(first.length >= 8 && first.length <= 128);
    assert.ok(typeof globalThis.crypto.getRandomValues === "function");
  } finally {
    if (hadOwn && ownDescriptor) Object.defineProperty(globalThis.crypto, "randomUUID", ownDescriptor);
    else delete globalThis.crypto.randomUUID;
  }
});
