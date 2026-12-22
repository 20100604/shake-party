function toast(title, icon) {
  wx.showToast({
    title: String(title || "").slice(0, 26),
    icon: icon || "none",
    duration: 2200
  });
}

function confirm(options) {
  const opts = typeof options === "string" ? { content: options } : (options || {});
  return new Promise((resolve) => {
    wx.showModal({
      title: opts.title || "请确认",
      content: opts.content || "",
      confirmText: opts.confirmText || "确定",
      cancelText: opts.cancelText || "取消",
      confirmColor: opts.confirmColor || "#EC6F55",
      success(res) {
        resolve(Boolean(res.confirm));
      },
      fail() {
        resolve(false);
      }
    });
  });
}

function prompt(options) {
  const opts = options || {};
  return new Promise((resolve) => {
    wx.showModal({
      title: opts.title || "请输入",
      editable: true,
      placeholderText: opts.placeholder || "",
      content: opts.content || "",
      confirmText: opts.confirmText || "确定",
      cancelText: "取消",
      confirmColor: "#B94D37",
      success(res) {
        resolve(res.confirm ? String(res.content || "").trim() : null);
      },
      fail() {
        resolve(null);
      }
    });
  });
}

function copy(text, label) {
  wx.setClipboardData({
    data: String(text),
    success() {
      toast(label || "已复制", "success");
    }
  });
}

module.exports = { toast, confirm, prompt, copy };
