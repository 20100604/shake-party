const config = require("../config");

const TOKEN_KEY = "sp_token";
const USER_KEY = "sp_user";

function getToken() {
  return wx.getStorageSync(TOKEN_KEY) || "";
}

function setSession(token, user) {
  wx.setStorageSync(TOKEN_KEY, token);
  wx.setStorageSync(USER_KEY, user);
}

function saveUser(user) {
  wx.setStorageSync(USER_KEY, user);
}

function getUser() {
  return wx.getStorageSync(USER_KEY) || null;
}

function clearSession() {
  wx.removeStorageSync(TOKEN_KEY);
  wx.removeStorageSync(USER_KEY);
  try {
    if (typeof getApp === "function") {
      const app = getApp();
      if (app && app.globalData) app.globalData.user = null;
    }
  } catch (e) {
    // ignore
  }
}

function request(path, options) {
  const opts = options || {};
  const method = opts.method || "GET";
  const auth = opts.auth !== false;
  return new Promise((resolve, reject) => {
    const header = { "content-type": "application/json" };
    if (auth && getToken()) header.Authorization = `Bearer ${getToken()}`;
    wx.request({
      url: config.apiBase + path,
      method,
      data: opts.data === undefined ? {} : opts.data,
      header,
      timeout: config.requestTimeout || 15000,
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data || {});
          return;
        }
        const payload = (res.data && res.data.error) || {};
        const err = new Error(payload.message || `请求失败（${res.statusCode}）`);
        err.code = payload.code || "HTTP_ERROR";
        err.status = res.statusCode;
        err.details = payload.details;
        if (res.statusCode === 401 && auth) clearSession();
        reject(err);
      },
      fail() {
        const err = new Error("网络连接失败，请确认服务已启动");
        err.code = "NETWORK_ERROR";
        reject(err);
      }
    });
  });
}

module.exports = {
  request,
  getToken,
  setSession,
  saveUser,
  getUser,
  clearSession
};
