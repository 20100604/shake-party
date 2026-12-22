const auth = require("./utils/auth");
const { toast } = require("./utils/ui");
const api = require("./utils/api");

App({
  globalData: {
    user: null,
    clockOffset: 0,
    loginError: null
  },

  onLaunch() {
    this._loginPromise = null;
  },

  /**
   * 页面在 onLoad / onShow 中调用，保证只登录一次。
   * 返回 Promise<user>；失败时抛出带 code / status 的 Error。
   */
  ensureUser() {
    if (this.globalData.user && api.getToken()) return Promise.resolve(this.globalData.user);
    if (!this._loginPromise) {
      this._loginPromise = auth
        .ensureLogin()
        .then((user) => {
          this.globalData.user = user;
          this.globalData.loginError = null;
          return user;
        })
        .catch((err) => {
          this.globalData.loginError = err;
          this._loginPromise = null;
          throw err;
        });
    }
    return this._loginPromise;
  },

  setUser(user) {
    this.globalData.user = user;
    auth.saveUser(user);
  },

  showError(err) {
    const message = (err && err.message) || "操作失败，请重试";
    toast(message, "none");
  }
});
