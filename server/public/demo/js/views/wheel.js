import { api, ensureLogin, RoomSocket } from "../api.js";
import { avatarHtml, confettiHtml, esc, escAttr, modal, toast } from "../ui.js";
import { renderFatalState, showRulesModal } from "../shared.js";
import { WheelRenderer } from "../wheel.js";

export class WheelView {
  constructor(app, params) {
    this.app = app;
    this.roomId = params.id;
    this.root = null;
    this.abort = null;
    this.socket = null;
    this.renderer = null;
    this.dead = false;
    this.room = null;
    this.isHost = false;
    this.clockOffset = 0;
    this.currentDraw = null;
    this.currentResult = null;
    this.animationDone = false;
    this.resultShownFor = null;
    this.pollTimer = null;
    this.pollCount = 0;
    this.stageText = "";
  }

  now() {
    return Date.now() + this.clockOffset;
  }

  backHref() {
    return this.isHost ? `#/host/${this.roomId}` : `#/room/${this.roomId}`;
  }

  async mount(root) {
    this.root = root;
    this.abort = new AbortController();
    this.dead = false;
    root.innerHTML = `<div class="page page-wheel"><div class="page-loading light"><span class="spinner"></span>正在准备转盘…</div></div>`;
    try {
      await ensureLogin();
      this.app.updateTopbar();
      const state = await api(`/api/rooms/${this.roomId}/state`);
      if (this.dead) return;
      this.state = state;
      this.room = state.room;
      this.isHost = state.you?.role === "host";
      this.clockOffset = Number(state.serverNow) - Date.now();
      this.renderShell();
      const canvas = this.root.querySelector("#wheel-canvas");
      this.renderer = new WheelRenderer(canvas);
      this.renderer.drawIdle();
      this.bind();
      this.connect();
      if (state.activeStage?.type === "draw") {
        const draw = state.activeStage.draw;
        const elapsed = Math.max(0, this.now() - draw.startedAt);
        this.startDraw(draw, elapsed);
      } else {
        this.loadLatestDraw();
      }
    } catch (err) {
      if (!this.dead) renderFatalState(root, err, this.app, { title: "开奖现场暂时进不去", backHash: `#/room/${this.roomId}` });
    }
  }

  renderShell() {
    const backHref = this.backHref();
    this.root.innerHTML = `<div class="page page-wheel">
      <div class="wheel-shell">
        <div class="wheel-head">
          <div class="wheel-head-copy">
            <a class="back-link light" href="${escAttr(backHref)}">← ${this.isHost ? "返回主持台" : "返回大厅"}</a>
            <div class="kicker kicker-light">LUCKY DRAW · 幸运转盘</div>
            <h1>好运正在转起来</h1>
            <p class="wheel-sub" id="wheel-prize-label">等待主持人发起抽奖</p>
          </div>
          <div class="wheel-head-stamp" aria-hidden="true">公平<br>随机</div>
        </div>
        <div class="wheel-body">
          <div class="wheel-canvas-wrap"><canvas id="wheel-canvas" aria-label="幸运转盘"></canvas></div>
          <aside class="wheel-side">
            <div class="wheel-stat-row">
              <div class="wheel-stat-card"><span>本轮候选</span><strong id="wheel-candidate-count">—</strong></div>
              <div class="wheel-stat-card"><span>每人机会</span><strong id="wheel-odds">—</strong></div>
            </div>
            <div class="wheel-stage-card"><span class="live-dot"></span><span id="wheel-stage-label">等待开奖</span></div>
            <div class="wheel-info-box">
              <div class="wheel-info-icon">🛡️</div>
              <div><b>公平抽选</b><p>中奖者由服务端在全部候选人中等概率随机选出，结果在转盘启动时确定并留档。</p></div>
            </div>
            <a class="btn btn-glass btn-block" href="${escAttr(backHref)}" data-testid="wheel-back">${this.isHost ? "返回主持台" : "返回大厅"}</a>
          </aside>
        </div>
        <div id="wheel-result-inline" class="wheel-result-inline" hidden></div>
        <div class="wheel-footnote">头像与昵称来自参与者本人授权；转盘仅用于展示服务端选人结果。</div>
      </div>
    </div>`;
  }

  updateText(id, value) {
    const el = this.root?.querySelector(`#${id}`);
    if (el && el.textContent !== value) el.textContent = value;
  }

  updateDrawLabels(draw) {
    const prizeName = draw.prize?.name || "奖品";
    this.updateText("wheel-prize-label", `正在抽取：${prizeName}`);
    this.updateText("wheel-candidate-count", `${Number(draw.candidateCount)} 人`);
    this.updateText("wheel-odds", `1 / ${Number(draw.candidateCount)}`);
    this.setStageText(draw.groups.length > 1 ? "先抽出中奖组" : "幸运转盘转动中");
  }

  setStageText(text) {
    if (text === this.stageText) return;
    this.stageText = text;
    this.updateText("wheel-stage-label", text);
  }

  connect() {
    if (this.socket || this.dead || !this.room) return;
    this.socket = new RoomSocket({
      roomCode: this.room.code,
      roomId: this.roomId,
      onEvent: (type, payload, envelope) => {
        if (envelope?.ts) this.clockOffset = Number(envelope.ts) - Date.now();
        this.onEvent(type, payload, envelope);
      },
      onFatal: (err) => {
        if (this.dead) return;
        toast(err.message || "实时连接已断开", "error");
        if (err.code === "MEMBER_REMOVED") setTimeout(() => this.app.navigate("/home"), 1000);
      },
    });
    this.socket.connect();
  }

  onEvent(type, payload, envelope) {
    if (this.dead) return;
    if (type === "room.snapshot") {
      this.room = payload.room;
      if (payload.activeStage?.type === "draw") {
        const draw = payload.activeStage.draw;
        if (!this.currentDraw || this.currentDraw.id !== draw.id || this.currentResult) {
          this.startDraw(draw, Math.max(0, this.now() - draw.startedAt));
        }
      } else if (this.currentDraw && !this.currentResult && this.currentDraw.status === "spinning") {
        this.startSettlePoll();
      }
      return;
    }
    if (type === "room.updated") {
      this.room = payload.room;
      return;
    }
    if (type === "draw.started") {
      const draw = payload.draw;
      if (draw.roomId !== this.roomId) return;
      if (this.currentDraw && this.currentDraw.id === draw.id && !this.currentResult) return;
      this.startDraw(draw, Math.max(0, this.now() - draw.startedAt));
      return;
    }
    if (type === "draw.settled") {
      if (this.currentDraw && payload.drawId === this.currentDraw.id) {
        this.handleSettled(payload);
      }
      return;
    }
    if (type === "draw.voided") {
      if (this.currentDraw && payload.drawId === this.currentDraw.id) this.handleVoided(payload);
    }
  }

  startDraw(draw, elapsed) {
    this.stopSettlePoll();
    this.currentDraw = draw;
    this.currentResult = null;
    this.animationDone = false;
    this.resultShownFor = null;
    this.hideInlineResult();
    this.updateDrawLabels(draw);
    if (!this.renderer) return;
    this.renderer.animate(draw, {
      elapsedMs: Math.max(0, elapsed),
      onStage: (kind, text) => this.setStageText(text),
      onDone: () => {
        if (this.dead || this.currentDraw?.id !== draw.id) return;
        this.animationDone = true;
        this.renderer.showFinal(draw);
        this.setStageText("开奖结果已揭晓");
        this.maybeShowResult();
        if (!this.currentResult) this.startSettlePoll();
      },
    });
  }

  handleSettled(payload) {
    this.currentResult = { ...payload, status: "settled" };
    this.updateText("wheel-odds", "已开奖");
    this.setStageText("开奖结果已揭晓");
    if (!this.animationDone) {
      // 服务端结算是最终结果；补完动画并展示结果。
      this.animationDone = true;
      this.renderer?.showFinal(this.currentDraw);
    }
    this.stopSettlePoll();
    this.maybeShowResult();
  }

  handleVoided(payload) {
    this.stopSettlePoll();
    this.currentResult = { ...payload, status: "voided" };
    this.animationDone = true;
    this.resultShownFor = this.currentDraw.id;
    this.renderer?.showFinal(this.currentDraw);
    this.setStageText("本轮抽奖已撤销");
    this.showInlineResult("voided", payload);
    toast(`本轮抽奖已撤销${payload.reason ? `：${payload.reason}` : ""}`, "info", 4200);
  }

  async loadLatestDraw() {
    try {
      const results = await api(`/api/rooms/${this.roomId}/results`);
      if (this.dead) return;
      const latest = (results.draws || []).find((d) => d.status !== "spinning");
      if (latest) {
        this.updateText("wheel-prize-label", `最近开奖：${latest.prize?.name || "奖品"}`);
        this.updateText("wheel-candidate-count", `${Number(latest.candidateCount)} 人`);
        this.updateText("wheel-odds", "已开奖");
        this.setStageText(latest.status === "voided" ? "最近一轮已撤销" : "等待主持人发起下一轮");
        this.showInlineResult(latest.status === "voided" ? "voided" : "settled", latest);
      } else {
        this.setStageText("等待主持人发起抽奖");
      }
    } catch {
      // 忽略：转盘页仍可通过 WSS 收到下一轮
    }
  }

  showInlineResult(state, data) {
    const holder = this.root?.querySelector("#wheel-result-inline");
    if (!holder) return;
    const winner = data.winner;
    const prizeName = data.prizeName || data.prize?.name || "奖品";
    holder.hidden = false;
    if (state === "voided") {
      holder.innerHTML = `<div class="inline-result voided"><span class="inline-icon">↺</span><div><small>本轮已撤销</small><b>${esc(winner?.displayName || "—")} 的中奖结果不再生效</b><p>${data.voidReason || data.reason ? `原因：${esc(data.voidReason || data.reason)}` : "奖品库存已回补，等待主持人重新开奖。"}</p></div></div>`;
      return;
    }
    const count = data.candidateCount || this.currentDraw?.candidateCount || "—";
    holder.innerHTML = `<div class="inline-result">
      ${winner ? avatarHtml(winner, { size: "md" }) : '<span class="inline-icon">🎉</span>'}
      <div><small>本轮中奖</small><b><span data-testid="inline-winner-name">${esc(winner?.displayName || "—")}</span> 抽中「${esc(prizeName)}」</b><p>${Number(count)} 位候选人均等机会 · 服务端随机结果已留档</p></div>
      <span class="inline-badge">${esc(this.ruleTextForDisplay())}</span>
    </div>`;
  }

  ruleTextForDisplay() {
    const map = { once_per_event: "全场每人限一次", once_per_prize: "同奖限一次", none: "不限次数" };
    return map[this.currentDraw?.ruleType] || "公平随机";
  }

  hideInlineResult() {
    const holder = this.root?.querySelector("#wheel-result-inline");
    if (holder) {
      holder.hidden = true;
      holder.innerHTML = "";
    }
  }

  maybeShowResult() {
    if (!this.currentDraw || !this.currentResult) return;
    if (this.currentResult.status !== "settled") return;
    if (!this.animationDone) return;
    if (this.resultShownFor === this.currentDraw.id) return;
    this.resultShownFor = this.currentDraw.id;
    const winnerName = this.currentResult.winner?.displayName || "幸运伙伴";
    const prizeName = this.currentResult.prizeName || this.currentDraw.prize?.name || "奖品";
    const count = this.currentDraw.candidateCount;
    this.showInlineResult("settled", { ...this.currentResult, candidateCount: count });
    const html = `
      <div class="winner-celebrate">
        ${confettiHtml(28)}
        <div class="winner-glow"></div>
        <div class="winner-hero-avatar">${this.currentResult.winner ? avatarHtml(this.currentResult.winner, { size: "xxl" }) : "🎉"}</div>
        <div class="winner-kicker">恭喜本轮幸运伙伴</div>
        <h3 class="winner-name" data-testid="winner-name">${esc(winnerName)}</h3>
        <p class="winner-prize">抽中 <b>${esc(prizeName)}</b></p>
        <p class="winner-note">${Number(count)} 位候选人均等机会 · 结果由服务端随机生成并已留档</p>
      </div>`;
    modal({
      title: "本轮开奖结果",
      bodyHtml: html,
      width: 500,
      dismissValue: "stay",
      actions: [
        { label: "留在转盘页", value: "stay" },
        { label: this.isHost ? "回到主持台" : "返回大厅", value: "leave", kind: "primary" },
      ],
    }).then((value) => {
      if (value === "leave" && !this.dead) {
        this.app.navigate(this.isHost ? `/host/${this.roomId}` : `/room/${this.roomId}`);
      }
    });
  }

  startSettlePoll() {
    if (this.pollTimer) return;
    this.pollCount = 0;
    this.pollTimer = setInterval(async () => {
      this.pollCount += 1;
      if (this.dead || !this.currentDraw || this.currentResult) {
        this.stopSettlePoll();
        return;
      }
      try {
        const results = await api(`/api/rooms/${this.roomId}/results`);
        const found = (results.draws || []).find((d) => d.id === this.currentDraw.id);
        if (found && found.status !== "spinning") {
          if (found.status === "voided") {
            this.handleVoided({ drawId: found.id, reason: found.voidReason, winner: found.winner });
          } else {
            this.handleSettled({
              drawId: found.id,
              roomId: this.roomId,
              prizeId: found.prizeId,
              prizeName: found.prize?.name,
              winner: found.winner,
              status: "settled",
              settledAt: found.settledAt,
            });
          }
        }
      } catch {
        // 保持轮询，等待网络恢复
      }
      if (this.pollCount > 30) this.stopSettlePoll();
    }, 350);
  }

  stopSettlePoll() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  bind() {
    // 目前转盘页的交互均为链接与弹窗；保留监听器以便后续扩展。
  }

  unmount() {
    this.dead = true;
    this.abort?.abort();
    this.stopSettlePoll();
    this.renderer?.stop();
    this.socket?.close();
  }
}
