import { api, ensureLogin, makeIdempotencyKey, RoomSocket } from "../api.js";
import {
  avatarHtml,
  confirmModal,
  copyText,
  esc,
  escAttr,
  fmtClock,
  gameEmoji,
  gameLabel,
  promptModal,
  ruleLabel,
  toast,
  truncate,
} from "../ui.js";
import { gameStatusLabel, renderFatalState, statusLabel } from "../shared.js";

export class HostConsoleView {
  constructor(app, params) {
    this.app = app;
    this.roomId = params.id;
    this.root = null;
    this.abort = null;
    this.socket = null;
    this.dead = false;
    this.room = null;
    this.members = [];
    this.prizes = [];
    this.activeStage = { type: "idle" };
    this.you = null;
    this.results = { draws: [], games: [] };
    this.qr = null;
    this.qrError = null;
    this.qrLoadingFor = null;
    this.busy = false;
    this.newPrize = { name: "", quantity: "", description: "" };
    this.connStatus = "connecting";
  }

  async mount(root) {
    this.root = root;
    this.abort = new AbortController();
    this.dead = false;
    root.innerHTML = `<div class="page page-console"><div class="page-loading"><span class="spinner"></span>正在打开主持台…</div></div>`;
    try {
      await ensureLogin();
      this.app.updateTopbar();
      const [state, results] = await Promise.all([
        api(`/api/rooms/${this.roomId}/state`),
        api(`/api/rooms/${this.roomId}/results`).catch(() => ({ draws: [], games: [] })),
      ]);
      if (this.dead) return;
      if (!state.you || state.you.role !== "host") {
        renderFatalState(root, new Error("只有使用房主微信账号登录，才能打开这个房间的主持台。"), this.app, {
          title: "这里需要房主权限",
          backHash: `#/room/${this.roomId}`,
        });
        return;
      }
      this.applySnapshot(state);
      this.results = results;
      this.render();
      this.bind();
      this.connect();
      this.ensureQr();
    } catch (err) {
      if (!this.dead) renderFatalState(root, err, this.app);
    }
  }

  applySnapshot(state) {
    const oldCode = this.room?.code;
    this.room = state.room;
    this.members = state.members || [];
    this.prizes = state.prizes || [];
    this.activeStage = state.activeStage || { type: "idle" };
    this.you = state.you;
    if (oldCode && oldCode !== this.room.code) this.qr = null;
    if (this.qr && this.qr.code !== this.room.code) this.qr = null;
  }

  async ensureQr() {
    if (!this.room || this.dead) return;
    const code = this.room.code;
    if (this.qr && this.qr.code === code) return;
    if (this.qrLoadingFor === code) return;
    this.qrLoadingFor = code;
    this.qrError = null;
    try {
      const qr = await api(`/api/rooms/${this.roomId}/qrcode`);
      if (!this.dead && this.room?.code === code) this.qr = qr;
    } catch (err) {
      if (!this.dead && this.room?.code === code) this.qrError = err.message || "二维码生成失败";
    } finally {
      if (this.qrLoadingFor === code) this.qrLoadingFor = null;
      if (!this.dead) this.render();
    }
  }

  connect() {
    if (this.socket || this.dead || !this.room) return;
    this.socket = new RoomSocket({
      roomCode: this.room.code,
      roomId: this.roomId,
      onEvent: (type, payload, envelope) => this.onEvent(type, payload, envelope),
      onStatus: (status) => {
        this.connStatus = status;
        this.updateConnStatus();
      },
      onFatal: (err) => {
        if (this.dead) return;
        toast(err.message || "实时连接已断开", "error");
      },
    });
    this.socket.connect();
  }

  updateConnStatus() {
    const el = this.root?.querySelector(".conn-state");
    if (!el) return;
    const labels = { connecting: "正在连接实时服务", connected: "实时服务已连接", reconnecting: "实时连接重连中", error: "实时连接异常", closed: "实时连接已断开" };
    el.dataset.state = this.connStatus;
    el.innerHTML = `<span class="live-dot"></span>${labels[this.connStatus] || "连接中"}`;
  }

  async refreshAll({ quiet = false } = {}) {
    try {
      const [state, results] = await Promise.all([
        api(`/api/rooms/${this.roomId}/state`),
        api(`/api/rooms/${this.roomId}/results`).catch(() => ({ draws: [], games: [] })),
      ]);
      if (this.dead) return;
      const beforeCode = this.room?.code;
      this.applySnapshot(state);
      this.results = results;
      this.render();
      if (!this.qr || beforeCode !== this.room.code) this.ensureQr();
    } catch (err) {
      if (!quiet && !this.dead) toast(err.message || "刷新失败", "error");
      throw err;
    }
  }

  onEvent(type, payload, envelope) {
    if (this.dead || !this.room) return;
    if (type === "room.snapshot") {
      const oldCode = this.room.code;
      this.applySnapshot(payload);
      this.render();
      this.updateConnStatus();
      if (oldCode !== this.room.code) this.ensureQr();
      api(`/api/rooms/${this.roomId}/results`)
        .then((results) => {
          if (!this.dead) {
            this.results = results;
            this.render();
          }
        })
        .catch(() => {});
      return;
    }
    if (type === "room.member_joined" || type === "room.member_updated") {
      const i = this.members.findIndex((m) => m.id === payload.member.id);
      if (i >= 0) this.members[i] = payload.member;
      else this.members.push(payload.member);
      this.render();
      return;
    }
    if (type === "room.member_removed") {
      this.members = this.members.filter((m) => m.id !== payload.memberId);
      this.render();
      return;
    }
    if (type === "room.updated") {
      const oldCode = this.room.code;
      this.room = payload.room;
      this.prizes = payload.prizes || this.prizes;
      if (oldCode !== this.room.code) this.qr = null;
      this.render();
      if (oldCode !== this.room.code) this.ensureQr();
      return;
    }
    if (type === "draw.started") {
      if (payload.draw?.roomId === this.roomId) this.app.navigate(`/wheel/${this.roomId}`);
      return;
    }
    if (type === "draw.settled") {
      if (payload.roomId === this.roomId) {
        if (this.activeStage.type === "draw") this.activeStage = { type: "idle" };
        this.refreshAll({ quiet: true }).catch(() => {});
      }
      return;
    }
    if (type === "draw.voided") {
      if (payload.roomId === this.roomId) {
        this.activeStage = { type: "idle" };
        this.refreshAll({ quiet: true }).catch(() => {});
        toast("本轮抽奖已撤销，奖品库存已回补", "ok");
      }
      return;
    }
    if (["game.lobby", "game.countdown", "game.running"].includes(type)) {
      if (payload.game?.roomId === this.roomId) {
        this.activeStage = { type: "game", game: payload.game };
        this.render();
      }
      return;
    }
    if (type === "game.finished") {
      if (payload.game?.roomId === this.roomId) {
        this.activeStage = { type: "idle" };
        this.refreshAll({ quiet: true }).catch(() => {});
      }
    }
  }

  ruleText() {
    return ruleLabel(this.room?.settings?.ruleType);
  }

  topHtml() {
    const room = this.room;
    return `<div class="console-top">
      <div class="console-title">
        <a class="back-link" href="#/home">← 返回首页</a>
        <div class="kicker">HOST CONSOLE</div>
        <h1>${esc(room.title)}</h1>
        <div class="console-meta">
          <span class="status-chip status-${escAttr(room.status)}">${esc(room.status === "ended" ? "已结束" : "主持中 · 房间开放")}</span>
          <span class="meta-item">房间码 <b class="room-code-inline">${esc(room.code)}</b></span>
          <span class="meta-item">${this.members.length} 人已入场</span>
          <span class="conn-state" data-state="${escAttr(this.connStatus)}"><span class="live-dot"></span>实时服务</span>
        </div>
      </div>
      <div class="console-top-actions">
        <a class="btn btn-soft" href="#/room/${escAttr(room.id)}">参与者视角 ↗</a>
        ${room.status === "ended" ? `<a class="btn btn-primary" href="#/home">再办一场 →</a>` : `<button class="btn btn-danger-ghost" type="button" data-action="end-room">结束活动</button>`}
      </div>
    </div>`;
  }

  qrPanelHtml() {
    const room = this.room;
    const ended = room.status === "ended";
    let body;
    if (ended) {
      body = `<div class="qr-ended"><div class="state-icon small">✓</div><b>活动已结束</b><p>小程序码不再用于入场，扫码页会显示“活动已结束”。</p></div>`;
    } else if (this.qr) {
      const demo = this.qr.mode === "demo";
      body = `<div class="qr-image-wrap"><img class="qr-image" data-testid="room-qr" src="${escAttr(this.qr.imageDataUrl)}" alt="活动小程序码"></div>
        <div class="qr-mode-row"><span class="mode-chip ${demo ? "mode-demo" : "mode-wechat"}">${demo ? "本地演示码" : "官方小程序码"}</span>${this.qr.envVersion ? `<span class="meta-soft">${esc(this.qr.envVersion)}</span>` : ""}</div>
        <p class="qr-hint">${esc(this.qr.hint || "")}</p>
        ${demo && this.qr.demoUrl ? `<div class="qr-link"><span>${esc(this.qr.demoUrl)}</span><button class="icon-btn" type="button" data-action="copy-link" aria-label="复制演示链接" title="复制链接">⧉</button></div>` : ""}`;
    } else if (this.qrError) {
      body = `<div class="qr-ended"><b>二维码生成失败</b><p>${esc(this.qrError)}</p><button class="btn btn-soft btn-sm" type="button" data-action="reload-qr">重试生成</button></div>`;
    } else {
      body = `<div class="qr-skeleton"><span class="spinner"></span><p>正在生成专属小程序码…</p></div>`;
    }
    return `<section class="panel qr-panel">
      <div class="panel-head"><div><div class="kicker">INVITE</div><h2>邀请入场</h2></div></div>
      ${body}
      <div class="room-code-box">
        <div><small>房间码</small><strong class="room-code" data-testid="room-code">${esc(room.code)}</strong></div>
        <button class="icon-btn" type="button" data-action="copy-code" title="复制房间码" aria-label="复制房间码">⧉</button>
      </div>
      ${!ended ? `<div class="qr-actions">
        <button class="btn btn-soft btn-sm" type="button" data-action="copy-link">复制邀请链接</button>
        <button class="btn btn-soft btn-sm" type="button" data-action="toggle-join">${room.allowJoin ? "截止入场" : "重新开放入场"}</button>
        <button class="btn btn-ghost btn-sm" type="button" data-action="reset-code">重置房间码</button>
      </div>` : ""}
    </section>`;
  }

  membersPanelHtml() {
    const ended = this.room.status === "ended";
    return `<section class="panel console-members-panel">
      <div class="panel-head"><div><div class="kicker">MEMBERS</div><h2>已入场成员 <span class="count-badge">${this.members.length}</span></h2></div></div>
      <div class="console-member-list">
        ${this.members
          .map(
            (m) => `<div class="console-member-row">
              ${avatarHtml(m, { size: "sm", crown: m.role === "host" })}
              <div class="cm-name"><b>${esc(truncate(m.displayName, 10))}</b><small>${m.role === "host" ? "房主 / 主持人" : `入场于 ${fmtClock(m.joinedAt)}`}${m.online ? " · 在线" : " · 离线"}</small></div>
              ${m.role !== "host" && !ended ? `<button class="link-danger" type="button" data-action="remove-member" data-member-id="${escAttr(m.id)}" data-member-name="${escAttr(m.displayName)}">移除</button>` : ""}
            </div>`,
          )
          .join("")}
      </div>
      ${this.members.length <= 1 ? '<p class="empty-hint">还没有参与者加入。把小程序码展示给伙伴，扫码即可入场。</p>' : ""}
    </section>`;
  }

  settingsPanelHtml() {
    const room = this.room;
    return `<section class="panel settings-panel">
      <div class="panel-head"><div><div class="kicker">RULES</div><h2>抽奖设置</h2></div></div>
      <label class="field compact-field"><span>中奖限制</span>
        <select class="input" data-setting="rule" ${room.status === "ended" ? "disabled" : ""}>
          <option value="once_per_event" ${room.settings.ruleType === "once_per_event" ? "selected" : ""}>全场每人限中一次</option>
          <option value="once_per_prize" ${room.settings.ruleType === "once_per_prize" ? "selected" : ""}>同一奖品每人限一次</option>
          <option value="none" ${room.settings.ruleType === "none" ? "selected" : ""}>不限中奖次数</option>
        </select>
      </label>
      <label class="check-field switch-line ${room.status === "ended" ? "is-disabled" : ""}">
        <input type="checkbox" data-setting="host-eligible" ${room.settings.hostEligible ? "checked" : ""} ${room.status === "ended" ? "disabled" : ""}>
        <span><b>房主参与抽奖</b><small>关闭后，主持人不进入候选名单。</small></span>
      </label>
      <p class="hint">规则调整只影响之后的轮次；已开始的抽奖保持锁定。</p>
    </section>`;
  }

  stagePanelHtml() {
    const room = this.room;
    const stage = this.activeStage;
    if (room.status === "draft") {
      return `<section class="panel console-stage-panel">
        <div class="panel-head"><div><div class="kicker">STAGE</div><h2>当前舞台</h2></div></div>
        <div class="console-stage-idle"><div class="stage-emoji">🚪</div><h3>房间已建好，还没开放入场</h3><p>确认奖品与规则后开放入场，再把小程序码展示给伙伴。</p><button class="btn btn-primary btn-lg" type="button" data-action="open-room">开放入场 →</button></div>
      </section>`;
    }
    if (room.status === "ended") {
      return `<section class="panel console-stage-panel">
        <div class="panel-head"><div><div class="kicker">STAGE</div><h2>活动已结束</h2></div></div>
        <div class="console-stage-idle"><div class="stage-emoji">🎊</div><h3>本场活动已结束</h3><p>入场已关闭，结果与中奖记录保留供查看。</p><a class="btn btn-primary" href="#/home">再办一场 →</a></div>
      </section>`;
    }
    if (stage.type === "draw") {
      const d = stage.draw;
      return `<section class="panel console-stage-panel stage-active-panel">
        <div class="panel-head"><div><div class="kicker">ON STAGE</div><h2>幸运转盘进行中</h2></div><span class="status-chip status-live"><span class="live-dot"></span>开奖中</span></div>
        <div class="console-stage-idle"><div class="stage-emoji">🎡</div><h3>正在抽取「${esc(d.prize?.name || "奖品")}」</h3><p>${Number(d.candidateCount)} 位候选人在转盘上，结果即将揭晓。</p><a class="btn btn-primary btn-lg" href="#/wheel/${escAttr(room.id)}">进入开奖现场 →</a></div>
      </section>`;
    }
    if (stage.type === "game") {
      const g = stage.game;
      return `<section class="panel console-stage-panel stage-active-panel">
        <div class="panel-head"><div><div class="kicker">MINI GAME</div><h2>${esc(gameLabel(g.type))} · ${esc(gameStatusLabel(g.status))}</h2></div><span class="status-chip status-live"><span class="live-dot"></span>进行中</span></div>
        <div class="console-stage-idle"><div class="stage-emoji">${gameEmoji(g.type)}</div><h3>${g.status === "lobby" ? `已有 ${g.participants.length} / ${g.maxPlayers} 人上阵` : g.status === "countdown" ? "3 秒后开赛" : "比赛进行中"}</h3><p>${g.status === "lobby" ? "可以让更多伙伴加入，或在游戏现场点击“开始比赛”。" : "在游戏现场可以实时看到进度并结束本局。"}</p><div class="stage-idle-actions"><a class="btn btn-primary btn-lg" href="#/game/${escAttr(room.id)}/${escAttr(g.id)}">进入小游戏现场 →</a><button class="btn btn-ghost btn-sm" type="button" data-action="cancel-game" data-game-id="${escAttr(g.id)}">取消本局</button></div></div>
      </section>`;
    }
    return `<section class="panel console-stage-panel">
      <div class="panel-head"><div><div class="kicker">STAGE</div><h2>现在可以开始</h2></div><span class="status-chip status-idle">舞台空闲</span></div>
      <div class="console-stage-idle"><div class="stage-emoji">🎯</div><h3>选一个玩法，把气氛拉起来</h3><p>抽奖是等概率选人，小游戏是摇一摇竞速。同一时刻只能进行一个舞台事件。</p></div>
      <div class="launch-cards">
        <article class="launch-card launch-draw">
          <div class="launch-icon">🎡</div>
          <div class="launch-copy"><h3>幸运转盘</h3><p>选择右侧奖品开奖，抽奖过程在“开奖现场”同步展示。</p></div>
          <span class="launch-arrow">在右侧选择奖品 ↓</span>
        </article>
        <article class="launch-card launch-horse">
          <div class="launch-icon">🐎</div>
          <div class="launch-copy"><h3>骏马赛跑</h3><p>开放 2–8 个赛位，参与者上阵后摇动手机冲刺。</p></div>
          <button class="btn btn-dark btn-sm" type="button" data-action="start-game" data-type="horse" data-testid="start-game-horse">开放赛马</button>
        </article>
        <article class="launch-card launch-tree">
          <div class="launch-icon">🌲</div>
          <div class="launch-copy"><h3>松树登顶</h3><p>摇动手机让头像小松鼠向上攀爬，先摘到松果者胜。</p></div>
          <button class="btn btn-dark btn-sm" type="button" data-action="start-game" data-type="tree" data-testid="start-game-tree">开放爬松树</button>
        </article>
      </div>
    </section>`;
  }

  prizesPanelHtml() {
    const room = this.room;
    const idle = this.activeStage.type === "idle";
    const ended = room.status === "ended";
    const canStartBase = room.status === "open" && idle && !this.busy;
    return `<section class="panel console-prizes-panel">
      <div class="panel-head"><div><div class="kicker">PRIZES & DRAW</div><h2>奖品与开奖</h2></div><span class="rule-chip">${esc(this.ruleText())}</span></div>
      <div class="console-prize-list">
        ${this.prizes
          .map((p, i) => {
            const soldOut = p.remainingQty <= 0;
            const canDraw = canStartBase && !soldOut;
            const hint = ended ? "活动已结束" : soldOut ? "库存已抽完" : !idle ? "舞台使用中" : room.status !== "open" ? "尚未开放" : "";
            return `<div class="console-prize-row ${soldOut ? "is-empty" : ""}">
              <span class="prize-medal large">${i + 1}</span>
              <div class="console-prize-main"><b>${esc(p.name)}</b><small>${p.description ? esc(p.description) : `共 ${p.totalQty} 份`} · 剩余 <strong>${p.remainingQty}</strong> / ${p.totalQty}</small></div>
              <div class="console-prize-actions">
                ${!ended && p.remainingQty === p.totalQty && idle ? `<button class="link-danger" type="button" data-action="remove-prize" data-prize-id="${escAttr(p.id)}" data-prize-name="${escAttr(p.name)}">删除</button>` : ""}
                <button class="btn ${canDraw ? "btn-primary" : "btn-ghost"} btn-sm" type="button" data-action="start-draw" data-prize-id="${escAttr(p.id)}" data-testid="start-draw-${escAttr(p.id)}" ${canDraw ? "" : "disabled"} title="${escAttr(hint)}">${canDraw ? "抽这一项 →" : hint || "暂不可抽"}</button>
              </div>
            </div>`;
          })
          .join("")}
        ${this.prizes.length === 0 ? '<div class="empty-mini"><span>🎁</span><p>还没有奖品，请先在下方添加一项。</p></div>' : ""}
      </div>
      ${!ended ? `<form id="console-prize-form" class="prize-add-form" novalidate>
        <div class="block-head"><h3>追加奖品</h3><span class="muted small">奖品添加后立即生效，可用于下一轮抽奖</span></div>
        <div class="prize-add-fields">
          <input class="input" id="console-prize-name" type="text" maxlength="30" placeholder="奖品名称" value="${escAttr(this.newPrize.name)}" aria-label="新奖品名称">
          <input class="input qty-field" id="console-prize-qty" type="number" min="1" max="999" placeholder="数量" value="${escAttr(this.newPrize.quantity)}" aria-label="新奖品数量">
          <input class="input" id="console-prize-desc" type="text" maxlength="200" placeholder="说明（选填）" value="${escAttr(this.newPrize.description)}" aria-label="新奖品说明">
          <button class="btn btn-dark btn-sm" type="submit" data-testid="add-prize-submit">＋ 添加</button>
        </div>
      </form>` : ""}
    </section>`;
  }

  resultsPanelHtml() {
    const draws = (this.results.draws || []).slice(0, 6);
    const games = (this.results.games || []).slice(0, 4);
    return `<section class="panel console-results-panel">
      <div class="panel-head"><div><div class="kicker">RECENT RESULTS</div><h2>最近结果</h2></div><span class="muted small">数据由服务端留档</span></div>
      ${
        draws.length
          ? `<div class="console-result-list">${draws
              .map(
                (d) => `<div class="console-result-row ${d.status === "voided" ? "is-voided" : ""}">
                  <span class="result-medal">🎡</span>
                  <div class="result-main"><b>${esc(d.winner?.displayName || "—")} <small>抽中</small> ${esc(d.prize?.name || "奖品")}</b><small>${fmtClock(d.settledAt || d.startedAt)} · 候选 ${d.candidateCount} 人${d.status === "voided" ? ` · 已撤销${d.voidReason ? `：${esc(d.voidReason)}` : ""}` : d.status === "spinning" ? " · 开奖中" : ""}</small></div>
                  ${d.status === "settled" ? `<button class="link-danger" type="button" data-action="void-draw" data-draw-id="${escAttr(d.id)}" data-winner-name="${escAttr(d.winner?.displayName || "")}" data-prize-name="${escAttr(d.prize?.name || "")}">撤销 / 重抽</button>` : `<span class="voided-chip">${d.status === "voided" ? "已撤销" : "进行中"}</span>`}
                </div>`,
              )
              .join("")}</div>`
          : '<div class="empty-mini"><span>🎡</span><p>还没有抽奖记录。选择上方奖品即可发起第一轮。</p></div>'
      }
      ${games.length ? `<div class="divider"></div><h3 class="sub-label">小游戏</h3><div class="console-result-list">${games
        .map((g) => {
          const top = [...(g.participants || [])].filter((p) => p.finalRank).sort((a, b) => a.finalRank - b.finalRank)[0];
          return `<div class="console-result-row"><span class="result-medal">${gameEmoji(g.type)}</span><div class="result-main"><b>${top ? `${esc(top.displayName)} 获胜` : "本局已结束"} <small>· ${esc(gameLabel(g.type))}</small></b><small>${g.status === "cancelled" ? "主持人已取消本局" : `共 ${g.participants.length} 人参赛`}</small></div></div>`;
        })
        .join("")}</div>` : ""}
    </section>`;
  }

  render() {
    if (!this.room || this.dead || !this.you) return;
    const y = window.scrollY;
    this.root.innerHTML = `<div class="page page-console">
      ${this.topHtml()}
      <div class="console-grid">
        <aside class="console-side">
          ${this.qrPanelHtml()}
          ${this.settingsPanelHtml()}
          ${this.membersPanelHtml()}
        </aside>
        <div class="console-main">
          ${this.stagePanelHtml()}
          ${this.prizesPanelHtml()}
          ${this.resultsPanelHtml()}
        </div>
      </div>
    </div>`;
    this.updateConnStatus();
    window.scrollTo(0, y);
  }

  bind() {
    const signal = this.abort.signal;
    const root = this.root;
    root.addEventListener("input", (event) => {
      if (event.target.id === "console-prize-name") this.newPrize.name = event.target.value;
      if (event.target.id === "console-prize-qty") this.newPrize.quantity = event.target.value;
      if (event.target.id === "console-prize-desc") this.newPrize.description = event.target.value;
    }, { signal });
    root.addEventListener("change", async (event) => {
      const target = event.target;
      if (target.dataset.setting === "rule") {
        try {
          const res = await api(`/api/rooms/${this.roomId}`, { method: "PATCH", body: { ruleType: target.value } });
          this.room = res.room;
          this.prizes = res.prizes;
          toast("抽奖规则已更新，仅影响之后的轮次", "ok");
          this.render();
        } catch (err) {
          toast(err.message || "规则更新失败", "error");
          this.render();
        }
      }
      if (target.dataset.setting === "host-eligible") {
        try {
          const res = await api(`/api/rooms/${this.roomId}`, { method: "PATCH", body: { hostEligible: target.checked } });
          this.room = res.room;
          this.prizes = res.prizes;
          toast(target.checked ? "房主将参与后续抽奖" : "房主不参与后续抽奖", "ok");
          this.render();
        } catch (err) {
          toast(err.message || "设置更新失败", "error");
          this.render();
        }
      }
    }, { signal });
    root.addEventListener("submit", async (event) => {
      if (event.target.id !== "console-prize-form") return;
      event.preventDefault();
      const name = this.newPrize.name.trim();
      const qty = Number(this.newPrize.quantity);
      if (!name) return toast("请填写奖品名称", "error");
      if (!Number.isInteger(qty) || qty < 1 || qty > 999) return toast("奖品数量应为 1–999 的整数", "error");
      const submit = event.target.querySelector('button[type="submit"]');
      if (submit) submit.disabled = true;
      try {
        const res = await api(`/api/rooms/${this.roomId}/prizes`, {
          method: "POST",
          body: { name, quantity: qty, description: this.newPrize.description.trim() },
        });
        this.prizes = res.prizes;
        this.newPrize = { name: "", quantity: "", description: "" };
        toast("奖品已添加", "ok");
        this.render();
      } catch (err) {
        toast(err.message || "添加失败", "error");
        if (submit) submit.disabled = false;
      }
    }, { signal });
    root.addEventListener("click", async (event) => {
      const el = event.target.closest("[data-action]");
      if (!el || el.disabled) return;
      try {
        await this.handleAction(el, event);
      } catch (err) {
        if (!(err instanceof Error && err.__handled)) toast(err.message || "操作失败，请重试", "error");
      }
    }, { signal });
  }

  async handleAction(el, event) {
    const action = el.dataset.action;
    if (action === "copy-code") {
      const ok = await copyText(this.room.code);
      toast(ok ? `房间码 ${this.room.code} 已复制` : `房间码：${this.room.code}`, ok ? "ok" : "info");
      return;
    }
    if (action === "copy-link") {
      const link = `${location.origin}/demo/?room=${this.room.code}`;
      const ok = await copyText(link);
      toast(ok ? "邀请链接已复制" : link, ok ? "ok" : "info");
      return;
    }
    if (action === "reload-qr") {
      this.qrError = null;
      this.qr = null;
      this.render();
      this.ensureQr();
      return;
    }
    if (action === "open-room") {
      const res = await api(`/api/rooms/${this.roomId}/open`, { method: "POST" });
      this.room = res.room;
      this.prizes = res.prizes;
      toast("已开放入场", "ok");
      this.render();
      this.ensureQr();
      return;
    }
    if (action === "toggle-join") {
      const res = await api(`/api/rooms/${this.roomId}`, { method: "PATCH", body: { allowJoin: !this.room.allowJoin } });
      this.room = res.room;
      this.prizes = res.prizes;
      toast(res.room.allowJoin ? "已重新开放入场" : "已截止入场，现有成员不受影响", "ok");
      this.render();
      return;
    }
    if (action === "reset-code") {
      const ok = await confirmModal({
        title: "重置房间码？",
        message: "重置后旧的小程序码与邀请链接会立即失效，已经入场的成员不受影响，但需要把新的码发给尚未入场的人。",
        confirmLabel: "重置房间码",
        danger: true,
      });
      if (!ok) return;
      const res = await api(`/api/rooms/${this.roomId}/reset-code`, { method: "POST" });
      this.room = res.room;
      this.qr = null;
      toast(`房间码已更新为 ${res.code}`, "ok");
      this.render();
      this.ensureQr();
      return;
    }
    if (action === "end-room") {
      const ok = await confirmModal({
        title: "结束整场活动？",
        message: "结束后入场会关闭，参与者只能查看结果，不能再发起新的抽奖或小游戏。若当前有进行中的抽奖，需要等待本轮结算。",
        confirmLabel: "结束活动",
        danger: true,
      });
      if (!ok) return;
      try {
        await api(`/api/rooms/${this.roomId}/end`, { method: "POST" });
        toast("活动已结束", "ok");
        await this.refreshAll({ quiet: true });
      } catch (err) {
        toast(err.message || "结束失败", "error");
        await this.refreshAll({ quiet: true }).catch(() => {});
      }
      return;
    }
    if (action === "remove-member") {
      const memberId = el.dataset.memberId;
      const name = el.dataset.memberName || "该成员";
      const ok = await confirmModal({
        title: "移除成员？",
        message: `移除 ${esc(name)} 后，其头像会从大厅和候选名单中消失，并且无法再次加入本房间。已经中奖的记录不会自动撤销。`,
        confirmLabel: "移除",
        danger: true,
      });
      if (!ok) return;
      await api(`/api/rooms/${this.roomId}/members/${encodeURIComponent(memberId)}`, { method: "DELETE" });
      this.members = this.members.filter((m) => m.id !== memberId);
      toast("成员已移除", "ok");
      this.render();
      return;
    }
    if (action === "remove-prize") {
      const prizeId = el.dataset.prizeId;
      const name = el.dataset.prizeName || "该奖品";
      const ok = await confirmModal({
        title: "删除这项奖品？",
        message: `“${esc(name)}”将从奖品列表中移除。只有从未参与过抽奖的奖品才可以删除。`,
        confirmLabel: "删除",
        danger: true,
      });
      if (!ok) return;
      const res = await api(`/api/prizes/${encodeURIComponent(prizeId)}`, { method: "DELETE" });
      this.prizes = res.prizes;
      toast("奖品已删除", "ok");
      this.render();
      return;
    }
    if (action === "start-draw") {
      if (this.busy) return;
      const prize = this.prizes.find((p) => p.id === el.dataset.prizeId);
      if (!prize) return;
      const ok = await confirmModal({
        title: `抽取「${esc(prize.name)}」？`,
        message: `当前规则：${esc(this.ruleText())}。开奖由服务端随机选人，结果在本轮开始时就锁定；开奖后不能取消动画或更改赢家。`,
        confirmLabel: "发起抽奖",
      });
      if (!ok) return;
      this.busy = true;
      try {
        const res = await api(`/api/rooms/${this.roomId}/draws`, {
          method: "POST",
          headers: { "Idempotency-Key": makeIdempotencyKey("draw") },
          body: { prizeId: prize.id },
        });
        this.busy = false;
        toast("抽奖已发起，祝大家好运！", "ok");
        this.app.navigate(`/wheel/${this.roomId}`);
        void res;
      } catch (err) {
        this.busy = false;
        toast(err.message || "发起抽奖失败", "error");
        await this.refreshAll({ quiet: true }).catch(() => {});
        throw Object.assign(err, { __handled: true });
      }
      return;
    }
    if (action === "void-draw") {
      const drawId = el.dataset.drawId;
      const reason = await promptModal({
        title: "撤销这一轮开奖？",
        intro: `本轮中奖者：${esc(el.dataset.winnerName || "—")}，奖品：${esc(el.dataset.prizeName || "—")}。撤销后将回补 1 份库存，中奖记录标记为“已撤销”且保留审计。`,
        fieldLabel: "撤销原因（会展示在记录中）",
        placeholder: "例如：中奖者已离场，经现场确认重抽",
        confirmLabel: "确认撤销并回补库存",
        danger: true,
      });
      if (reason === null) return;
      await api(`/api/draws/${encodeURIComponent(drawId)}/void`, { method: "POST", body: { reason } });
      toast("已撤销本轮并回补库存", "ok");
      await this.refreshAll({ quiet: true });
      return;
    }
    if (action === "start-game") {
      if (this.busy) return;
      const type = el.dataset.type === "tree" ? "tree" : "horse";
      const label = gameLabel(type);
      const ok = await confirmModal({
        title: `开放「${label}」报名？`,
        message: "开放后参与者可以在游戏页面点击“上阵”，最多 8 人、至少 2 人。若当前舞台正忙，需要等它结束。",
        confirmLabel: "开放报名",
      });
      if (!ok) return;
      this.busy = true;
      try {
        const res = await api(`/api/rooms/${this.roomId}/games`, {
          method: "POST",
          headers: { "Idempotency-Key": makeIdempotencyKey("game") },
          body: { type },
        });
        this.busy = false;
        this.app.navigate(`/game/${this.roomId}/${res.game.id}`);
      } catch (err) {
        this.busy = false;
        toast(err.message || "开放小游戏失败", "error");
        await this.refreshAll({ quiet: true }).catch(() => {});
        throw Object.assign(err, { __handled: true });
      }
      return;
    }
    if (action === "cancel-game") {
      const gameId = el.dataset.gameId;
      const ok = await confirmModal({
        title: "取消当前小游戏？",
        message: "本局尚未结束的进度会作废，参与者会看到“本局已取消”。之后可以重新开放一局。",
        confirmLabel: "取消本局",
        danger: true,
      });
      if (!ok) return;
      await api(`/api/games/${encodeURIComponent(gameId)}/cancel`, { method: "POST" });
      toast("本局已取消", "ok");
      await this.refreshAll({ quiet: true });
    }
  }

  unmount() {
    this.dead = true;
    this.abort?.abort();
    this.socket?.close();
  }
}
