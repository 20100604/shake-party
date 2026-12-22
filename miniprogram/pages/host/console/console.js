const app = getApp();
const api = require("../../../utils/api");
const format = require("../../../utils/format");
const ui = require("../../../utils/ui");
const { RoomSocket } = require("../../../utils/socket");

const CONN_TEXT = { connecting: "连接中", connected: "实时服务已连接", reconnecting: "重连中…", error: "连接异常", closed: "连接已断开" };
const RULE_OPTIONS = [
  { value: "once_per_event", label: "全场每人限中一次" },
  { value: "once_per_prize", label: "同一奖品每人限一次" },
  { value: "none", label: "不限中奖次数" }
];

Page({
  data: {
    loading: true,
    error: "",
    room: null,
    statusLabel: "",
    members: [],
    prizes: [],
    stageType: "idle",
    stageGame: null,
    stageDraw: null,
    resultsDraws: [],
    resultsGames: [],
    ruleText: "",
    ruleIndex: 0,
    ruleOptions: RULE_OPTIONS,
    hostEligible: true,
    qrLoading: true,
    qrError: "",
    qrImage: "",
    qrMode: "",
    qrHint: "",
    qrDemoUrl: "",
    connText: "连接中",
    newPrizeName: "",
    newPrizeQty: "",
    newPrizeDesc: "",
    busy: false
  },

  async onLoad(options) {
    this.roomId = options.roomId || "";
    this._alive = true;
    this._loaded = false;
    this.socket = null;
    await this.refreshAll();
  },

  async onShow() {
    if (this._loaded && this._alive) {
      await this.refreshAll();
    }
  },

  onHide() {
    this.closeSocket();
  },

  onUnload() {
    this._alive = false;
    this.closeSocket();
  },

  async refreshAll() {
    try {
      await app.ensureUser();
      const [state, results] = await Promise.all([
        api.request(`/api/rooms/${this.roomId}/state`),
        api.request(`/api/rooms/${this.roomId}/results`).catch(() => ({ draws: [], games: [] }))
      ]);
      if (!this._alive) return;
      if (!state.you || state.you.role !== "host") {
        this.setData({ loading: false, error: "只有使用房主账号登录，才能打开这个房间的主持台。" });
        return;
      }
      this.state = state;
      this.results = results;
      this.applyState(state, results);
      this._loaded = true;
      this.setData({ loading: false, error: "" });
      if (!this.data.qrImage || this.data.qrCode !== state.room.code) this.fetchQr();
      this.connect();
    } catch (err) {
      if (this._alive) this.setData({ loading: false, error: err.message || "主持台加载失败" });
    }
  },

  applyState(state, results) {
    if (!state) return;
    this.state = state;
    if (results) this.results = results;
    const room = state.room;
    const active = state.activeStage || { type: "idle" };
    const you = state.you || {};
    const members = (state.members || []).map((m) => {
      const item = format.decorateMember(m);
      item.canRemove = m.role !== "host" && room.status !== "ended";
      item.joinedAtText = format.fmtClock(m.joinedAt);
      return item;
    });
    const canDrawBase = room.status === "open" && active.type === "idle";
    const prizes = (state.prizes || []).map((p, index) => Object.assign({}, p, {
      index: index + 1,
      canDraw: canDrawBase && p.remainingQty > 0,
      canDelete: room.status !== "ended" && active.type === "idle" && p.remainingQty === p.totalQty,
      drawLabel: p.remainingQty <= 0 ? "库存已抽完" : room.status !== "open" ? "活动未开放" : active.type !== "idle" ? "舞台使用中" : "抽这一项 →"
    }));
    const ruleIndex = Math.max(0, RULE_OPTIONS.findIndex((r) => r.value === (room.settings && room.settings.ruleType)));
    let stageGame = null;
    if (active.type === "game" && active.game) {
      stageGame = format.decorateGame(active.game);
      stageGame.statusLabel = format.gameStatusLabel(active.game.status);
    }
    const draws = ((this.results && this.results.draws) || []).slice(0, 6).map((d) => Object.assign({}, d, {
      winner: d.winner ? format.decoratePerson(d.winner) : null,
      prizeName: d.prize && d.prize.name || "奖品",
      timeText: format.fmtClock(d.settledAt || d.startedAt),
      isVoided: d.status === "voided",
      canVoid: d.status === "settled"
    }));
    const games = ((this.results && this.results.games) || []).slice(0, 4).map((g) => {
      const sorted = (g.participants || []).filter((p) => p.finalRank).sort((a, b) => a.finalRank - b.finalRank);
      const top = sorted[0] ? format.decoratePerson(sorted[0]) : null;
      return Object.assign({}, g, {
        top,
        typeLabel: g.type === "tree" ? "松树登顶" : "骏马赛跑",
        emoji: g.type === "tree" ? "🌲" : "🐎",
        subText: g.status === "cancelled" ? "主持人已取消本局" : `共 ${(g.participants || []).length} 人参赛`
      });
    });
    this.setData({
      room,
      statusLabel: format.statusLabel(room.status),
      members,
      prizes,
      stageType: active.type || "idle",
      stageGame,
      stageDraw: active.type === "draw" ? active.draw : null,
      resultsDraws: draws,
      resultsGames: games,
      ruleText: format.ruleLabel(room.settings && room.settings.ruleType),
      ruleIndex,
      hostEligible: Boolean(room.settings && room.settings.hostEligible),
      qrCode: room.code
    });
  },

  async fetchQr() {
    if (!this._alive || !this.data.room) return;
    const code = this.data.room.code;
    this.setData({ qrLoading: true, qrError: "" });
    try {
      const qr = await api.request(`/api/rooms/${this.roomId}/qrcode`);
      if (!this._alive || !this.data.room || this.data.room.code !== code) return;
      this.setData({
        qrLoading: false,
        qrImage: qr.imageDataUrl,
        qrMode: qr.mode,
        qrHint: qr.hint || "",
        qrDemoUrl: qr.demoUrl || "",
        qrCode: code
      });
    } catch (err) {
      if (!this._alive) return;
      this.setData({ qrLoading: false, qrError: err.message || "二维码生成失败" });
    }
  },

  connect() {
    if (!this._alive || this.socket || !this.data.room) return;
    this.socket = new RoomSocket({
      roomCode: this.data.room.code,
      onEvent: (type, payload) => this.onSocketEvent(type, payload),
      onStatus: (status) => {
        if (this._alive) this.setData({ connText: CONN_TEXT[status] || "连接中" });
      },
      onFatal: (err) => {
        if (this._alive) ui.toast(err.message || "实时连接已断开");
      }
    });
    this.socket.connect();
  },

  closeSocket() {
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
  },

  onSocketEvent(type, payload) {
    if (!this._alive || !this.state) return;
    if (type === "room.snapshot") {
      this.applyState(payload);
      this.refreshResultsOnly();
      return;
    }
    if (type === "room.member_joined" || type === "room.member_updated") {
      const list = this.state.members || [];
      const i = list.findIndex((m) => m.id === payload.member.id);
      if (i >= 0) list[i] = payload.member;
      else list.push(payload.member);
      this.state.members = list;
      this.applyState(this.state);
      return;
    }
    if (type === "room.member_removed") {
      this.state.members = (this.state.members || []).filter((m) => m.id !== payload.memberId);
      this.applyState(this.state);
      return;
    }
    if (type === "room.updated") {
      const oldCode = this.state.room.code;
      this.state.room = payload.room;
      this.state.prizes = payload.prizes || this.state.prizes;
      this.applyState(this.state);
      if (oldCode !== payload.room.code) {
        this.setData({ qrImage: "", qrMode: "", qrHint: "", qrDemoUrl: "" });
        this.fetchQr();
        this.closeSocket();
        this.connect();
      }
      return;
    }
    if (type === "draw.started") {
      if (payload.draw && payload.draw.roomId === this.roomId) {
        this.openWheelOnce();
      }
      return;
    }
    if (type === "draw.settled" || type === "draw.voided") {
      if (payload.roomId === this.roomId) {
        if (type === "draw.voided") ui.toast("本轮已撤销，库存已回补");
        this.refreshAll();
      }
      return;
    }
    if (["game.lobby", "game.countdown", "game.running"].indexOf(type) >= 0) {
      if (payload.game && payload.game.roomId === this.roomId) {
        this.state.activeStage = { type: "game", game: payload.game };
        this.applyState(this.state);
      }
      return;
    }
    if (type === "game.finished") {
      if (payload.game && payload.game.roomId === this.roomId) this.refreshAll();
    }
  },

  async refreshResultsOnly() {
    try {
      const results = await api.request(`/api/rooms/${this.roomId}/results`);
      if (!this._alive || !this.state) return;
      this.results = results;
      this.applyState(this.state, results);
    } catch (e) {
      // ignore
    }
  },

  async apiAction(path, method, data) {
    try {
      return await api.request(path, { method: method || "POST", data: data || {} });
    } catch (err) {
      ui.toast(err.message || "操作失败，请重试");
      throw err;
    }
  },

  async openRoom() {
    try {
      const res = await this.apiAction(`/api/rooms/${this.roomId}/open`, "POST");
      this.state.room = res.room;
      this.state.prizes = res.prizes || this.state.prizes;
      this.applyState(this.state);
      this.fetchQr();
      ui.toast("已开放入场", "success");
    } catch (e) {}
  },

  async toggleJoin() {
    try {
      const res = await this.apiAction(`/api/rooms/${this.roomId}`, "PATCH", { allowJoin: !this.state.room.allowJoin });
      this.state.room = res.room;
      this.state.prizes = res.prizes || this.state.prizes;
      this.applyState(this.state);
      ui.toast(res.room.allowJoin ? "已重新开放入场" : "已截止入场");
    } catch (e) {}
  },

  async resetCode() {
    const ok = await ui.confirm({ title: "重置房间码？", content: "重置后旧的小程序码与邀请链接会立即失效，已入场成员不受影响。", confirmText: "重置房间码" });
    if (!ok) return;
    try {
      const res = await this.apiAction(`/api/rooms/${this.roomId}/reset-code`, "POST");
      this.state.room = res.room;
      this.applyState(this.state);
      this.setData({ qrImage: "", qrMode: "", qrHint: "", qrDemoUrl: "" });
      this.fetchQr();
      ui.toast(`房间码已更新为 ${res.code}`, "success");
      this.closeSocket();
      this.connect();
    } catch (e) {}
  },

  async endRoom() {
    const ok = await ui.confirm({ title: "结束整场活动？", content: "结束后入场会关闭，参与者只能查看结果，不能再发起抽奖或小游戏。", confirmText: "结束活动" });
    if (!ok) return;
    try {
      await this.apiAction(`/api/rooms/${this.roomId}/end`, "POST");
      ui.toast("活动已结束", "success");
      this.refreshAll();
    } catch (e) {
      this.refreshAll();
    }
  },

  async startDraw(e) {
    if (this.data.busy) return;
    const prizeId = e.currentTarget.dataset.prizeId;
    const prize = this.data.prizes.find((p) => p.id === prizeId);
    if (!prize) return;
    const ok = await ui.confirm({ title: `抽取「${prize.name}」？`, content: `当前规则：${this.data.ruleText}。开奖由服务端随机选人，结果在本轮开始时锁定，开奖后不能取消或更改赢家。`, confirmText: "发起抽奖" });
    if (!ok) return;
    this.setData({ busy: true });
    try {
      await api.request(`/api/rooms/${this.roomId}/draws`, { method: "POST", data: { prizeId } });
      ui.toast("抽奖已发起，祝大家好运", "success");
      this.openWheelOnce();
    } catch (err) {
      ui.toast(err.message || "发起抽奖失败");
      this.refreshAll();
    } finally {
      this.setData({ busy: false });
    }
  },

  async startGame(e) {
    if (this.data.busy) return;
    const type = e.currentTarget.dataset.type === "tree" ? "tree" : "horse";
    const label = type === "tree" ? "松树登顶" : "骏马赛跑";
    const ok = await ui.confirm({ title: `开放「${label}」报名？`, content: "参与者上阵后，由你在游戏现场点击开始。每局 2–8 人，至少 2 人才能开赛。", confirmText: "开放报名" });
    if (!ok) return;
    this.setData({ busy: true });
    try {
      const res = await api.request(`/api/rooms/${this.roomId}/games`, { method: "POST", data: { type } });
      wx.navigateTo({ url: `/pages/game/game?roomId=${this.roomId}&gameId=${res.game.id}` });
    } catch (err) {
      ui.toast(err.message || "开放小游戏失败");
      this.refreshAll();
    } finally {
      this.setData({ busy: false });
    }
  },

  async cancelGame() {
    const g = this.data.stageGame;
    if (!g) return;
    const ok = await ui.confirm({ title: "取消本局小游戏？", content: "本局会立即结束并标记为“已取消”，参与者将看到取消结果。", confirmText: "取消本局" });
    if (!ok) return;
    try {
      await this.apiAction(`/api/games/${g.id}/cancel`, "POST");
      ui.toast("本局已取消");
      this.refreshAll();
    } catch (e) {}
  },

  async removeMember(e) {
    const memberId = e.currentTarget.dataset.memberId;
    const name = e.currentTarget.dataset.name || "该成员";
    const ok = await ui.confirm({ title: "移除成员？", content: `移除 ${name} 后，其头像会从大厅和候选名单中消失，并且无法再次加入本房间。`, confirmText: "移除" });
    if (!ok) return;
    try {
      await this.apiAction(`/api/rooms/${this.roomId}/members/${encodeURIComponent(memberId)}`, "DELETE");
      ui.toast("成员已移除");
      if (this.state) {
        this.state.members = (this.state.members || []).filter((m) => m.id !== memberId);
        this.applyState(this.state);
      }
    } catch (e) {}
  },

  async removePrize(e) {
    const prizeId = e.currentTarget.dataset.prizeId;
    const name = e.currentTarget.dataset.name || "该奖品";
    const ok = await ui.confirm({ title: "删除这项奖品？", content: `“${name}”将从奖品列表中移除。只有从未参与过抽奖的奖品才可以删除。`, confirmText: "删除" });
    if (!ok) return;
    try {
      const res = await this.apiAction(`/api/prizes/${encodeURIComponent(prizeId)}`, "DELETE");
      this.state.prizes = res.prizes || [];
      this.applyState(this.state);
      ui.toast("奖品已删除");
    } catch (e) {}
  },

  async voidDraw(e) {
    const drawId = e.currentTarget.dataset.drawId;
    const winnerName = e.currentTarget.dataset.winner || "—";
    const prizeName = e.currentTarget.dataset.prize || "—";
    const reason = await ui.prompt({ title: "撤销这一轮开奖？", content: `中奖者：${winnerName}，奖品：${prizeName}。撤销后将回补 1 份库存，记录保留为“已撤销”。请在下方填写原因：`, placeholder: "例如：中奖者已离场，经现场确认重抽", confirmText: "确认撤销" });
    if (reason === null) return;
    if (!reason) {
      ui.toast("请填写撤销原因");
      return;
    }
    try {
      await this.apiAction(`/api/draws/${encodeURIComponent(drawId)}/void`, "POST", { reason });
      ui.toast("已撤销本轮并回补库存");
      this.refreshAll();
    } catch (e) {}
  },

  onNewPrizeName(e) { this.setData({ newPrizeName: e.detail.value }); },
  onNewPrizeQty(e) { this.setData({ newPrizeQty: e.detail.value }); },
  onNewPrizeDesc(e) { this.setData({ newPrizeDesc: e.detail.value }); },

  async addPrize() {
    const name = this.data.newPrizeName.trim();
    const qty = Number(this.data.newPrizeQty);
    if (!name) { ui.toast("请填写奖品名称"); return; }
    if (!Number.isInteger(qty) || qty < 1 || qty > 999) { ui.toast("奖品数量应为 1–999 的整数"); return; }
    try {
      const res = await this.apiAction(`/api/rooms/${this.roomId}/prizes`, "POST", { name, quantity: qty, description: this.data.newPrizeDesc.trim() });
      this.state.prizes = res.prizes || [];
      this.applyState(this.state);
      this.setData({ newPrizeName: "", newPrizeQty: "", newPrizeDesc: "" });
      ui.toast("奖品已添加", "success");
    } catch (e) {}
  },

  async onRuleChange(e) {
    const option = RULE_OPTIONS[Number(e.detail.value)];
    if (!option) return;
    try {
      const res = await this.apiAction(`/api/rooms/${this.roomId}`, "PATCH", { ruleType: option.value });
      this.state.room = res.room;
      this.state.prizes = res.prizes || this.state.prizes;
      this.applyState(this.state);
      ui.toast("抽奖规则已更新，仅影响之后的轮次");
    } catch (e) {}
  },

  async onHostSwitch(e) {
    try {
      const res = await this.apiAction(`/api/rooms/${this.roomId}`, "PATCH", { hostEligible: Boolean(e.detail.value) });
      this.state.room = res.room;
      this.applyState(this.state);
      ui.toast(e.detail.value ? "房主将参与后续抽奖" : "房主不参与后续抽奖");
    } catch (err) {
      this.applyState(this.state);
    }
  },

  copyCode() { if (this.data.room) ui.copy(this.data.room.code, "房间码已复制"); },
  copyLink() {
    const qr = this.data;
    if (qr.qrDemoUrl) ui.copy(qr.qrDemoUrl, "演示链接已复制");
  },
  reloadQr() { this.fetchQr(); },
  openWheelOnce() {
    if (this._wheelOpening) return;
    this._wheelOpening = true;
    wx.navigateTo({
      url: `/pages/wheel/wheel?roomId=${this.roomId}`,
      complete: () => {
        setTimeout(() => {
          this._wheelOpening = false;
        }, 800);
      }
    });
  },
  gotoWheel() { this.openWheelOnce(); },
  gotoActiveGame() { if (this.data.stageGame) wx.navigateTo({ url: `/pages/game/game?roomId=${this.roomId}&gameId=${this.data.stageGame.id}` }); },
  goLobby() { wx.navigateTo({ url: `/pages/room/room?roomId=${this.roomId}` }); },
  goHome() { wx.reLaunch({ url: "/pages/home/home" }); }
});
