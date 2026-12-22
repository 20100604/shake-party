import { api, ensureLogin, session, updateSessionUser } from "../api.js";
import {
  avatarColors,
  avatarHtml,
  confirmModal,
  esc,
  escAttr,
  fileToAvatarDataUrl,
  fmtDateTime,
  gameEmoji,
  gameLabel,
  ruleLabel,
  toast,
} from "../ui.js";
import { renderFatalState, showRulesModal, statusLabel } from "../shared.js";
import { WheelRenderer } from "../wheel.js";

const SAMPLE_PEOPLE = [
  { id: "sample-zhixia", displayName: "知夏" },
  { id: "sample-yuan", displayName: "予安" },
  { id: "sample-xiaoman", displayName: "小满" },
  { id: "sample-sunian", displayName: "苏念" },
];

export class HomeView {
  constructor(app) {
    this.app = app;
    this.root = null;
    this.abort = null;
    this.renderer = null;
    this.dead = false;
  }

  async mount(root) {
    this.root = root;
    this.abort = new AbortController();
    root.innerHTML = `<div class="page page-home"><div class="page-loading"><span class="spinner"></span>正在布置现场…</div></div>`;
    try {
      await ensureLogin();
      this.app.updateTopbar();
      const data = await api("/api/me/rooms");
      if (this.dead) return;
      this.rooms = data.rooms || [];
      this.render();
      this.bind();
    } catch (err) {
      if (!this.dead) renderFatalState(root, err, this.app);
    }
  }

  bind() {
    const signal = this.abort.signal;
    this.root.addEventListener("click", (event) => {
      const target = event.target.closest("[data-action]");
      if (!target) return;
      const action = target.dataset.action;
      if (action === "create-room") this.app.navigate("/host/setup");
      if (action === "my-records") this.app.navigate("/records");
    }, { signal });
    this.root.addEventListener("submit", (event) => {
      if (event.target.id !== "home-join-form") return;
      event.preventDefault();
      const input = event.target.querySelector("#home-join-code");
      const code = input.value.trim().toUpperCase();
      if (!/^[A-Z0-9]{8}$/.test(code)) {
        toast("请输入 8 位房间码（海报或主持台可见）", "error");
        input.focus();
        return;
      }
      this.app.navigate(`/join/${code}`);
    }, { signal });
  }

  render() {
    const rooms = this.rooms || [];
    const roomCards = rooms.length
      ? `<section class="home-rooms">
          <div class="section-heading"><div><div class="kicker">MY ROOMS</div><h2>我参与过的活动</h2></div><button class="btn btn-ghost btn-sm" data-action="my-records">查看我的记录 →</button></div>
          <div class="room-history-grid">
            ${rooms
              .map((r) => {
                const isHost = r.myRole === "host";
                const target = isHost ? `#/host/${escAttr(r.id)}` : `#/room/${escAttr(r.id)}`;
                return `<article class="room-history-card">
                  <div class="room-history-top"><span class="status-dot status-${escAttr(r.status)}"></span><span class="status-text">${esc(statusLabel(r.status))}</span><span class="code-chip small">${esc(r.code)}</span></div>
                  <h3>${esc(r.title)}</h3>
                  <p class="muted">${isHost ? "我是房主" : "已加入"} · ${Number(r.memberCount || 0)} 人</p>
                  <a class="btn ${isHost ? "btn-dark" : "btn-soft"} btn-sm btn-block" href="${target}">${isHost ? "进入主持台" : r.status === "open" ? "进入大厅" : "查看活动"} →</a>
                </article>`;
              })
              .join("")}
          </div>
        </section>`
      : "";
    this.root.innerHTML = `<div class="page page-home">
      <section class="hero">
        <div class="hero-copy">
          <div class="kicker kicker-light">微信小程序 · 现场互动 MVP</div>
          <h1>把现场的每一个人，<br><em>转进同一场惊喜。</em></h1>
          <p class="hero-lead">扫码入场、头像上墙、幸运转盘、摇一摇赛马与爬松树。一个房间，把全场手机变成同一场游戏。</p>
          <div class="hero-actions">
            <button class="btn btn-primary btn-lg" type="button" data-action="create-room">＋ 创建一场活动</button>
            <a class="btn btn-glass btn-lg" href="#/home" id="home-join-anchor">输入房间码加入 ↓</a>
          </div>
          <div class="hero-proof">
            <span><b>2</b> 款摇一摇游戏</span><span><b>100</b> 人同房间</span><span><b>1 / N</b> 等概率抽选</span>
          </div>
        </div>
        <div class="hero-art" aria-hidden="true">
          <span class="hero-orbit o1"></span><span class="hero-orbit o2"></span><span class="hero-orbit o3"></span>
          <canvas id="hero-wheel" class="hero-wheel"></canvas>
          ${SAMPLE_PEOPLE.map((p, i) => `<span class="hero-bubble b${i + 1}">${avatarHtml(p, { size: "lg", extraClass: "float-soft" })}</span>`).join("")}
          <span class="hero-sticker">无需下载 App</span>
        </div>
      </section>

      <section class="home-join panel" id="home-join">
        <div class="home-join-copy">
          <div class="kicker">JOIN A ROOM</div>
          <h2>有房间码？直接加入现场</h2>
          <p class="muted">输入主持台或海报上的 8 位房间码，或者在微信里扫描活动小程序码。</p>
        </div>
        <form id="home-join-form" class="join-form" novalidate>
          <label class="sr-only" for="home-join-code">房间码</label>
          <input id="home-join-code" class="input code-input" maxlength="8" placeholder="输入 8 位房间码" autocomplete="off" spellcheck="false">
          <button class="btn btn-dark" type="submit">加入活动 →</button>
        </form>
      </section>

      ${roomCards}

      <section class="home-steps">
        <div class="section-heading"><div><div class="kicker">HOW IT WORKS</div><h2>一场活动，只需要三步</h2></div></div>
        <div class="steps-grid">
          <article class="step-card">
            <span class="step-no">01</span><div class="step-emoji">📱</div>
            <h3>扫码入场</h3><p>主持人开放房间，展示专属小程序码。伙伴用微信扫码，选择头像并确认昵称即可加入。</p>
          </article>
          <article class="step-card">
            <span class="step-no">02</span><div class="step-emoji">🎡</div>
            <h3>头像上墙，转盘开奖</h3><p>每个人的头像实时出现在大厅与转盘上。服务端等概率选人，结果当场公布并留档。</p>
          </article>
          <article class="step-card">
            <span class="step-no">03</span><div class="step-emoji">🏁</div>
            <h3>摇一摇，开赛</h3><p>拿起手机摇动，让你的头像骑手或小松鼠冲向终点。每局 2–8 人，赛马与爬松树轮番上阵。</p>
          </article>
        </div>
      </section>
      <footer class="home-footer">
        <span>摇摇派对 · MVP V1.0</span><span>本页面为本地演示端；微信原生小程序源码见项目 <code>miniprogram/</code></span>
      </footer>
    </div>`;
    const canvas = this.root.querySelector("#hero-wheel");
    if (canvas) {
      this.renderer = new WheelRenderer(canvas);
      this.renderer.drawIdle();
    }
    this.root.querySelector("#home-join-anchor")?.addEventListener("click", () => {
      this.root.querySelector("#home-join-code")?.focus();
    }, { signal: this.abort.signal });
  }

  unmount() {
    this.dead = true;
    this.abort?.abort();
    this.renderer?.stop();
  }
}

export class HostSetupView {
  constructor(app) {
    this.app = app;
    this.root = null;
    this.abort = null;
    this.dead = false;
    this.prizes = [
      { name: "一等奖", quantity: 1 },
      { name: "二等奖", quantity: 3 },
    ];
    this.submitting = false;
  }

  async mount(root) {
    this.root = root;
    this.abort = new AbortController();
    this.dead = false;
    this.renderSkeleton();
    try {
      const user = await ensureLogin();
      this.app.updateTopbar();
      this.user = user;
      if (this.dead) return;
      if (!user.canHost) {
        root.innerHTML = `<div class="page page-setup"><a class="back-link" href="#/home">← 返回首页</a><section class="panel fatal-card"><div class="fatal-mark">!</div><h1>当前账号还没有房主权限</h1><p>本地演示默认允许创建房间；如果关闭了 ALLOW_SELF_HOST，请在服务端配置或使用房主账号登录。</p><a class="btn btn-primary" href="#/home">返回首页</a></section></div>`;
        return;
      }
      this.render();
      this.bind();
    } catch (err) {
      if (!this.dead) renderFatalState(root, err, this.app);
    }
  }

  renderSkeleton() {
    this.root.innerHTML = `<div class="page page-setup"><div class="page-loading"><span class="spinner"></span>正在准备主持台…</div></div>`;
  }

  prizeRowsHtml() {
    return this.prizes
      .map(
        (p, i) => `<div class="prize-edit-row" data-index="${i}">
          <span class="prize-medal">${i + 1}</span>
          <input class="input" data-field="name" type="text" maxlength="30" placeholder="奖品名称，例如：一等奖" value="${escAttr(p.name)}" aria-label="第 ${i + 1} 项奖品名称">
          <div class="qty-input"><input class="input" data-field="quantity" type="number" min="1" max="999" value="${Number(p.quantity) || 1}" aria-label="第 ${i + 1} 项奖品数量"><span>份</span></div>
          <button class="icon-btn" type="button" data-action="remove-prize" data-index="${i}" aria-label="移除第 ${i + 1} 项奖品" ${this.prizes.length <= 1 ? "disabled" : ""}>✕</button>
        </div>`,
      )
      .join("");
  }

  render() {
    this.root.innerHTML = `<div class="page page-setup">
      <a class="back-link" href="#/home">← 返回首页</a>
      <div class="section-heading setup-heading">
        <div><div class="kicker">HOST SETUP</div><h1>创建一场活动</h1><p class="muted">设置好名称和奖品，就能开放入场。创建后可在主持台继续追加奖品、发起抽奖与小游戏。</p></div>
      </div>
      <form id="setup-form" class="panel form-panel" novalidate>
        <label class="field">
          <span>活动名称</span>
          <input class="input input-lg" id="setup-title" type="text" maxlength="40" placeholder="例如：市场部年会" autocomplete="off">
          <small class="hint">会显示在扫码页、大厅和主持台，最多 40 个字符。</small>
        </label>
        <div class="form-block">
          <div class="block-head"><div><h3>奖品设置</h3><p class="muted small">可设置多个奖项与数量；开奖时每次选择一个奖品逐轮抽取。</p></div></div>
          <div id="prize-rows" class="prize-rows">${this.prizeRowsHtml()}</div>
          <button class="btn btn-ghost btn-sm" type="button" data-action="add-prize">＋ 添加一项奖品</button>
        </div>
        <div class="form-grid two-col">
          <label class="field"><span>中奖限制</span>
            <select class="input" id="setup-rule">
              <option value="once_per_event">全场每人限中一次（推荐）</option>
              <option value="once_per_prize">同一奖品每人限一次</option>
              <option value="none">不限中奖次数</option>
            </select>
            <small class="hint">开始抽奖后本轮规则锁定；可在主持台调整后续轮次的规则。</small>
          </label>
          <label class="check-field"><input type="checkbox" id="setup-host-eligible" checked><span><b>房主也参与抽奖</b><small>如果主持人不应中奖，请取消勾选。</small></span></label>
        </div>
        <div class="form-note"><span>🔒</span><p>头像与昵称由参与者本人主动选择并授权，仅用于本次活动展示。抽奖结果由服务端随机生成并留档；活动全程免费参与，不设置付费抽奖或诱导分享。</p></div>
        <div class="form-actions">
          <a class="btn btn-ghost btn-lg" href="#/home">取消</a>
          <button class="btn btn-primary btn-lg" type="submit" id="setup-submit">创建并开放入场 →</button>
        </div>
      </form>
    </div>`;
  }

  bind() {
    const signal = this.abort.signal;
    const root = this.root;
    const rerenderPrizes = () => {
      const holder = root.querySelector("#prize-rows");
      if (holder) holder.innerHTML = this.prizeRowsHtml();
    };
    root.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-action]");
      if (!btn) return;
      if (btn.dataset.action === "add-prize") {
        if (this.prizes.length >= 20) return toast("最多配置 20 项奖品", "error");
        this.prizes.push({ name: "", quantity: 1 });
        rerenderPrizes();
        const inputs = root.querySelectorAll('[data-field="name"]');
        inputs[inputs.length - 1]?.focus();
      }
      if (btn.dataset.action === "remove-prize") {
        const idx = Number(btn.dataset.index);
        if (this.prizes.length <= 1) return;
        this.prizes.splice(idx, 1);
        rerenderPrizes();
      }
    }, { signal });
    root.addEventListener("input", (event) => {
      const row = event.target.closest(".prize-edit-row");
      if (!row) return;
      const index = Number(row.dataset.index);
      const field = event.target.dataset.field;
      if (!this.prizes[index] || !field) return;
      this.prizes[index][field] = field === "quantity" ? event.target.value : event.target.value;
    }, { signal });
    root.addEventListener("submit", async (event) => {
      if (event.target.id !== "setup-form") return;
      event.preventDefault();
      if (this.submitting) return;
      const title = root.querySelector("#setup-title").value.trim();
      if (!title) {
        toast("请先填写活动名称", "error");
        root.querySelector("#setup-title").focus();
        return;
      }
      const cleaned = [];
      for (const [i, p] of this.prizes.entries()) {
        const name = String(p.name || "").trim();
        const qty = Number(p.quantity);
        if (!name) {
          toast(`第 ${i + 1} 项奖品还没有填写名称`, "error");
          return;
        }
        if (!Number.isInteger(qty) || qty < 1 || qty > 999) {
          toast(`第 ${i + 1} 项奖品的数量应为 1–999 的整数`, "error");
          return;
        }
        cleaned.push({ name, quantity: qty, description: "" });
      }
      const ruleType = root.querySelector("#setup-rule").value;
      const hostEligible = root.querySelector("#setup-host-eligible").checked;
      const btn = root.querySelector("#setup-submit");
      this.submitting = true;
      btn.disabled = true;
      btn.textContent = "正在创建房间…";
      try {
        const created = await api("/api/rooms", {
          method: "POST",
          body: { title, prizes: cleaned, settings: { ruleType, hostEligible } },
        });
        await api(`/api/rooms/${created.room.id}/open`, { method: "POST" });
        toast("活动已创建并开放入场", "ok");
        this.app.navigate(`/host/${created.room.id}`);
      } catch (err) {
        this.submitting = false;
        btn.disabled = false;
        btn.textContent = "创建并开放入场 →";
        toast(err.message || "创建失败，请重试", "error");
      }
    }, { signal });
  }

  unmount() {
    this.dead = true;
    this.abort?.abort();
  }
}

export class JoinView {
  constructor(app, params) {
    this.app = app;
    this.code = String(params.code || "").toUpperCase();
    this.root = null;
    this.abort = null;
    this.dead = false;
    this.preview = null;
    this.prizes = [];
    this.avatarUrl = null;
    this.avatarPreview = "";
    this.avatarPreviewName = "";
    this.displayName = "";
    this.memberRoom = null;
    this.submitting = false;
    this.uploadingAvatar = false;
  }

  async mount(root) {
    this.root = root;
    this.abort = new AbortController();
    this.dead = false;
    root.innerHTML = `<div class="page page-join"><div class="page-loading"><span class="spinner"></span>正在读取邀请…</div></div>`;
    try {
      const user = await ensureLogin();
      this.user = user;
      this.displayName = user.nickname || "";
      this.avatarUrl = user.avatarUrl || null;
      this.app.updateTopbar();
      const [preview, rooms] = await Promise.all([
        api(`/api/rooms/code/${encodeURIComponent(this.code)}/preview`, { auth: false }),
        api("/api/me/rooms").catch(() => ({ rooms: [] })),
      ]);
      if (this.dead) return;
      this.preview = preview.room;
      this.prizes = preview.prizes || [];
      this.memberRoom = (rooms.rooms || []).find((r) => r.id === preview.room.id) || null;
      if (this.memberRoom) {
        this.displayName = this.memberRoom.displayName || this.displayName;
      }
      this.render();
      this.bind();
    } catch (err) {
      if (this.dead) return;
      if (err.code === "ROOM_NOT_FOUND") {
        renderFatalState(root, new Error("房间码无效，或活动已被删除。请向主持人确认最新的房间码或小程序码。"), this.app, { title: "没有找到这场活动" });
      } else renderFatalState(root, err, this.app);
    }
  }

  avatarMarkup() {
    const previewUrl = this.avatarPreview || this.avatarUrl || "";
    const [bg, fg] = avatarColors(session.user?.id || "guest");
    return `<span class="avatar avatar-xl join-avatar" style="--av-bg:${bg};--av-fg:${fg}">
      <span class="avatar-initial">${esc(Array.from(this.displayName || "来宾")[0] || "?")}</span>
      ${previewUrl ? `<img src="${escAttr(previewUrl)}" alt="头像预览" onerror="this.remove()">` : ""}
    </span>`;
  }

  render() {
    const room = this.preview;
    const prizes = this.prizes;
    let body = "";
    if (this.memberRoom) {
      const roleText = this.memberRoom.myRole === "host" ? "你是这场活动的主持人" : "你已经在这个房间里了";
      body = `<div class="join-state">
        <div class="state-icon">✓</div>
        <h2>${esc(roleText)}</h2>
        <p>${esc(room.title)} · ${Number(room.memberCount || 0)} 人已入场</p>
        <div class="stack-actions">
          <a class="btn btn-primary btn-lg btn-block" href="#/room/${escAttr(room.id)}">${room.status === "ended" ? "查看活动结果" : "进入活动大厅"} →</a>
          ${this.memberRoom.myRole === "host" ? `<a class="btn btn-dark btn-lg btn-block" href="#/host/${escAttr(room.id)}">进入主持台</a>` : ""}
        </div>
      </div>`;
    } else if (room.status === "draft") {
      body = `<div class="join-state"><div class="state-icon">⏳</div><h2>活动尚未开始</h2><p>主持人还在布置奖品与房间，请稍后再扫码，或向主持人确认开场时间。</p><a class="btn btn-ghost" href="#/home">返回首页</a></div>`;
    } else if (room.status === "ended") {
      body = `<div class="join-state"><div class="state-icon">🎊</div><h2>活动已结束</h2><p>这场活动的入场与抽奖已经关闭，感谢关注。可以寻找主持人获取新的活动房间。</p><a class="btn btn-ghost" href="#/home">返回首页</a></div>`;
    } else if (!room.allowJoin) {
      body = `<div class="join-state"><div class="state-icon">🔒</div><h2>入场已截止</h2><p>主持人已锁定本场入场。如果只是暂时关闭，请联系主持人重新开放，再刷新本页。</p><button class="btn btn-ghost" type="button" data-action="reload">刷新状态</button></div>`;
    } else {
      body = `<form id="join-form" class="join-form-main" novalidate>
        <div class="join-who">
          <button type="button" class="avatar-pick" id="join-avatar-btn" data-action="pick-avatar" aria-label="选择头像">
            <span id="join-avatar-preview">${this.avatarMarkup()}</span>
            <span class="avatar-pick-text"><b>${this.avatarPreview ? "换一个头像" : "选择头像"}</b><small>点击选择微信头像风格，或从相册选一张</small></span>
          </button>
          <input type="file" id="join-avatar-file" accept="image/png,image/jpeg,image/webp" hidden>
        </div>
        <label class="field"><span>你的昵称</span>
          <input class="input input-lg" id="join-name" type="text" maxlength="16" placeholder="输入将显示在大厅的昵称" value="${escAttr(this.displayName)}" autocomplete="off">
          <small class="hint">最多 16 个字符；默认使用你上次设置的昵称，可随时修改。</small>
        </label>
        <div class="form-note compact"><span>🔒</span><p>点击“加入房间”即表示你同意<a href="#" data-action="show-rules">活动规则与隐私说明</a>。头像与昵称仅用于本次活动展示；拒绝授权头像时也可使用默认头像参与。</p></div>
        <button class="btn btn-primary btn-lg btn-block" type="submit" id="join-submit">${esc(this.displayName || "来宾")}，加入房间 →</button>
      </form>`;
    }
    this.root.innerHTML = `<div class="page page-join">
      <div class="join-shell">
        <section class="join-intro">
          <div class="kicker kicker-light">YOU ARE INVITED</div>
          <h1>${esc(room.title)}</h1>
          <p class="join-lead">邀请你加入这场现场互动。<br>头像上墙、转盘抽奖、摇一摇开赛，一起把气氛拉满。</p>
          <div class="join-chips"><span>👥 ${Number(room.memberCount || 0)} 人已入场</span><span>🎁 ${prizes.length} 项奖品</span><span>📱 无需下载 App</span></div>
          <div class="join-prizes">
            <div class="mini-label">本场奖品</div>
            ${prizes.length
              ? prizes.slice(0, 5).map((p, i) => `<div class="join-prize-row"><span class="prize-medal">${i + 1}</span><div><b>${esc(p.name)}</b><small>共 ${Number(p.totalQty)} 份${p.description ? ` · ${esc(p.description)}` : ""}</small></div></div>`).join("")
              : '<p class="muted-light">奖品以现场公布为准</p>'}
          </div>
          <p class="join-footnote">房间码 <b>${esc(room.code)}</b> · 免费参与 · 服务端公平随机</p>
        </section>
        <section class="join-card panel">
          <div class="join-card-top"><span class="kicker">JOIN THE ROOM</span><span class="status-chip status-${escAttr(room.status)}">${esc(statusLabel(room.status))}</span></div>
          ${body}
        </section>
      </div>
    </div>`;
  }

  refreshAvatarPreview() {
    const holder = this.root.querySelector("#join-avatar-preview");
    if (holder) holder.innerHTML = this.avatarMarkup();
    const submit = this.root.querySelector("#join-submit");
    if (submit && !this.submitting) submit.textContent = `${this.displayName || "来宾"}，加入房间 →`;
  }

  bind() {
    const signal = this.abort.signal;
    const root = this.root;
    root.addEventListener("click", async (event) => {
      const actionEl = event.target.closest("[data-action]");
      if (!actionEl) return;
      const action = actionEl.dataset.action;
      if (action === "show-rules") {
        event.preventDefault();
        showRulesModal({ title: this.preview.title, settings: this.preview.settings }, this.prizes);
      }
      if (action === "reload") this.app.reload();
      if (action === "pick-avatar") {
        event.preventDefault();
        root.querySelector("#join-avatar-file")?.click();
      }
    }, { signal });
    root.addEventListener("change", async (event) => {
      if (event.target.id !== "join-avatar-file") return;
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await fileToAvatarDataUrl(file);
        this.avatarPreview = dataUrl;
        this.avatarPreviewName = file.name;
        this.refreshAvatarPreview();
      } catch (err) {
        toast(err.message || "头像读取失败", "error");
      }
      event.target.value = "";
    }, { signal });
    root.addEventListener("input", (event) => {
      if (event.target.id === "join-name") {
        this.displayName = event.target.value;
        const submit = root.querySelector("#join-submit");
        if (submit) submit.textContent = `${this.displayName.trim() || "来宾"}，加入房间 →`;
      }
    }, { signal });
    root.addEventListener("submit", async (event) => {
      if (event.target.id !== "join-form") return;
      event.preventDefault();
      if (this.submitting) return;
      const nameInput = root.querySelector("#join-name");
      const displayName = nameInput.value.trim();
      const len = Array.from(displayName).length;
      if (len < 1 || len > 16) {
        toast("昵称需要 1–16 个字符", "error");
        nameInput.focus();
        return;
      }
      this.submitting = true;
      const btn = root.querySelector("#join-submit");
      if (btn) {
        btn.disabled = true;
        btn.textContent = this.avatarPreview ? "正在保存头像并加入…" : "正在加入房间…";
      }
      try {
        let avatarUrl = this.avatarUrl;
        if (this.avatarPreview) {
          const uploaded = await api("/api/media/avatar", { method: "POST", body: { dataUrl: this.avatarPreview } });
          avatarUrl = uploaded.url;
          this.avatarUrl = avatarUrl;
          this.avatarPreview = "";
        }
        const res = await api(`/api/rooms/code/${encodeURIComponent(this.code)}/join`, {
          method: "POST",
          body: { displayName, ...(avatarUrl ? { avatarUrl } : {}) },
        });
        updateSessionUser({ nickname: displayName, avatarUrl: avatarUrl || session.user?.avatarUrl || null });
        this.app.updateTopbar();
        toast("加入成功，欢迎来到现场！", "ok");
        this.app.navigate(`/room/${res.room.id}`);
      } catch (err) {
        this.submitting = false;
        if (btn) {
          btn.disabled = false;
          btn.textContent = `${displayName}，加入房间 →`;
        }
        toast(err.message || "加入失败，请重试", "error");
        if (["ROOM_NOT_OPEN", "JOIN_CLOSED", "MEMBER_REMOVED", "ROOM_FULL"].includes(err.code)) {
          setTimeout(() => this.app.reload(), 900);
        }
      }
    }, { signal });
  }

  unmount() {
    this.dead = true;
    this.abort?.abort();
  }
}

export class RecordsView {
  constructor(app) {
    this.app = app;
    this.root = null;
    this.abort = null;
    this.dead = false;
  }

  async mount(root) {
    this.root = root;
    this.abort = new AbortController();
    this.dead = false;
    root.innerHTML = `<div class="page page-records"><div class="page-loading"><span class="spinner"></span>正在整理你的现场记录…</div></div>`;
    try {
      await ensureLogin();
      this.app.updateTopbar();
      const data = await api("/api/me/records");
      if (this.dead) return;
      this.records = data;
      this.render();
    } catch (err) {
      if (!this.dead) renderFatalState(root, err, this.app);
    }
  }

  render() {
    const { draws = [], games = [] } = this.records || {};
    const drawHtml = draws.length
      ? draws
          .map(
            (d) => `<a class="record-row" href="#/room/${escAttr(d.roomId)}">
              <span class="record-emoji">🎁</span>
              <span class="record-main"><b>${esc(d.prizeName)}</b><small>${esc(d.roomTitle)} · ${fmtDateTime(d.settledAt || d.startedAt)}</small></span>
              <span class="record-tag tag-coral">中奖</span>
            </a>`,
          )
          .join("")
      : `<div class="empty-state"><span>🎁</span><p>还没有中奖记录，去大厅看看下一轮好运会落在哪里。</p></div>`;
    const gameHtml = games.length
      ? games
          .map(
            (g) => `<a class="record-row" href="#/room/${escAttr(g.roomId)}">
              <span class="record-emoji">${gameEmoji(g.type)}</span>
              <span class="record-main"><b>${esc(gameLabel(g.type))} · 第 ${Number(g.finalRank)} 名</b><small>${esc(g.roomTitle)} · ${fmtDateTime(g.endedAt)}</small></span>
              <span class="record-tag tag-green">${g.finalRank === 1 ? "冠军" : "参赛"}</span>
            </a>`,
          )
          .join("")
      : `<div class="empty-state"><span>🏁</span><p>还没有小游戏战绩。下次活动时点击“上阵”，摇一摇冲线。</p></div>`;
    this.root.innerHTML = `<div class="page page-records">
      <a class="back-link" href="#/home">← 返回首页</a>
      <div class="section-heading"><div><div class="kicker">MY MOMENTS</div><h1>我的现场记录</h1><p class="muted">中奖与参赛记录来自服务端留档，活动被撤销的轮次不会计入中奖。</p></div></div>
      <div class="records-grid">
        <section class="panel record-panel"><h2>🎁 我中过的奖 <span>${draws.length}</span></h2>${drawHtml}</section>
        <section class="panel record-panel"><h2>🏁 我的小游戏战绩 <span>${games.length}</span></h2>${gameHtml}</section>
      </div>
    </div>`;
  }

  unmount() {
    this.dead = true;
    this.abort?.abort();
  }
}
