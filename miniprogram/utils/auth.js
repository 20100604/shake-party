const config = require("../config");
const api = require("./api");

function makeDevId() {
  let id = wx.getStorageSync("sp_devId");
  if (!id) {
    const random = Math.random().toString(16).slice(2) + Date.now().toString(16);
    id = ("mp" + random).slice(0, 22);
    wx.setStorageSync("sp_devId", id);
  }
  return id;
}

function wxLoginCode() {
  return new Promise((resolve, reject) => {
    wx.login({
      success(res) {
        if (res.code) resolve(res.code);
        else reject(new Error("微信登录失败，请重试"));
      },
      fail() {
        reject(new Error("微信登录失败，请重试"));
      }
    });
  });
}

async function login() {
  let data;
  if (config.devLogin) {
    data = await api.request("/api/auth/dev-login", {
      method: "POST",
      auth: false,
      data: { devId: makeDevId() }
    });
  } else {
    const code = await wxLoginCode();
    data = await api.request("/api/auth/wx-login", {
      method: "POST",
      auth: false,
      data: { code }
    });
  }
  api.setSession(data.token, data.user);
  return data.user;
}

async function ensureLogin() {
  if (api.getToken()) {
    try {
      const me = await api.request("/api/me");
      api.saveUser(me.user);
      return me.user;
    } catch (err) {
      if (err.status !== 401) throw err;
      api.clearSession();
    }
  }
  return login();
}

function saveUser(user) {
  api.saveUser(user);
}

module.exports = { ensureLogin, login, saveUser };
