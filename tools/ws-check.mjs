// 临时脚本：验证 WS 能连上、能收到广播（用 Node 内置 WebSocket）
const base = process.env.BASE ?? "http://127.0.0.1:3000";
const username = process.env.USER_NAME ?? "etoe";
const password = process.env.PASS_WORD ?? "etoe12345";
const login = await fetch(`${base}/api/v1/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username, password, device: { name: "ws-test", platform: "windows" } }),
});
const data = await login.json();
const token = data.device?.token;
if (!token) {
  console.error("登录失败", data);
  process.exit(1);
}

const wsUrl = base.replace(/^http/, "ws") + "/api/v1/ws?token=" + token;
const seen = [];
const ws = new WebSocket(wsUrl);
ws.addEventListener("open", () => console.log("connected"));
ws.addEventListener("message", (e) => {
  seen.push(e.data);
  console.log("recv", e.data);
});
ws.addEventListener("close", (e) => console.log("closed", e.code));

await new Promise((r) => setTimeout(r, 800));
const created = await fetch(`${base}/api/v1/tasks`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
  body: JSON.stringify({ title: "ws 测试任务", kind: "once" }),
});
const task = await created.json();
await new Promise((r) => setTimeout(r, 800));
await fetch(`${base}/api/v1/tasks/${task.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
ws.close();

console.log(seen.length >= 2 ? "✓ 收到初始版本 + 一次广播" : `✗ 只收到 ${seen.length} 条`);
process.exit(seen.length >= 2 ? 0 : 1);
