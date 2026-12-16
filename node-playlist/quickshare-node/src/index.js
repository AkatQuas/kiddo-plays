#!/usr/bin/env node
import { createApp } from "./app.js";
import { discoverLanIp } from "./lan.js";
import { loadSettings } from "./settings.js";

async function main() {
  const settings = await loadSettings();
  const app = await createApp(settings);
  const localIp = await discoverLanIp();

  console.log("局域网文件共享服务器启动中...");
  console.log(`数据目录: ${settings.dataDir}`);
  console.log(`上传上限: ${settings.maxUploadMb}MB`);
  console.log(`本地访问: http://localhost:${settings.port}`);
  console.log(`局域网访问: http://${localIp}:${settings.port}`);
  console.log("其他设备可以通过局域网 IP 访问");
  console.log("按 Ctrl+C 停止服务器");

  app.listen(settings.port, settings.host);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
