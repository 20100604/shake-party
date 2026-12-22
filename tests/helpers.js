import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createApp } from "../server/src/app.js";

export async function startTestApp(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shake-party-test-"));
  const app = createApp({
    port: 0,
    host: "127.0.0.1",
    dataDir: dir,
    dbPath: ":memory:",
    devMode: true,
    allowSelfHost: true,
    logLevel: "silent",
    drawDurationMs: 60,
    drawGroupExtraMs: 60,
    expireSweepMs: 60_000,
    game: {
      countdownMs: 80,
      durationMs: 1_500,
      targetProgress: 10,
      refillPerSec: 20,
      bucketCapacity: 4,
      tickMs: 10,
      broadcastMs: 40,
      persistMs: 100,
    },
    ...overrides,
  });
  const address = await app.listen(0, "127.0.0.1");
  return {
    app,
    baseUrl: address.url,
    port: address.port,
    dataDir: dir,
    async close() {
      await app.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function api(baseUrl, method, route, { token, body, headers = {} } = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders["content-type"] = "application/json";
  if (token) finalHeaders.authorization = `Bearer ${token}`;
  const res = await fetch(baseUrl + route, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}

export async function login(baseUrl, devId, nickname) {
  const res = await api(baseUrl, "POST", "/api/auth/dev-login", { body: { devId, nickname } });
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.data)}`);
  return { token: res.data.token, user: res.data.user, devId };
}

export async function createRoomAsHost(baseUrl, {
  title = "测试活动",
  hostDevId = "host_001",
  hostNickname = "主持人",
  prizes = [{ name: "一等奖", quantity: 1 }],
  settings = { ruleType: "once_per_event", hostEligible: true },
  joinerDevIds = [],
  open = true,
} = {}) {
  const host = await login(baseUrl, hostDevId, hostNickname);
  const created = await api(baseUrl, "POST", "/api/rooms", {
    token: host.token,
    body: { title, prizes, settings },
  });
  if (created.status !== 201) throw new Error(`create room failed: ${created.status} ${JSON.stringify(created.data)}`);
  const room = created.data.room;
  if (open) {
    const opened = await api(baseUrl, "POST", `/api/rooms/${room.id}/open`, { token: host.token });
    if (opened.status !== 200) throw new Error(`open room failed: ${opened.status} ${JSON.stringify(opened.data)}`);
  }
  const joiners = [];
  for (let i = 0; i < joinerDevIds.length; i += 1) {
    const devId = joinerDevIds[i];
    const user = await login(baseUrl, devId, `参与者${i + 1}`);
    const joined = await api(baseUrl, "POST", `/api/rooms/code/${room.code}/join`, {
      token: user.token,
      body: { displayName: `参与者${i + 1}` },
    });
    if (joined.status !== 201 && joined.status !== 200) {
      throw new Error(`join failed: ${joined.status} ${JSON.stringify(joined.data)}`);
    }
    joiners.push({ ...user, member: joined.data.member });
  }
  const state = await api(baseUrl, "GET", `/api/rooms/${room.id}/state`, { token: host.token });
  return { host, room, prizes: created.data.prizes, joiners, state: state.data };
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(check, { timeoutMs = 4000, intervalMs = 20, label = "condition" } = {}) {
  const started = Date.now();
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
    await sleep(intervalMs);
  }
}
