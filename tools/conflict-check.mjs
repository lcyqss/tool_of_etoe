// 临时脚本：验证 If-Match 冲突
const base = "http://127.0.0.1:3000";
const login = await fetch(`${base}/api/v1/auth/login`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ username: "etoe", password: "etoe12345" }),
});
const cookie = login.headers.getSetCookie?.().map((c) => c.split(";")[0]).join("; ") ?? "";
const h = { "Content-Type": "application/json", Cookie: cookie };

const created = await (await fetch(`${base}/api/v1/tasks`, {
  method: "POST",
  headers: h,
  body: JSON.stringify({ title: "冲突测试", kind: "once" }),
})).json();
console.log("初始 version =", created.version);

const ok = await fetch(`${base}/api/v1/tasks/${created.id}`, {
  method: "PATCH",
  headers: { ...h, "If-Match": String(created.version) },
  body: JSON.stringify({ title: "A 改过" }),
});
const okBody = await ok.json();
console.log("带当前版本:", ok.status, "→ 新 version =", okBody.version);

const conflict = await fetch(`${base}/api/v1/tasks/${created.id}`, {
  method: "PATCH",
  headers: { ...h, "If-Match": String(created.version) },
  body: JSON.stringify({ title: "B 改过" }),
});
console.log("带旧版本:", conflict.status, "(期望 409)");

const force = await fetch(`${base}/api/v1/tasks/${created.id}`, {
  method: "PATCH",
  headers: h,
  body: JSON.stringify({ title: "B 覆盖" }),
});
const forceBody = await force.json();
console.log("不带 If-Match:", force.status, "title =", forceBody.title);

await fetch(`${base}/api/v1/tasks/${created.id}`, { method: "DELETE", headers: h });
console.log(ok.status === 200 && conflict.status === 409 && force.status === 200 ? "✓ 冲突逻辑正确" : "✗ 行为不符");
