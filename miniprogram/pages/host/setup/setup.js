const app = getApp();
const api = require("../../../utils/api");
const format = require("../../../utils/format");
const ui = require("../../../utils/ui");

Page({
  data: {
    loading: true,
    error: "",
    canHost: true,
    title: "",
    prizes: [
      { name: "一等奖", quantity: "1" },
      { name: "二等奖", quantity: "3" }
    ],
    ruleOptions: [
      { value: "once_per_event", label: "全场每人限中一次（推荐）" },
      { value: "once_per_prize", label: "同一奖品每人限一次" },
      { value: "none", label: "不限中奖次数" }
    ],
    ruleIndex: 0,
    hostEligible: true,
    submitting: false
  },

  async onLoad() {
    try {
      const user = await app.ensureUser();
      this.setData({ loading: false, canHost: Boolean(user.canHost) });
    } catch (err) {
      this.setData({ loading: false, error: err.message || "登录失败" });
    }
  },

  onTitleInput(e) {
    this.setData({ title: e.detail.value });
  },

  onPrizeInput(e) {
    const index = Number(e.currentTarget.dataset.index);
    const field = e.currentTarget.dataset.field;
    this.setData({ [`prizes[${index}].${field}`]: e.detail.value });
  },

  addPrize() {
    if (this.data.prizes.length >= 20) {
      ui.toast("最多配置 20 项奖品");
      return;
    }
    this.setData({ prizes: this.data.prizes.concat([{ name: "", quantity: "1" }]) });
  },

  removePrize(e) {
    const index = Number(e.currentTarget.dataset.index);
    if (this.data.prizes.length <= 1) return;
    const prizes = this.data.prizes.slice();
    prizes.splice(index, 1);
    this.setData({ prizes });
  },

  onRuleChange(e) {
    this.setData({ ruleIndex: Number(e.detail.value) });
  },

  onHostSwitch(e) {
    this.setData({ hostEligible: Boolean(e.detail.value) });
  },

  async submit() {
    if (this.data.submitting) return;
    const title = this.data.title.trim();
    if (!title) {
      ui.toast("请先填写活动名称");
      return;
    }
    if (format.charLength(title) > 40) {
      ui.toast("活动名称最多 40 个字符");
      return;
    }
    const prizes = [];
    for (let i = 0; i < this.data.prizes.length; i += 1) {
      const item = this.data.prizes[i];
      const name = String(item.name || "").trim();
      const qty = Number(item.quantity);
      if (!name) {
        ui.toast(`第 ${i + 1} 项奖品还没有名称`);
        return;
      }
      if (!Number.isInteger(qty) || qty < 1 || qty > 999) {
        ui.toast(`第 ${i + 1} 项奖品的数量应为 1–999 的整数`);
        return;
      }
      prizes.push({ name, quantity: qty, description: "" });
    }
    const rule = this.data.ruleOptions[this.data.ruleIndex];
    this.setData({ submitting: true });
    let createdRoom = null;
    try {
      const created = await api.request("/api/rooms", {
        method: "POST",
        data: { title, prizes, settings: { ruleType: rule.value, hostEligible: this.data.hostEligible } }
      });
      createdRoom = created.room;
      await api.request(`/api/rooms/${createdRoom.id}/open`, { method: "POST" });
      ui.toast("活动已创建并开放入场", "success");
      wx.redirectTo({ url: `/pages/host/console/console?roomId=${createdRoom.id}` });
    } catch (err) {
      this.setData({ submitting: false });
      if (createdRoom) {
        ui.toast("房间已创建，请到主持台开放入场");
        wx.redirectTo({ url: `/pages/host/console/console?roomId=${createdRoom.id}` });
      } else {
        ui.toast(err.message || "创建失败，请重试");
      }
    }
  }
});
