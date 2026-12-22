const app = getApp();
const api = require("../../utils/api");
const format = require("../../utils/format");

Page({
  data: {
    loading: true,
    error: "",
    draws: [],
    games: []
  },

  async onLoad() {
    await this.load();
  },

  async load() {
    this.setData({ loading: true, error: "" });
    try {
      await app.ensureUser();
      const res = await api.request("/api/me/records");
      this.setData({
        loading: false,
        draws: (res.draws || []).map((d) => Object.assign({}, d, {
          timeText: format.fmtDateTime(d.settledAt || d.startedAt)
        })),
        games: (res.games || []).map((g) => Object.assign({}, g, {
          emoji: g.type === "tree" ? "🌲" : "🐎",
          typeLabel: g.type === "tree" ? "松树登顶" : "骏马赛跑",
          rankLabel: g.finalRank === 1 ? "冠军" : `第 ${g.finalRank} 名`,
          timeText: format.fmtDateTime(g.endedAt)
        }))
      });
    } catch (err) {
      this.setData({ loading: false, error: err.message || "记录加载失败" });
    }
  },

  goHome() {
    wx.reLaunch({ url: "/pages/home/home" });
  }
});
