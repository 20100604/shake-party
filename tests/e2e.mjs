/**
 * 演示端到端验收：主持人与两位参与者完成
 * 建房 → 头像/昵称入场 → 转盘抽奖 → 赛马 → 爬松树 → 返回大厅。
 *
 * 运行方式：
 *   1) 启动服务（测试时可用较短计时参数，见 README.md 的“测试”一节）
 *   2) 准备一个开启 CDP 的 Chromium/Edge，并设置 E2E_CDP_URL（默认 http://127.0.0.1:9336）
 *   3) node tests/e2e.mjs
 *
 * 沙箱内若无法由 Node 直接拉起浏览器，可使用 headless Edge 的
 * --single-process 兼容模式或由本机已有浏览器提供 CDP 端口。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const BASE = (process.env.E2E_BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const CDP = process.env.E2E_CDP_URL || "http://127.0.0.1:9336";
const SHOTS = path.join(ROOT, "docs", "screenshots");
fs.mkdirSync(SHOTS, { recursive: true });

const browser = await puppeteer.connect({ browserURL: CDP, defaultViewport: null });
const problems = [];
const logStep = (text) => console.log(`  · ${text}`);

async function closeOldDemoPages() {
  for (const page of await browser.pages()) {
    if (page.url().includes("/demo/")) await page.close().catch(() => {});
  }
}

async function makePage(label, width = 1440, height = 1020) {
  const page = await browser.newPage();
  await page.setViewport({ width, height });
  page.on("pageerror", (err) => problems.push(`[${label}] pageerror: ${err.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`[${label}] console: ${message.text()}`);
  });
  return page;
}

async function shot(page, name, fullPage = true) {
  await page.screenshot({ path: path.join(SHOTS, name), fullPage });
}

async function waitModalGone(page) {
  await page.waitForFunction(() => !document.querySelector(".modal-backdrop"), { timeout: 4000 });
}

async function clickModalPrimary(page) {
  await page.waitForSelector(".modal-actions .btn-primary", { timeout: 4000 });
  await page.click(".modal-actions .btn-primary");
  await waitModalGone(page);
}

/** 页面局部刷新时按钮可能被瞬间替换；常规点击失败时退回原生 DOM click。 */
async function reliableClick(page, selector) {
  await page.waitForSelector(selector, { visible: true, timeout: 8000 });
  try {
    await page.click(selector);
  } catch {
    await page.$eval(selector, (el) => el.click());
  }
}

/** 通过三段式点击选中再输入，兼容 headless Edge 92。 */
async function fillByName(page, selector, value) {
  await page.focus(selector);
  await page.$eval(selector, (el) => el.select?.());
  await page.keyboard.press("Backspace");
  await page.type(selector, value);
}

async function runGame({ host, guests, roomId, type, label, firstGame }) {
  logStep(`开放「${label}」`);
  await host.waitForSelector(".page-console");
  await host.click(`[data-testid="start-game-${type}"]`);
  await host.waitForSelector(".modal-actions .btn-primary");
  await host.click(".modal-actions .btn-primary");
  await waitModalGone(host);
  await host.waitForSelector(".game-lobby-grid", { timeout: 8000 });
  const gameUrl = new URL(await host.url());
  const gameHash = gameUrl.hash;
  const gameId = gameHash.split("/").pop();
  assert.ok(gameId, "game id should exist");

  for (const [index, guest] of guests.entries()) {
    await guest.waitForSelector(`a[href="${gameHash}"]`, { timeout: 7000 });
    await guest.click(`a[href="${gameHash}"]`);
    await guest.waitForSelector(".game-lobby-grid", { timeout: 8000 });
    await reliableClick(guest, '[data-testid="join-game"]');
    await guest.waitForSelector('[data-testid="leave-game"]', { timeout: 5000 });
    logStep(`伙伴 ${index + 1} 已上阵`);
  }
  await host.waitForFunction(() => document.querySelectorAll(".slot-card:not(.empty)").length === 2, { timeout: 5000 });
  await host.waitForFunction(() => !document.querySelector('[data-testid="start-game-now"]')?.disabled, { timeout: 5000 });
  if (firstGame) await shot(guests[0], "08-game-horse-lobby.png");
  await host.click('[data-testid="start-game-now"]');

  for (const guest of guests) {
    await guest.waitForFunction(() => {
      const button = document.querySelector('[data-testid="shake-button"]');
      return button && !button.disabled;
    }, { timeout: 10000 });
  }
  await host.waitForSelector(".arena-wrap", { timeout: 5000 });
  await new Promise((resolve) => setTimeout(resolve, 180));
  await shot(guests[0], type === "horse" ? "09-game-horse-running.png" : "11-game-tree-running.png");

  for (const guest of guests) {
    await guest.evaluate(() => {
      window.__autoShake = setInterval(() => {
        const button = document.querySelector('[data-testid="shake-button"]');
        if (button && !button.disabled) {
          button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
        }
      }, 40);
    });
  }
  await host.waitForSelector('[data-testid="game-result"]', { timeout: 45000 });
  const winner = (await host.$eval('[data-testid="game-winner"]', (el) => el.innerText)).trim();
  for (const guest of guests) {
    await guest.waitForSelector('[data-testid="game-result"]', { timeout: 10000 });
    await guest.evaluate(() => clearInterval(window.__autoShake));
    const guestTitle = await guest.$eval('[data-testid="game-result-title"]', (el) => el.innerText);
    assert.ok(guestTitle.includes(winner), `guest should see the same winner: ${guestTitle}`);
  }
  logStep(`${label} 结束，冠军：${winner}`);
  await shot(host, type === "horse" ? "10-game-horse-result.png" : "12-game-tree-result.png");
  await host.click('[data-testid="game-back-lobby"]');
  await host.waitForSelector(".page-lobby", { timeout: 6000 });
  for (const guest of guests) {
    await guest.click('[data-testid="game-back-lobby"]');
    await guest.waitForSelector(".page-lobby", { timeout: 6000 });
  }
  await host.evaluate((id) => {
    location.hash = `#/host/${id}`;
  }, roomId);
  await host.waitForSelector(".page-console", { timeout: 8000 });
  return winner;
}

try {
  await closeOldDemoPages();

  console.log("1. 首页与主持人身份");
  const host = await makePage("host");
  await host.goto(`${BASE}/demo/`, { waitUntil: "networkidle0", timeout: 30000 });
  await host.waitForSelector(".hero");
  assert.match(await host.title(), /摇摇派对/);
  await host.click("#user-chip");
  await host.waitForSelector("#profile-nickname");
  await fillByName(host, "#profile-nickname", "主持人");
  await host.click(".modal-actions .btn-primary");
  await waitModalGone(host);
  await host.waitForSelector(".hero");
  await host.waitForFunction(() => document.querySelector("#user-chip")?.innerText.includes("主持人"), { timeout: 5000 });
  await shot(host, "01-home.png");

  console.log("2. 创建活动并开放入场");
  await host.click('[data-action="create-room"]');
  await host.waitForSelector("#setup-form");
  await host.type("#setup-title", "市场部年会");
  const prizeRows = await host.$$(".prize-edit-row");
  assert.equal(prizeRows.length, 2);
  await shot(host, "02-host-setup.png");
  await host.click("#setup-submit");
  await host.waitForSelector(".page-console", { timeout: 10000 });
  await host.waitForFunction(() => document.querySelector('[data-testid="room-qr"]')?.complete === true, { timeout: 15000 });
  const roomId = new URL(await host.url()).hash.split("/").pop();
  const code = (await host.$eval('[data-testid="room-code"]', (el) => el.innerText)).trim();
  assert.equal(code.length, 8);
  assert.ok(roomId);
  logStep(`房间 ${code} 已创建，二维码已生成`);

  console.log("3. 两位伙伴扫码（本地演示链接）入场，上传头像");
  const guests = [];
  for (let i = 0; i < 2; i += 1) {
    const guest = await makePage(`guest${i + 1}`, 1280, 1000);
    await guest.goto(`${BASE}/demo/?room=${code}`, { waitUntil: "networkidle0", timeout: 30000 });
    await guest.waitForSelector("#join-form", { timeout: 10000 });
    const avatarPath = path.join(__dirname, "fixtures", `avatar-${i + 1}.png`);
    const input = await guest.$("#join-avatar-file");
    await input.uploadFile(avatarPath);
    await guest.waitForFunction(() => document.querySelector("#join-avatar-preview img")?.src.startsWith("data:image/"), { timeout: 5000 });
    await fillByName(guest, "#join-name", i === 0 ? "知夏" : "予安");
    if (i === 0) await shot(guest, "04-join.png");
    await guest.click("#join-submit");
    await guest.waitForSelector(".page-lobby", { timeout: 10000 });
    await guest.waitForSelector(".avatar-wall");
    guests.push(guest);
    logStep(`${i === 0 ? "知夏" : "予安"} 已通过头像 + 昵称入场`);
  }
  await host.waitForFunction(() => (document.querySelector(".console-meta")?.innerText || "").includes("3 人已入场"), { timeout: 6000 });
  await host.waitForFunction(() => document.querySelectorAll(".console-member-row").length === 3, { timeout: 5000 });
  await shot(host, "03-host-console.png");
  await guests[0].waitForFunction(() => document.querySelectorAll(".avatar-tile").length === 3, { timeout: 5000 });
  await shot(guests[0], "05-lobby.png");

  console.log("4. 转盘抽奖：全员同步观看、结果一致、库存扣减");
  await host.click('[data-testid^="start-draw-"]');
  await host.waitForSelector(".modal-actions .btn-primary");
  await clickModalPrimary(host);
  await host.waitForSelector(".wheel-shell", { timeout: 8000 });
  await new Promise((resolve) => setTimeout(resolve, 210));
  await shot(host, "06-wheel-spin.png");
  for (const guest of guests) await guest.waitForSelector(".wheel-shell", { timeout: 8000 });
  await host.waitForSelector(".winner-name", { timeout: 25000 });
  const winner = (await host.$eval(".winner-name", (el) => el.innerText)).trim();
  for (const guest of guests) {
    await guest.waitForSelector(".winner-name", { timeout: 25000 });
    assert.equal((await guest.$eval(".winner-name", (el) => el.innerText)).trim(), winner);
  }
  // 中奖头像应位于弹窗水平中心
  const avatarCenter = await host.evaluate(() => {
    const modal = document.querySelector(".modal-card").getBoundingClientRect();
    const avatar = document.querySelector(".winner-hero-avatar .avatar").getBoundingClientRect();
    return { modalCenter: modal.left + modal.width / 2, avatarCenter: avatar.left + avatar.width / 2 };
  });
  assert.ok(Math.abs(avatarCenter.modalCenter - avatarCenter.avatarCenter) < 6, "winner avatar should be centered");
  await shot(host, "07-wheel-result.png");
  logStep(`本轮中奖者：${winner}`);
  await clickModalPrimary(host);
  await host.waitForSelector(".page-console", { timeout: 8000 });
  await host.waitForFunction(() => (document.querySelector(".console-prize-row")?.innerText || "").includes("剩余 0 / 1"), { timeout: 6000 });
  for (const guest of guests) {
    await clickModalPrimary(guest);
    await guest.waitForSelector(".page-lobby", { timeout: 8000 });
  }
  await guests[0].waitForFunction(() => document.querySelector(".winner-row")?.innerText.includes("一等奖"), { timeout: 6000 });

  console.log("5. 骏马赛跑");
  const horseWinner = await runGame({ host, guests, roomId, type: "horse", label: "骏马赛跑", firstGame: true });

  console.log("6. 松树登顶");
  const treeWinner = await runGame({ host, guests, roomId, type: "tree", label: "松树登顶", firstGame: false });
  assert.ok(horseWinner);
  assert.ok(treeWinner);

  console.log("7. 最近结果、记录页与移动端首页");
  await host.setViewport({ width: 1440, height: 1020 });
  await host.waitForFunction(() => document.querySelectorAll(".console-result-row").length >= 3, { timeout: 6000 });
  await new Promise((resolve) => setTimeout(resolve, 700));
  await host.evaluate(() => window.scrollTo(0, 0));
  await shot(host, "13-console-results.png");
  await guests[0].click('.topbar-link[href="#/records"]');
  await guests[0].waitForSelector(".page-records", { timeout: 6000 });
  await guests[0].waitForFunction(() => document.querySelectorAll(".record-row").length >= 1, { timeout: 6000 });
  await shot(guests[0], "14-records.png");

  const mobile = await makePage("mobile", 390, 844);
  await mobile.setUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148");
  await mobile.goto(`${BASE}/demo/`, { waitUntil: "networkidle0", timeout: 30000 });
  await mobile.waitForSelector(".hero");
  await shot(mobile, "15-home-mobile.png");
  await mobile.close();

  assert.deepEqual(problems, [], `browser errors were reported:\n${problems.join("\n")}`);
  console.log(`\nE2E PASS · ${new Date().toISOString()}`);
} catch (err) {
  console.error("\nE2E FAILED:", err);
  if (problems.length) console.error("Browser problems:\n" + problems.join("\n"));
  process.exitCode = 1;
} finally {
  try {
    await browser.disconnect();
  } catch {
    // ignore disconnect errors
  }
}
