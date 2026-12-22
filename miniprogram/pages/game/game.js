const app = getApp();
const api = require("../../utils/api");
const format = require("../../utils/format");
const ui = require("../../utils/ui");
const { RoomSocket } = require("../../utils/socket");
const { ShakeDetector } = require("../../utils/shake");
const { RaceArt } = require("../../utils/race-art");

function pad(n) {
  return n < 10 ? "0" + n : "" + n;
}

Page({
  data: {
    loading: true,
    error: "",
    roomTitle: "",
    game: null,
    status: "lobby",
    phaseLabel: "报名中",
    typeLabel: "",
    emoji: "🐎",
    participants: [],
    slots: [],
    maxPlayers: 8,
    targetProgress: 100,
    isHost: false,
    isParticipant: false,
    selfFinished: false,
    busy: false,
    canStart: false,
    canvasHeight: 360,
    countdownNumber: 3,
    timeLeft: 6,
    timeText: "准备中",
    topPlayers: [],
    selfPct: 0,
    selfProgress: 0,
    winner: null,
    rankings: [],
    resultTitle: "",
    resultSub: ""
  },

  async onLoad(options) {
    this.roomId = options.roomId || "";
    this.gameId = options.gameId || "";
    this._alive = true;
    this._loaded = false;
    this.clockOffset = 0;
    this.pendingShakes = 0;
    this.inputSeq = 0;
    this.art = null;
    this.socket = null;
    this.timer = null;
    this.pollTimer = null;
    this.inputTimer = null;
    this.detector = null;
    this._hudAt = 0;
    this.lastStatus = null;
    const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this.canvasHeight = Math.round((win.windowWidth * (750 - 56) / 750) * 820 / 800);
    await this.load();
  },

  onShow() {
    if (!this._alive || !this._loaded) return;
    if (this.game && ["countdown", "running"].includes(this.game.status)) {
      if (this.art && this.game.status === "running") this.art.start();
      this.startShakeIfNeeded();
    }
    this.refreshGame();
  },

  onHide() {
    this.stopShake();
    this.stopInputTimer();
    if (this.art) this.art.stop();
  },

  onUnload() {
    this._alive = false;
    this.stopShake();
    this.stopIntervals();
    if (this.art) this.art.stop();
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
  },

  async load() {
    try {
      await app.ensureUser();
      const [gameRes, state] = await Promise.all([
        api.request(`/api/games/${this.gameId}`),
        api.request(`/api/rooms/${this.roomId}/state`)
      ]);
      if (!this._alive) return;
      this.state = state;
      this.setData({ loading: false, error: "", roomTitle: gameRes.room.title, canvasHeight: this.canvasHeight });
      this.handleSnapshot(gameRes.game);
      this._loaded = true;
      this.connect();
    } catch (err) {
      if (this._alive) this.setData({ loading: false, error: err.message || "小游戏加载失败" });
    }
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
    if (!this._alive || !this.gameId) return;
    if (type === "game.tick") {
      if (payload && payload.gameId === this.gameId) this.handleTick(payload);
      return;
    }
    if (["game.lobby", "game.countdown", "game.running", "game.finished"].indexOf(type) >= 0) {
      if (payload && payload.game && payload.game.id === this.gameId) this.handleSnapshot(payload.game);
    }
  },

  handleSnapshot(game) {
    if (!game || game.id !== this.gameId) return;
    this.game = game;
    this.lastStatus = game.status;
    const g = format.decorateGame(game);
    this.gameDeco = g;
    const you = (this.state && this.state.you) || {};
    const selfId = you.memberId || "";
    const isHost = you.role === "host";
    const isParticipant = g.participants.some((p) => p.memberId === selfId);
    const common = {
      game: g,
      status: g.status,
      phaseLabel: format.gameStatusLabel(g.status),
      typeLabel: g.typeLabel,
      emoji: g.emoji,
      participants: g.participants,
      maxPlayers: g.maxPlayers,
      targetProgress: g.targetProgress,
      isHost,
      isParticipant,
      canvasHeight: this.canvasHeight
    };

    if (g.status === "lobby") {
      this.setData(Object.assign({}, common, {
        slots: this.buildSlots(g),
        canStart: isHost && g.participants.length >= 2,
        winner: null,
        rankings: [],
        selfPct: 0,
        selfProgress: 0,
        selfFinished: false,
        topPlayers: []
      }));
      this.stopShake();
      this.stopIntervals();
      return;
    }

    if (g.status === "countdown" || g.status === "running") {
      this.clockOffset = (g.serverNow || Date.now()) - Date.now();
      const now = Date.now() + this.clockOffset;
      const selfNow = g.participants.find((p) => p.memberId === selfId);
      let patch = Object.assign({}, common, { canStart: false });
      if (g.status === "countdown") {
        patch.countdownNumber = Math.max(1, Math.ceil((g.startsAt - now) / 1000));
        patch.timeText = "准备中";
        patch.selfFinished = false;
        patch.topPlayers = this.sortPlayers(g.participants).slice(0, 3);
        patch.selfPct = selfNow ? Math.round((selfNow.progress / g.targetProgress) * 100) : 0;
        patch.selfProgress = selfNow ? selfNow.progress : 0;
      } else {
        patch.timeLeft = Math.max(0, Math.ceil((g.endsAt - now) / 1000));
        patch.timeText = `00:${pad(patch.timeLeft)}`;
        patch.selfFinished = Boolean(selfNow && selfNow.finishMs !== null && selfNow.finishMs !== undefined);
        patch.topPlayers = this.sortPlayers(g.participants).slice(0, 3).map((p) => Object.assign({}, p, { pct: Math.round((p.progress / g.targetProgress) * 100) }));
        patch.selfPct = selfNow ? Math.min(100, Math.round((selfNow.progress / g.targetProgress) * 100)) : 0;
        patch.selfProgress = selfNow ? selfNow.progress : 0;
      }
      this.setData(patch, () => {
        wx.nextTick(() => this.setupArena(g));
      });
      return;
    }

    // finished / cancelled
    const ranked = (g.participants || []).filter((p) => p.finalRank !== null && p.finalRank !== undefined).sort((a, b) => a.finalRank - b.finalRank);
    const winner = gradedWinner(ranked);
    const rankings = ranked.map((p) => Object.assign({}, p, {
      pct: Math.round((p.progress / g.targetProgress) * 100),
      timeText: p.finishMs !== null && p.finishMs !== undefined ? `${(p.finishMs / 1000).toFixed(1)} 秒` : "未完赛"
    }));
    this.setData(Object.assign({}, common, {
      winner,
      rankings,
      resultTitle: g.status === "cancelled" ? "本局已取消" : (winner ? `${winner.displayName} 夺冠！` : "本局已结束"),
      resultSub: g.status === "cancelled" ? "主持人取消了这一局小游戏，本局不计入排名。" : (winner ? `第一个冲过终点的${g.type === "tree" ? "攀爬者" : "头像骑手"}${winner.finishMs !== null && winner.finishMs !== undefined ? " · " + (winner.finishMs / 1000).toFixed(1) + " 秒" : ""}` : "本局已结束"),
      selfFinished: true
    }));
    this.stopShake();
    this.stopIntervals();
    if (this.art) this.art.stop();
  },

  gradedWinner(ranked) {
    return ranked.length ? ranked[0] : null;
  },

  sortPlayers(players) {
    return players.slice().sort((a, b) => {
      const af = a.finishMs !== null && a.finishMs !== undefined;
      const bf = b.finishMs !== null && b.finishMs !== undefined;
      if (af && bf) return a.finishMs - b.finishMs || a.slotNo - b.slotNo;
      if (af !== bf) return af ? -1 : 1;
      return (b.progress || 0) - (a.progress || 0) || a.slotNo - b.slotNo;
    });
  },

  buildSlots(g) {
    const slots = [];
    const selfId = (this.state && this.state.you && this.state.you.memberId) || "";
    for (let i = 1; i <= g.maxPlayers; i += 1) {
      const player = g.participants.find((p) => p.slotNo === i) || null;
      slots.push({ slotNo: i, player, isSelf: Boolean(player && player.memberId === selfId) });
    }
    return slots;
  },

  setupArena(g) {
    if (!this._alive || !this.game || !["countdown", "running"].includes(this.game.status)) return;
    this.startTimers();
    if (!this.art) {
      wx.createSelectorQuery().in(this).select("#raceCanvas").fields({ node: true, size: true }).exec((res) => {
        if (!this._alive || !this.game || !["countdown", "running"].includes(this.game.status)) return;
        if (!res || !res[0] || !res[0].node) return;
        try {
          const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
          const art = new RaceArt(res[0].node);
          art.resize(win.pixelRatio || 2);
          this.art = art;
          art.setGame(this.gameDeco, true);
          if (this.game.status === "running") {
            art.start();
            this.startShakeIfNeeded();
          } else {
            art.drawStatic();
          }
        } catch (e) {
          // Canvas 失败时仍可通过进度条和结果页参与
        }
      });
    } else {
      this.art.setGame(this.gameDeco, false);
      if (this.game.status === "running") {
        this.art.start();
        this.startShakeIfNeeded();
      }
    }
  },

  startTimers() {
    if (!this.timer) this.timer = setInterval(() => this.tickClock(), 150);
    if (!this.pollTimer) this.pollTimer = setInterval(() => this.refreshGame(), 1200);
    this.startInputTimer();
  },

  startInputTimer() {
    if (this.inputTimer) return;
    this.inputTimer = setInterval(() => this.flushInputs(), 100);
  },

  stopInputTimer() {
    if (this.inputTimer) clearInterval(this.inputTimer);
    this.inputTimer = null;
  },

  stopIntervals() {
    if (this.timer) clearInterval(this.timer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.stopInputTimer();
    this.timer = null;
    this.pollTimer = null;
  },

  tickClock() {
    if (!this._alive || !this.game) return;
    const now = Date.now() + this.clockOffset;
    if (this.game.status === "countdown") {
      const n = Math.max(0, Math.ceil((this.game.startsAt - now) / 1000));
      if (n !== this.data.countdownNumber) this.setData({ countdownNumber: n });
    } else if (this.game.status === "running") {
      const n = Math.max(0, Math.ceil((this.game.endsAt - now) / 1000));
      if (n !== this.data.timeLeft) this.setData({ timeLeft: n, timeText: `00:${pad(n)}` });
    }
  },

  async refreshGame() {
    if (!this._alive || !this.game) return;
    try {
      const res = await api.request(`/api/games/${this.gameId}`);
      if (!this._alive || !res || !res.game) return;
      const game = res.game;
      if (!this.game || game.status !== this.game.status || (game.status !== "running" && game.status !== "countdown")) {
        if (game.status !== this.lastStatus) this.handleSnapshot(game);
        return;
      }
      if (game.status === "running") {
        this.handleTick({
          gameId: game.id,
          roomId: game.roomId,
          serverNow: game.serverNow,
          players: game.participants.map((p) => ({ memberId: p.memberId, progress: p.progress, finishMs: p.finishMs }))
        });
      }
    } catch (e) {
      // 网络抖动时继续用 WS 与下一次轮询
    }
  },

  handleTick(payload) {
    if (!this._alive || !payload || payload.gameId !== this.gameId) return;
    if (!this.game || this.game.status !== "running") return;
    this.clockOffset = (payload.serverNow || Date.now()) - Date.now();
    const byId = {};
    for (const p of payload.players || []) byId[p.memberId] = p;
    const live = [];
    for (const p of this.game.participants) {
      const t = byId[p.memberId];
      if (t) {
        p.progress = Number(t.progress) || 0;
        if (t.finishMs !== undefined) p.finishMs = t.finishMs;
      }
      live.push(p);
    }
    if (this.art) this.art.updateProgress(payload.players || []);
    const nowMs = Date.now();
    if (nowMs - this._hudAt < 180) return;
    this._hudAt = nowMs;
    const selfId = (this.state && this.state.you && this.state.you.memberId) || "";
    const self = live.find((p) => p.memberId === selfId);
    const target = this.game.targetProgress || this.data.targetProgress || 100;
    const decorated = live.map((p) => format.decoratePerson(p));
    this.setData({
      topPlayers: this.sortPlayers(live).slice(0, 3).map((p) => Object.assign(format.decoratePerson(p), { pct: Math.min(100, Math.round((p.progress || 0) / target * 100)) })),
      selfPct: self ? Math.min(100, Math.round((self.progress || 0) / target * 100)) : this.data.selfPct,
      selfProgress: self ? self.progress || 0 : this.data.selfProgress,
      selfFinished: Boolean(self && self.finishMs !== null && self.finishMs !== undefined)
    });
  },

  startShakeIfNeeded() {
    if (!this.data.isParticipant || !this.game || this.game.status !== "running") return;
    if (!this.detector) this.detector = new ShakeDetector(() => this.addShake());
    this.detector.start();
    this.startInputTimer();
  },

  stopShake() {
    if (this.detector) this.detector.stop();
  },

  addShake() {
    if (!this.game || this.game.status !== "running" || !this.data.isParticipant || this.data.selfFinished) return;
    this.pendingShakes = Math.min(12, this.pendingShakes + 1);
  },

  manualShake() {
    if (!this.data.isParticipant || this.data.status !== "running") return;
    this.addShake();
    if (wx.vibrateShort) wx.vibrateShort({ type: "light", fail: () => {} });
  },

  flushInputs() {
    if (!this.game || this.game.status !== "running" || !this.data.isParticipant) return;
    if (this.pendingShakes <= 0) return;
    const count = Math.min(20, this.pendingShakes);
    this.pendingShakes -= count;
    this.inputSeq = Math.max(this.inputSeq + 1, Date.now());
    const sent = this.socket ? this.socket.send({ type: "game.input", payload: { gameId: this.gameId, seq: this.inputSeq, count } }) : false;
    if (!sent) this.pendingShakes = Math.min(12, this.pendingShakes + count);
  },

  async toggleJoin() {
    if (this.data.busy) return;
    if (this.game.status !== "lobby") return;
    this.setData({ busy: true });
    try {
      const path = this.data.isParticipant ? "leave" : "join";
      const res = await api.request(`/api/games/${this.gameId}/${path}`, { method: "POST" });
      this.handleSnapshot(res.game);
      ui.toast(this.data.isParticipant ? "已上阵，等主持人开始" : "已退出赛位");
    } catch (err) {
      ui.toast(err.message || "操作失败");
    } finally {
      this.setData({ busy: false });
    }
  },

  async startGame() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      const res = await api.request(`/api/games/${this.gameId}/start`, { method: "POST" });
      this.handleSnapshot(res.game);
    } catch (err) {
      ui.toast(err.message || "开始失败");
      this.refreshGame();
    } finally {
      this.setData({ busy: false });
    }
  },

  async cancelGame() {
    const ok = await ui.confirm({ title: "取消本局小游戏？", content: "本局会立即结束并标记为“已取消”，参与者将看到取消结果。", confirmText: "取消本局" });
    if (!ok) return;
    try {
      const res = await api.request(`/api/games/${this.gameId}/cancel`, { method: "POST" });
      this.handleSnapshot(res.game);
    } catch (err) {
      ui.toast(err.message || "取消失败");
    }
  },

  async playAgain() {
    if (!this.data.isHost || this.data.busy) return;
    this.setData({ busy: true });
    try {
      const res = await api.request(`/api/rooms/${this.roomId}/games`, { method: "POST", data: { type: this.game.type } });
      wx.redirectTo({ url: `/pages/game/game?roomId=${this.roomId}&gameId=${res.game.id}` });
    } catch (err) {
      ui.toast(err.message || "暂时不能再来一局");
    } finally {
      this.setData({ busy: false });
    }
  },

  goLobby() {
    this.stopShake();
    this.stopIntervals();
    wx.redirectTo({ url: `/pages/room/room?roomId=${this.roomId}` });
  },

  goConsole() {
    wx.redirectTo({ url: `/pages/host/console/console?roomId=${this.roomId}` });
  },

  reload() {
    this.setData({ loading: true, error: "" });
    this.load();
  }
});
