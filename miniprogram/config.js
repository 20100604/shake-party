/**
 * 小程序端配置。
 *
 * 本地联调：
 *   - 保持 devLogin: true，服务端也保持 DEV_MODE=true。
 *   - 微信开发者工具右上角「详情 → 本地设置」勾选「不校验合法域名…」。
 *   - 模拟器可直接访问 127.0.0.1；真机预览请把 apiBase 改为电脑局域网 IP。
 *
 * 正式上线：
 *   - 把 apiBase 改为已备案的 HTTPS 域名，服务端 DEV_MODE=false，并填写 AppID。
 *   - 把 devLogin 改为 false，使用 wx.login + 服务端 code2Session。
 *   - 在微信公众平台配置 request / uploadFile / downloadFile 合法域名与 socket 合法域名。
 */
module.exports = {
  apiBase: "http://127.0.0.1:3000",
  devLogin: true,
  requestTimeout: 15000
};
