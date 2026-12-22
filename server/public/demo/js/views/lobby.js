import { api, ensureLogin, RoomSocket, session } from "../api.js";
import {
  avatarHtml,
  copyText,
  esc,
  escAttr,
  fmtClock,
  gameEmoji,
  gameLabel,
  ruleLabel,
  toast,
  truncate,
} from "../ui.js";
import { gameStatusLabel, renderFatalState, showRulesModal, statusLabel } from "../shared.js";

export class LobbyView {
  constructor(app, params) {
    this.app = app;
    this.roomId = params.id;
    this.root = null;
    this.abort = null;
    this.socket = null;
    this.state = null;
    this.results = { draws: [], games: [] };
    this.dead = false;
    this.navigatingToWheel = false;
    this.connStatus = "connecting";
  }

  async mount(root) {
    this.root = root;
    this.abort = new AbortController();
    this.dead = false;
    root.innerHTML = `<div class="page page-lobby"><div class="page-loading"><span class="spinner"></span>正在进入活动大厅…</div></div>`;
    try {
      await ensureLogin();
      this.app.updateTopbar();
      const [state, results] = await Promise.all([
        api(`/api/rooms/${this.roomId}/state`),
        api(`/api/rooms/${this.roomId}/results`).catch(() => ({ draws: [], games: [] })),
      ]);
      if (this.dead) return;
      this.state = state;
      this.results = results;
      if (this.shouldAutoGoWheel()) {
        this.gotoWheel();
        return;
      }
      this.render();
      this.bind();
      this.connect();
    } catch (err) {
      if (!this.dead) renderFatalState(root, err, this.app, { title: err.code === "NOT_MEMBER" ? "你不在这个房间里" : "大厅暂时进不去" });
    }
  }

  shouldAutoGoWheel() {
    return this.state?.room?.status === "open" && this.state?.activeStage?.type === "draw";
  }

  gotoWheel() {
    if (this.navigatingToWheel) return;
    this.navigatingToWheel = true;
    this.app.navigate(`/wheel/${this.roomId}`);
  }

  connect() {
    if (this.socket || this.dead || !this.state) return;
    this.socket = new RoomSocket({
      roomCode: this.state.room.code,
      roomId: this.roomId,
      onEvent: (type, payload, envelope) => this.onEvent(type, payload, envelope),
      onStatus: (status) => this.updateConnStatus(status),
      onFatal: (err) => {
        if (this.dead) return;
        toast(err.message || "实时连接已断开", "error");
        if (err.code === "MEMBER_REMOVED") setTimeout(() => this.app.navigate("/home"), 1000);
      },
    });
    this.socket.connect();
  }

  updateConnStatus(status) {
    if (status) this.connStatus = status;
    const el = this.root?.querySelector(".conn-state");
    if (!el) return;
    const labels = { connecting: "连接中", connected: "实时同步中", reconnecting: "重连中", error: "连接异常", closed: "连接已断开" };
    el.dataset.state = this.connStatus;
    el.innerHTML = `<span class="live-dot"></span>${labels[this.connStatus] || "连接中"}`;
  }

  onEvent(type, payload, envelope) {
    if (this.dead || !this.state) return;
    if (type === "room.snapshot") {
      this.state = payload;
      if (this.state.activeStage?.type === "draw" && this.state.room.status === "open") {
        this.gotoWheel();
        return;
      }
      this.render();
      this.updateConnStatus("connected");
      this.refreshResults();
      return;
    }
    if (type === "room.member_joined") {
      const i = this.state.members.findIndex((m) => m.id === payload.member.id);
      if (i >= 0) this.state.members[i] = payload.member;
      else this.state.members.push(payload.member);
      this.render();
      return;
    }
    if (type === "room.member_updated") {
      const i = this.state.members.findIndex((m) => m.id === payload.member.id);
      if (i >= 0) this.state.members[i] = payload.member;
      this.render();
      return;
    }
    if (type === "room.member_removed") {
      if (payload.memberId === this.state.you?.memberId) {
        toast("你已被主持人移出房间", "error");
        setTimeout(() => this.app.navigate("/home"), 800);
        return;
      }
      this.state.members = this.state.members.filter((m) => m.id !== payload.memberId);
      this.render();
      return;
    }
    if (type === "room.updated") {
      const codeChanged = payload.room.code !== this.state.room.code;
      this.state.room = payload.room;
      this.state.prizes = payload.prizes || this.state.prizes;
      if (codeChanged) {
        this.socket?.close();
        this.socket = null;
        this.connect();
        toast("主持人已更新房间码，请使用新的房间码分享", "info");
      }
      this.render();
      return;
    }
    if (type === "draw.started") {
      if (this.state.room.status === "open") this.gotoWheel();
      return;
    }
    if (type === "draw.settled" || type === "draw.voided") {
      if (this.state.activeStage?.type === "draw") this.state.activeStage = { type: "idle" };
      this.refreshResults();
      this.render();
      return;
    }
    if (type === "game.lobby" || type === "game.countdown" || type === "game.running" || type === "game.finished") {
      if (payload?.game?.roomId === this.roomId && this.state.room.status === "open") {
        if (payload.game.status === "finished" || payload.game.status === "cancelled") {
          this.state.activeStage = { type: "idle" };
          this.refreshResults();
          this.render();
        } else {
          this.state.activeStage = { type: "game", game: payload.game };
          this.render();
        }
      }
    }
  }

  async refreshResults() {
    try {
      const results = await api(`/api/rooms/${this.roomId}/results`);
      if (this.dead) return;
      this.results = results;
      this.render();
    } catch {
      // 结果刷新失败不打断大厅主流程
    }
  }

  bind() {
    this.root.addEventListener("click", async (event) => {
      const el = event.target.closest("[data-action]");
      if (!el) return;
      const action = el.dataset.action;
      if (action === "copy-invite") {
        const ok = await copyText(`${location.origin}/demo/?room=${this.state.room.code}`);
        toast(ok ? `邀请链接已复制，房间码 ${this.state.room.code}` : `房间码：${this.state.room.code}`, ok ? "ok" : "info");
      }
      if (action === "show-rules") showRulesModal(this.state.room, this.state.prizes);
    }, { signal: this.abort.signal });
  }

  stageHtml() {
    const { room, activeStage, members, you } = this.state;
    if (room.status === "ended") {
      return `<div class="stage-idle">
        <div class="stage-emoji">🎊</div><h3>活动已结束</h3>
        <p>本场活动已关闭入场，中奖记录仍可查看。</p>
        <a class="btn btn-soft btn-block" href="#/records">查看我的记录 →</a>
      </div>`;
    }
    if (room.status === "draft") {
      return `<div class="stage-idle"><div class="stage-emoji">⏳</div><h3>活动筹备中</h3><p>等待主持人开放入场。</p></div>`;
    }
    if (activeStage.type === "draw") {
      const d = activeStage.draw;
      return `<div class="stage-live stage-live-draw">
        <div class="stage-live-tag"><span class="live-dot"></span>开奖进行中</div>
        <div class="stage-live-icon">🎡</div>
        <h3>幸运转盘正在转动</h3>
        <p>${esc(d.prize?.name || "奖品")} · ${Number(d.candidateCount)} 位候选人</p>
        <a class="btn btn-primary btn-block" href="#/wheel/${escAttr(room.id)}">进入开奖现场 →</a>
      </div>`;
    }
    if (activeStage.type === "game") {
      const g = activeStage.game;
      const joined = g.participants.some((p) => p.memberId === you?.memberId);
      return `<div class="stage-live stage-live-game">
        <div class="stage-live-tag"><span class="live-dot"></span>小游戏 · ${esc(gameStatusLabel(g.status))}</div>
        <div class="stage-live-icon">${gameEmoji(g.type)}</div>
        <h3>${esc(gameLabel(g.type))}</h3>
        <p>${g.status === "lobby" ? `${g.participants.length} / ${g.maxPlayers} 人已上阵${joined ? " · 你已在赛位中" : ""}` : g.status === "countdown" ? "3 秒后开赛，准备好手机" : "比赛进行中，快为伙伴加油"}</p>
        <a class="btn btn-primary btn-block" href="#/game/${escAttr(room.id)}/${escAttr(g.id)}">进入小游戏现场 →</a>
      </div>`;
    }
    return `<div class="stage-idle">
      <div class="stage-emoji">✨</div>
      <h3>现场互动等待开始</h3>
      <div class="lobby-games-preview" aria-label="本场小游戏">
        <span class="lobby-game-chip">🐎 骏马赛跑</span>
        <span class="lobby-game-chip">🌲 松树登顶</span>
      </div>
      <p>${you?.role === "host" ? "在主持台发起转盘抽奖，或点「开放赛马」「开放爬松树」即可开局。" : "转盘由主持人发起；小游戏由主持人在主持台开放后，这里才会出现「进入小游戏现场」。"}</p>
      ${you?.role === "host" ? `<a class="btn btn-dark btn-block" href="#/host/${escAttr(room.id)}">打开主持台开局 →</a>` : `<button class="btn btn-soft btn-block" type="button" data-action="show-rules">先看看活动规则</button>`}
    </div>`;
  }

  render() {
    if (!this.state || this.dead) return;
    const { room, members, prizes, activeStage, you } = this.state;
    const isHost = you?.role === "host";
    const recentDraws = (this.results.draws || []).filter((d) => d.status !== "spinning").slice(0, 5);
    const now = Date.now();
    const selfId = you?.memberId;
    const people = members.slice(0, 4);
    this.root.innerHTML = `<div class="page page-lobby">
      <section class="lobby-hero">
        <div class="lobby-hero-bg" aria-hidden="true"><span></span><span></span><span></span></div>
        <div class="lobby-hero-copy">
          <div class="kicker kicker-light">LIVE ROOM · <span class="conn-state" data-state="connecting"><span class="live-dot"></span>连接中</span></div>
          <h1>${esc(room.title)}</h1>
          <div class="lobby-meta">
            <span class="hero-count"><strong>${members.length}</strong> 位伙伴已到场</span>
            <span class="glass-chip">房间码 <b>${esc(room.code)}</b></span>
            <span class="glass-chip">${room.status === "open" ? "入场开放中" : room.status === "ended" ? "活动已结束" : "筹备中"}</span>
          </div>
          <div class="lobby-actions">
            ${isHost ? `<a class="btn btn-gold" href="#/host/${escAttr(room.id)}">进入主持台 →</a>` : ""}
            <button class="btn btn-glass" type="button" data-action="copy-invite">复制邀请链接</button>
            <button class="btn btn-glass" type="button" data-action="show-rules">活动规则</button>
          </div>
        </div>
        <div class="lobby-people" aria-hidden="true">
          ${people.map((m, i) => `<div class="hero-person hp-${i + 1}">${avatarHtml(m, { size: "xl", crown: m.role === "host" })}<span>${esc(truncate(m.displayName, 4))}</span></div>`).join("")}
        </div>
      </section>

      <div class="lobby-grid">
        <div class="lobby-main">
          <section class="panel avatar-wall-panel">
            <div class="panel-head">
              <div><div class="kicker">AVATAR WALL</div><h2>头像墙 <span class="count-badge">${members.length}</span></h2></div>
              <span class="sync-note"><span class="live-dot"></span>实时同步</span>
            </div>
            <div class="avatar-wall">
              ${members
                .map((m) => {
                  const isNew = now - Number(m.joinedAt || 0) < 2500;
                  return `<div class="avatar-tile ${m.id === selfId ? "is-self" : ""} ${isNew ? "is-new" : ""}" data-member-id="${escAttr(m.id)}">
                    <div class="avatar-tile-face">${avatarHtml(m, { size: "lg", crown: m.role === "host" })}</div>
                    <span class="avatar-tile-name">${esc(truncate(m.displayName, 6))}${m.id === selfId ? "（我）" : ""}</span>
                    ${m.role === "host" ? '<span class="role-chip">主持</span>' : ""}
                  </div>`;
                })
                .join("")}
            </div>
            ${members.length <= 1 ? `<div class="wall-hint"><span>👋</span><p>把房间码分享给伙伴，大家扫码加入后，头像会实时出现在这里。</p></div>` : ""}
          </section>

          <section class="panel lobby-records-panel">
            <div class="panel-head"><div><div class="kicker">MOMENTS</div><h2>中奖记录</h2></div><span class="muted small">${ruleLabel(room.settings?.ruleType)}</span></div>
            ${
              recentDraws.length
                ? `<div class="winner-list">${recentDraws
                    .map(
                      (d) => `<div class="winner-row ${d.status === "voided" ? "is-voided" : ""}">
                        <div class="winner-avatar">${d.winner ? avatarHtml(d.winner, { size: "sm" }) : "🎁"}</div>
                        <div class="winner-main"><b>${esc(d.winner?.displayName || "—")}</b><span>抽中 ${esc(d.prize?.name || "奖品")}</span></div>
                        <div class="winner-side"><time>${fmtClock(d.settledAt || d.startedAt)}</time>${d.status === "voided" ? '<span class="voided-chip">已撤销</span>' : ""}</div>
                      </div>`,
                    )
                    .join("")}</div>`
                : `<div class="empty-mini"><span>🎁</span><p>还没有开奖记录。等主持人发起第一轮抽奖，惊喜就会出现在这里。</p></div>`
            }
          </section>
        </div>

        <aside class="lobby-side">
          <section class="panel stage-card">
            ${this.stageHtml()}
          </section>
          <section class="panel prizes-card">
            <div class="panel-head"><div><div class="kicker">PRIZES</div><h2>本场奖品</h2></div></div>
            ${
              prizes.length
                ? prizes
                    .map(
                      (p, i) => `<div class="lobby-prize ${p.remainingQty <= 0 ? "is-empty" : ""}">
                        <span class="prize-medal">${i + 1}</span>
                        <div class="lobby-prize-main"><b>${esc(p.name)}</b>${p.description ? `<small>${esc(p.description)}</small>` : ""}</div>
                        <span class="stock-chip">${p.remainingQty <= 0 ? "已抽完" : `剩 ${p.remainingQty} / ${p.totalQty}`}</span>
                      </div>`,
                    )
                    .join("")
                : '<div class="empty-mini"><span>🎁</span><p>主持人还没有配置奖品。</p></div>'
            }
          </section>
          <section class="panel lobby-tip-card">
            <div class="tip-icon">💡</div>
            <div><b>头像不上墙？</b><p>请确认已点击“加入房间”并允许头像展示；如果刚换头像，可能需要几秒钟同步。</p></div>
          </section>
        </aside>
      </div>
    </div>`;
    this.updateConnStatus();
  }

  unmount() {
    this.dead = true;
    this.abort?.abort();
    this.socket?.close();
  }
}
