import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { notifyWebUiReady } from "./native";
import { initTheme } from "./lib/theme";
import "./styles.css";

initTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// 原生 App 里通知启动成功：热更新包若在 20 秒内没有回报就绪，原生会自动回退内置界面
setTimeout(() => void notifyWebUiReady(), 0);

// PWA：生产构建下注册 Service Worker，缓存应用壳供离线打开
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* 注册失败不影响正常使用 */
    });
  });
}
