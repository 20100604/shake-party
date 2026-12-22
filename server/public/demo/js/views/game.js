import { api, ensureLogin, RoomSocket } from "../api.js";
import { avatarHtml, confirmModal, esc, escAttr, gameLabel, toast, truncate } from "../ui.js";
import { gameStatusLabel, renderFatalState } from "../shared.js";
import { RaceRenderer } from "../games.js";

const EMOJI = { horse: "🐎", tree: "🌲" };

function fmtRaceTime(ms) {
  if (ms === null || ms === undefined) return "—";
  return `${(ms / 1000).toFixed(1)} 秒`;
}

export class GameView {
  constructor(app, params) {
    this.app = app;
    this.roomId = params.roomId;
    this.gameId = params.gameId;
    this.root = null;
    this.abort = null;
    this.socket = null;
    this.dead = false;
    this.room = null;
    this.you = null;
    this.game = null;
    this.clockOffset = 0;
    this.liveMode = false;
    this.isParticipant = false;
    this.renderer = null;
    this.inputTimer = null;
    this.uiTimer = null;
    this.pendingShakes = 0;
    this.inputSeq = 0;
    this.targets = new Map();
    this.motionBound = false;
    this.lastMotionMagnitude = 0;
    this.lastShakeAt = 0;
    this.motionHandler = null;
    this.statusText = "";
    this.busy = false;
  }

  now() {
    return Date.now() + this.clockOffset;
  }

  async mount(root) {
    this.root = root;
    this.abort = new AbortController();
    this.dead = false;
    root.innerHTML = `<div class="page page-game"><div class="page-loading"><span class="spinner"></span>正在进入小游戏现场…</div></div>`;
    try {
      await ensureLogin();
      this.app.updateTopbar();
      const [gameRes, state] = await Promise.all([
        api(`/api/games/${this.gameId}`),
        api(`/api/rooms/${this.roomId}/state`),
      ]);
      if (this.dead) return;
      this.room = state.room;
      this.you = state.you;
      this.clockOffset = Number(state.serverNow) - Date.now();
      this.renderShell(gameRes.game);
      this.bind();
      this.applyGame(gameRes.game, { initial: true });
      this.connect();
    } catch (err) {
      if (!this.dead) renderFatalState(root, err, this.app, { title: "小游戏现场暂时进不去", backHash: `#/room/${this.roomId}` });
    }
  }

  renderShell(game) {
    this.root.innerHTML = `<div class="page page-game">
      <div class="game-top">
        <div class="game-top-copy">
          <a class="back-link" href="#/room/${escAttr(this.roomId)}">← 返回大厅</a>
          <div class="kicker">MINI GAME · ${esc(this.room?.title || "")}</div>
          <div class="game-heading"><span class="game-big-emoji">${EMOJI[game.type] || "🎮"}</span><h1>${esc(gameLabel(game.type))}</h1></div>
        </div>
        <div class="game-top-side">
          <span class="status-chip" id="game-status-chip">${esc(gameStatusLabel(game.status))}</span>
        </div>
      </div>
      <div id="game-stage"></div>
    </div>`;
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

  onEvent(type, payload) {
    if (this.dead) return;
    if (type === "room.snapshot") {
      this.room = payload.room || this.room;
      this.you = payload.you || this.you;
      if (payload.activeStage?.type === "game" && payload.activeStage.game.id === this.gameId) {
        this.applyGame(payload.activeStage.game, { fromSnapshot: true });
      } else if (this.game && ["lobby", "countdown", "running"].includes(this.game.status)) {
        this.fetchDetail();
      }
      return;
    }
    if (["game.lobby", "game.countdown", "game.running", "game.finished"].includes(type)) {
      if (payload.game?.id === this.gameId) this.applyGame(payload.game);
      return;
    }
    if (type === "game.tick" && payload.gameId === this.gameId) {
      this.onTick(payload);
    }
  }

  async fetchDetail() {
    try {
      const res = await api(`/api/games/${this.gameId}`);
      if (!this.dead) this.applyGame(res.game);
    } catch (err) {
      if (!this.dead) toast(err.message || "刷新对局失败", "error");
    }
  }

  setStatus(text, kind = "") {
    this.statusText = text;
    const el = this.root?.querySelector("#game-status-chip");
    if (el) {
      el.textContent = text;
      el.className = `status-chip ${kind}`;
    }
  }

  applyGame(game, { initial = false } = {}) {
    if (!game || game.id !== this.gameId) return;
    const previousStatus = this.game?.status;
    this.game = game;
    if (game.serverNow) this.clockOffset = Number(game.serverNow) - Date.now();
    this.isParticipant = Boolean(game.participants?.some((p) => p.memberId === this.you?.memberId));
    if (game.status === "lobby") {
      this.teardownLive();
      this.setStatus("报名中", "status-lobby");
      this.renderLobby();
      return;
    }
    if (game.status === "countdown" || game.status === "running") {
      this.setStatus(game.status === "countdown" ? "即将开始" : "比赛中", "status-live");
      if (!this.liveMode) this.setupLive(game);
      else this.updateLiveFromSnapshot(game, previousStatus);
      return;
    }
    if (game.status === "finished" || game.status === "cancelled") {
      this.teardownLive();
      this.setStatus(game.status === "cancelled" ? "已取消" : "已结束", game.status === "cancelled" ? "status-cancelled" : "status-ended");
      this.renderResult(game);
    }
  }

  renderLobby() {
    const g = this.game;
    const you = this.you;
    const isHost = you?.role === "host";
    const joined = this.isParticipant;
    const count = g.participants.length;
    const max = g.maxPlayers;
    const min = 2;
    const full = count >= max;
    const slots = Array.from({ length: max }, (_, i) => {
      const p = [...g.participants].sort((a, b) => a.slotNo - b.slotNo)[i];
      if (!p) return `<div class="slot-card empty"><span class="slot-plus">＋</span><span>空位</span></div>`;
      return `<div class="slot-card ${p.memberId === you?.memberId ? "is-self" : ""}">
        ${avatarHtml(p, { size: "lg" })}
        <b>${esc(truncate(p.displayName, 6))}</b>
        <small>${p.memberId === you?.memberId ? "这是你" : `赛位 ${p.slotNo}`}</small>
      </div>`;
    }).join("");
    let actionArea = "";
    if (g.status === "lobby") {
      if (joined) {
        actionArea += `<button class="btn btn-soft btn-lg" type="button" data-action="leave-game" data-testid="leave-game">退出赛位</button>`;
      } else if (full) {
        actionArea += `<button class="btn btn-ghost btn-lg" type="button" disabled>赛位已满 · 观战</button>`;
      } else {
        actionArea += `<button class="btn btn-primary btn-lg" type="button" data-action="join-game" data-testid="join-game">上阵参赛 →</button>`;
      }
      if (isHost) {
        actionArea += `<button class="btn btn-dark btn-lg" type="button" data-action="start-game-now" data-testid="start-game-now" ${count < min ? "disabled" : ""}>开始比赛 →</button>`;
      }
    }
    const stateMessage = joined
      ? "你已在赛位上。可以退出让别人加入，或等主持人开始比赛。"
      : full
        ? "赛位已满，你将进入观战模式；下一局再上阵。"
        : "点击“上阵参赛”抢占赛位，最多 8 位参赛者。";
    const insufficient = isHost && count < min ? `<p class="lobby-warning">还差 ${min - count} 位参赛者即可开始（每局至少 ${min} 人）。</p>` : "";
    this.root.querySelector("#game-stage").innerHTML = `<div class="game-lobby-grid">
      <section class="panel game-lobby-main">
        <div class="arena-banner arena-banner-${escAttr(g.type)}">
          <div class="arena-banner-art" aria-hidden="true"><span class="ab-emoji">${EMOJI[g.type] || "🎮"}</span><span class="ab-ring r1"></span><span class="ab-ring r2"></span></div>
          <div class="arena-banner-copy">
            <div class="kicker kicker-light">${g.type === "tree" ? "CLIMB TO THE TOP" : "RACE TO THE FINISH"}</div>
            <h2>${g.type === "tree" ? "摇动手机，向松果冲刺" : "摇动手机，让头像骑手冲线"}</h2>
            <p>${g.type === "tree" ? "夜色松林里，每位参与者都是带自己头像的攀爬者。先到树顶摘到松果的人获胜。" : "每位参与者都有一个头像骑手和小马，摇得越快跑得越快，先冲线的人获胜。"}</p>
            <div class="banner-chips"><span>👥 每局 2–8 人</span><span>📳 摇动手机加速</span><span>🏁 服务端权威判定</span></div>
          </div>
        </div>
        <div class="lobby-slots-head"><h3>参赛席 <span>${count} / ${max}</span></h3><span class="muted small">${joined ? "已上阵" : full ? "已满员" : "可上阵"}</span></div>
        <div class="slots-grid">${slots}</div>
        <div class="lobby-action-row">
          <div class="lobby-action-copy"><b>${esc(you?.displayName || "你")}，${joined ? "已就位" : full ? "先观战吧" : "要上阵吗？"}</b><p>${stateMessage}</p>${insufficient}</div>
          <div class="lobby-action-buttons">${actionArea}</div>
        </div>
        ${isHost ? `<div class="lobby-host-row"><span>主持操作</span><button class="link-danger" type="button" data-action="cancel-game" data-testid="cancel-game">取消本局</button></div>` : ""}
      </section>
      <aside class="game-side">
        <section class="panel game-howto">
          <div class="kicker">HOW TO PLAY</div><h3>怎么玩</h3>
          <ol>
            <li><b>上阵：</b>抢占 2–8 个参赛位，其余伙伴自动观战。</li>
            <li><b>开赛：</b>房主点击开始后，有 3 秒倒计时。</li>
            <li><b>加速：</b>网页演示里快速点击 / 连点“用力摇”按钮；原生小程序使用手机加速度计。</li>
            <li><b>冲线：</b>先到终点者冠军，其余按过线时间或进度排名。</li>
          </ol>
          <p class="muted small">本演示的输入会被服务端限速（约 8 次/秒）；最终名次以服务端为准。</p>
        </section>
        <section class="panel game-current-players">
          <div class="kicker">PLAYERS</div><h3>已上阵</h3>
          ${count > 0 ? `<div class="mini-player-list">${g.participants.map((p) => `<div class="mini-player-row">${avatarHtml(p, { size: "sm" })}<span class="mini-player-name">${esc(truncate(p.displayName, 10))}${p.memberId === you?.memberId ? "（你）" : ""}</span><small>赛位 ${p.slotNo}</small></div>`).join("")}</div>` : `<p class="empty-hint">还没有人上阵，第一个点击“上阵参赛”吧。</p>`}
        </section>
      </aside>
    </div>`;
  }

  setupLive(game) {
    this.liveMode = true;
    this.pendingShakes = 0;
    this.targets = new Map();
    for (const p of game.participants) this.targets.set(p.memberId, { progress: Number(p.progress) || 0, finishMs: p.finishMs ?? null });
    this.root.querySelector("#game-stage").innerHTML = `<div class="arena-wrap">
      <div class="arena-topline">
        <div class="arena-breadcrumb">${EMOJI[game.type]} ${esc(gameLabel(game.type))} <span>·</span> 现场</div>
        <div class="arena-timer" data-testid="game-timer"><span class="timer-dot"></span><span id="arena-timer-text">准备中</span></div>
      </div>
      <div class="arena-canvas-box arena-canvas-${escAttr(game.type)}">
        <canvas id="race-canvas" aria-label="${escAttr(gameLabel(game.type))} 实时画面"></canvas>
        <div class="countdown-overlay" id="countdown-overlay">
          <div class="countdown-card"><small>准备开赛</small><strong id="countdown-number">3</strong><span>握紧手机，准备摇动</span></div>
        </div>
        <div class="live-rank-strip" id="live-rank"></div>
      </div>
      <div class="arena-bottom">
        ${
          this.isParticipant
            ? `<div class="arena-energy-box">
                <div class="energy-head">${avatarHtml({ id: this.you?.memberId, displayName: this.you?.displayName, avatarUrl: this.you?.avatarUrl }, { size: "sm" })}<div class="energy-copy"><b>${esc(this.you?.displayName || "你")}</b><span>你的能量</span></div><strong id="energy-percent">0%</strong></div>
                <div class="energy-track"><div class="energy-fill" id="energy-fill"></div></div>
              </div>
              <div class="shake-zone">
                <button class="shake-btn" type="button" data-action="shake" data-testid="shake-button" disabled><span class="shake-emoji">📳</span><b>用力摇</b><small>快速点击 / 摇动手机加速</small></button>
              </div>`
            : `<div class="spectator-box"><span class="spectator-emoji">👀</span><div><b>你正在观战</b><p>为参赛的伙伴加油！比赛结束后可以在大厅等待下一局。</p></div></div><div class="arena-host-tools">${this.you?.role === "host" ? '<button class="btn btn-ghost btn-sm" type="button" data-action="cancel-game" data-testid="cancel-game">取消本局</button>' : ""}</div>`
        }
      </div>
      <p class="arena-footnote">${this.isParticipant ? "有效摇动 +1 能量 · 单秒上限约 8 次 · 画面为服务端进度的平滑插值" : "观战模式 · 名次由服务端统一判定"}</p>
    </div>`;
    this.isParticipant = game.participants.some((p) => p.memberId === this.you?.memberId);
    // isParticipant was computed before rendering; if the UI branch is wrong, re-apply.
    const hasShakeButton = Boolean(this.root.querySelector('[data-testid="shake-button"]'));
    if (hasShakeButton !== this.isParticipant) {
      // 如果参与状态变化发生在同一框架内，重新渲染一次；正常不会触发。
      this.teardownLive();
      this.setupLive(game);
      return;
    }
    const canvas = this.root.querySelector("#race-canvas");
    this.renderer = new RaceRenderer(canvas);
    this.renderer.setGame(game, { reset: true });
    this.renderer.start();
    this.inputSeq = Math.max(this.inputSeq, Date.now());
    if (game.status === "running") this.onServerRunning(game);
    this.inputTimer = setInterval(() => this.flushInputs(), 100);
    this.uiTimer = setInterval(() => this.updateHud(), 80);
    this.updateHud();
  }

  updateLiveFromSnapshot(game, previousStatus = null) {
    if (!this.liveMode || !this.renderer) return;
    this.isParticipant = game.participants.some((p) => p.memberId === this.you?.memberId);
    this.renderer.setGame(game, { reset: false });
    for (const p of game.participants) {
      this.targets.set(p.memberId, { progress: Number(p.progress) || 0, finishMs: p.finishMs ?? null });
    }
    if (game.status === "running" && previousStatus === "countdown") this.onServerRunning(game);
    this.updateHud();
  }

  onServerRunning(game) {
    if (!this.liveMode) return;
    this.setStatus("比赛中", "status-live");
    const overlay = this.root.querySelector("#countdown-overlay");
    if (overlay) overlay.classList.add("hidden");
    const btn = this.root.querySelector('[data-testid="shake-button"]');
    if (btn) btn.disabled = false;
  }

  promoteLocallyIfDue() {
    if (!this.liveMode || !this.game || this.game.status !== "countdown") return false;
    if (this.now() < this.game.startsAt) return false;
    this.game = { ...this.game, status: "running" };
    this.onServerRunning(this.game);
    // 重新启动渲染器状态（保留已有进度），避免倒计时图片残留。
    this.renderer?.setGame(this.game, { reset: false });
    return true;
  }

  onTick(payload) {
    if (!this.liveMode || this.dead) return;
    if (this.game && payload.players) {
      if (this.game.status === "countdown") {
        this.game = { ...this.game, status: "running" };
        this.onServerRunning(this.game);
      }
      for (const p of payload.players) {
        if (!this.targets.has(p.memberId)) this.targets.set(p.memberId, { progress: 0, finishMs: null });
        const item = this.targets.get(p.memberId);
        item.progress = Number(p.progress) || 0;
        item.finishMs = p.finishMs ?? item.finishMs ?? null;
      }
      this.renderer?.updateProgress(payload.players);
    }
  }

  updateHud() {
    if (!this.liveMode || !this.game || !this.renderer || this.dead) return;
    const now = this.now();
    const g = this.game;
    if (g.status === "countdown") {
      const remaining = g.startsAt - now;
      const overlay = this.root.querySelector("#countdown-overlay");
      const num = this.root.querySelector("#countdown-number");
      if (overlay) overlay.classList.remove("hidden");
      const count = Math.max(1, Math.ceil(remaining / 1000));
      if (num && num.textContent !== String(count)) num.textContent = String(count);
      const timer = this.root.querySelector("#arena-timer-text");
      if (timer) timer.textContent = "00:00";
      const btn = this.root.querySelector('[data-testid="shake-button"]');
      if (btn) btn.disabled = true;
      if (remaining <= 0) {
        this.promoteLocallyIfDue();
      }
    } else if (g.status === "running") {
      const overlay = this.root.querySelector("#countdown-overlay");
      if (overlay) overlay.classList.add("hidden");
      const remaining = Math.max(0, g.endsAt - now);
      const timer = this.root.querySelector("#arena-timer-text");
      if (timer) timer.textContent = `00:${String(Math.ceil(remaining / 1000)).padStart(2, "0")}`;
      const btn = this.root.querySelector('[data-testid="shake-button"]');
      if (btn) btn.disabled = !this.isParticipant || this.targets.get(this.you?.memberId)?.finishMs !== null && this.targets.get(this.you?.memberId)?.finishMs !== undefined;
      // 自己能量的平滑显示
      const myId = this.you?.memberId;
      if (this.isParticipant && myId) {
        const shown = this.renderer.shown?.get(myId) ?? this.targets.get(myId)?.progress ?? 0;
        const pct = Math.max(0, Math.min(100, Math.round((shown / (g.targetProgress || 100)) * 100)));
        const fill = this.root.querySelector("#energy-fill");
        if (fill) fill.style.width = `${pct}%`;
        const label = this.root.querySelector("#energy-percent");
        if (label) label.textContent = `${pct}%`;
      }
    }
    // 实时前 3 名
    const strip = this.root.querySelector("#live-rank");
    if (strip) {
      const progressOf = (p) => this.renderer.shown?.get(p.memberId) ?? this.targets.get(p.memberId)?.progress ?? p.progress ?? 0;
      const top = [...g.participants].map((p) => ({ ...p, shownProgress: progressOf(p) })).sort((a, b) => b.shownProgress - a.shownProgress || a.slotNo - b.slotNo).slice(0, 3);
      const html = top
        .map((p, i) => `<span class="rank-chip"><i>${i + 1}</i>${avatarHtml(p, { size: "xs" })}<b>${esc(truncate(p.displayName, 4))}</b><em>${Math.round((p.shownProgress / (g.targetProgress || 100)) * 100)}%</em></span>`)
        .join("");
      if (strip.innerHTML !== html) strip.innerHTML = html;
    }
  }

  addShake() {
    if (!this.liveMode || !this.isParticipant || !this.game) return;
    if (this.game.status !== "running" || this.now() >= this.game.endsAt) return;
    const me = this.targets.get(this.you?.memberId);
    if (me?.finishMs !== null && me?.finishMs !== undefined) return;
    this.pendingShakes = Math.min(12, this.pendingShakes + 1);
    const btn = this.root.querySelector('[data-testid="shake-button"]');
    if (btn) {
      btn.classList.remove("is-hit");
      void btn.offsetWidth;
      btn.classList.add("is-hit");
    }
  }

  flushInputs() {
    if (!this.liveMode || !this.isParticipant || !this.socket) {
      this.pendingShakes = 0;
      return;
    }
    if (!this.game || this.game.status !== "running") return;
    if (this.pendingShakes <= 0) return;
    const count = Math.min(20, this.pendingShakes);
    this.pendingShakes -= count;
    this.inputSeq = Math.max(this.inputSeq + 1, Date.now());
    this.socket.send({ type: "game.input", payload: { gameId: this.gameId, seq: this.inputSeq, count } });
  }

  ensureMotion() {
    if (this.motionBound) return;
    this.motionBound = true;
    if (typeof window.DeviceMotionEvent === "undefined") return;
    const onMotion = (event) => {
      if (!this.liveMode || !this.isParticipant || this.game?.status !== "running") return;
      const a = event.accelerationIncludingGravity || event.acceleration;
      if (!a || a.x === null) return;
      const mag = Math.sqrt((a.x || 0) ** 2 + (a.y || 0) ** 2 + (a.z || 0) ** 2);
      const delta = Math.abs(mag - this.lastMotionMagnitude);
      this.lastMotionMagnitude = mag;
      const now = performance.now();
      if (delta > 9 && now - this.lastShakeAt > 120) {
        this.lastShakeAt = now;
        this.addShake();
      }
    };
    this.motionHandler = onMotion;
    const attach = () => {
      window.addEventListener("devicemotion", onMotion, { passive: true });
      this.abort?.signal.addEventListener("abort", () => window.removeEventListener("devicemotion", onMotion), { once: true });
    };
    try {
      if (typeof DeviceMotionEvent.requestPermission === "function") {
        DeviceMotionEvent.requestPermission().then((state) => {
          if (state === "granted") attach();
        }).catch(() => {});
      } else attach();
    } catch {
      // 设备运动传感器不可用时，仍可通过点击/连点加速
    }
  }

  teardownLive() {
    if (this.inputTimer) clearInterval(this.inputTimer);
    if (this.uiTimer) clearInterval(this.uiTimer);
    this.inputTimer = null;
    this.uiTimer = null;
    this.pendingShakes = 0;
    this.renderer?.stop();
    this.renderer = null;
    this.liveMode = false;
  }

  renderResult(game) {
    const cancelled = game.status === "cancelled";
    const ranked = [...(game.participants || [])].filter((p) => p.finalRank !== null && p.finalRank !== undefined).sort((a, b) => a.finalRank - b.finalRank);
    const winner = ranked[0];
    const stage = this.root.querySelector("#game-stage");
    if (cancelled) {
      stage.innerHTML = `<section class="panel result-panel result-cancelled">
        <div class="result-kicker">ROUND CANCELLED</div>
        <div class="result-emoji">🛑</div>
        <h2>本局已取消</h2>
        <p class="muted">主持人取消了这一局小游戏。本局不计入排名，回到大厅可以等待下一局。</p>
        <div class="result-actions"><a class="btn btn-primary btn-lg" href="#/room/${escAttr(this.roomId)}">返回大厅 →</a>${this.you?.role === "host" ? `<a class="btn btn-soft btn-lg" href="#/host/${escAttr(this.roomId)}">回到主持台</a>` : ""}</div>
      </section>`;
      return;
    }
    const podium = [ranked[1], ranked[0], ranked[2]].filter(Boolean);
    const podiumHtml = podium
      .map((p) => `<div class="podium-place place-${p.finalRank} ${p.finalRank === 1 ? "is-champion" : ""}">
        <div class="podium-avatar">${avatarHtml(p, { size: "xl", crown: p.finalRank === 1 })}</div>
        <b class="podium-name">${esc(truncate(p.displayName, 8))}</b>
        <span class="podium-time">${p.finishMs !== null ? fmtRaceTime(p.finishMs) : `进度 ${Math.round((p.progress / (game.targetProgress || 100)) * 100)}%`}</span>
        <div class="podium-block"><span>${p.finalRank}</span></div>
      </div>`)
      .join("");
    const restRows = ranked
      .map(
        (p) => `<div class="ranking-row ${p.finalRank === 1 ? "is-first" : ""}">
          <span class="ranking-no">${p.finalRank}</span>${avatarHtml(p, { size: "sm" })}
          <span class="ranking-name">${esc(truncate(p.displayName, 12))}${p.memberId === this.you?.memberId ? "（你）" : ""}</span>
          <span class="ranking-stat">${p.finishMs !== null ? fmtRaceTime(p.finishMs) : `进度 ${Math.round((p.progress / (game.targetProgress || 100)) * 100)}%`}</span>
        </div>`,
      )
      .join("");
    stage.innerHTML = `<section class="panel result-panel" data-testid="game-result">
      <div class="result-kicker">RACE COMPLETE · ${esc(gameLabel(game.type))}</div>
      <h2 data-testid="game-result-title">${winner ? `<span data-testid="game-winner">${esc(winner.displayName)}</span> 夺冠！` : "比赛结束"}</h2>
      ${winner ? `<p class="muted result-sub">${game.type === "tree" ? "第一个爬上树顶、摘到松果的攀爬者" : "第一个冲过终点线的头像骑手"} · ${fmtRaceTime(winner.finishMs)}</p>` : ""}
      <div class="podium">${podiumHtml}</div>
      <div class="ranking-list">${restRows}</div>
      <div class="result-actions">
        <a class="btn btn-primary btn-lg" href="#/room/${escAttr(this.roomId)}" data-testid="game-back-lobby">返回大厅 →</a>
        ${this.you?.role === "host" ? `<button class="btn btn-dark btn-lg" type="button" data-action="play-again" data-testid="play-again">再来一局 ${game.type === "tree" ? "🌲" : "🐎"}</button>` : ""}
      </div>
    </section>`;
  }

  bind() {
    const signal = this.abort.signal;
    const root = this.root;
    root.addEventListener("click", async (event) => {
      const el = event.target.closest("[data-action]");
      if (!el || el.disabled) return;
      try {
        await this.handleAction(el, event);
      } catch (err) {
        toast(err.message || "操作失败，请重试", "error");
      }
    }, { signal });
    root.addEventListener("pointerdown", (event) => {
      const el = event.target.closest('[data-action="shake"]');
      if (!el || el.disabled) return;
      event.preventDefault();
      this.ensureMotion();
      this.addShake();
    }, { signal });
    window.addEventListener("keydown", (event) => {
      if (event.code !== "Space" && event.key !== " ") return;
      if (document.querySelector(".modal-backdrop")) return;
      const tag = (event.target?.tagName || "").toLowerCase();
      if (["input", "textarea", "select", "button", "a"].includes(tag)) return;
      if (!this.liveMode || !this.isParticipant || this.game?.status !== "running") return;
      event.preventDefault();
      this.addShake();
    }, { signal });
  }

  async handleAction(el) {
    const action = el.dataset.action;
    if (action === "join-game") {
      if (this.busy) return;
      this.busy = true;
      try {
        const res = await api(`/api/games/${this.gameId}/join`, { method: "POST" });
        this.applyGame(res.game);
        toast("已上阵，等主持人开始比赛", "ok");
      } finally {
        this.busy = false;
      }
      return;
    }
    if (action === "leave-game") {
      if (this.busy) return;
      this.busy = true;
      try {
        const res = await api(`/api/games/${this.gameId}/leave`, { method: "POST" });
        this.applyGame(res.game);
        toast("已退出赛位", "info");
      } finally {
        this.busy = false;
      }
      return;
    }
    if (action === "start-game-now") {
      if (this.busy) return;
      this.busy = true;
      try {
        const res = await api(`/api/games/${this.gameId}/start`, { method: "POST" });
        this.applyGame(res.game);
      } finally {
        this.busy = false;
      }
      return;
    }
    if (action === "cancel-game") {
      const ok = await confirmModal({
        title: "取消本局小游戏？",
        message: "本局将立即结束并标记为“已取消”，参赛者会自动看到取消结果。之后可以重新开放新的一局。",
        confirmLabel: "取消本局",
        danger: true,
      });
      if (!ok) return;
      const res = await api(`/api/games/${this.gameId}/cancel`, { method: "POST" });
      this.applyGame(res.game);
      toast("本局已取消", "ok");
      return;
    }
    if (action === "play-again") {
      if (this.busy || !this.game) return;
      const ok = await confirmModal({
        title: `再来一局「${gameLabel(this.game.type)}」？`,
        message: "将开放一个全新的报名房间，所有伙伴重新上阵（至少 2 人）。",
        confirmLabel: "开放新一局",
      });
      if (!ok) return;
      this.busy = true;
      try {
        const res = await api(`/api/rooms/${this.roomId}/games`, { method: "POST", body: { type: this.game.type } });
        this.busy = false;
        this.app.navigate(`/game/${this.roomId}/${res.game.id}`);
      } catch (err) {
        this.busy = false;
        toast(err.message || "无法开放新一局", "error");
        this.fetchDetail();
      }
    }
  }

  unmount() {
    this.dead = true;
    this.abort?.abort();
    this.teardownLive();
    this.socket?.close();
  }
}
