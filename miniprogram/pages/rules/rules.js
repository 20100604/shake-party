const format = require("../../utils/format");

Page({
  data: {
    title: "",
    ruleText: "",
    prizes: []
  },

  onLoad(options) {
    let prizes = [];
    try {
      const raw = options.prizes ? decodeURIComponent(options.prizes) : "[]";
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) prizes = parsed.slice(0, 8);
    } catch (e) {
      prizes = [];
    }
    const title = options.title ? decodeURIComponent(options.title) : "";
    this.setData({ title, prizes, ruleText: format.ruleLabel(options.rule || "once_per_event") });
  }
});
