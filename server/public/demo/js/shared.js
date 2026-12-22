import { esc, modal, ruleLabel } from "./ui.js";

export function showRulesModal(room, prizes = []) {
  const prizeRows = prizes.length
    ? prizes
        .map(
          (p) => `<li><strong>${esc(p.name)}</strong> × ${Number(p.totalQty ?? p.quantity ?? 0)}${p.description ? ` <span class="muted">· ${esc(p.description)}</span>` : ""}</li>`,
        )
        .join("")
    : "<li>奖品信息以主持人现场公布为准。</li>";
  const html = `
    <div class="rules-doc">
      <h3>活动规则</h3>
      <ul>
        <li><strong>活动：</strong>${esc(room?.title || "现场互动活动")}。主办方与活动时间以现场主持人说明为准。</li>
        <li><strong>参与方式：</strong>免费参与。参与者扫码进入房间后，可自愿选择头像并确认昵称；拒绝授权头像也可用默认头像参与。</li>
        <li><strong>抽奖规则：</strong>${esc(ruleLabel(room?.settings?.ruleType || "once_per_event"))}。主持人在开奖前选定奖品，由服务端在符合条件的候选人中等概率随机选出中奖者；候选人数与每人机会以开奖页面显示为准。结果当场公布并留档。抽奖开始后不能取消；如确需撤销，将公示原因并回补奖品库存。</li>
        <li><strong>奖品：</strong><ul class="rules-prizes">${prizeRows}</ul></li>
        <li><strong>领奖：</strong>中奖者请按主持人现场说明领奖；领奖截止时间以现场公布为准。</li>
        <li><strong>小游戏：</strong>每局 2–8 人，比赛中通过摇动手机积累能量，先到终点者获胜；最终名次以服务端判定为准。</li>
      </ul>
      <h3>隐私说明</h3>
      <p>头像与昵称仅用于本次活动现场的展示、抽奖与结果记录，不用于广告画像或出售给第三方。请勿上传含有违法、侵权或敏感信息的图片。活动结束后将按隐私保护指引清理或匿名化处理相关信息；如需更正或删除，请联系活动主办方。</p>
      <p class="muted small">本页面为本地演示版规则文本；正式上线前应由主办方与法务确认完整规则、隐私保护指引及领奖条款。</p>
    </div>`;
  return modal({
    title: "活动规则与隐私说明",
    bodyHtml: html,
    width: 640,
    actions: [{ label: "我知道了", value: true, kind: "primary" }],
  });
}

export function renderFatalState(root, err, app, { backHash = "#/home", title = "页面暂时打不开" } = {}) {
  const message = err?.message || "发生未知错误";
  const code = err?.code ? `<span class="code-chip">${esc(err.code)}</span>` : "";
  root.innerHTML = `<div class="page page-error">
    <section class="panel fatal-card">
      <div class="fatal-mark">!</div>
      <div class="kicker">SOMETHING WENT WRONG</div>
      <h1>${esc(title)}</h1>
      <p>${esc(message)} ${code}</p>
      <div class="fatal-actions">
        <a class="btn btn-primary" href="${esc(backHash)}">返回首页</a>
        <button class="btn btn-ghost" type="button" data-action="retry">重试</button>
      </div>
    </section>
  </div>`;
  root.querySelector('[data-action="retry"]')?.addEventListener("click", () => app.reload());
}

export function statusLabel(status) {
  return { draft: "筹备中", open: "入场中", ended: "已结束" }[status] || status;
}

export function gameStatusLabel(status) {
  return { lobby: "报名中", countdown: "即将开始", running: "比赛中", finished: "已结束", cancelled: "已取消" }[status] || status;
}

export function formatSecondsLeft(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  return `00:${String(sec).padStart(2, "0")}`;
}
