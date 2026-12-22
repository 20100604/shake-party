const app = getApp();
const api = require("../../utils/api");
const format = require("../../utils/format");
const ui = require("../../utils/ui");

function readAvatarDataUrl(filePath) {
  return new Promise((resolve, reject) => {
    wx.getImageInfo({
      src: filePath,
      success(info) {
        let mime = "image/jpeg";
        if (info.type === "png") mime = "image/png";
        else if (info.type === "webp") mime = "image/webp";
        wx.getFileSystemManager().readFile({
          filePath,
          encoding: "base64",
          success(res) {
            resolve(`data:${mime};base64,${res.data}`);
          },
          fail() {
            reject(new Error("头像读取失败，请换一张试试"));
          }
        });
      },
      fail() {
        reject(new Error("头像读取失败，请换一张试试"));
      }
    });
  });
}

Page({
  data: {
    loading: true,
    error: "",
    code: "",
    room: null,
    prizes: [],
    viewState: "form",
    memberRoom: null,
    displayName: "",
    avatarSource: "",
    avatarTempPath: "",
    avatarInitial: "来",
    avatarColorBg: "#F5D784",
    avatarColorFg: "#58400F",
    submitting: false
  },

  async onLoad(options) {
    const raw = options.scene ? decodeURIComponent(options.scene) : (options.code || "");
    this.code = String(raw || "").trim().toUpperCase();
    await this.loadPage();
  },

  async loadPage() {
    this.setData({ loading: true, error: "" });
    try {
      const user = await app.ensureUser();
      const [preview, mine] = await Promise.all([
        api.request(`/api/rooms/code/${encodeURIComponent(this.code)}/preview`, { auth: false }),
        api.request("/api/me/rooms").catch(() => ({ rooms: [] }))
      ]);
      const room = preview.room;
      const memberRoom = (mine.rooms || []).find((r) => r.id === room.id) || null;
      const existing = (mine.rooms || []).find((r) => r.id === room.id);
      let viewState = "form";
      if (memberRoom) viewState = "already";
      else if (room.status === "draft") viewState = "draft";
      else if (room.status === "ended") viewState = "ended";
      else if (!room.allowJoin) viewState = "closed";
      const color = format.colorFor(user.id || user.nickname || "guest");
      const displayName = user.nickname || "来宾";
      const source = user.avatarUrl ? format.assetUrl(user.avatarUrl) : "";
      this.setData({
        loading: false,
        room,
        prizes: preview.prizes || [],
        viewState,
        memberRoom: existing || null,
        displayName,
        avatarSource: source,
        avatarInitial: format.initialOf(displayName),
        avatarColorBg: color[0],
        avatarColorFg: color[1]
      });
      wx.setNavigationBarTitle({ title: room.title || "加入活动" });
    } catch (err) {
      this.setData({ loading: false, error: err.code === "ROOM_NOT_FOUND" ? "房间码无效，请向主持人确认最新的房间码或小程序码。" : (err.message || "加载失败，请重试") });
    }
  },

  onChooseAvatar(e) {
    const tempPath = e.detail && e.detail.avatarUrl;
    if (!tempPath) return;
    this.setData({ avatarTempPath: tempPath, avatarSource: tempPath });
  },

  onNameInput(e) {
    const name = e.detail.value || "";
    const color = format.colorFor(this.data.room && this.data.room.id || "guest");
    this.setData({ displayName: name, avatarInitial: format.initialOf(name || "来") });
  },

  async submitJoin() {
    if (this.data.submitting) return;
    const displayName = String(this.data.displayName || "").trim();
    const len = format.charLength(displayName);
    if (len < 1 || len > 16) {
      ui.toast("昵称需要 1–16 个字符");
      return;
    }
    this.setData({ submitting: true });
    try {
      let avatarUrl = (this.data.avatarSource && this.data.avatarTempPath) ? "" : (app.globalData.user && app.globalData.user.avatarUrl) || null;
      if (this.data.avatarTempPath) {
        const dataUrl = await readAvatarDataUrl(this.data.avatarTempPath);
        const uploaded = await api.request("/api/media/avatar", { method: "POST", data: { dataUrl } });
        avatarUrl = uploaded.url;
      }
      const res = await api.request(`/api/rooms/code/${encodeURIComponent(this.code)}/join`, {
        method: "POST",
        data: { displayName, ...(avatarUrl ? { avatarUrl } : {}) }
      });
      const current = app.globalData.user || {};
      app.setUser(Object.assign({}, current, { nickname: displayName, avatarUrl: avatarUrl || current.avatarUrl || null }));
      ui.toast("加入成功，欢迎来到现场", "success");
      wx.redirectTo({ url: `/pages/room/room?roomId=${res.room.id}` });
    } catch (err) {
      this.setData({ submitting: false });
      ui.toast(err.message || "加入失败，请重试");
      if (["ROOM_NOT_OPEN", "JOIN_CLOSED", "MEMBER_REMOVED", "ROOM_FULL"].indexOf(err.code) >= 0) {
        setTimeout(() => this.loadPage(), 800);
      }
    }
  },

  goLobby() {
    wx.redirectTo({ url: `/pages/room/room?roomId=${this.data.room.id}` });
  },

  goConsole() {
    wx.redirectTo({ url: `/pages/host/console/console?roomId=${this.data.room.id}` });
  },

  goRules() {
    const room = this.data.room || {};
    const prizes = encodeURIComponent(JSON.stringify((this.data.prizes || []).map((p) => ({ name: p.name, totalQty: p.totalQty }))));
    wx.navigateTo({ url: `/pages/rules/rules?title=${encodeURIComponent(room.title || "")}&rule=${room.settings ? room.settings.ruleType : "once_per_event"}&prizes=${prizes}` });
  },

  goHome() {
    wx.reLaunch({ url: "/pages/home/home" });
  }
});
