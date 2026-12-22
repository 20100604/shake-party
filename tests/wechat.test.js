import assert from "node:assert/strict";
import test from "node:test";

import { WechatClient } from "../server/src/wechat.js";

test("WechatClient：稳定版 token 缓存、code2Session 不返回 session_key、小程序码参数与 JSON 错误处理", async () => {
  const calls = [];
  let mode = "ok";
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("stable_token")) {
      return new Response(JSON.stringify({ access_token: "ACCESS-TOKEN", expires_in: 7200 }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("jscode2session")) {
      return new Response(JSON.stringify({ openid: "o-test", session_key: "SECRET-SESSION", unionid: "u-test" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (String(url).includes("getwxacodeunlimit")) {
      if (mode === "json-error") {
        return new Response(JSON.stringify({ errcode: 41030, errmsg: "invalid page" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(Buffer.alloc(256, 1), { status: 200, headers: { "content-type": "image/png" } });
    }
    if (String(url).includes("msg_sec_check")) {
      return new Response(JSON.stringify({ errcode: 0, result: { suggest: "risky" } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const wx = new WechatClient({ appId: "wx-app", appSecret: "secret", envVersion: "trial", fetchImpl, now: () => 1_800_000_000_000 });
  assert.equal(wx.configured, true);

  const session = await wx.code2Session("CODE-123");
  assert.deepEqual(session, { openid: "o-test", unionid: "u-test" });
  assert.ok(!JSON.stringify(session).includes("SECRET-SESSION"));
  assert.match(calls[0].url, /jscode2session\?.*js_code=CODE-123/);

  const token1 = await wx.getAccessToken();
  const token2 = await wx.getAccessToken();
  assert.equal(token1, "ACCESS-TOKEN");
  assert.equal(token2, "ACCESS-TOKEN");
  assert.equal(calls.filter((c) => c.url.includes("stable_token")).length, 1, "token should be cached");

  const png = await wx.getUnlimitedQRCode({ scene: "ABCDEFGH" });
  assert.equal(png.length, 256);
  const qrCall = calls.find((c) => c.url.includes("getwxacodeunlimit"));
  assert.match(qrCall.url, /access_token=ACCESS-TOKEN/);
  const body = JSON.parse(qrCall.options.body);
  assert.equal(body.scene, "ABCDEFGH");
  assert.equal(body.page, "pages/join/join");
  assert.equal(body.env_version, "trial");
  assert.equal(body.check_path, false);
  assert.equal(body.width, 430);

  mode = "json-error";
  await assert.rejects(() => wx.getUnlimitedQRCode({ scene: "ABCDEFGH" }), /invalid page/);

  const check = await wx.msgSecCheck({ content: "测试昵称", openid: "o-test" });
  assert.equal(check.checked, true);
  assert.equal(check.allowed, false);
  assert.equal(check.suggest, "risky");
});

test("未配置 AppID/AppSecret 时 WechatClient 拒绝调用", async () => {
  const wx = new WechatClient({ appId: "", appSecret: "" });
  assert.equal(wx.configured, false);
  await assert.rejects(() => wx.code2Session("x"), /尚未配置/);
  await assert.rejects(() => wx.getUnlimitedQRCode({ scene: "x" }), /尚未配置/);
  const check = await wx.msgSecCheck({ content: "hello", openid: "x" });
  assert.deepEqual(check, { allowed: true, checked: false });
});
