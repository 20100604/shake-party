const app = getApp();
const api = require("../../utils/api");
const format = require("../../utils/format");
const ui = require("../../utils/ui");
const { RoomSocket } = require("../../utils/socket");
const { WheelArt } = require("../../utils/wheel-art");

Page({
  data: {
    loading: true,
    error: "",
    roomTitle: "",
    draw: null,
    phase: "empty",
    stageText: "",
    chanceText: "",
    groupText: "",
    canvasHeight: 360,
    drawable: true,
    showWinner: false,
    result: null,
    voidReason: ""
  },

  async onLoad(options) {
    this.roomId = options.roomId || "";
    this._alive = true;
    this._settled = false;
    this._voided = false;
    this._serverSettled = false;
    this._serverWinner = null;
    this.socket = null;
    this.art = null;
    this.pollTimer = null;
    this._pollBusy = false;
    const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this.canvasHeight = Math.round((win.windowWidth * (750 - 56) / 750) * 840 / 800);
    await this.load();
  },

  onUnload() {
    this._alive = false;
    this.stopPolling();
    if (this.art) this.art.stop();
    if (this.socket) this.socket.close();
  },

  onHide() {
    // 页面仍保留在栈中：停止动画以节省性能；返回时根据结果页状态重新进入。
    if (this.art) this.art.stop();
  },

  onShow() {
    if (this._alive && this.art && this.data.draw && !this._settled && !this._voided) {
      this.startAnimation();
    }
  },

  async load() {
    try {
      await app.ensureUser();
      const state = await api.request(`/api/rooms/${this.roomId}/state`);
      if (!this._alive) return;
      this.state = state;
      this.setData({ loading: false, error: "", roomTitle: state.room.title, canvasHeight: this.canvasHeight });
      this.connect();
      const active = state.activeStage || { type: "idle" };
      if (active.type === "draw" && active.draw) {
        const draw = format.decorateDraw(active.draw);
        this.draw = draw;
        this.setData({
          draw,
          phase: "spinning",
          drawable: true,
          stageText: draw.groups.length > 1 ? "先抽出中奖组，再揭晓幸运伙伴" : "幸运转盘正在转动",
          chanceText: `1 / ${draw.candidateCount}`,
          groupText: draw.groups.length > 1 ? `${draw.groups.length} 组 · 先抽组` : "直接抽选",
          showWinner: false,
          result: null
        });
        wx.nextTick(() => this.initArt(true));
        this.startPolling();
      } else {
        const results = await api.request(`/api/rooms/${this.roomId}/results`).catch(() => ({ draws: [] }));
        if (!this._alive) return;
        const latest = (results.draws || [])[0];
        if (!latest) {
          this.setData({ phase: "empty", draw: null, stageText: "当前没有进行中的抽奖" });
          return;
        }
        const draw = format.decorateDraw(latest);
        this.draw = draw;
        const voided = latest.status === "voided";
        const drawable = Array.isArray(draw.groups) && draw.groups.length > 0 && draw.winningGroupIndex !== undefined && draw.winnerIndexInGroup !== undefined;
        this.setData({
          draw,
          drawable,
          phase: voided ? "voided" : "done",
          stageText: voided ? "本轮抽奖已撤销" : "幸运已经揭晓",
          chanceText: `1 / ${draw.candidateCount}`,
          groupText: drawable && draw.groups.length > 1 ? `${draw.groups.length} 组 · 先抽组` : "直接抽选",
          voidReason: latest.voidReason || "",
          result: voided ? null : this.resultFromDraw(draw),
          showWinner: !voided
        });
        this._settled = !voided;
        this._voided = voided;
        this._serverSettled = true;
        wx.nextTick(() => this.initArt(false));
      }
    } catch (err) {
      if (this._alive) this.setData({ loading: false, error: err.message || "开奖现场加载失败" });
    }
  },

  resultFromDraw(draw) {
    return {
      winner: draw.winner ? format.decoratePerson(draw.winner) : null,
      winnerName: draw.winner ? draw.winner.displayName : "—",
      prizeName: draw.prize ? draw.prize.name : "奖品"
    };
  },

  initArt(animate) {
    wx.createSelectorQuery().in(this).select("#wheelCanvas").fields({ node: true, size: true }).exec((res) => {
      if (!this._alive || !res || !res[0] || !res[0].node) return;
      try {
        const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        const art = new WheelArt(res[0].node);
        art.resize(win.pixelRatio || 2);
        this.art = art;
        if (animate) {
          this.startAnimation();
        } else if (this.draw && this.data.drawable) {
          art.showFinal(this.draw);
        } else {
          art.drawIdle();
        }
      } catch (e) {
        // Canvas 异常时，页面下方仍展示文字开奖结果
      }
    });
  },

  startAnimation() {
    if (!this.art || !this.draw || this._settled || this._voided) return;
    const state = this.state || {};
    let elapsed = Math.max(0, (state.serverNow || Date.now()) - this.draw.startedAt);
    if (this._animBaseElapsed !== undefined && this._animStart) {
      elapsed = this._animBaseElapsed + (Date.now() - this._animStart);
    } else {
      this._animBaseElapsed = elapsed;
      this._animStart = Date.now();
    }
    this.art.animate(this.draw, elapsed, {
      onStage: (key, text) => {
        if (this._alive) this.setData({ stageText: text });
      },
      onDone: () => this.onAnimationDone()
    });
  },

  onAnimationDone() {
    if (!this._alive || this._settled || this._voided) return;
    this._settled = true;
    this.setData({
      phase: "done",
      stageText: "幸运已经揭晓",
      showWinner: true,
      result: this.resultFromDraw(this.draw)
    });
    this.verifySettlement();
  },

  connect() {
    if (!this._alive || this.socket || !this.state || !this.state.room) return;
    this.socket = new RoomSocket({
      roomCode: this.state.room.code,
      onEvent: (type, payload) => this.onSocketEvent(type, payload),
      onFatal: () => {}
    });
    this.socket.connect();
  },

  onSocketEvent(type, payload) {
    if (!this._alive || !this.draw) return;
    if (type === "draw.settled" && payload.roomId === this.roomId && payload.drawId === this.draw.id) {
      this.onServerSettled(payload);
    } else if (type === "draw.voided" && payload.roomId === this.roomId && payload.id === this.draw.id) {
      this.onServerVoided(payload);
    }
  },

  onServerSettled(payload) {
    if (this._voided) return;
    this._serverSettled = true;
    this._serverWinner = payload.winner || null;
    if (this.data.phase !== "spinning") {
      this._settled = true;
      const winner = this._serverWinner ? format.decoratePerson(this._serverWinner) : (this.draw.winner ? format.decoratePerson(this.draw.winner) : null);
      this.setData({
        phase: "done",
        stageText: "幸运已经揭晓",
        showWinner: true,
        result: { winner, winnerName: winner ? winner.displayName : "—", prizeName: payload.prizeName || (this.draw.prize ? this.draw.prize.name : "奖品") }
      });
      this.stopPolling();
    }
  },

  onServerVoided(payload) {
    if (this._voided) return;
    this._voided = true;
    this._settled = true;
    this.stopPolling();
    if (this.art) this.art.stop();
    this.setData({
      phase: "voided",
      showWinner: false,
      result: null,
      stageText: "本轮抽奖已撤销",
      voidReason: payload.reason || payload.voidReason || "主持人撤销本轮，库存已回补"
    });
  },

  async verifySettlement() {
    if (!this._alive) return;
    try {
      const results = await api.request(`/api/rooms/${this.roomId}/results`);
      const row = (results.draws || []).find((d) => d.id === this.draw.id);
      if (!row) return;
      if (row.status === "voided") this.onServerVoided({ id: row.id, roomId: row.roomId, reason: row.voidReason });
      else if (row.status === "settled") {
        this._serverSettled = true;
        this._serverWinner = row.winner || this._serverWinner;
        if (!this.data.result && row.winner) this.setData({ result: { winner: format.decoratePerson(row.winner), winnerName: row.winner.displayName, prizeName: row.prize ? row.prize.name : "奖品" } });
        this.stopPolling();
      }
    } catch (e) {
      // 轮询兜底会继续尝试
    }
  },

  startPolling() {
    this.stopPolling();
    this.pollTimer = setInterval(() => this.poll(), 1000);
  },

  stopPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  },

  async poll() {
    if (!this._alive || !this.draw || this._voided || this._pollBusy) return;
    if (this._serverSettled && this.data.phase === "done") {
      this.stopPolling();
      return;
    }
    this._pollBusy = true;
    try {
      const results = await api.request(`/api/rooms/${this.roomId}/results`);
      const row = (results.draws || []).find((d) => d.id === this.draw.id);
      if (row && row.status === "voided") this.onServerVoided({ id: row.id, roomId: row.roomId, reason: row.voidReason });
      else if (row && row.status === "settled") this.onServerSettled({ drawId: row.id, roomId: row.roomId, winner: row.winner, prizeName: row.prize ? row.prize.name : "奖品" });
    } catch (e) {
      // 离线等情况下继续重试
    } finally {
      this._pollBusy = false;
    }
  },

  closeWinner() {
    this.setData({ showWinner: false });
  },

  goBack() {
    if (this.art) this.art.stop();
    wx.navigateBack({
      fail: () => wx.redirectTo({ url: `/pages/room/room?roomId=${this.roomId}` })
    });
  },

  goLobby() {
    if (this.art) this.art.stop();
    wx.redirectTo({ url: `/pages/room/room?roomId=${this.roomId}` });
  },

  reload() {
    this.setData({ loading: true, error: "" });
    this.load();
  }
});
