import { createApp } from "./app.js";

const app = createApp();

try {
  const address = await app.listen();
  console.log("");
  console.log("  摇摇派对 MVP 已启动");
  console.log(`  本地演示：${app.config.publicBaseUrl}/demo/`);
  console.log(`  健康检查：${address.url}/api/health`);
  console.log(`  运行模式：${app.config.devMode ? "开发模式（演示登录 / 演示二维码）" : "微信模式"} · ${app.config.wechat.enabled ? "已配置微信接口" : "未配置微信接口"}`);
  console.log("  按 Ctrl+C 停止服务");
  console.log("");
} catch (err) {
  console.error("启动失败：", err.message);
  process.exitCode = 1;
}

async function shutdown() {
  try {
    await app.close();
  } catch (err) {
    console.error("关闭出错：", err.message);
  }
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
