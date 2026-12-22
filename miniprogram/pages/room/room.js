const app = getApp();
const api = require("../../utils/api");
const format = require("../../utils/format");
const ui = require("../../utils/ui");
const { RoomSocket } = require("../../utils/socket");

const CONN_TEXT = {
  connecting: "实时连接中",
  connected: "实时同步中",
  reconnecting: "重连中…",
  error: "连接异常",
  closed: "连接已断开"
};

Page({
  data: {
    loading: true,
    error: "",
    room: null,
    members: [],
    prizes: [],
    stageType: "idle",
    stageGame: null,
    stagePrizeName: "",
    recentDraws: [],
    isHost: false,
    selfMemberId: "",
    statusLabel: "",
    ruleText: "",
    connText: "实时连接中",
    resultsCount: 0
  },

  async onLoad(options) {
    this.roomId = options.roomId || "";
    this._loaded = false;
    this._alive = true;
    this.socket = null;
    this.goingWheel = false;
    await this.refreshAll();
    if (this._alive && this.data.room && this.data.room.status === "open" && this.data.stageType === "draw") {
      this.gotoWheel();
    }
  },

  async onShow() {
    if (this._loaded && this._alive) {
      await this.refreshAll();
      if (this.data.room && this.data.room.status === "open" && this.data.stageType === "draw") {
        this.gotoWheel();
      } else if (!this.data.error) {
        this.connect();
      }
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
      this.results = results;
      this.applyState(state, results);
      this._loaded = true;
      this.setData({ loading: false, error: "" });
      if (!(state.room.status === "open" && state.activeStage && state.activeStage.type === "draw")) {
        this.connect();
      }
    } catch (err) {
      if (!this._alive) return;
      this.setData({ loading: false, error: err.message || "大厅加载失败", connText: "" });
    }
  },

  applyState(state, results) {
    if (!state) return;
    this.state = state;
    if (results) this.results = results;
    const you = state.you || {};
    const activeStage = state.activeStage || { type: "idle" };
    const isHost = you.role === "host";
    const members = (state.members || []).map((m) => {
      const item = format.decorateMember(m);
      item.isSelf = m.id === you.memberId;
      return item;
    });
    const draws = ((this.results && this.results.draws) || [])
      .filter((d) => d.status !== "spinning")
      .slice(0, 5)
      .map((d) => Object.assign({}, d, {
        winner: d.winner ? format.decoratePerson(d.winner) : null,
        prizeName: d.prize && d.prize.name || "奖品",
        timeText: format.fmtClock(d.settledAt || d.startedAt),
        isVoided: d.status === "voided"
      }));
    let stageGame = null;
    if (activeStage.type === "game" && activeStage.game) {
      stageGame = format.decorateGame(activeStage.game);
      stageGame.joined = stageGame.participants.some((p) => p.memberId === you.memberId);
      stageGame.statusLabel = format.gameStatusLabel(stageGame.status);
    }
    const stageType = activeStage.type || "idle";
    this.setData({
      room: state.room,
      members,
      prizes: state.prizes || [],
      stageType,
      stageGame,
      stagePrizeName: stageType === "draw" && activeStage.draw && activeStage.draw.prize ? activeStage.draw.prize.name : "",
      recentDraws: draws,
      isHost,
      selfMemberId: you.memberId || "",
      statusLabel: format.statusLabel(state.room.status),
      ruleText: format.ruleLabel(state.room.settings && state.room.settings.ruleType),
      resultsCount: draws.length
    });
  },

  connect() {
    if (!this._alive || this.socket || !this.data.room) return;
    this.socket = new RoomSocket({
      roomCode: this.data.room.code,
      onEvent: (type, payload) => this.onSocketEvent(type, payload),
      onStatus: (status) => {
        if (this._alive) this.setData({ connText: CONN_TEXT[status] || "实时连接中" });
      },
      onFatal: (err) => {
        if (!this._alive) return;
        ui.toast(err.message || "实时连接已断开");
        if (err.code === "MEMBER_REMOVED") {
          setTimeout(() => wx.reLaunch({ url: "/pages/home/home" }), 900);
        }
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

  async fetchResultsAndRender() {
    try {
      const results = await api.request(`/api/rooms/${this.roomId}/results`);
      if (!this._alive || !this.state) return;
      this.results = results;
      this.applyState(this.state, results);
    } catch (e) {
      // ignore
    }
  },

  onSocketEvent(type, payload) {
    if (!this._alive || !this.state) return;
    if (type === "room.snapshot") {
      this.applyState(payload);
      this.fetchResultsAndRender();
      if (payload.room.status === "open" && payload.activeStage && payload.activeStage.type === "draw") {
        this.gotoWheel();
      }
      return;
    }
    if (type === "room.member_joined" || type === "room.member_updated") {
      const list = this.state.members || [];
      const index = list.findIndex((m) => m.id === payload.member.id);
      if (index >= 0) list[index] = payload.member;
      else list.push(payload.member);
      this.state.members = list;
      this.applyState(this.state);
      return;
    }
    if (type === "room.member_removed") {
      if (payload.memberId === (this.state.you && this.state.you.memberId)) {
        ui.toast("你已被主持人移出房间");
        setTimeout(() => wx.reLaunch({ url: "/pages/home/home" }), 800);
        return;
      }
      this.state.members = (this.state.members || []).filter((m) => m.id !== payload.memberId);
      this.applyState(this.state);
      return;
    }
    if (type === "room.updated") {
      const codeChanged = payload.room.code !== this.state.room.code;
      this.state.room = payload.room;
      this.state.prizes = payload.prizes || this.state.prizes;
      this.applyState(this.state);
      if (codeChanged) {
        this.closeSocket();
        this.connect();
      }
      return;
    }
    if (type === "draw.started") {
      if (this.state.room.status === "open") this.gotoWheel();
      return;
    }
    if (type === "draw.settled" || type === "draw.voided") {
      if (this.state.activeStage && this.state.activeStage.type === "draw") {
        this.state.activeStage = { type: "idle" };
      }
      this.applyState(this.state);
      this.fetchResultsAndRender();
      return;
    }
    if (["game.lobby", "game.countdown", "game.running", "game.finished"].indexOf(type) >= 0) {
      if (!payload.game || payload.game.roomId !== this.roomId) return;
      if (payload.game.status === "finished" || payload.game.status === "cancelled") {
        this.state.activeStage = { type: "idle" };
        this.applyState(this.state);
        this.fetchResultsAndRender();
      } else {
        this.state.activeStage = { type: "game", game: payload.game };
        this.applyState(this.state);
      }
    }
  },

  gotoWheel() {
    if (this.goingWheel) return;
    this.goingWheel = true;
    wx.navigateTo({
      url: `/pages/wheel/wheel?roomId=${this.roomId}`,
      complete: () => {
        setTimeout(() => {
          this.goingWheel = false;
        }, 500);
      }
    });
  },

  gotoGame() {
    if (!this.data.stageGame) return;
    wx.navigateTo({ url: `/pages/game/game?roomId=${this.roomId}&gameId=${this.data.stageGame.id}` });
  },

  gotoConsole() {
    wx.navigateTo({ url: `/pages/host/console/console?roomId=${this.roomId}` });
  },

  copyInvite() {
    const code = this.data.room ? this.data.room.code : "";
    ui.copy(`来参加「${this.data.room ? this.data.room.title : "现场活动"}」！打开摇摇派对小程序，输入房间码 ${code}，或扫描活动小程序码加入。`, "邀请文案已复制");
  },

  goRules() {
    const room = this.data.room || {};
    const prizes = encodeURIComponent(JSON.stringify((this.data.prizes || []).map((p) => ({ name: p.name, totalQty: p.totalQty }))));
    wx.navigateTo({ url: `/pages/rules/rules?title=${encodeURIComponent(room.title || "")}&rule=${room.settings ? room.settings.ruleType : "once_per_event"}&prizes=${prizes}` });
  },

  goRecords() {
    wx.navigateTo({ url: "/pages/records/records" });
  }
});
