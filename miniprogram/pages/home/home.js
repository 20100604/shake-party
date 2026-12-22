const app = getApp();
const api = require("../../utils/api");
const format = require("../../utils/format");
const ui = require("../../utils/ui");
const { WheelArt } = require("../../utils/wheel-art");

Page({
  data: {
    loading: true,
    error: "",
    user: null,
    rooms: [],
    joinCode: ""
  },

  onLoad() {
    this.art = null;
    this.load();
  },

  onShow() {
    if (this._loadedOnce) this.loadRooms();
  },

  onUnload() {
    this.art = null;
  },

  async load() {
    this.setData({ loading: true, error: "" });
    try {
      const user = await app.ensureUser();
      const res = await api.request("/api/me/rooms");
      this._loadedOnce = true;
      this.setData({
        loading: false,
        user,
        rooms: this.decorateRooms(res.rooms || [])
      });
      this.initWheel();
    } catch (err) {
      this.setData({ loading: false, error: err.message || "加载失败，请重试" });
    }
  },

  async loadRooms() {
    try {
      const res = await api.request("/api/me/rooms");
      this.setData({ rooms: this.decorateRooms(res.rooms || []) });
    } catch (err) {
      // 静默刷新失败不影响首页
    }
  },

  decorateRooms(rooms) {
    return rooms.map((r) => Object.assign({}, r, {
      statusLabel: format.statusLabel(r.status),
      roleLabel: r.myRole === "host" ? "我是房主" : "已加入",
      actionLabel: r.myRole === "host" ? "进入主持台 →" : r.status === "open" ? "进入大厅 →" : "查看活动 →",
      url: r.myRole === "host"
        ? `/pages/host/console/console?roomId=${r.id}`
        : `/pages/room/room?roomId=${r.id}`
    }));
  },

  initWheel() {
    if (this.art) return;
    wx.createSelectorQuery().in(this).select("#homeWheel").fields({ node: true, size: true }).exec((res) => {
      if (!res || !res[0] || !res[0].node) return;
      try {
        const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
        const art = new WheelArt(res[0].node);
        art.resize(win.pixelRatio || 2);
        art.drawIdle();
        this.art = art;
      } catch (e) {
        // canvas 不可用时首页文字仍完整展示
      }
    });
  },

  goSetup() {
    if (!this.data.user || !this.data.user.canHost) {
      ui.toast("当前账号还没有房主权限");
      return;
    }
    wx.navigateTo({ url: "/pages/host/setup/setup" });
  },

  goRecords() {
    wx.navigateTo({ url: "/pages/records/records" });
  },

  onJoinInput(e) {
    this.setData({ joinCode: String(e.detail.value || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) });
  },

  joinByCode() {
    const code = this.data.joinCode.trim().toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(code)) {
      ui.toast("请输入 8 位房间码");
      return;
    }
    wx.navigateTo({ url: `/pages/join/join?code=${code}` });
  },

  openRoom(e) {
    wx.navigateTo({ url: e.currentTarget.dataset.url });
  },

  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  }
});
