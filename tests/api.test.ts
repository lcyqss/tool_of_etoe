/**
 * API 回归测试：临时 SQLite + 随机端口启动真实 API 进程，用 fetch 走完整 HTTP 链路。
 *
 *   pnpm test
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { totpCode } from "../apps/api/src/totp.ts";
import { localDate, zonedToUtc } from "../apps/api/src/time.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

interface Resp {
  status: number;
  data: any;
  text: string;
  headers: Headers;
}

class Client {
  cookie = "";
  bearer: string | null = null;

  async raw(
    method: string,
    p: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Resp> {
    const h: Record<string, string> = { ...headers };
    if (body !== undefined) h["Content-Type"] = "application/json";
    if (this.cookie) h.Cookie = this.cookie;
    if (this.bearer) h.Authorization = `Bearer ${this.bearer}`;
    const res = await fetch(`${baseUrl}/api/v1${p}`, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const pair = sc.split(";")[0].trim();
      if (pair === "sid=") this.cookie = "";
      else if (pair.startsWith("sid=")) this.cookie = pair;
    }
    const text = await res.text();
    let data: any = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    return { status: res.status, data, text, headers: res.headers };
  }

  get(p: string, headers?: Record<string, string>) {
    return this.raw("GET", p, undefined, headers);
  }
  post(p: string, body: unknown = {}, headers?: Record<string, string>) {
    return this.raw("POST", p, body, headers);
  }
  patch(p: string, body: unknown = {}, headers?: Record<string, string>) {
    return this.raw("PATCH", p, body, headers);
  }
  delete(p: string, headers?: Record<string, string>) {
    return this.raw("DELETE", p, undefined, headers);
  }
}

let proc: ChildProcess;
let baseUrl = "";
let tmpDir = "";
let logs = "";
let admin: Client;
let alice: Client;

function addDays(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as net.AddressInfo;
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

async function createTask(client: Client, body: Record<string, unknown>): Promise<any> {
  const r = await client.post("/tasks", body);
  assert.equal(r.status, 201, `创建任务失败: ${r.text}`);
  return r.data;
}

async function bootstrap(client: Client): Promise<any> {
  const r = await client.get("/bootstrap");
  assert.equal(r.status, 200, `bootstrap 失败: ${r.text}`);
  return r.data;
}

async function findInstance(client: Client, taskId: number): Promise<any> {
  const boot = await bootstrap(client);
  const found = boot.instances.items.find((i: any) => i.taskId === taskId);
  assert.ok(found, `未找到任务 ${taskId} 的实例`);
  return found;
}

before(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), "etoe-test-"));
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;
  const apiEntry = path.join(root, "apps/api/src/index.ts");
  proc = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", apiEntry], {
    cwd: root,
    env: {
      ...process.env,
      ETOE_DB: path.join(tmpDir, "app.db"),
      ETOE_BACKUP_DIR: path.join(tmpDir, "backup"),
      PORT: String(port),
      HOST: "127.0.0.1",
      ETOE_TRUST_PROXY: "0",
      // 测试里把 Webhook 重试退避与 worker 间隔缩短到毫秒级
      ETOE_WEBHOOK_RETRY_BASE_MS: "20",
      ETOE_WEBHOOK_WORKER_MS: "30",
      ETOE_CALENDAR_ALLOW_PRIVATE: "1",
      ETOE_AI_ALLOW_PRIVATE: "1",
      ETOE_TRASH_WORKER_MS: "150",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout?.on("data", (d) => (logs += d.toString()));
  proc.stderr?.on("data", (d) => (logs += d.toString()));

  const deadline = Date.now() + 15_000;
  let up = false;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/health`);
      if (res.ok) {
        up = true;
        break;
      }
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!up) throw new Error(`API 未能在 15 秒内启动：\n${logs}`);

  admin = new Client();
  const setup = await admin.post("/auth/setup", { username: "admin", password: "password123" });
  assert.equal(setup.status, 201, `初始化管理员失败: ${setup.text}`);

  const created = await admin.post("/admin/users", {
    username: "alice",
    password: "password123",
    role: "member",
  });
  assert.equal(created.status, 201, `创建 alice 失败: ${created.text}`);
  alice = new Client();
  const login = await alice.post("/auth/login", { username: "alice", password: "password123" });
  assert.equal(login.status, 200, `alice 登录失败: ${login.text}`);
} );

test("自助注销账号：校验用户名与密码并清空全部数据", async () => {
  const created = await admin.post("/admin/users", {
    username: "deleteuser",
    password: "password123",
    role: "member",
  });
  assert.equal(created.status, 201, created.text);
  const u = new Client();
  const login = await u.post("/auth/login", {
    username: "deleteuser",
    password: "password123",
    device: { name: "Android 注销测试", platform: "android" },
  });
  assert.equal(login.status, 200, login.text);
  u.bearer = login.data.device.token;
  assert.equal((await u.post("/projects", { name: "注销测试项目", color: "#336699" })).status, 201);
  assert.equal((await u.post("/tasks", { title: "注销测试任务", startDate: "2026-12-22" })).status, 201);
  assert.equal((await u.post("/auth/account/delete", { password: "wrong", confirm: "deleteuser" })).status, 400);
  assert.equal((await u.post("/auth/account/delete", { password: "password123", confirm: "wrong" })).status, 400);
  const ok = await u.post("/auth/account/delete", { password: "password123", confirm: "deleteuser" });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await new Client().post("/auth/login", { username: "deleteuser", password: "password123" })).status, 401);
  assert.equal((await u.get("/auth/me")).status, 401);
});

test("标签重命名与删除：批量更新未归档任务并去重", async () => {
  const created = await admin.post("/admin/users", {
    username: "taguser",
    password: "password123",
    role: "member",
  });
  assert.equal(created.status, 201, created.text);
  const u = new Client();
  const login = await u.post("/auth/login", {
    username: "taguser",
    password: "password123",
    device: { name: "标签测试设备", platform: "android" },
  });
  assert.equal(login.status, 200, login.text);
  u.bearer = login.data.device.token;
  const today = localDate("Asia/Shanghai");
  const mk = async (title: string, tags: string[], kind = "once") => {
    const r = await u.post("/tasks", {
      title,
      startDate: today,
      tags,
      ...(kind === "recurring" ? { kind: "recurring", rrule: { type: "daily", interval: 1 } } : {}),
    });
    assert.equal(r.status, 201, r.text);
    return r.data.id as number;
  };
  const t1 = await mk("标签任务A", ["alpha", "beta"]);
  const t2 = await mk("标签任务B", ["alpha"], "recurring");
  const t3 = await mk("标签任务C", ["alpha"]);
  assert.equal((await u.post(`/tasks/${t2}/pause`, {})).status, 200);
  assert.equal((await u.delete(`/tasks/${t3}`)).status, 200);
  assert.equal((await u.post("/tags/rename", { from: "", to: "x" })).status, 400);
  assert.equal((await u.post("/tags/rename", { from: "alpha", to: "" })).status, 400);
  const renamed = await u.post("/tags/rename", { from: "#alpha", to: "gamma" });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(renamed.data.updated, 2);
  const boot = await u.get("/bootstrap");
  const byId = new Map(boot.data.tasks.map((t: any) => [t.id, t]));
  assert.deepEqual(byId.get(t1).tags, ["gamma", "beta"]);
  assert.deepEqual(byId.get(t2).tags, ["gamma"]);
  assert.deepEqual(byId.get(t3).tags, ["alpha"]);
  const merged = await u.post("/tags/rename", { from: "gamma", to: "beta" });
  assert.equal(merged.status, 200, merged.text);
  assert.deepEqual((await u.get("/bootstrap")).data.tasks.find((t: any) => t.id === t1).tags, ["beta"]);
  const deleted = await u.post("/tags/delete", { name: "beta" });
  assert.equal(deleted.status, 200, deleted.text);
  const after = await u.get("/bootstrap");
  assert.deepEqual(after.data.tasks.find((t: any) => t.id === t1).tags, []);
  assert.deepEqual(after.data.tasks.find((t: any) => t.id === t2).tags, []);
  assert.equal((await u.post("/tags/delete", { name: "" })).status, 400);
  const cleanup = await admin.delete(`/admin/users/${created.data.id}`);
  assert.equal(cleanup.status, 200, cleanup.text);
});

after(async () => {
  try {
    proc?.kill();
  } catch {
    /* 忽略 */
  }
  // Windows 上进程退出后文件句柄释放略有延迟
  await new Promise((r) => setTimeout(r, 400));
  try {
    await rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* 临时目录清不掉不影响测试结果 */
  }
});

test("健康检查、初始化与登录限流", async () => {
  const h = await admin.get("/health");
  assert.equal(h.status, 200);
  assert.equal(h.data.ok, true);
  assert.equal(h.data.initialized, true);
  assert.ok(typeof h.data.planVersion === "number");
  // 没有备份时 health 明确标记异常
  assert.equal(h.data.backup.ok, false);
  assert.equal(h.data.backup.stale, true);
  // 放入一份新备份后应变为正常
  const backupDir = path.join(tmpDir, "backup");
  mkdirSync(backupDir, { recursive: true });
  writeFileSync(path.join(backupDir, "app-2026-12-20.db"), "backup");
  const hb = await admin.get("/health");
  assert.equal(hb.data.backup.ok, true);
  assert.equal(hb.data.backup.count, 1);

  const again = await new Client().post("/auth/setup", { username: "other", password: "password123" });
  assert.equal(again.status, 409);
  assert.equal(again.data.error.code, "SETUP_DONE");

  const me = await admin.get("/auth/me");
  assert.equal(me.status, 200);
  assert.equal(me.data.user.username, "admin");
  assert.equal(me.data.user.role, "admin");

  const bad = await new Client().post("/auth/login", { username: "admin", password: "wrong-password" });
  assert.equal(bad.status, 401);

  // 连续 5 次失败后第 6 次直接被限流（5 次 / 15 分钟）
  const brute = new Client();
  for (let i = 0; i < 5; i++) {
    const r = await brute.post("/auth/login", { username: "lockme", password: "wrong-password" });
    assert.equal(r.status, 401);
  }
  const locked = await brute.post("/auth/login", { username: "lockme", password: "wrong-password" });
  assert.equal(locked.status, 429);
  assert.equal(locked.data.error.code, "TOO_MANY_ATTEMPTS");
});

test("管理员权限与用户隔离", async () => {
  const forbidden = await alice.get("/admin/users");
  assert.equal(forbidden.status, 403);

  const dup = await admin.post("/admin/users", { username: "alice", password: "password123" });
  assert.equal(dup.status, 409);

  const users = await admin.get("/admin/users");
  assert.equal(users.status, 200);
  assert.deepEqual(
    users.data.items.map((u: any) => u.username),
    ["admin", "alice"],
  );
});

test("设置白名单校验、立即生效与按用户隔离的 planVersion", async () => {
  const adminBoot = await bootstrap(admin);
  const aliceBoot = await bootstrap(alice);
  const vAdmin = adminBoot.planVersion as number;
  const vAlice = aliceBoot.planVersion as number;

  // 非法设置一律 400，不能写坏数据库
  const badPatches: Record<string, unknown>[] = [
    { unknownKey: 1 },
    { snoozeOptions: [] },
    { snoozeOptions: [0] },
    { snoozeOptions: [10, 20, 30, 40] },
    { quietHours: { from: "25:00" } },
    { quietHours: "not-object" },
    { overduePromptDays: 0 },
    { overduePromptDays: 31 },
    { overdueNudge: { offsets: [0] } },
    { overdueNudge: { offsets: [1, 2, 3, 4] } },
    { allDayRemindAt: "9:00" },
    { muteUntil: "not-a-date" },
  ];
  for (const patch of badPatches) {
    const r = await alice.patch("/settings", patch);
    assert.equal(r.status, 400, `应该拒绝非法设置 ${JSON.stringify(patch)}，实际 ${r.status} ${r.text}`);
  }

  const patched = await alice.patch("/settings", {
    snoozeOptions: [15, 15, 30],
    overduePromptDays: 5,
    quietHours: { from: "22:30" },
  });
  assert.equal(patched.status, 200, patched.text);
  assert.deepEqual(patched.data.snoozeOptions, [15, 30]);
  assert.equal(patched.data.overduePromptDays, 5);
  assert.equal(patched.data.quietHours.from, "22:30");
  assert.equal(patched.data.quietHours.enabled, true);
  assert.equal(patched.data.quietHours.to, "07:30");

  // 改设置会让自己的 planVersion 递增并推给设备
  const aliceBoot2 = await bootstrap(alice);
  assert.ok(aliceBoot2.planVersion > vAlice);
  // 另一个用户不受影响（版本号按用户隔离）
  const adminBoot2 = await bootstrap(admin);
  assert.equal(adminBoot2.planVersion, vAdmin);

  // allDayRemindAt 真正作用于实例生成：没有 dueTime/remindAt 的任务按新时刻生成
  const setTime = await admin.patch("/settings", { allDayRemindAt: "07:15" });
  assert.equal(setTime.status, 200);
  assert.equal(setTime.data.allDayRemindAt, "07:15");
  const today = (await bootstrap(admin)).today as string;
  const task = await createTask(admin, { title: "默认全天时刻", startDate: today });
  const inst = await findInstance(admin, task.id);
  const expected = new Date(`${today}T07:15:00+08:00`).toISOString();
  assert.equal(inst.dueAt, expected);

  // /plan 的 client 下发早间汇总/晚间复盘的开关与时间
  const digestPatch = await admin.patch("/settings", {
    digestMorning: { enabled: false, time: "08:05" },
    digestEvening: { enabled: true, time: "22:10" },
  });
  assert.equal(digestPatch.status, 200);
  const planRes = await admin.get("/plan");
  assert.equal(planRes.status, 200);
  assert.deepEqual(planRes.data.client.digestMorning, { enabled: false, time: "08:05" });
  assert.deepEqual(planRes.data.client.digestEvening, { enabled: true, time: "22:10" });
  assert.deepEqual(planRes.data.client.snoozeOptions, [10, 30, 60]);
  assert.equal(planRes.data.client.snoozeMinutes, 10);

  // 全局静默截止时刻随 /plan 下发；设为 null 表示取消
  const muteUntil = "2026-12-31T12:00:00.000Z";
  assert.equal((await admin.patch("/settings", { muteUntil })).status, 200);
  assert.equal((await admin.get("/plan")).data.client.muteUntil, muteUntil);
  assert.equal((await admin.patch("/settings", { muteUntil: null })).status, 200);
  assert.equal((await admin.get("/plan")).data.client.muteUntil, null);
});

test("时区策略：切换 IANA 时区、重排待办墙钟时间并保留历史", async () => {
  const created = await admin.post("/admin/users", {
    username: "tzuser",
    password: "password123",
    role: "member",
  });
  assert.equal(created.status, 201);
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  const boot0 = await bootstrap(c);
  assert.equal(boot0.user.timezone, "Asia/Shanghai");
  const today = boot0.today as string;
  const tomorrow = addDays(today, 1);

  // 普通待办 / 只改这一次改成 15:30 的待办 / 已完成历史各一条
  const normal = await createTask(c, { title: "普通待办", startDate: today, dueTime: "09:00" });
  const customTask = await createTask(c, { title: "自定义时刻", startDate: tomorrow, dueTime: "09:00" });
  const instCustom = await findInstance(c, customTask.id);
  const customPatch = await c.patch(`/instances/${instCustom.id}`, {
    dueDate: tomorrow,
    dueAt: zonedToUtc(tomorrow, "15:30", "Asia/Shanghai"),
  });
  assert.equal(customPatch.status, 200, customPatch.text);
  const doneTask = await createTask(c, { title: "已完成历史", startDate: today, dueTime: "10:00" });
  const instDone = await findInstance(c, doneTask.id);
  assert.equal((await c.post(`/instances/${instDone.id}/done`, { by: "web" })).status, 200);
  const doneDueAt = (await findInstance(c, doneTask.id)).dueAt;

  // 校验非法时区与未登录
  assert.equal((await c.patch("/auth/timezone", { timezone: "Not/AZone" })).status, 400);
  assert.equal((await c.patch("/auth/timezone", {})).status, 400);
  assert.equal((await c.patch("/auth/timezone", { timezone: "x".repeat(65) })).status, 400);
  assert.equal((await new Client().patch("/auth/timezone", { timezone: "UTC" })).status, 401);

  const beforeVersion = (await bootstrap(c)).planVersion;
  const changed = await c.patch("/auth/timezone", { timezone: "America/Los_Angeles" });
  assert.equal(changed.status, 200, changed.text);
  assert.equal(changed.data.changed, true);
  assert.equal(changed.data.timezone, "America/Los_Angeles");
  assert.ok(changed.data.updatedInstances >= 2, `应重排未完成实例: ${changed.text}`);

  assert.equal((await c.get("/auth/me")).data.user.timezone, "America/Los_Angeles");
  const boot1 = await bootstrap(c);
  assert.ok(boot1.planVersion > beforeVersion);
  assert.equal(boot1.user.timezone, "America/Los_Angeles");
  assert.equal(boot1.today, localDate("America/Los_Angeles"));
  const clockIn = (iso: string, tz: string) =>
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  const normalAfter = boot1.instances.items.find((i: any) => i.taskId === normal.id && i.dueDate === today);
  assert.equal(clockIn(normalAfter.dueAt, "America/Los_Angeles"), "09:00");
  const customAfter = boot1.instances.items.find(
    (i: any) => i.taskId === customTask.id && i.dueDate === tomorrow,
  );
  assert.equal(clockIn(customAfter.dueAt, "America/Los_Angeles"), "15:30");
  const doneAfter = boot1.instances.items.find((i: any) => i.taskId === doneTask.id);
  assert.equal(new Date(doneAfter.dueAt).toISOString(), new Date(doneDueAt).toISOString());

  // 切到同一时区是幂等的
  const same = await c.patch("/auth/timezone", { timezone: "America/Los_Angeles" });
  assert.equal(same.status, 200);
  assert.equal(same.data.changed, false);
  assert.equal(same.data.updatedInstances, 0);

  // 导出包含时区；覆盖导入可恢复备份里的时区
  const exported = await c.get("/export.json");
  assert.equal(exported.data.user.timezone, "America/Los_Angeles");
  assert.equal((await c.patch("/auth/timezone", { timezone: "Asia/Tokyo" })).status, 200);
  assert.equal((await c.post("/import", { confirm: "tzuser", data: exported.data })).status, 200);
  assert.equal((await c.get("/auth/me")).data.user.timezone, "America/Los_Angeles");
});

test("日历区间查询：返回区间实例与被改期离开的待办，校验范围", async () => {
  // 复用上一个时区用例创建的用户，避免超过默认 5 人上限
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  const boot = await bootstrap(c);
  const today = boot.today as string;
  const tomorrow = addDays(today, 1);
  const to = addDays(today, 10);
  const task = await createTask(c, {
    title: "日历任务",
    kind: "recurring",
    startDate: today,
    dueTime: "08:30",
    rrule: { type: "daily", interval: 1 },
  });
  const todayInst = await findInstance(c, task.id);
  assert.equal((await c.post(`/instances/${todayInst.id}/done`, { by: "web" })).status, 200);

  const res = await c.get(`/calendar?from=${today}&to=${to}`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.data.from, today);
  assert.equal(res.data.to, to);
  assert.equal(res.data.today, today);
  assert.ok(res.data.items.some((i: any) => i.taskId === task.id && i.dueDate === today && i.status === "done"));

  // 校验范围与未登录
  assert.equal((await c.get(`/calendar?from=${today}`)).status, 400);
  assert.equal((await c.get(`/calendar?from=${today}&to=${addDays(today, -1)}`)).status, 400);
  assert.equal((await c.get(`/calendar?from=${today}&to=${addDays(today, 63)}`)).status, 400);
  assert.equal((await new Client().get(`/calendar?from=${today}&to=${to}`)).status, 401);

  // 把明天那次挪到区间外（仍待办）：接口仍要带回来，客户端据此知道明天那次已经挪走
  const pendingBoot = await bootstrap(c);
  const pending = pendingBoot.instances.items.find(
    (i: any) => i.taskId === task.id && i.dueDate === tomorrow,
  );
  assert.ok(pending, "应存在明天的待办实例");
  const movedTo = addDays(today, 20);
  const patch = await c.patch(`/instances/${pending.id}`, { dueDate: movedTo });
  assert.equal(patch.status, 200, patch.text);
  const after = await c.get(`/calendar?from=${today}&to=${to}`);
  assert.equal(after.status, 200);
  const moved = after.data.items.find((i: any) => i.id === pending.id);
  assert.ok(moved, "被改期离开区间的待办实例也应返回");
  assert.equal(moved.dueDate, movedTo);
  assert.ok(moved.movedFrom.includes(tomorrow));
});

test("目标任务 CRUD、项目解绑与周/月复盘报告", async () => {
  // 复用 tzuser，避免新增用户超过默认上限
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  const today = (await bootstrap(c)).today as string;
  const proj = await c.post("/projects", { name: "目标项目", color: "#123456" });
  assert.equal(proj.status, 201);
  const created = await c.post("/goals", {
    title: "读完 10 本书",
    notes: "每天 20 页",
    targetValue: 10,
    currentValue: 2,
    unit: "本",
    dueDate: addDays(today, 5),
    projectId: proj.data.id,
  });
  assert.equal(created.status, 201, created.text);
  const goal = created.data;
  assert.equal(goal.title, "读完 10 本书");
  assert.equal(goal.targetValue, 10);
  assert.equal(goal.currentValue, 2);
  assert.equal(goal.unit, "本");
  assert.equal(goal.projectId, proj.data.id);
  assert.equal(goal.status, "active");

  // 校验与越权
  assert.equal((await c.post("/goals", { title: "" })).status, 400);
  assert.equal((await c.post("/goals", { title: "坏目标", targetValue: 0 })).status, 400);
  assert.equal((await c.post("/goals", { title: "坏项目", projectId: 999999 })).status, 400);
  assert.equal((await admin.patch(`/goals/${goal.id}`, { currentValue: 9 })).status, 404);
  assert.equal((await new Client().get("/goals")).status, 401);

  const updated = await c.patch(`/goals/${goal.id}`, { currentValue: 5, unit: "册" });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.data.currentValue, 5);
  assert.equal(updated.data.unit, "册");
  const done = await c.patch(`/goals/${goal.id}`, { status: "done" });
  assert.equal(done.status, 200);
  assert.equal(done.data.status, "done");
  assert.ok(done.data.completedAt);
  const reopened = await c.patch(`/goals/${goal.id}`, { status: "active" });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.data.status, "active");
  assert.equal(reopened.data.completedAt, null);

  // 删除项目会解绑目标，不删目标
  assert.equal((await c.delete(`/projects/${proj.data.id}`)).status, 200);
  const goalsAfter = await c.get("/goals");
  assert.equal(goalsAfter.status, 200);
  assert.equal(goalsAfter.data.items.find((g: any) => g.id === goal.id)?.projectId, null);

  // 目标参与复盘报告；删除目标后消失
  const review = await c.get(`/review?from=${today}&to=${today}`);
  assert.equal(review.status, 200, review.text);
  assert.equal(review.data.days, 1);
  assert.equal(review.data.daily.length, 1);
  assert.ok(review.data.summary.done >= 1, "今天应有已完成记录");
  assert.ok(review.data.goals.some((g: any) => g.id === goal.id && g.title === "读完 10 本书"));
  assert.ok(review.data.habits.some((h: any) => h.title === "日历任务" && h.total >= 1));
  assert.match(review.data.markdown, /# eToe 复盘报告/);
  assert.match(review.data.markdown, /## 目标任务/);
  assert.match(review.data.markdown, /读完 10 本书/);
  assert.match(review.data.markdown, /## 习惯 \/ 循环任务/);
  assert.match(review.data.markdown, /## 完成清单/);

  // 复盘范围与鉴权
  assert.equal((await c.get(`/review?from=${today}`)).status, 400);
  assert.equal((await c.get(`/review?from=${today}&to=${addDays(today, -1)}`)).status, 400);
  assert.equal((await c.get(`/review?from=${today}&to=${addDays(today, 367)}`)).status, 400);
  assert.equal((await new Client().get(`/review?from=${today}&to=${today}`)).status, 401);

  assert.equal((await c.delete(`/goals/${goal.id}`)).status, 200);
  assert.equal((await c.delete(`/goals/${goal.id}`)).status, 404);
  assert.ok(!(await c.get("/goals")).data.items.some((g: any) => g.id === goal.id));
});

test("专注计时记录：番茄/正计时、今日汇总、统计与用户隔离", async () => {
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  const boot = await bootstrap(c);
  const today = boot.today as string;
  const task = boot.tasks.find((t: any) => t.title === "日历任务");
  assert.ok(task, "应存在之前测试创建的循环任务");
  const started = new Date(Date.now() - 5_000).toISOString();
  const ended = new Date().toISOString();

  const s1 = await c.post("/focus/sessions", {
    taskId: task.id,
    mode: "pomodoro",
    targetMinutes: 25,
    startedAt: started,
    endedAt: ended,
    durationSeconds: 90,
  });
  assert.equal(s1.status, 201, s1.text);
  assert.equal(s1.data.title, "日历任务");
  assert.equal(s1.data.mode, "pomodoro");
  assert.equal(s1.data.targetMinutes, 25);
  assert.equal(s1.data.durationSeconds, 90);

  const s2 = await c.post("/focus/sessions", {
    title: "自由专注测试",
    mode: "stopwatch",
    startedAt: started,
    endedAt: ended,
    durationSeconds: 60,
  });
  assert.equal(s2.status, 201, s2.text);
  assert.equal(s2.data.title, "自由专注测试");
  assert.equal(s2.data.targetMinutes, null);

  // 校验
  assert.equal((await c.post("/focus/sessions", { mode: "bad" })).status, 400);
  assert.equal(
    (await c.post("/focus/sessions", { mode: "stopwatch", startedAt: started, endedAt: ended, durationSeconds: 0 }))
      .status,
    400,
  );
  assert.equal(
    (await c.post("/focus/sessions", { mode: "stopwatch", startedAt: "bad", endedAt: ended, durationSeconds: 10 }))
      .status,
    400,
  );
  assert.equal(
    (await c.post("/focus/sessions", { mode: "stopwatch", startedAt: ended, endedAt: started, durationSeconds: 10 }))
      .status,
    400,
  );
  assert.equal(
    (
      await c.post("/focus/sessions", {
        mode: "stopwatch",
        startedAt: started,
        endedAt: ended,
        durationSeconds: 10,
        taskId: 999999,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await c.post("/focus/sessions", {
        mode: "pomodoro",
        targetMinutes: 0,
        startedAt: started,
        endedAt: ended,
        durationSeconds: 10,
      })
    ).status,
    400,
  );

  // 用户隔离
  const sAdmin = await admin.post("/focus/sessions", {
    title: "管理员专注",
    mode: "stopwatch",
    startedAt: started,
    endedAt: ended,
    durationSeconds: 30,
  });
  assert.equal(sAdmin.status, 201);
  const range = await c.get(`/focus/sessions?from=${today}&to=${today}`);
  assert.equal(range.status, 200, range.text);
  assert.equal(range.data.totalSessions, 2);
  assert.equal(range.data.totalSeconds, 150);
  assert.ok(!range.data.sessions.some((s: any) => s.title === "管理员专注"));
  assert.equal((await c.get(`/focus/sessions?from=${today}&to=${addDays(today, -1)}`)).status, 400);
  assert.equal((await new Client().get("/focus/sessions")).status, 401);

  const stats = await c.get("/stats?days=7");
  assert.equal(stats.status, 200);
  assert.ok(stats.data.focusSeconds >= 150);
  assert.ok(stats.data.focusSessions >= 2);
});

test("时间块日程：CRUD、时间冲突校验、日历聚合与用户隔离", async () => {
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  const today = (await bootstrap(c)).today as string;
  const tomorrow = addDays(today, 1);

  const b1 = await c.post("/blocks", {
    title: "晨会",
    notes: "同步进度",
    date: today,
    startTime: "09:00",
    endTime: "10:30",
  });
  assert.equal(b1.status, 201, b1.text);
  assert.equal(b1.data.title, "晨会");
  assert.equal(b1.data.date, today);
  assert.equal(b1.data.startTime, "09:00");
  assert.equal(b1.data.endTime, "10:30");

  // 重叠冲突；首尾相接允许
  const conflict = await c.post("/blocks", {
    title: "冲突会议",
    date: today,
    startTime: "10:00",
    endTime: "11:00",
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.error.code, "BLOCK_CONFLICT");
  assert.match(conflict.data.error.message, /晨会/);
  const b2 = await c.post("/blocks", { title: "复盘", date: today, startTime: "10:30", endTime: "11:30" });
  assert.equal(b2.status, 201, b2.text);
  const b3 = await c.post("/blocks", { title: "明天晨会", date: tomorrow, startTime: "09:00", endTime: "10:30" });
  assert.equal(b3.status, 201, b3.text);

  // 校验
  assert.equal(
    (await c.post("/blocks", { title: "坏时间", date: today, startTime: "10:00", endTime: "10:00" })).status,
    400,
  );
  assert.equal((await c.post("/blocks", { title: "坏日期", date: "2026/12/01", startTime: "08:00", endTime: "09:00" })).status, 400);
  assert.equal((await c.post("/blocks", { title: "坏格式", date: today, startTime: "8:00", endTime: "09:00" })).status, 400);
  assert.equal((await c.post("/blocks", { title: "", date: today, startTime: "12:00", endTime: "13:00" })).status, 400);
  assert.equal(
    (await c.post("/blocks", { title: "坏项目", date: today, startTime: "12:00", endTime: "13:00", projectId: 999999 }))
      .status,
    400,
  );

  // 列表与日历聚合
  const list = await c.get(`/blocks?from=${today}&to=${today}`);
  assert.equal(list.status, 200, list.text);
  assert.deepEqual(
    list.data.blocks.map((b: any) => b.title),
    ["晨会", "复盘"],
  );
  const cal = await c.get(`/calendar?from=${today}&to=${tomorrow}`);
  assert.equal(cal.status, 200, cal.text);
  assert.equal(cal.data.blocks.length, 3);
  assert.equal(cal.data.blocks[0].title, "晨会");
  assert.equal((await new Client().get(`/blocks?from=${today}&to=${today}`)).status, 401);
  assert.equal((await c.get(`/blocks?from=${today}&to=${addDays(today, 367)}`)).status, 400);

  // 跨午夜时间块：结束早于开始表示次日结束；与次日/前一天跨夜块冲突都要拦截
  const d3 = addDays(today, 3);
  const d4 = addDays(today, 4);
  const d5 = addDays(today, 5);
  const night = await c.post("/blocks", { title: "夜间发布", date: d3, startTime: "23:00", endTime: "01:00" });
  assert.equal(night.status, 201, night.text);
  assert.equal(night.data.date, d3);
  assert.equal(night.data.startTime, "23:00");
  assert.equal(night.data.endTime, "01:00");
  const clashNext = await c.post("/blocks", { title: "次日冲突", date: d4, startTime: "00:30", endTime: "02:00" });
  assert.equal(clashNext.status, 409);
  assert.equal(clashNext.data.error.code, "BLOCK_CONFLICT");
  assert.match(clashNext.data.error.message, /夜间发布/);
  assert.match(clashNext.data.error.message, /次日/);
  const afterNight = await c.post("/blocks", { title: "次日早会", date: d4, startTime: "01:00", endTime: "02:00" });
  assert.equal(afterNight.status, 201, afterNight.text);
  const night2 = await c.post("/blocks", { title: "跨夜D", date: d4, startTime: "23:30", endTime: "00:30" });
  assert.equal(night2.status, 201, night2.text);
  const clashPrev = await c.post("/blocks", { title: "前一天冲突", date: d5, startTime: "00:00", endTime: "01:00" });
  assert.equal(clashPrev.status, 409);
  assert.match(clashPrev.data.error.message, /跨夜D/);

  // 区间首日应带上前一天跨午夜延续进来的时间块
  const nextDayList = await c.get(`/blocks?from=${d4}&to=${d4}`);
  assert.equal(nextDayList.status, 200, nextDayList.text);
  const d4Titles = nextDayList.data.blocks.map((b: any) => b.title);
  for (const title of ["夜间发布", "次日早会", "跨夜D"]) assert.ok(d4Titles.includes(title), `d4 应包含 ${title}`);
  const d4Cal = await c.get(`/calendar?from=${d4}&to=${d4}`);
  assert.equal(d4Cal.status, 200, d4Cal.text);
  assert.ok(d4Cal.data.blocks.some((b: any) => b.title === "夜间发布"));

  // PATCH 跨午夜块：改结束时间撞到次日块要 409；缩短到次日 00:30 成功
  const nightId = night.data.id as number;
  assert.equal((await c.patch(`/blocks/${nightId}`, { endTime: "01:30" })).status, 409);
  const patchedNight = await c.patch(`/blocks/${nightId}`, { startTime: "22:30", endTime: "00:30" });
  assert.equal(patchedNight.status, 200, patchedNight.text);
  assert.equal(patchedNight.data.endTime, "00:30");
  const ics = await c.get("/export.ics");
  assert.equal(ics.status, 200);
  assert.match(String(ics.data), /SUMMARY:夜间发布/);

  // PATCH 冲突与成功；跨用户不可改
  const b1Id = b1.data.id as number;
  assert.equal((await c.patch(`/blocks/${b1Id}`, { endTime: "11:00" })).status, 409);
  const patched = await c.patch(`/blocks/${b1Id}`, { title: "晨会改", startTime: "08:00", endTime: "09:30" });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.data.title, "晨会改");
  assert.equal(patched.data.startTime, "08:00");
  assert.equal(patched.data.endTime, "09:30");
  assert.equal((await admin.patch(`/blocks/${b1Id}`, { title: "偷改" })).status, 404);

  // DELETE
  assert.equal((await c.delete(`/blocks/${b1Id}`)).status, 200);
  assert.equal((await c.delete(`/blocks/${b1Id}`)).status, 404);
  assert.equal((await c.get(`/blocks?from=${today}&to=${today}`)).data.blocks.length, 1);
  for (const bid of [nightId, afterNight.data.id as number, night2.data.id as number]) {
    assert.equal((await c.delete(`/blocks/${bid}`)).status, 200);
  }
});

test("API 令牌与 Webhook 收集：生成、鉴权、撤销与隔离", async () => {
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  assert.equal((await c.get("/tokens")).data.items.length, 0);
  assert.equal((await c.post("/tokens", { name: "" })).status, 400);
  assert.equal((await c.post("/tokens", { name: "坏类型", kind: "other" })).status, 400);

  const apiTok = await c.post("/tokens", { name: "脚本令牌" });
  assert.equal(apiTok.status, 201, apiTok.text);
  assert.match(apiTok.data.token, /^etp_/);
  assert.equal(apiTok.data.kind, "api");
  assert.equal(apiTok.data.lastUsedAt, null);
  const webhookTok = await c.post("/tokens", { name: "快捷指令", kind: "webhook" });
  assert.equal(webhookTok.status, 201, webhookTok.text);
  assert.match(webhookTok.data.token, /^eth_/);
  assert.equal(webhookTok.data.kind, "webhook");

  const list = await c.get("/tokens");
  assert.equal(list.status, 200);
  assert.equal(list.data.items.length, 2);
  assert.ok(list.data.items.every((t: any) => t.token === undefined));

  // API 令牌可当 Bearer 调用完整接口
  const apiClient = new Client();
  apiClient.bearer = apiTok.data.token;
  const me = await apiClient.get("/auth/me");
  assert.equal(me.status, 200, me.text);
  assert.equal(me.data.user.username, "tzuser");
  const inbox = await apiClient.post("/inbox", { content: "通过 API 令牌提交" });
  assert.equal(inbox.status, 201);

  // Webhook 令牌不能调用普通接口，只能走收集接口
  const hookClient = new Client();
  hookClient.bearer = webhookTok.data.token;
  assert.equal((await hookClient.get("/auth/me")).status, 401);
  const cap1 = await hookClient.post("/webhook/capture", { content: "通过 Webhook 收集" });
  assert.equal(cap1.status, 201, cap1.text);
  assert.equal(cap1.data.ok, true);
  assert.equal(cap1.data.item.content, "通过 Webhook 收集");
  const cap2 = await hookClient.post("/webhook/capture", { text: "Webhook text 别名" });
  assert.equal(cap2.status, 201);
  assert.equal(cap2.data.item.content, "Webhook text 别名");
  const urlRes = await fetch(
    `${baseUrl}/api/v1/webhook/capture?token=${encodeURIComponent(webhookTok.data.token)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "URL 令牌收集" }),
    },
  );
  assert.equal(urlRes.status, 201);
  assert.equal((await hookClient.post("/webhook/capture", { content: "" })).status, 400);
  assert.equal((await new Client().post("/webhook/capture", { content: "无令牌" })).status, 401);
  assert.equal((await apiClient.post("/webhook/capture", { content: "API 令牌不能当 Webhook 用" })).status, 401);

  const inboxList = await c.get("/inbox");
  const contents = inboxList.data.items.map((i: any) => i.content);
  for (const text of ["通过 API 令牌提交", "通过 Webhook 收集", "Webhook text 别名", "URL 令牌收集"]) {
    assert.ok(contents.includes(text), `收件箱应包含：${text}`);
  }
  const listAfter = await c.get("/tokens");
  assert.ok(listAfter.data.items.find((t: any) => t.id === apiTok.data.id)?.lastUsedAt);

  // 跨用户不能撤销；撤销后立即失效
  assert.equal((await admin.delete(`/tokens/${apiTok.data.id}`)).status, 404);
  assert.equal((await c.delete(`/tokens/${apiTok.data.id}`)).status, 200);
  assert.equal((await c.delete(`/tokens/${apiTok.data.id}`)).status, 404);
  assert.equal((await apiClient.get("/auth/me")).status, 401);
  assert.equal((await c.delete(`/tokens/${webhookTok.data.id}`)).status, 200);
  assert.equal((await hookClient.post("/webhook/capture", { content: "撤销后" })).status, 401);
});

test("API 令牌权限 scope 与过期时间：最小权限、账号权限隔离与过期失效", async () => {
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  const createdIds: number[] = [];
  const make = async (body: Record<string, unknown>) => {
    const r = await c.post("/tokens", body);
    assert.equal(r.status, 201, r.text);
    createdIds.push(r.data.id as number);
    return r.data;
  };

  // 参数校验
  assert.equal((await c.post("/tokens", { name: "空权限", scopes: [] })).status, 400);
  assert.equal((await c.post("/tokens", { name: "非数组权限", scopes: "read" })).status, 400);
  assert.equal((await c.post("/tokens", { name: "坏权限", scopes: ["root"] })).status, 400);
  const adminByMember = await c.post("/tokens", { name: "越权管理员", scopes: ["admin"] });
  assert.equal(adminByMember.status, 400);
  assert.equal((await c.post("/tokens", { name: "坏有效期", expiresInDays: 0 })).status, 400);
  assert.equal((await c.post("/tokens", { name: "坏有效期2", expiresInDays: 4000 })).status, 400);

  // 只读令牌 + 7 天有效期
  const readTok = await make({ name: "只读令牌", scopes: ["read"], expiresInDays: 7 });
  assert.deepEqual(readTok.scopes, ["read"]);
  assert.ok(Date.parse(readTok.expiresAt) > Date.now() + 6 * 86400_000);
  assert.equal(readTok.expired, false);
  const rb = new Client();
  rb.bearer = readTok.token as string;
  assert.equal((await rb.get("/auth/me")).status, 200);
  assert.equal((await rb.get("/tasks")).status, 200);
  assert.equal((await rb.get("/bootstrap")).status, 200);
  assert.equal((await rb.get("/inbox")).status, 200);
  const deniedWrite = await rb.post("/tasks", { title: "不能创建", startDate: "2026-12-21" });
  assert.equal(deniedWrite.status, 403, deniedWrite.text);
  assert.equal(deniedWrite.data.error.code, "INSUFFICIENT_SCOPE");
  assert.equal((await rb.post("/inbox", { content: "只读不能写速记" })).status, 403);
  assert.equal((await rb.get("/settings")).status, 403);
  assert.equal((await rb.get("/tokens")).status, 403);

  // 只写令牌：可写项目，不能读、不能读 /auth/me
  const writeTok = await make({ name: "只写令牌", scopes: ["write"], expiresInDays: null });
  assert.equal(writeTok.expiresAt, null);
  const wb = new Client();
  wb.bearer = writeTok.token as string;
  const proj = await wb.post("/projects", { name: "令牌写入项目", color: "#123456" });
  assert.equal(proj.status, 201, proj.text);
  assert.equal((await wb.get("/tasks")).status, 403);
  assert.equal((await wb.get("/auth/me")).status, 403);

  // 仅收件箱令牌
  const inboxTok = await make({ name: "收件箱令牌", scopes: ["inbox"] });
  const ib = new Client();
  ib.bearer = inboxTok.token as string;
  assert.equal((await ib.post("/inbox", { content: "令牌收件箱写入" })).status, 201);
  assert.equal((await ib.get("/inbox")).status, 200);
  assert.equal((await ib.get("/tasks")).status, 403);
  assert.equal((await ib.get("/tokens")).status, 403);

  // 账号与设置令牌：可管理设置/令牌/Webhook，但不能读任务
  const accountTok = await make({ name: "账号设置令牌", scopes: ["account"] });
  const ab = new Client();
  ab.bearer = accountTok.token as string;
  assert.equal((await ab.get("/settings")).status, 200);
  assert.equal((await ab.get("/tokens")).status, 200);
  assert.equal((await ab.get("/webhooks")).status, 200);
  assert.equal((await ab.get("/tasks")).status, 403);

  // Webhook 令牌固定只有 inbox scope，默认永不过期
  const hookTok = await make({ name: "固定收集", kind: "webhook" });
  assert.deepEqual(hookTok.scopes, ["inbox"]);
  assert.equal(hookTok.expiresAt, null);
  const hb = new Client();
  hb.bearer = hookTok.token as string;
  assert.equal((await hb.post("/webhook/capture", { content: "有效时收集" })).status, 201);

  // 管理员账号可授予 admin scope：只有管理员接口可用
  const adminTokRes = await admin.post("/tokens", { name: "管理员最小令牌", scopes: ["admin"], expiresInDays: 30 });
  assert.equal(adminTokRes.status, 201, adminTokRes.text);
  assert.deepEqual(adminTokRes.data.scopes, ["admin"]);
  const adminBearer = new Client();
  adminBearer.bearer = adminTokRes.data.token as string;
  assert.equal((await adminBearer.get("/admin/overview")).status, 200);
  assert.equal((await adminBearer.get("/tasks")).status, 403);

  // 直接改库把两个令牌设为已过期：API 令牌和 Webhook 令牌都应立即失效，列表标记 expired
  const db = new DatabaseSync(path.join(tmpDir, "app.db"));
  try {
    db.exec("PRAGMA busy_timeout = 3000");
    const past = new Date(Date.now() - 1000).toISOString();
    db.prepare("UPDATE api_token SET expires_at = ? WHERE id = ?").run(past, readTok.id as number);
    db.prepare("UPDATE api_token SET expires_at = ? WHERE id = ?").run(past, hookTok.id as number);
  } finally {
    db.close();
  }
  assert.equal((await rb.get("/tasks")).status, 401);
  assert.equal((await hb.post("/webhook/capture", { content: "过期后不应写入" })).status, 401);
  const list = await c.get("/tokens");
  assert.equal(list.data.items.find((t: any) => t.id === readTok.id).expired, true);
  assert.equal(list.data.items.find((t: any) => t.id === hookTok.id).expired, true);

  for (const id of createdIds) assert.equal((await c.delete(`/tokens/${id}`)).status, 200);
  assert.equal((await admin.delete(`/tokens/${adminTokRes.data.id}`)).status, 200);
});

test("出站 Webhook：事件投递、HMAC 签名、筛选、测试与失败记录", async () => {
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  const received: { event: string; signature: string; raw: string; data: any }[] = [];
  const waitFor = async (fn: () => boolean, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail("等待 Webhook 投递超时");
  };

  let server: Server | null = null;
  try {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        try {
          const parsed = JSON.parse(body) as { data?: unknown };
          received.push({
            event: String(req.headers["x-etoe-event"] ?? ""),
            signature: String(req.headers["x-etoe-signature"] ?? ""),
            raw: body,
            data: parsed.data,
          });
        } catch {
          received.push({ event: "bad", signature: "", raw: body, data: null });
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const url = `http://127.0.0.1:${port}/hook`;

    // 校验
    assert.equal((await c.post("/webhooks", { name: "", url })).status, 400);
    assert.equal((await c.post("/webhooks", { name: "坏协议", url: "ftp://example.com/hook" })).status, 400);
    assert.equal((await c.post("/webhooks", { name: "坏地址", url: "not a url" })).status, 400);
    assert.equal((await c.post("/webhooks", { name: "坏事件", url, events: ["nope"] })).status, 400);
    assert.equal((await c.post("/webhooks", { name: "空事件", url, events: [] })).status, 400);
    assert.equal((await new Client().get("/webhooks")).status, 401);

    const created = await c.post("/webhooks", {
      name: "测试接收端",
      url,
      events: ["task.completed", "inbox.captured"],
    });
    assert.equal(created.status, 201, created.text);
    const ep = created.data;
    assert.match(ep.secret, /^whsec_/);
    assert.deepEqual(ep.events, ["task.completed", "inbox.captured"]);

    const today = (await bootstrap(c)).today as string;
    const task = await createTask(c, { title: "Webhook 任务", startDate: today });
    const inst = await findInstance(c, task.id);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(received.length, 0, "未订阅的 task.created 不应投递");

    // 完成任务 -> task.completed 事件 + 签名校验
    assert.equal((await c.post(`/instances/${inst.id}/done`, { by: "web" })).status, 200);
    await waitFor(() => received.some((r) => r.event === "task.completed"));
    const ev = received.find((r) => r.event === "task.completed")!;
    assert.equal(ev.data.taskId, task.id);
    assert.equal(ev.data.title, "Webhook 任务");
    const expected =
      "sha256=" + createHmac("sha256", ep.secret).update(ev.raw).digest("hex");
    assert.equal(ev.signature, expected);

    // 收件箱 -> inbox.captured
    assert.equal((await c.post("/inbox", { content: "Webhook 收件箱事件" })).status, 201);
    await waitFor(() =>
      received.some((r) => r.event === "inbox.captured" && r.data.content === "Webhook 收件箱事件"),
    );

    // 测试按钮投递 ping 并更新最近状态
    const testRes = await c.post(`/webhooks/${ep.id}/test`, {});
    assert.equal(testRes.status, 200, testRes.text);
    assert.equal(testRes.data.ok, true);
    assert.equal(testRes.data.status, 200);
    await waitFor(() => received.some((r) => r.event === "ping"));
    const list = await c.get("/webhooks");
    assert.equal(list.status, 200);
    const row = list.data.items.find((x: any) => x.id === ep.id);
    assert.equal(row.lastStatus, 200);
    assert.ok(row.lastDeliveryAt);

    // PATCH 改事件：取消 task.completed 订阅，只留 task.skipped
    const patched = await c.patch(`/webhooks/${ep.id}`, {
      name: "改名接收端",
      events: ["task.skipped"],
    });
    assert.equal(patched.status, 200, patched.text);
    assert.equal(patched.data.name, "改名接收端");
    assert.deepEqual(patched.data.events, ["task.skipped"]);

    const completedBefore = received.filter((r) => r.event === "task.completed").length;
    const task2 = await createTask(c, { title: "筛选任务", startDate: today });
    const inst2 = await findInstance(c, task2.id);
    await c.post(`/instances/${inst2.id}/done`, { by: "web" });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(received.filter((r) => r.event === "task.completed").length, completedBefore);

    const task3 = await createTask(c, { title: "跳过事件任务", startDate: today });
    const inst3 = await findInstance(c, task3.id);
    await c.post(`/instances/${inst3.id}/skip`, { reason: "user" });
    await waitFor(() =>
      received.some((r) => r.event === "task.skipped" && r.data.title === "跳过事件任务"),
    );

    // 投递失败会记录 last_error
    const deadPort = await getFreePort();
    assert.equal(
      (await c.patch(`/webhooks/${ep.id}`, { url: `http://127.0.0.1:${deadPort}/fail` })).status,
      200,
    );
    const failTest = await c.post(`/webhooks/${ep.id}/test`, {});
    assert.equal(failTest.status, 200, failTest.text);
    assert.equal(failTest.data.ok, false);
    assert.ok(String(failTest.data.error).length > 0);
    const listAfterFail = await c.get("/webhooks");
    const failedRow = listAfterFail.data.items.find((x: any) => x.id === ep.id);
    assert.ok(failedRow.lastDeliveryAt);
    assert.ok(String(failedRow.lastError).length > 0);

    // 跨用户不能改/删，撤销后列表移除
    assert.equal((await admin.patch(`/webhooks/${ep.id}`, { name: "偷改" })).status, 404);
    assert.equal((await admin.delete(`/webhooks/${ep.id}`)).status, 404);
    assert.equal((await c.delete(`/webhooks/${ep.id}`)).status, 200);
    assert.equal((await c.delete(`/webhooks/${ep.id}`)).status, 404);
    assert.equal((await c.get("/webhooks")).data.items.length, 0);
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  }
});

test("出站 Webhook 队列：失败自动退避重试、投递历史与手动重投", async () => {
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  const alice = new Client();
  assert.equal((await alice.post("/auth/login", { username: "alice", password: "password123" })).status, 200);
  const waitUntil = async (fn: () => boolean | Promise<boolean>, timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await fn()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail("等待条件超时");
  };

  interface Hit {
    path: string;
    event: string;
    delivery: string;
    signature: string;
    raw: string;
  }
  const hits: Hit[] = [];
  let flakyCount = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const path = req.url ?? "/";
      hits.push({
        path,
        event: String(req.headers["x-etoe-event"] ?? ""),
        delivery: String(req.headers["x-etoe-delivery"] ?? ""),
        signature: String(req.headers["x-etoe-signature"] ?? ""),
        raw: body,
      });
      if (path.startsWith("/flaky")) {
        flakyCount++;
        if (flakyCount <= 2) {
          res.writeHead(500, { "Content-Type": "text/plain" });
          res.end("fail");
          return;
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    // 前两次 500、第三次 200：同一 deliveryId 重试 3 次，payload/签名保持一致
    const ep = await c.post("/webhooks", { name: "重试接收端", url: `${base}/flaky`, events: ["task.completed"] });
    assert.equal(ep.status, 201, ep.text);
    const today = (await bootstrap(c)).today as string;
    const task = await createTask(c, { title: "队列重试任务", startDate: today });
    const inst = await findInstance(c, task.id);
    assert.equal((await c.post(`/instances/${inst.id}/done`, { by: "web" })).status, 200);

    await waitUntil(() => hits.filter((h) => h.path.startsWith("/flaky")).length >= 3, 5000);
    const retryHits = hits.filter((h) => h.path.startsWith("/flaky"));
    assert.equal(retryHits.length, 3);
    assert.ok(retryHits.every((h) => h.event === "task.completed"));
    assert.equal(new Set(retryHits.map((h) => h.delivery)).size, 1, "重试应复用同一个 X-eToe-Delivery");
    assert.equal(new Set(retryHits.map((h) => h.raw)).size, 1, "重试应复用同一 payload");
    assert.equal(new Set(retryHits.map((h) => h.signature)).size, 1);
    const expectedSig = "sha256=" + createHmac("sha256", ep.data.secret).update(retryHits[0].raw).digest("hex");
    assert.equal(retryHits[0].signature, expectedSig);

    let history: any[] = [];
    await waitUntil(async () => {
      const r = await c.get(`/webhooks/${ep.data.id}/deliveries?limit=10`);
      history = r.data.items;
      return history.length === 1 && history[0].status === "success";
    }, 5000);
    assert.equal(history[0].attempts, 3);
    assert.equal(history[0].maxAttempts, 5);
    assert.equal(history[0].lastStatus, 200);
    assert.equal(history[0].lastError, null);
    assert.equal(history[0].event, "task.completed");
    assert.equal(history[0].deliveryId, retryHits[0].delivery);
    assert.ok(history[0].finishedAt);
    const epRow = (await c.get("/webhooks")).data.items.find((x: any) => x.id === ep.data.id);
    assert.equal(epRow.lastStatus, 200);
    assert.equal(epRow.lastError, null);

    // 用户隔离与未登录保护
    assert.equal((await alice.get(`/webhooks/${ep.data.id}/deliveries`)).status, 404);
    assert.equal((await alice.post(`/webhooks/deliveries/${history[0].id}/retry`, {})).status, 404);
    assert.equal((await new Client().get(`/webhooks/${ep.data.id}/deliveries`)).status, 401);

    // 测试 ping 失败也会留下历史；修好地址后手动重投成功（同一条记录 attempts 重置）
    const deadPort = await getFreePort();
    const ep2 = await c.post("/webhooks", {
      name: "手动重投",
      url: `http://127.0.0.1:${deadPort}/fail`,
      events: ["task.skipped"],
    });
    assert.equal(ep2.status, 201, ep2.text);
    const failPing = await c.post(`/webhooks/${ep2.data.id}/test`, {});
    assert.equal(failPing.status, 200, failPing.text);
    assert.equal(failPing.data.ok, false);
    assert.ok(String(failPing.data.error).length > 0);
    assert.match(String(failPing.data.deliveryId), /^[0-9a-f]{16}$/);
    const h2 = (await c.get(`/webhooks/${ep2.data.id}/deliveries`)).data.items;
    assert.equal(h2.length, 1);
    assert.equal(h2[0].status, "failed");
    assert.equal(h2[0].attempts, 1);
    assert.equal(h2[0].event, "ping");
    assert.ok(String(h2[0].lastError).length > 0);
    assert.equal((await c.patch(`/webhooks/${ep2.data.id}`, { url: `${base}/ok` })).status, 200);
    const retried = await c.post(`/webhooks/deliveries/${h2[0].id}/retry`, {});
    assert.equal(retried.status, 200, retried.text);
    assert.equal(retried.data.id, h2[0].id);
    assert.equal(retried.data.status, "success");
    assert.equal(retried.data.attempts, 1);
    assert.equal(retried.data.lastStatus, 200);
    await waitUntil(() => hits.some((h) => h.path.startsWith("/ok") && h.event === "ping"), 3000);
    const h2b = (await c.get(`/webhooks/${ep2.data.id}/deliveries`)).data.items;
    assert.equal(h2b.length, 1);
    assert.equal(h2b[0].status, "success");

    // 删除端点同步清理投递历史
    assert.equal((await c.delete(`/webhooks/${ep2.data.id}`)).status, 200);
    assert.equal((await c.get(`/webhooks/${ep2.data.id}/deliveries`)).status, 404);
    assert.equal((await c.delete(`/webhooks/${ep.data.id}`)).status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("日历订阅：令牌地址、免头 ICS、时间块导出与 UNTIL 修正", async () => {
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  assert.equal((await new Client().get("/calendar-subscription")).status, 401);
  const before = await c.get("/calendar-subscription");
  assert.equal(before.status, 200);
  assert.equal(before.data.url, null);

  const generated = await c.post("/calendar-subscription", {});
  assert.equal(generated.status, 200, generated.text);
  assert.match(generated.data.url, /^\/api\/v1\/calendar\.ics\?token=cal_/);
  const url1 = generated.data.url as string;
  assert.equal((await c.get("/calendar-subscription")).data.url, url1);

  const today = (await bootstrap(c)).today as string;
  const until = addDays(today, 3);
  await createTask(c, {
    title: "全天循环订阅",
    kind: "recurring",
    startDate: today,
    rrule: { type: "daily", interval: 1, until },
  });
  const block = await c.post("/blocks", {
    title: "订阅时间块",
    date: addDays(today, 20),
    startTime: "13:00",
    endTime: "14:00",
  });
  assert.equal(block.status, 201, block.text);

  const icsRes = await fetch(`${baseUrl}${url1}`);
  assert.equal(icsRes.status, 200);
  assert.match(icsRes.headers.get("content-type") ?? "", /text\/calendar/);
  const ics = await icsRes.text();
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /SUMMARY:全天循环订阅/);
  assert.match(ics, /SUMMARY:订阅时间块/);
  assert.match(ics, /UID:etoe-block-/);
  assert.match(ics, /TRANSP:OPAQUE/);
  // 全天循环的 UNTIL 按 RFC 用 DATE（8 位），不能带时间
  assert.match(ics, new RegExp(`UNTIL=${until.replace(/-/g, "")}\\r?\\n`));
  assert.ok(!ics.includes(`UNTIL=${until.replace(/-/g, "")}T`));

  const afterAccess = await c.get("/calendar-subscription");
  assert.ok(afterAccess.data.lastAccessedAt);

  // 缺少/错误令牌
  assert.equal((await fetch(`${baseUrl}/api/v1/calendar.ics`)).status, 401);
  assert.equal((await fetch(`${baseUrl}/api/v1/calendar.ics?token=bad`)).status, 401);

  // 重新生成后旧地址立即失效
  const rotated = await c.post("/calendar-subscription", {});
  assert.equal(rotated.status, 200);
  const url2 = rotated.data.url as string;
  assert.notEqual(url2, url1);
  assert.equal((await fetch(`${baseUrl}${url1}`)).status, 401);
  assert.equal((await fetch(`${baseUrl}${url2}`)).status, 200);

  // 停用
  assert.equal((await c.delete("/calendar-subscription")).status, 200);
  assert.equal((await c.get("/calendar-subscription")).data.url, null);
  assert.equal((await fetch(`${baseUrl}${url2}`)).status, 401);
  assert.equal((await c.delete("/calendar-subscription")).status, 200);

  // 已登录的手动导出也包含时间块
  const exportIcs = await c.get("/export.ics");
  assert.equal(exportIcs.status, 200);
  assert.match(exportIcs.text, /SUMMARY:订阅时间块/);
});

test("统一 ReminderPolicy、主设备优先与通知排障事件", async () => {
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  assert.equal((await c.patch("/settings", { reminderRouting: "bad" })).status, 400);

  const loginA = await new Client().post("/auth/login", {
    username: "tzuser",
    password: "password123",
    device: { name: "主手机", platform: "android" },
  });
  assert.equal(loginA.status, 200, loginA.text);
  const loginB = await new Client().post("/auth/login", {
    username: "tzuser",
    password: "password123",
    device: { name: "备用电脑", platform: "windows" },
  });
  assert.equal(loginB.status, 200, loginB.text);
  const tokenA = loginA.data.device.token as string;
  const idA = loginA.data.device.id as number;
  const tokenB = loginB.data.device.token as string;
  const idB = loginB.data.device.id as number;
  const a = new Client();
  a.bearer = tokenA;
  const b = new Client();
  b.bearer = tokenB;

  assert.equal((await admin.post(`/devices/${idA}/primary`, {})).status, 404);
  const primary = await c.post(`/devices/${idA}/primary`, {});
  assert.equal(primary.status, 200, primary.text);
  assert.equal(primary.data.primaryDeviceId, idA);
  const devices = await c.get("/devices");
  assert.equal(devices.data.find((d: any) => d.id === idA).isPrimary, true);
  assert.equal(devices.data.find((d: any) => d.id === idB).isPrimary, false);
  assert.equal((await c.patch("/settings", { reminderRouting: "primary" })).status, 200);

  const plan = await c.get("/plan");
  assert.equal(plan.status, 200);
  const policy = plan.data.client.reminderPolicy;
  assert.equal(policy.version, 1);
  assert.equal(policy.routing.mode, "primary");
  assert.equal(policy.routing.primaryDeviceId, idA);
  assert.equal(policy.routing.deferMs, 1500);
  assert.equal(policy.routing.claimWindowSeconds, 300);
  assert.equal(policy.localAlarmFirst, true);
  assert.ok(policy.quietHours && policy.snooze && policy.digest && policy.overdueNudge);
  assert.ok(policy.snooze.options.length >= 1);

  const today = (await bootstrap(c)).today as string;
  const task = await createTask(c, { title: "主设备优先测试", startDate: today });
  const inst = await findInstance(c, task.id);
  const slot = encodeURIComponent("auto:test-slot");

  // 非主设备先等主设备；主设备认领后非主设备被抑制
  const r1 = await b.get(`/instances/${inst.id}/state?claim=1&slot=${slot}`);
  assert.equal(r1.status, 200, r1.text);
  assert.equal(r1.data.allowed, false);
  assert.equal(r1.data.reason, "wait_primary");
  assert.equal(r1.data.deferMs, 1500);
  const r2 = await a.get(`/instances/${inst.id}/state?claim=1&slot=${slot}`);
  assert.equal(r2.status, 200, r2.text);
  assert.equal(r2.data.allowed, true);
  const r3 = await b.get(`/instances/${inst.id}/state?claim=1&deferred=1&slot=${slot}`);
  assert.equal(r3.status, 200, r3.text);
  assert.equal(r3.data.allowed, false);
  assert.equal(r3.data.reason, "claimed_by_other");
  const r4 = await a.get(`/instances/${inst.id}/state?claim=1&slot=${slot}`);
  assert.equal(r4.status, 200);
  assert.equal(r4.data.allowed, true);

  // 未带 claim 参数的原有 /state 行为保持
  const plain = await a.get(`/instances/${inst.id}/state`);
  assert.equal(plain.status, 200);
  assert.equal(plain.data.status, "pending");
  assert.equal(plain.data.allowed, undefined);

  // 切回全部设备模式：非主设备不再等待/被抑制
  assert.equal((await c.patch("/settings", { reminderRouting: "all" })).status, 200);
  const r5 = await b.get(`/instances/${inst.id}/state?claim=1&slot=${slot}`);
  assert.equal(r5.status, 200);
  assert.equal(r5.data.allowed, true);

  // 事件记录：抑制、响铃、通知操作
  assert.equal((await a.post(`/instances/${inst.id}/reminded`, { kind: "auto" })).status, 200);
  assert.equal(
    (await a.post(`/instances/${inst.id}/done`, { by: "android", via: "notification" })).status,
    200,
  );

  const diag = await c.get("/reminders/diagnostics?limit=20");
  assert.equal(diag.status, 200, diag.text);
  assert.equal(diag.data.policy.routing.mode, "all");
  assert.equal(diag.data.devices.find((d: any) => d.id === idA).isPrimary, true);
  const events = diag.data.events as any[];
  const suppressed = events.find((e) => e.event === "suppressed" && e.taskTitle === "主设备优先测试");
  assert.ok(suppressed, "应记录被主设备抑制的事件");
  assert.equal(suppressed.deviceName, "备用电脑");
  assert.match(suppressed.detail, /主手机/);
  const fired = events.find((e) => e.event === "fired" && e.taskTitle === "主设备优先测试");
  assert.ok(fired, "应记录响铃事件");
  assert.equal(fired.deviceName, "主手机");
  assert.equal(fired.detail, "auto");
  const action = events.find((e) => e.event === "action" && e.taskTitle === "主设备优先测试");
  assert.ok(action, "应记录通知操作事件");
  assert.equal(action.detail, "done");
  assert.equal(diag.data.counts24h.fired >= 1, true);
  assert.equal((await new Client().get("/reminders/diagnostics")).status, 401);
});

test("回收站：任务/项目/目标/时间块/速记的统一列表、恢复、冲突与彻底清空", async () => {
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  const boot0 = await bootstrap(c);
  const today = boot0.today as string;
  const baseTrash = Number(boot0.trashCount ?? 0);
  const other = new Client();
  assert.equal((await other.post("/auth/login", { username: "alice", password: "password123" })).status, 200);

  const proj = await c.post("/projects", { name: "回收站项目", color: "#123456" });
  assert.equal(proj.status, 201, proj.text);
  const goal = await c.post("/goals", {
    title: "回收站目标",
    targetValue: 10,
    currentValue: 2,
    unit: "本",
    projectId: proj.data.id,
  });
  assert.equal(goal.status, 201, goal.text);
  const task = await createTask(c, { title: "回收站任务", startDate: today, projectId: proj.data.id });
  const block = await c.post("/blocks", {
    title: "回收站时间块",
    date: today,
    startTime: "14:00",
    endTime: "15:00",
    projectId: proj.data.id,
  });
  assert.equal(block.status, 201, block.text);
  const inbox = await c.post("/inbox", { content: "回收站速记" });
  assert.equal(inbox.status, 201, inbox.text);

  assert.equal((await c.delete(`/goals/${goal.data.id}`)).status, 200);
  assert.equal((await c.delete(`/blocks/${block.data.id}`)).status, 200);
  assert.equal((await c.delete(`/inbox/${inbox.data.id}`)).status, 200);
  assert.equal((await c.delete(`/tasks/${task.id}`)).status, 200);
  assert.equal((await c.delete(`/projects/${proj.data.id}`)).status, 200);

  const boot1 = await bootstrap(c);
  assert.equal(boot1.trashCount, baseTrash + 5);
  assert.equal((await other.post(`/trash/inbox/${inbox.data.id}/restore`, {})).status, 404);
  assert.equal((await other.delete(`/trash/inbox/${inbox.data.id}`)).status, 404);
  assert.ok(
    !((await other.get("/trash")).data.items.inbox as any[]).some((x) => x.id === inbox.data.id),
    "回收站不能跨账号查看",
  );

  const trash = await c.get("/trash");
  assert.equal(trash.status, 200, trash.text);
  const findIn = (kind: string, id: number) =>
    (trash.data.items[kind] as any[]).find((x) => x.id === id);
  assert.ok(findIn("tasks", task.id)?.deletedAt);
  assert.ok(findIn("projects", proj.data.id)?.deletedAt);
  assert.equal(findIn("goals", goal.data.id)?.title, "回收站目标");
  assert.ok(findIn("goals", goal.data.id)?.deletedAt);
  assert.equal(findIn("blocks", block.data.id)?.startTime, "14:00");
  assert.ok(findIn("blocks", block.data.id)?.deletedAt);
  assert.equal(findIn("inbox", inbox.data.id)?.content, "回收站速记");
  assert.ok(findIn("inbox", inbox.data.id)?.deletedAt);
  assert.ok(trash.data.counts.tasks >= 1 && trash.data.counts.total >= 5);
  assert.equal(trash.data.limit, 200);
  assert.equal((await c.get("/trash/task/not-a-kind/1")).status, 404);

  // 项目恢复遇到同名项目：409 NAME_CONFLICT
  const dupProject = await c.post("/projects", { name: "回收站项目", color: "#654321" });
  assert.equal(dupProject.status, 201, dupProject.text);
  const projectClash = await c.post(`/trash/project/${proj.data.id}/restore`, {});
  assert.equal(projectClash.status, 409, projectClash.text);
  assert.equal(projectClash.data.error.code, "NAME_CONFLICT");

  // 时间块恢复遇到同时间段冲突：409 BLOCK_CONFLICT
  const clashBlock = await c.post("/blocks", {
    title: "占用中",
    date: today,
    startTime: "14:30",
    endTime: "15:30",
  });
  assert.equal(clashBlock.status, 201, clashBlock.text);
  const blockClash = await c.post(`/trash/block/${block.data.id}/restore`, {});
  assert.equal(blockClash.status, 409, blockClash.text);
  assert.equal(blockClash.data.error.code, "BLOCK_CONFLICT");

  // 清理冲突项后逐个恢复（冲突项本身也会进入回收站）
  assert.equal((await c.delete(`/projects/${dupProject.data.id}`)).status, 200);
  assert.equal((await c.delete(`/blocks/${clashBlock.data.id}`)).status, 200);
  for (const [kind, id] of [
    ["task", task.id],
    ["inbox", inbox.data.id],
    ["goal", goal.data.id],
    ["block", block.data.id],
    ["project", proj.data.id],
  ] as const) {
    const r = await c.post(`/trash/${kind}/${id}/restore`, {});
    assert.equal(r.status, 200, `${kind} restore: ${r.text}`);
    const again = await c.post(`/trash/${kind}/${id}/restore`, {});
    assert.equal(again.status, 404, `${kind} 重复恢复应 404`);
  }

  const activeTasks = await c.get("/tasks?status=active");
  assert.ok((activeTasks.data as any[]).some((t) => t.id === task.id && t.status === "active"));
  assert.ok((await c.get("/projects")).data.some((p: any) => p.id === proj.data.id));
  assert.ok((await c.get("/goals")).data.items.some((g: any) => g.id === goal.data.id));
  assert.ok(
    (await c.get(`/blocks?from=${today}&to=${today}`)).data.blocks.some((b: any) => b.id === block.data.id),
  );
  assert.ok((await c.get("/inbox")).data.items.some((i: any) => i.id === inbox.data.id));
  const trash2 = await c.get("/trash");
  assert.ok(!(trash2.data.items.tasks as any[]).some((t) => t.id === task.id));
  assert.ok(!(trash2.data.items.projects as any[]).some((p) => p.id === proj.data.id));

  // 彻底删除单条：只能删回收站里的，删后不可恢复
  const tmpInbox = await c.post("/inbox", { content: "彻底删除速记" });
  assert.equal((await c.delete(`/inbox/${tmpInbox.data.id}`)).status, 200);
  assert.equal((await c.delete(`/trash/inbox/${tmpInbox.data.id}`)).status, 200);
  assert.equal((await c.delete(`/trash/inbox/${tmpInbox.data.id}`)).status, 404);
  assert.equal((await c.post(`/trash/inbox/${tmpInbox.data.id}/restore`, {})).status, 404);
  assert.ok(!(await c.get("/trash")).data.items.inbox.some((i: any) => i.id === tmpInbox.data.id));

  // 清空回收站需要确认文字
  const badEmpty = await c.post("/trash/empty", { confirm: "清空" });
  assert.equal(badEmpty.status, 400, badEmpty.text);
  assert.equal(badEmpty.data.error.code, "CONFIRM_MISMATCH");
  const emptied = await c.post("/trash/empty", { confirm: "清空回收站" });
  assert.equal(emptied.status, 200, emptied.text);
  assert.ok(emptied.data.removed.projects >= 1);
  assert.ok(emptied.data.removed.blocks >= 1);
  const afterEmpty = await c.get("/trash");
  assert.equal(afterEmpty.data.counts.total, 0);
  assert.equal((await bootstrap(c)).trashCount, 0);
  assert.equal((await c.delete(`/trash/project/${dupProject.data.id}`)).status, 404);
});

test("任务校验、kind/rrule 一致性与乐观锁", async () => {
  const today = (await bootstrap(admin)).today as string;

  assert.equal((await admin.post("/tasks", { title: "" })).status, 400);
  assert.equal(
    (await admin.post("/tasks", { title: "坏循环", kind: "recurring", rrule: { type: "weekly", days: [] } })).status,
    400,
  );
  assert.equal((await admin.post("/tasks", { title: "坏类型", kind: "weird" })).status, 400);
  assert.equal(
    (await admin.post("/tasks", { title: "标签太多", tags: ["a", "b", "c", "d", "e", "f"] })).status,
    400,
  );
  assert.equal((await admin.post("/tasks", { title: "标签太长", tags: ["1234567890123"] })).status, 400);
  assert.equal(
    (await admin.post("/tasks", {
      title: "清单太多",
      checklist: Array.from({ length: 21 }, (_, i) => ({ text: `项 ${i}`, done: false })),
    })).status,
    400,
  );
  assert.equal(
    (await admin.post("/tasks", { title: "偏移太多", remindOffsets: [-60, -30, -10, 0, 5, 10] })).status,
    400,
  );

  const task = await createTask(admin, {
    title: "校验用任务",
    startDate: today,
    tags: ["#工作", "工作", " 学习 "],
    checklist: [{ text: " 第一步 ", done: true }, { text: "", done: false }],
    remindOffsets: [0, -10, -10],
  });
  assert.deepEqual(task.tags, ["工作", "学习"]);
  assert.deepEqual(task.checklist, [{ text: "第一步", done: true }]);
  assert.deepEqual(task.remindOffsets, [0, -10]);

  // If-Match 版本冲突
  const first = await admin.patch(`/tasks/${task.id}`, { title: "校验用任务 改1" }, { "If-Match": String(task.version) });
  assert.equal(first.status, 200);
  assert.equal(first.data.version, task.version + 1);
  const stale = await admin.patch(`/tasks/${task.id}`, { title: "过期写入" }, { "If-Match": String(task.version) });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.error.code, "CONFLICT");

  // PATCH 的字段校验同样生效
  assert.equal((await admin.patch(`/tasks/${task.id}`, { tags: ["1234567890123"] })).status, 400);
  assert.equal((await admin.patch(`/tasks/${task.id}`, { remindOffsets: [-2000] })).status, 400);

  // kind 与 rrule 联动
  const rec = await createTask(admin, {
    title: "循环一致性",
    kind: "recurring",
    startDate: today,
    rrule: { type: "daily", interval: 1 },
  });
  assert.equal(rec.kind, "recurring");
  const onlyOnce = await admin.patch(`/tasks/${rec.id}`, { kind: "once" });
  assert.equal(onlyOnce.status, 200);
  assert.equal(onlyOnce.data.kind, "once");
  assert.equal(onlyOnce.data.rrule, null);
  const badRecurring = await admin.patch(`/tasks/${rec.id}`, { kind: "recurring" });
  assert.equal(badRecurring.status, 400);
  const backRecurring = await admin.patch(`/tasks/${rec.id}`, {
    kind: "recurring",
    rrule: { type: "daily", interval: 2 },
  });
  assert.equal(backRecurring.status, 200);
  assert.equal(backRecurring.data.rrule.interval, 2);
  const rruleNull = await admin.patch(`/tasks/${rec.id}`, { rrule: null });
  assert.equal(rruleNull.status, 200);
  assert.equal(rruleNull.data.kind, "once");
  assert.equal(rruleNull.data.rrule, null);
});

test("任务版本历史：创建/编辑快照、变更摘要、恢复旧版本与项目失效处理", async () => {
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  const other = new Client();
  assert.equal((await other.post("/auth/login", { username: "alice", password: "password123" })).status, 200);
  const today = (await bootstrap(c)).today as string;
  const proj = await c.post("/projects", { name: "版本历史项目", color: "#123456" });
  assert.equal(proj.status, 201, proj.text);

  const task = await createTask(c, {
    title: "版本任务",
    notes: "初版备注",
    priority: 2,
    tags: ["v1"],
    checklist: [{ text: "初版清单", done: false }],
    kind: "recurring",
    rrule: { type: "daily", interval: 1 },
    startDate: today,
    dueTime: "09:30",
    remindAt: "09:00",
    remindOffsets: [-10, 0],
    remindMax: 2,
    projectId: proj.data.id,
  });

  const rev1Res = await c.get(`/tasks/${task.id}/revisions?limit=10`);
  assert.equal(rev1Res.status, 200, rev1Res.text);
  assert.equal(rev1Res.data.currentVersion, 1);
  assert.equal(rev1Res.data.items.length, 1);
  const rev1 = rev1Res.data.items[0];
  assert.equal(rev1.version, 1);
  assert.equal(rev1.summary, "创建任务");
  assert.equal(rev1.snapshot.title, "版本任务");
  assert.equal(rev1.snapshot.notes, "初版备注");
  assert.equal(rev1.snapshot.kind, "recurring");
  assert.deepEqual(rev1.snapshot.rrule, { type: "daily", interval: 1 });
  assert.deepEqual(rev1.snapshot.remindOffsets, [-10, 0]);
  assert.equal(rev1.snapshot.remindMax, 2);
  assert.ok(rev1.createdAt);
  assert.equal((await other.get(`/tasks/${task.id}/revisions`)).status, 404);
  assert.equal((await other.post(`/tasks/${task.id}/revisions/${rev1.id}/restore`, {})).status, 404);

  // 编辑：标题、备注、标签、优先级、循环规则、时间、提醒、项目
  const patched = await c.patch(
    `/tasks/${task.id}`,
    {
      title: "版本任务-改",
      notes: "新版备注",
      tags: ["v2"],
      priority: 0,
      kind: "once",
      startDate: addDays(today, 1),
      dueTime: "10:00",
      remindOffsets: [0],
      remindMax: 4,
      projectId: null,
    },
    { "If-Match": "1" },
  );
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.data.version, 2);
  const rev2Res = await c.get(`/tasks/${task.id}/revisions`);
  assert.equal(rev2Res.data.items.length, 2);
  const rev2 = rev2Res.data.items[0];
  assert.equal(rev2.version, 2);
  assert.match(rev2.summary, /标题/);
  assert.match(rev2.summary, /备注/);
  assert.match(rev2.summary, /循环规则/);
  assert.equal(rev2.snapshot.title, "版本任务-改");
  assert.equal(rev2.snapshot.kind, "once");
  assert.equal(rev2.snapshot.rrule, null);
  assert.equal(rev2.snapshot.projectId, null);

  // 恢复 v1：所有可编辑字段回到初版，版本号递增并追加一条“恢复到版本 v1”记录
  const restored = await c.post(`/tasks/${task.id}/revisions/${rev1.id}/restore`, {});
  assert.equal(restored.status, 200, restored.text);
  assert.equal(restored.data.version, 3);
  assert.equal(restored.data.title, "版本任务");
  assert.equal(restored.data.notes, "初版备注");
  assert.equal(restored.data.priority, 2);
  assert.deepEqual(restored.data.tags, ["v1"]);
  assert.equal(restored.data.kind, "recurring");
  assert.deepEqual(restored.data.rrule, { type: "daily", interval: 1 });
  assert.deepEqual(restored.data.checklist, [{ text: "初版清单", done: false }]);
  assert.equal(restored.data.startDate, today);
  assert.equal(restored.data.dueTime, "09:30");
  assert.deepEqual(restored.data.remindOffsets, [-10, 0]);
  assert.equal(restored.data.remindMax, 2);
  assert.equal(restored.data.projectId, proj.data.id);

  const rev3Res = await c.get(`/tasks/${task.id}/revisions`);
  assert.equal(rev3Res.data.items.length, 3);
  assert.equal(rev3Res.data.items[0].version, 3);
  assert.equal(rev3Res.data.items[0].summary, "恢复到版本 v1");
  assert.equal(rev3Res.data.items[0].snapshot.title, "版本任务");
  assert.equal(rev3Res.data.items[2].id, rev1.id);
  assert.equal((await c.post(`/tasks/${task.id}/revisions/999999/restore`, {})).status, 404);

  // 项目已删除后恢复旧快照：projectId 自动置空，不报错
  assert.equal((await c.delete(`/projects/${proj.data.id}`)).status, 200);
  const restoredNoProject = await c.post(`/tasks/${task.id}/revisions/${rev1.id}/restore`, {});
  assert.equal(restoredNoProject.status, 200, restoredNoProject.text);
  assert.equal(restoredNoProject.data.projectId, null);
  assert.equal(restoredNoProject.data.title, "版本任务");
  assert.equal(restoredNoProject.data.version, 4);
});

test("越权防护：不能通过别人的 task id 删除或暂停实例", async () => {
  const today = (await bootstrap(admin)).today as string;
  const task = await createTask(admin, { title: "别人的任务", startDate: today });
  const instBefore = await findInstance(admin, task.id);
  assert.equal(instBefore.status, "pending");

  // alice 拿着 admin 的 task id 尝试所有写接口
  assert.equal((await alice.delete(`/tasks/${task.id}`)).status, 404);
  assert.equal((await alice.post(`/tasks/${task.id}/pause`)).status, 404);
  assert.equal((await alice.post(`/tasks/${task.id}/resume`)).status, 404);
  assert.equal((await alice.post(`/tasks/${task.id}/restore`)).status, 404);
  assert.equal((await alice.patch(`/tasks/${task.id}`, { title: "越权改" })).status, 404);
  assert.equal((await alice.post(`/instances/${instBefore.id}/done`)).status, 404);
  assert.equal((await alice.patch(`/instances/${instBefore.id}`, { dueDate: addDays(today, -1) })).status, 404);

  // admin 的实例必须原封不动
  const instAfter = await findInstance(admin, task.id);
  assert.equal(instAfter.id, instBefore.id);
  assert.equal(instAfter.status, "pending");

  // 自己的任务可以正常删除/暂停
  const mine = await createTask(alice, { title: "alice 自己的任务", startDate: today });
  assert.equal((await alice.post(`/tasks/${mine.id}/pause`)).status, 200);
  assert.equal((await alice.post(`/tasks/${mine.id}/resume`)).status, 200);
  assert.equal((await alice.delete(`/tasks/${mine.id}`)).status, 200);
});

test("实例状态机：通知仲裁、推迟、静音、提醒计数", async () => {
  const today = (await bootstrap(admin)).today as string;

  // 首次选择优先
  const t1 = await createTask(admin, { title: "通知仲裁", startDate: today, remindOffsets: [0] });
  const i1 = await findInstance(admin, t1.id);
  const snooze = await admin.post(`/instances/${i1.id}/snooze`, { minutes: 10, via: "notification" });
  assert.equal(snooze.status, 200);
  assert.equal(snooze.data.snoozeCount, 1);
  assert.equal(snooze.data.actedKind, undefined); // acted_kind 不对外暴露，靠行为验证
  const conflict = await admin.post(`/instances/${i1.id}/done`, { via: "notification" });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.error.code, "ALREADY_ACTED");
  // App 内主动操作不受限
  const done = await admin.post(`/instances/${i1.id}/done`, { by: "web" });
  assert.equal(done.status, 200);
  assert.equal(done.data.status, "done");
  // undone 清掉本轮首次处置
  assert.equal((await admin.post(`/instances/${i1.id}/undone`)).status, 200);
  const skip = await admin.post(`/instances/${i1.id}/skip`, { via: "notification" });
  assert.equal(skip.status, 200);
  assert.equal(skip.data.status, "skipped");

  // 静音后主动推迟：应清掉 mute_until，否则响前核对仍认为 muted
  const t2 = await createTask(admin, { title: "静音再推迟", startDate: today, remindOffsets: [0] });
  const i2 = await findInstance(admin, t2.id);
  const muted = await admin.post(`/instances/${i2.id}/mute`, {});
  assert.equal(muted.status, 200);
  assert.ok(muted.data.muteUntil);
  assert.equal((await admin.get(`/instances/${i2.id}/state`)).data.muted, true);
  const snoozed = await admin.post(`/instances/${i2.id}/snooze`, { minutes: 5 });
  assert.equal(snoozed.status, 200);
  assert.equal(snoozed.data.snoozeCount, 1);
  const st = await admin.get(`/instances/${i2.id}/state`);
  assert.equal(st.data.muted, false);
  assert.equal(st.data.snoozed, true);
  // 未到点再次点击：只延长时间，不重复扣次数
  const extended = await admin.post(`/instances/${i2.id}/snooze`, { minutes: 10 });
  assert.equal(extended.status, 200);
  assert.equal(extended.data.snoozeCount, 1);

  // 提醒计数：auto 占每日额度，snooze/nudge 不占，但都累加 fireCount
  const t3 = await createTask(admin, { title: "提醒计数", startDate: today, remindOffsets: [0], remindMax: 3 });
  const i3 = await findInstance(admin, t3.id);
  const r1 = await admin.post(`/instances/${i3.id}/reminded`, { kind: "auto" });
  assert.equal(r1.status, 200);
  assert.equal(r1.data.remindCount, 1);
  assert.equal(r1.data.fireCount, 1);
  assert.equal(r1.data.remindersLeft, 2);
  const r2 = await admin.post(`/instances/${i3.id}/reminded`, { kind: "snooze" });
  assert.equal(r2.data.remindCount, 1);
  assert.equal(r2.data.fireCount, 2);
  const r3 = await admin.post(`/instances/${i3.id}/reminded`, { kind: "nudge" });
  assert.equal(r3.data.remindCount, 1);
  assert.equal(r3.data.fireCount, 3);
});

test("批量操作、顺延清理与事务行为", async () => {
  const today = (await bootstrap(admin)).today as string;

  const badIds = await admin.post("/instances/bulk", { ids: [], action: "done" });
  assert.equal(badIds.status, 400);
  const badAction = await admin.post("/instances/bulk", { ids: [1], action: "explode" });
  assert.equal(badAction.status, 400);

  // 逾期任务批量顺延：清掉 mute_until/acted_kind 并记录 movedFrom
  const old = await createTask(admin, { title: "逾期顺延", startDate: addDays(today, -2) });
  const oldInst = await findInstance(admin, old.id);
  assert.ok(oldInst.dueDate < today);
  await admin.post(`/instances/${oldInst.id}/mute`, {});
  const postponed = await admin.post("/instances/bulk", { ids: [oldInst.id], action: "postpone", by: "web" });
  assert.equal(postponed.status, 200);
  assert.equal(postponed.data.affected, 1);
  const moved = await findInstance(admin, old.id);
  assert.equal(moved.id, oldInst.id);
  assert.equal(moved.dueDate, today);
  assert.equal(moved.isOverridden, true);
  assert.deepEqual(moved.movedFrom, [oldInst.dueDate]);
  assert.equal(moved.muteUntil, null);

  // 批量完成后再撤销，必须清掉 acted_kind，否则通知栏动作会被误判为「已处置」
  const bulkDone = await createTask(admin, { title: "批量完成", startDate: today });
  const inst = await findInstance(admin, bulkDone.id);
  const done = await admin.post("/instances/bulk", { ids: [inst.id], action: "done", by: "web" });
  assert.equal(done.status, 200);
  assert.equal(done.data.affected, 1);
  assert.equal((await findInstance(admin, bulkDone.id)).status, "done");
  const undone = await admin.post("/instances/bulk", { ids: [inst.id], action: "undone", by: "web" });
  assert.equal(undone.status, 200);
  assert.equal(undone.data.affected, 1);
  assert.equal((await findInstance(admin, bulkDone.id)).status, "pending");
  const notifySkip = await admin.post(`/instances/${inst.id}/skip`, { via: "notification" });
  assert.equal(notifySkip.status, 200);

  // PATCH /instances/:id 校验 dueAt 并记录顺延来源
  const patchTask = await createTask(admin, { title: "单条改期", startDate: today });
  const patchInst = await findInstance(admin, patchTask.id);
  assert.equal((await admin.patch(`/instances/${patchInst.id}`, { dueAt: "not-a-date" })).status, 400);
  const tomorrow = addDays(today, 1);
  const patched = await admin.patch(`/instances/${patchInst.id}`, { dueDate: tomorrow });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.dueDate, tomorrow);
  assert.deepEqual(patched.data.movedFrom, [today]);
  assert.equal(patched.data.muteUntil, null);
});

test("/bootstrap 返回历史一次性实例、movedFrom、导出与 ETag", async () => {
  const boot = await bootstrap(admin);
  const today = boot.today as string;

  // 30 天前完成的一次性任务，默认窗口 [today-10, today+2] 之外的实例也必须返回
  const oldDate = addDays(today, -30);
  const oldTask = await createTask(admin, { title: "30 天前一次性", startDate: oldDate });
  const oldInst = await findInstance(admin, oldTask.id);
  const oldDone = await admin.post(`/instances/${oldInst.id}/done`, { by: "web" });
  assert.equal(oldDone.status, 200);

  const boot2 = await bootstrap(admin);
  const historical = boot2.instances.items.find((i: any) => i.taskId === oldTask.id);
  assert.ok(historical, "窗口外的一次性任务历史实例应随 bootstrap 返回");
  assert.equal(historical.status, "done");
  assert.equal(historical.dueDate, oldDate);

  // /instances 同样包含
  const instList = await admin.get("/instances");
  assert.ok(instList.data.items.some((i: any) => i.id === oldInst.id && i.status === "done"));

  // JSON 全量导出
  const json = await admin.get("/export.json");
  assert.equal(json.status, 200);
  assert.ok(Array.isArray(json.data.tasks));
  assert.ok(json.data.instances.some((i: any) => i.id === oldInst.id));
  assert.ok(json.data.tasks.some((t: any) => t.id === oldTask.id));
  assert.match(json.headers.get("content-disposition") ?? "", /etoe-export\.json/);

  // ICS 导出
  const ics = await admin.get("/export.ics");
  assert.equal(ics.status, 200);
  assert.match(ics.headers.get("content-type") ?? "", /text\/calendar/);
  assert.ok(ics.text.startsWith("BEGIN:VCALENDAR"));
  assert.ok(ics.text.includes("SUMMARY:30 天前一次性"));
  assert.ok(ics.text.includes("END:VCALENDAR"));

  // ETag / 304
  const plan = await admin.get("/plan");
  assert.equal(plan.status, 200);
  const etag = plan.headers.get("etag");
  assert.ok(etag);
  const cached = await admin.get("/plan", { "If-None-Match": etag! });
  assert.equal(cached.status, 304);

  // /bootstrap 默认窗口包含「接下来 7 天」（明天 ~ 今天+7），不包含第 8 天
  const day7 = addDays(today, 7);
  const day8 = addDays(today, 8);
  const t7 = await createTask(admin, {
    title: "七天后的任务",
    kind: "recurring",
    startDate: day7,
    rrule: { type: "daily", interval: 1 },
  });
  const t8 = await createTask(admin, {
    title: "八天后的任务",
    kind: "recurring",
    startDate: day8,
    rrule: { type: "daily", interval: 1 },
  });
  const upcomingBoot = await bootstrap(admin);
  assert.ok(upcomingBoot.instances.items.some((i: any) => i.taskId === t7.id && i.dueDate === day7));
  assert.ok(!upcomingBoot.instances.items.some((i: any) => i.taskId === t8.id));
});

test("全局搜索返回匹配任务与历史实例", async () => {
  const today = (await bootstrap(admin)).today as string;
  const needle = "独一无二检索词";
  const task = await createTask(admin, {
    title: `测试${needle}任务`,
    startDate: today,
    notes: "备注里也带上关键词",
    tags: ["检索标签"],
  });
  const res = await admin.get(`/search?q=${encodeURIComponent(needle)}`);
  assert.equal(res.status, 200);
  assert.ok(res.data.tasks.some((t: any) => t.id === task.id));
  assert.ok(res.data.instances.some((i: any) => i.taskId === task.id && i.title.includes(needle)));
  assert.equal(res.data.instances[0].status, "pending");
  assert.ok(Array.isArray(res.data.instances[0].title) === false);

  const tagRes = await admin.get(`/search?q=${encodeURIComponent("检索标签")}`);
  assert.ok(tagRes.data.tasks.some((t: any) => t.id === task.id));

  const empty = await admin.get("/search?q=");
  assert.deepEqual(empty.data, { q: "", tasks: [], instances: [] });
  assert.equal((await new Client().get(`/search?q=${needle}`)).status, 401);
});

test("收件箱速记：增删改、bootstrap 同步与用户隔离", async () => {
  const before = (await bootstrap(alice)).planVersion;
  const created = await alice.post("/inbox", { content: "明天 9点 交周报 @工作" });
  assert.equal(created.status, 201, created.text);
  const item = created.data;
  assert.equal(item.content, "明天 9点 交周报 @工作");
  assert.equal(item.convertedAt, null);

  const boot = await bootstrap(alice);
  assert.ok(boot.planVersion > before);
  assert.ok(boot.inbox.some((i: any) => i.id === item.id && i.content === "明天 9点 交周报 @工作"));

  // 用户隔离：其他用户的收件箱看不到，也不能改/删
  assert.ok(!(await bootstrap(admin)).inbox.some((i: any) => i.id === item.id));
  assert.equal((await admin.patch(`/inbox/${item.id}`, { content: "偷改" })).status, 404);
  assert.equal((await admin.delete(`/inbox/${item.id}`)).status, 404);

  // 校验：空内容、超长内容拒绝
  assert.equal((await alice.post("/inbox", { content: "   " })).status, 400);
  assert.equal((await alice.post("/inbox", { content: "x".repeat(2001) })).status, 400);

  const patched = await alice.patch(`/inbox/${item.id}`, { content: "改过的速记" });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.content, "改过的速记");
  const list = await alice.get("/inbox");
  assert.equal(list.status, 200);
  assert.deepEqual(
    list.data.items.map((i: any) => i.content),
    ["改过的速记"],
  );

  assert.equal((await alice.delete(`/inbox/${item.id}`)).status, 200);
  assert.ok(!(await bootstrap(alice)).inbox.some((i: any) => i.id === item.id));
  assert.equal((await alice.delete(`/inbox/${item.id}`)).status, 404);
  assert.equal((await new Client().get("/inbox")).status, 401);
});

test("JSON 导入恢复：覆盖当前账号数据并校验确认文字", async () => {
  const created = await admin.post("/admin/users", {
    username: "importer",
    password: "password123",
    role: "member",
  });
  assert.equal(created.status, 201);
  const u = new Client();
  assert.equal((await u.post("/auth/login", { username: "importer", password: "password123" })).status, 200);
  const today = (await bootstrap(u)).today as string;

  const proj = await u.post("/projects", { name: "导入项目", color: "#123456" });
  assert.equal(proj.status, 201);
  const task = await createTask(u, {
    title: "导入任务",
    projectId: proj.data.id,
    startDate: today,
    tags: ["导入"],
    checklist: [{ text: "检查项", done: true }],
  });
  const inst = await findInstance(u, task.id);
  assert.equal((await u.post(`/instances/${inst.id}/done`, { by: "web" })).status, 200);
  assert.equal((await u.post("/inbox", { content: "导入速记" })).status, 201);
  const goal = await u.post("/goals", {
    title: "导入目标",
    targetValue: 3,
    currentValue: 1,
    unit: "次",
    projectId: proj.data.id,
  });
  assert.equal(goal.status, 201, goal.text);
  const focus = await u.post("/focus/sessions", {
    title: "导入专注",
    mode: "stopwatch",
    startedAt: new Date(Date.now() - 10_000).toISOString(),
    endedAt: new Date().toISOString(),
    durationSeconds: 120,
  });
  assert.equal(focus.status, 201, focus.text);
  const block = await u.post("/blocks", {
    title: "导入时间块",
    date: today,
    startTime: "14:00",
    endTime: "15:00",
  });
  assert.equal(block.status, 201, block.text);
  const exported = await u.get("/export.json");
  assert.equal(exported.status, 200);
  assert.equal(exported.data.schemaVersion, 6);
  assert.equal(exported.data.inbox.length, 1);
  assert.equal(exported.data.goals.length, 1);
  assert.equal(exported.data.focusSessions.length, 1);
  assert.equal(exported.data.timeBlocks.length, 1);

  // 清空后再导入，数据应完整恢复
  assert.equal((await u.post("/me/clear", { scope: "tasks", confirm: "importer" })).status, 200);
  assert.equal((await bootstrap(u)).tasks.length, 0);
  // 覆盖导入会替换现有收件箱速记
  assert.equal((await u.post("/inbox", { content: "临时速记" })).status, 201);

  const badConfirm = await u.post("/import", { confirm: "wrong", data: exported.data });
  assert.equal(badConfirm.status, 400);
  const badShape = await u.post("/import", { confirm: "importer", data: { tasks: [] } });
  assert.equal(badShape.status, 400);

  const imported = await u.post("/import", { confirm: "importer", data: exported.data });
  assert.equal(imported.status, 200, imported.text);
  assert.equal(imported.data.imported.projects, 1);
  assert.equal(imported.data.imported.tasks, 1);
  assert.equal(imported.data.imported.instances, 1);
  assert.equal(imported.data.imported.inbox, 1);
  assert.equal(imported.data.imported.goals, 1);
  assert.equal(imported.data.imported.focusSessions, 1);
  assert.equal(imported.data.imported.timeBlocks, 1);
  const restoredBlocks = await u.get(`/blocks?from=${today}&to=${today}`);
  assert.equal(restoredBlocks.status, 200);
  assert.equal(restoredBlocks.data.blocks.length, 1);
  assert.equal(restoredBlocks.data.blocks[0].title, "导入时间块");
  const restoredFocus = await u.get(`/focus/sessions?from=${today}&to=${today}`);
  assert.equal(restoredFocus.status, 200);
  assert.equal(restoredFocus.data.totalSessions, 1);
  assert.equal(restoredFocus.data.sessions[0].title, "导入专注");

  const after = await bootstrap(u);
  assert.equal(after.projects.length, 1);
  assert.deepEqual(
    after.inbox.map((i: any) => i.content),
    ["导入速记"],
  );
  assert.equal(after.goals.length, 1);
  assert.equal(after.goals[0].title, "导入目标");
  assert.equal(after.goals[0].projectId, after.projects[0].id);
  assert.equal(after.goals[0].currentValue, 1);
  assert.equal(after.projects[0].name, "导入项目");
  assert.equal(after.tasks.length, 1);
  assert.equal(after.tasks[0].title, "导入任务");
  assert.deepEqual(after.tasks[0].tags, ["导入"]);
  assert.deepEqual(after.tasks[0].checklist, [{ text: "检查项", done: true }]);
  const restored = after.instances.items.find((i: any) => i.taskId === after.tasks[0].id);
  assert.equal(restored?.status, "done");
  assert.equal((await new Client().post("/import", { confirm: "importer", data: exported.data })).status, 401);

  // 合并导入：保留现有数据，同名项目归并，不改设置
  assert.equal((await u.patch("/settings", { overduePromptDays: 5 })).status, 200);
  const merged = await u.post("/import", { mode: "merge", data: exported.data });
  assert.equal(merged.status, 200, merged.text);
  assert.equal(merged.data.mode, "merge");
  assert.equal(merged.data.imported.projects, 0);
  assert.equal(merged.data.imported.tasks, 1);
  assert.equal(merged.data.imported.instances, 1);
  assert.equal(merged.data.imported.inbox, 1);
  assert.equal(merged.data.imported.goals, 1);
  assert.equal(merged.data.imported.focusSessions, 1);
  assert.equal(merged.data.imported.timeBlocks, 1);
  const mergedBlocks = await u.get(`/blocks?from=${today}&to=${today}`);
  assert.equal(mergedBlocks.data.blocks.length, 2);
  const mergedFocus = await u.get(`/focus/sessions?from=${today}&to=${today}`);
  assert.equal(mergedFocus.data.totalSessions, 2);
  const afterMerge = await bootstrap(u);
  assert.equal(afterMerge.projects.length, 1);
  assert.equal(afterMerge.tasks.length, 2);
  assert.equal(afterMerge.inbox.length, 2);
  assert.equal(afterMerge.goals.length, 2);
  assert.equal((await u.get("/settings")).data.overduePromptDays, 5);
  assert.equal((await u.post("/import", { mode: "weird", data: exported.data })).status, 400);
});

test("TOTP 两步验证：开启、登录校验、动态码登录与关闭", async () => {
  const created = await admin.post("/admin/users", {
    username: "totpuser",
    password: "password123",
    role: "member",
  });
  assert.equal(created.status, 201);
  const u = new Client();
  assert.equal((await u.post("/auth/login", { username: "totpuser", password: "password123" })).status, 200);
  const setup = await u.post("/auth/totp/setup", {});
  assert.equal(setup.status, 200);
  const secret = setup.data.secret as string;
  assert.match(secret, /^[A-Z2-7]+$/);
  assert.match(setup.data.uri, /^otpauth:\/\/totp\//);

  const wrongEnable = await u.post("/auth/totp/enable", { secret, code: "000000" });
  assert.equal(wrongEnable.status, 400);
  const enabled = await u.post("/auth/totp/enable", { secret, code: totpCode(secret) });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.data.recoveryCodes.length, 10);
  assert.match(enabled.data.recoveryCodes[0], /^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
  assert.equal((await u.get("/auth/me")).data.user.totpEnabled, true);
  assert.equal((await u.post("/auth/totp/setup", {})).status, 409);

  const need = await new Client().post("/auth/login", { username: "totpuser", password: "password123" });
  assert.equal(need.status, 401);
  assert.equal(need.data.error.code, "TOTP_REQUIRED");
  const invalid = await new Client().post("/auth/login", {
    username: "totpuser",
    password: "password123",
    totp: "000000",
  });
  assert.equal(invalid.status, 401);
  assert.equal(invalid.data.error.code, "TOTP_INVALID");
  const ok = await new Client().post("/auth/login", {
    username: "totpuser",
    password: "password123",
    totp: totpCode(secret),
  });
  assert.equal(ok.status, 200);
  const device = await new Client().post("/auth/login", {
    username: "totpuser",
    password: "password123",
    totp: totpCode(secret),
    device: { name: "验证器测试", platform: "android" },
  });
  assert.equal(device.status, 200);
  assert.ok(device.data.device.token);

  // 恢复码：可替代动态码登录，用一次后作废；大小写/连字符不敏感
  const recovery = enabled.data.recoveryCodes[0] as string;
  const recoveryLogin = await new Client().post("/auth/login", {
    username: "totpuser",
    password: "password123",
    totp: recovery.toLowerCase().replaceAll("-", ""),
  });
  assert.equal(recoveryLogin.status, 200);
  const reused = await new Client().post("/auth/login", {
    username: "totpuser",
    password: "password123",
    totp: recovery,
  });
  assert.equal(reused.status, 401);
  assert.equal(reused.data.error.code, "TOTP_INVALID");
  assert.equal(
    (
      await new Client().post("/auth/login", {
        username: "totpuser",
        password: "password123",
        totp: enabled.data.recoveryCodes[1],
      })
    ).status,
    200,
  );

  assert.equal(
    (await u.post("/auth/totp/disable", { password: "wrong-password", code: totpCode(secret) })).status,
    400,
  );
  assert.equal((await u.post("/auth/totp/disable", { password: "password123", code: "000000" })).status, 400);
  const disabled = await u.post("/auth/totp/disable", { password: "password123", code: totpCode(secret) });
  assert.equal(disabled.status, 200);
  assert.equal((await u.get("/auth/me")).data.user.totpEnabled, false);
  assert.equal(
    (await new Client().post("/auth/login", { username: "totpuser", password: "password123" })).status,
    200,
  );
});

test("设备令牌（Bearer）鉴权与吊销", async () => {
  const deviceLogin = await new Client().post("/auth/login", {
    username: "admin",
    password: "password123",
    device: { name: "回归测试手机", platform: "android" },
  });
  assert.equal(deviceLogin.status, 200);
  const token = deviceLogin.data.device.token as string;
  assert.ok(token);

  const bearer = new Client();
  bearer.bearer = token;
  const me = await bearer.get("/auth/me");
  assert.equal(me.status, 200);
  assert.equal(me.data.user.username, "admin");

  // App 内 ICS 导出依赖 Bearer（修复前会被 401）
  const ics = await bearer.get("/export.ics");
  assert.equal(ics.status, 200);
  assert.ok(ics.text.includes("BEGIN:VCALENDAR"));

  const devices = await admin.get("/devices");
  const device = devices.data.find((d: any) => d.name === "回归测试手机");
  assert.ok(device);

  const removed = await admin.delete(`/devices/${device.id}`);
  assert.equal(removed.status, 200);
  const afterRevoke = await bearer.get("/auth/me");
  assert.equal(afterRevoke.status, 401);
  assert.equal((await bearer.get("/export.ics")).status, 401);
});

test("CalDAV 双向同步第一阶段：发现、任务 VTODO、时间块 VEVENT、ETag 与 sync-collection", async () => {
  const meRes = await admin.get("/auth/me");
  const tz = meRes.data.user.timezone as string;
  const fullTok = await admin.post("/tokens", {
    name: "CalDAV 双向同步",
    scopes: ["read", "write"],
    expiresInDays: 30,
  });
  assert.equal(fullTok.status, 201, fullTok.text);
  const roTok = await admin.post("/tokens", { name: "CalDAV 只读", scopes: ["read"] });
  assert.equal(roTok.status, 201, roTok.text);
  const hookTok = await admin.post("/tokens", { name: "CalDAV Webhook", kind: "webhook" });
  assert.equal(hookTok.status, 201, hookTok.text);

  const token = fullTok.data.token as string;
  const readonlyToken = roTok.data.token as string;
  const webhookToken = hookTok.data.token as string;
  const davBase = `${baseUrl}/api/v1/caldav`;
  const basic = (user: string, pass: string) => "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");

  async function dav(
    method: string,
    p: string,
    options: {
      body?: string;
      headers?: Record<string, string>;
      auth?: string | null;
      contentType?: string;
    } = {},
  ) {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.auth !== null) headers.Authorization = options.auth ?? basic("admin", token);
    if (options.body !== undefined) headers["Content-Type"] = options.contentType ?? "application/xml; charset=utf-8";
    const res = await fetch(`${davBase}${p}`, { method, headers, body: options.body });
    const text = await res.text();
    return { status: res.status, text, headers: res.headers };
  }

  const propfindBody =
    '<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"><D:allprop/></D:propfind>';
  const stamp = (date: string, time: string) =>
    zonedToUtc(date, time, tz)
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}/, "");
  const vtodo = (uid: string, summary: string, extra = "") =>
    `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VTODO\r\nUID:${uid}\r\n` +
    `DTSTAMP:20300101T000000Z\r\nSUMMARY:${summary}\r\n${extra}END:VTODO\r\nEND:VCALENDAR\r\n`;
  const vevent = (uid: string, summary: string, start: string, end: string, extra = "") =>
    `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:${uid}\r\n` +
    `DTSTAMP:20300101T000000Z\r\nDTSTART:${start}\r\nDTEND:${end}\r\nSUMMARY:${summary}\r\n` +
    `${extra}END:VEVENT\r\nEND:VCALENDAR\r\n`;
  const syncBody = (syncToken: string, withData = true) =>
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<D:sync-collection xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">' +
    `<D:sync-token>${syncToken}</D:sync-token><D:sync-level>1</D:sync-level>` +
    `<D:prop><D:getetag/>${withData ? "<C:calendar-data/>" : ""}</D:prop></D:sync-collection>`;
  const syncRev = (text: string, collection: string): number => {
    const m = new RegExp(`<D:sync-token>[^<]*\\/${collection}\\/(\\d+)<\\/D:sync-token>`).exec(text);
    assert.ok(m, `未找到 sync-token：${text.slice(0, 400)}`);
    return Number(m[1]);
  };

  // 鉴权：未登录 401、错误密码/用户名/Webhook 令牌 401、只读令牌可读不可写
  const noAuth = await dav("PROPFIND", "/", { auth: null, body: propfindBody });
  assert.equal(noAuth.status, 401);
  assert.match(noAuth.headers.get("www-authenticate") ?? "", /^Basic /);
  assert.equal((await dav("PROPFIND", "/", { auth: basic("admin", "etp_wrong"), body: propfindBody })).status, 401);
  assert.equal((await dav("PROPFIND", "/", { auth: basic("other", token), body: propfindBody })).status, 401);
  assert.equal((await dav("PROPFIND", "/", { auth: basic("admin", webhookToken), body: propfindBody })).status, 401);
  assert.equal((await dav("PROPFIND", "/", { auth: null, body: propfindBody })).headers.get("dav")?.includes("calendar-access") ?? false, false);
  const roRoot = await dav("PROPFIND", "/", { auth: basic("admin", readonlyToken), body: propfindBody });
  assert.equal(roRoot.status, 207, roRoot.text);
  assert.match(roRoot.headers.get("dav") ?? "", /calendar-access/);
  const roPut = await dav("PUT", "/calendars/admin/tasks/readonly.ics", {
    auth: basic("admin", readonlyToken),
    body: vtodo("ro-uid@test", "只读令牌不应写入"),
  });
  assert.equal(roPut.status, 403);

  // 发现：root → principal → calendar home → 两个集合
  const root = await dav("PROPFIND", "/", { body: propfindBody });
  assert.equal(root.status, 207, root.text);
  assert.ok(root.text.includes("/api/v1/caldav/principals/admin/"));
  assert.ok(root.text.includes("current-user-principal"));
  const principal = await dav("PROPFIND", "/principals/admin/", { body: propfindBody });
  assert.equal(principal.status, 207, principal.text);
  assert.ok(principal.text.includes("calendar-home-set"));
  assert.ok(principal.text.includes("/api/v1/caldav/calendars/admin/"));
  const home = await dav("PROPFIND", "/calendars/admin/", {
    headers: { Depth: "1" },
    body: propfindBody,
  });
  assert.equal(home.status, 207, home.text);
  assert.ok(home.text.includes("/api/v1/caldav/calendars/admin/tasks/"));
  assert.ok(home.text.includes("/api/v1/caldav/calendars/admin/events/"));
  assert.ok(home.text.includes('name="VTODO"'));
  assert.ok(home.text.includes('name="VEVENT"'));

  const tasksPath = "/calendars/admin/tasks/";
  const baseTasks = await dav("PROPFIND", tasksPath, { headers: { Depth: "1" }, body: propfindBody });
  assert.equal(baseTasks.status, 207, baseTasks.text);
  assert.ok(baseTasks.text.includes("supported-calendar-component-set"));
  assert.ok(baseTasks.text.includes("getctag"));

  // PUT 新建 VTODO：标题/备注/标签/优先级/日期时间/循环规则写入任务
  const uid1 = "caldav-task-1@test";
  const task1Body = vtodo(uid1, "CalDAV 联调任务", 
    `DESCRIPTION:来自 CalDAV\r\nCATEGORIES:工作,测试\r\nPRIORITY:1\r\n` +
    `DUE:${stamp("2030-01-02", "09:30")}\r\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE\r\n`);
  const putTask1 = await dav("PUT", `${tasksPath}dav-task-1.ics`, {
    body: task1Body,
    contentType: "text/calendar; charset=utf-8",
  });
  assert.equal(putTask1.status, 201, putTask1.text);
  const etag1 = putTask1.headers.get("etag");
  assert.match(etag1 ?? "", /^".+"$/);

  const gotTask1 = await dav("GET", `${tasksPath}dav-task-1.ics`);
  assert.equal(gotTask1.status, 200, gotTask1.text);
  assert.ok(gotTask1.text.includes("BEGIN:VTODO"));
  assert.ok(gotTask1.text.includes(`UID:${uid1}`));
  assert.ok(gotTask1.text.includes("SUMMARY:CalDAV 联调任务"));
  assert.ok(gotTask1.text.includes("CATEGORIES:工作,测试"));
  assert.ok(gotTask1.text.includes("RRULE:FREQ=WEEKLY;BYDAY=MO,WE"));
  const notModified = await dav("GET", `${tasksPath}dav-task-1.ics`, {
    headers: { "If-None-Match": etag1! },
  });
  assert.equal(notModified.status, 304);
  const headTask1 = await dav("HEAD", `${tasksPath}dav-task-1.ics`);
  assert.equal(headTask1.status, 200);
  assert.equal(headTask1.headers.get("etag"), etag1);
  const collectionIcs = await dav("GET", tasksPath);
  assert.equal(collectionIcs.status, 200, collectionIcs.text);
  assert.ok(collectionIcs.text.includes("BEGIN:VCALENDAR"));
  assert.ok(collectionIcs.text.includes("SUMMARY:CalDAV 联调任务"));

  const tasksAfterPut = await admin.get("/tasks?status=active");
  const t1 = tasksAfterPut.data.find((t: any) => t.title === "CalDAV 联调任务");
  assert.ok(t1, "CalDAV 创建的任务应出现在任务列表");
  assert.equal(t1.notes, "来自 CalDAV");
  assert.equal(t1.priority, 2);
  assert.deepEqual(t1.tags, ["工作", "测试"]);
  assert.equal(t1.startDate, "2030-01-02");
  assert.equal(t1.dueTime, "09:30");
  assert.equal(t1.kind, "recurring");
  assert.deepEqual(t1.rrule, { type: "weekly", days: [1, 3] });
  assert.match((await admin.get(`/tasks/${t1.id}/revisions`)).data.items[0].summary, /创建任务/);

  const depth1Tasks = await dav("PROPFIND", tasksPath, { headers: { Depth: "1" }, body: propfindBody });
  assert.equal(depth1Tasks.status, 207);
  assert.ok(depth1Tasks.text.includes("/caldav/calendars/admin/tasks/dav-task-1.ics"));
  assert.ok(depth1Tasks.text.includes(etag1!));

  // 首次 sync-collection（空 token）返回全量资源 + 最新 token
  const initialSync = await dav("REPORT", tasksPath, { body: syncBody("") });
  assert.equal(initialSync.status, 207, initialSync.text);
  assert.ok(initialSync.text.includes("dav-task-1.ics"));
  assert.ok(initialSync.text.includes("SUMMARY:CalDAV 联调任务"));
  const rev1 = syncRev(initialSync.text, "tasks");

  // calendar-multiget：存在返回 calendar-data，不存在返回 404
  const multiget = await dav("REPORT", tasksPath, {
    body:
      '<?xml version="1.0" encoding="utf-8"?><C:calendar-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">' +
      "<D:prop><D:getetag/><C:calendar-data/></D:prop>" +
      `<D:href>/api/v1/caldav/calendars/admin/tasks/dav-task-1.ics</D:href>` +
      `<D:href>/api/v1/caldav/calendars/admin/tasks/missing.ics</D:href></C:calendar-multiget>`,
  });
  assert.equal(multiget.status, 207, multiget.text);
  assert.ok(multiget.text.includes("SUMMARY:CalDAV 联调任务"));
  assert.ok(multiget.text.includes("HTTP/1.1 404 Not Found"));

  // 网页 PATCH 任务后，CalDAV 增量同步能看到变更且 token 前进
  assert.equal((await admin.patch(`/tasks/${t1.id}`, { title: "CalDAV 联调任务-网页改" })).status, 200);
  const syncAfterWebPatch = await dav("REPORT", tasksPath, {
    body: syncBody(`http://etoe.pidexe.eu.org/ns/sync/tasks/${rev1}`),
  });
  assert.equal(syncAfterWebPatch.status, 207, syncAfterWebPatch.text);
  assert.ok(syncAfterWebPatch.text.includes("SUMMARY:CalDAV 联调任务-网页改"));
  const rev2 = syncRev(syncAfterWebPatch.text, "tasks");
  assert.ok(rev2 > rev1);

  // CalDAV 更新任务：ETag 变化、If-Match 冲突 412、字段映射（全天 DUE / 优先级 / 标签清空）
  const got2 = await dav("GET", `${tasksPath}dav-task-1.ics`);
  const etag2 = got2.headers.get("etag");
  assert.ok(etag2 && etag2 !== etag1);
  const stalePut = await dav("PUT", `${tasksPath}dav-task-1.ics`, {
    headers: { "If-Match": '"bogus"' },
    contentType: "text/calendar; charset=utf-8",
    body: vtodo(uid1, "不应写入", "PRIORITY:9\r\n"),
  });
  assert.equal(stalePut.status, 412);
  const putUpdate = await dav("PUT", `${tasksPath}dav-task-1.ics`, {
    headers: { "If-Match": etag2! },
    contentType: "text/calendar; charset=utf-8",
    body: vtodo(uid1, "CalDAV 联调任务-客户端改", "DESCRIPTION:客户端备注\r\nPRIORITY:9\r\nDUE;VALUE=DATE:20300105\r\n"),
  });
  assert.equal(putUpdate.status, 204, putUpdate.text);
  const etag3 = putUpdate.headers.get("etag");
  assert.ok(etag3 && etag3 !== etag2);
  const t1Updated = (await admin.get(`/tasks/${t1.id}`)).data;
  assert.equal(t1Updated.title, "CalDAV 联调任务-客户端改");
  assert.equal(t1Updated.notes, "客户端备注");
  assert.equal(t1Updated.priority, 0);
  assert.deepEqual(t1Updated.tags, []);
  assert.equal(t1Updated.startDate, "2030-01-05");
  assert.equal(t1Updated.dueTime, null);
  assert.equal(t1Updated.kind, "once");
  assert.equal(t1Updated.rrule, null);
  assert.ok(t1Updated.version >= t1.version + 2);
  assert.ok((await admin.get(`/tasks/${t1.id}/revisions`)).data.items.length >= 3);

  // 新资源 UID 冲突 409 no-uid-conflict
  const dupUid = await dav("PUT", `${tasksPath}dup-uid.ics`, {
    contentType: "text/calendar; charset=utf-8",
    body: vtodo(uid1, "重复 UID 任务"),
  });
  assert.equal(dupUid.status, 409, dupUid.text);
  assert.ok(dupUid.text.includes("no-uid-conflict"));
  assert.ok(!(await admin.get("/tasks?status=active")).data.some((t: any) => t.title === "重复 UID 任务"));

  // 新建第二个任务并确认同步已看到它
  const uid2 = "caldav-task-2@test";
  const putTask2 = await dav("PUT", `${tasksPath}dav-task-2.ics`, {
    contentType: "text/calendar; charset=utf-8",
    body: vtodo(uid2, "CalDAV 完成测试任务", "DUE;VALUE=DATE:20300106\r\n"),
  });
  assert.equal(putTask2.status, 201, putTask2.text);
  const syncMid = await dav("REPORT", tasksPath, {
    body: syncBody(`http://etoe.pidexe.eu.org/ns/sync/tasks/${rev2}`),
  });
  assert.equal(syncMid.status, 207, syncMid.text);
  assert.ok(syncMid.text.includes("dav-task-2.ics"));
  assert.ok(syncMid.text.includes("SUMMARY:CalDAV 联调任务-客户端改"));
  const rev3 = syncRev(syncMid.text, "tasks");
  assert.ok(rev3 > rev2);

  // 客户端标记 VTODO STATUS:COMPLETED → 任务归档，同步返回删除通知 404
  const t2Etag = putTask2.headers.get("etag");
  const completeTask2 = await dav("PUT", `${tasksPath}dav-task-2.ics`, {
    headers: { "If-Match": t2Etag! },
    contentType: "text/calendar; charset=utf-8",
    body: vtodo(uid2, "CalDAV 完成测试任务", "STATUS:COMPLETED\r\n"),
  });
  assert.equal(completeTask2.status, 204, completeTask2.text);
  assert.equal((await dav("GET", `${tasksPath}dav-task-2.ics`)).status, 404);
  const archived = await admin.get("/tasks?status=archived");
  assert.ok(archived.data.some((t: any) => t.title === "CalDAV 完成测试任务"));
  const syncDeleted = await dav("REPORT", tasksPath, {
    body: syncBody(`http://etoe.pidexe.eu.org/ns/sync/tasks/${rev3}`),
  });
  assert.equal(syncDeleted.status, 207, syncDeleted.text);
  assert.ok(syncDeleted.text.includes("/caldav/calendars/admin/tasks/dav-task-2.ics"));
  assert.ok(syncDeleted.text.includes("HTTP/1.1 404 Not Found"));
  const rev4 = syncRev(syncDeleted.text, "tasks");
  assert.ok(rev4 > rev3);

  // DELETE 任务：If-Match 校验 + 再次同步收到删除通知；无效 sync-token 返回 403 valid-sync-token
  const etagNow = (await dav("GET", `${tasksPath}dav-task-1.ics`)).headers.get("etag");
  assert.equal(
    (await dav("DELETE", `${tasksPath}dav-task-1.ics`, { headers: { "If-Match": '"wrong"' } })).status,
    412,
  );
  assert.equal(
    (await dav("DELETE", `${tasksPath}dav-task-1.ics`, { headers: { "If-Match": etagNow! } })).status,
    204,
  );
  assert.equal((await dav("GET", `${tasksPath}dav-task-1.ics`)).status, 404);
  const syncDeleted2 = await dav("REPORT", tasksPath, {
    body: syncBody(`http://etoe.pidexe.eu.org/ns/sync/tasks/${rev4}`),
  });
  assert.equal(syncDeleted2.status, 207, syncDeleted2.text);
  assert.ok(syncDeleted2.text.includes("/caldav/calendars/admin/tasks/dav-task-1.ics"));
  assert.ok(syncDeleted2.text.includes("HTTP/1.1 404 Not Found"));
  const badToken = await dav("REPORT", tasksPath, {
    body: syncBody("http://etoe.pidexe.eu.org/ns/sync/tasks/not-a-number"),
  });
  assert.equal(badToken.status, 403, badToken.text);
  assert.ok(badToken.text.includes("valid-sync-token"));

  // 既有 eToe 任务在规范资源 task-{id}.ics 下也可直接 GET/PUT
  const canon = await createTask(admin, { title: "CalDAV 规范资源任务", startDate: "2030-03-01" });
  const canonPath = `${tasksPath}task-${canon.id}.ics`;
  const canonGet = await dav("GET", canonPath);
  assert.equal(canonGet.status, 200, canonGet.text);
  assert.ok(canonGet.text.includes(`UID:etoe-task-${canon.id}@etoe`));
  const canonEtag = canonGet.headers.get("etag");
  const canonPut = await dav("PUT", canonPath, {
    headers: { "If-Match": canonEtag! },
    contentType: "text/calendar; charset=utf-8",
    body: vtodo(`etoe-task-${canon.id}@etoe`, "CalDAV 规范资源任务-改", "DUE;VALUE=DATE:20300302\r\n"),
  });
  assert.equal(canonPut.status, 204, canonPut.text);
  const canonAfter = (await admin.get(`/tasks/${canon.id}`)).data;
  assert.equal(canonAfter.title, "CalDAV 规范资源任务-改");
  assert.equal(canonAfter.startDate, "2030-03-02");

  // ---------- 日程集合（VEVENT 时间块） ----------
  const eventsPath = "/calendars/admin/events/";
  const baseEvents = await dav("PROPFIND", eventsPath, { headers: { Depth: "1" }, body: propfindBody });
  assert.equal(baseEvents.status, 207, baseEvents.text);
  assert.ok(baseEvents.text.includes('name="VEVENT"'));

  const event1Body = vevent(
    "caldav-event-1@test",
    "CalDAV 联调日程",
    stamp("2030-02-01", "09:00"),
    stamp("2030-02-01", "10:30"),
    "DESCRIPTION:日程备注\r\n",
  );
  const putEvent1 = await dav("PUT", `${eventsPath}dav-event-1.ics`, {
    body: event1Body,
    contentType: "text/calendar; charset=utf-8",
  });
  assert.equal(putEvent1.status, 201, putEvent1.text);
  const ev1Etag = putEvent1.headers.get("etag");
  assert.match(ev1Etag ?? "", /^".+"$/);
  const blocks1 = await admin.get("/blocks?from=2030-02-01&to=2030-02-01");
  const b1 = blocks1.data.blocks.find((b: any) => b.title === "CalDAV 联调日程");
  assert.ok(b1, "CalDAV 创建的日程应出现在时间块列表");
  assert.equal(b1.date, "2030-02-01");
  assert.equal(b1.startTime, "09:00");
  assert.equal(b1.endTime, "10:30");
  assert.equal(b1.notes, "日程备注");

  const eventsSync1 = await dav("REPORT", eventsPath, { body: syncBody("") });
  assert.equal(eventsSync1.status, 207, eventsSync1.text);
  assert.ok(eventsSync1.text.includes("dav-event-1.ics"));
  const evRev1 = syncRev(eventsSync1.text, "events");

  // 时间冲突 409；跨午夜 23:00–次日 01:00 支持
  const conflictEvent = await dav("PUT", `${eventsPath}dav-event-conflict.ics`, {
    contentType: "text/calendar; charset=utf-8",
    body: vevent(
      "caldav-event-conflict@test",
      "冲突日程",
      stamp("2030-02-01", "09:30"),
      stamp("2030-02-01", "10:00"),
    ),
  });
  assert.equal(conflictEvent.status, 409, conflictEvent.text);
  const crossEvent = await dav("PUT", `${eventsPath}dav-event-2.ics`, {
    contentType: "text/calendar; charset=utf-8",
    body: vevent(
      "caldav-event-2@test",
      "跨午夜日程",
      stamp("2030-02-01", "23:00"),
      stamp("2030-02-02", "01:00"),
    ),
  });
  assert.equal(crossEvent.status, 201, crossEvent.text);
  const b2 = (await admin.get("/blocks?from=2030-02-01&to=2030-02-01")).data.blocks.find(
    (b: any) => b.title === "跨午夜日程",
  );
  assert.ok(b2);
  assert.equal(b2.date, "2030-02-01");
  assert.equal(b2.startTime, "23:00");
  assert.equal(b2.endTime, "01:00");

  // PUT 更新日程（ETag 校验）与循环日程拒绝
  const putEvent1Update = await dav("PUT", `${eventsPath}dav-event-1.ics`, {
    headers: { "If-Match": ev1Etag! },
    contentType: "text/calendar; charset=utf-8",
    body: vevent(
      "caldav-event-1@test",
      "CalDAV 联调日程-改",
      stamp("2030-02-01", "11:00"),
      stamp("2030-02-01", "12:00"),
      "DESCRIPTION:改后备注\r\n",
    ),
  });
  assert.equal(putEvent1Update.status, 204, putEvent1Update.text);
  const evUpdated = (await admin.get("/blocks?from=2030-02-01&to=2030-02-01")).data.blocks.find(
    (b: any) => b.title === "CalDAV 联调日程-改",
  );
  assert.ok(evUpdated);
  assert.equal(evUpdated.startTime, "11:00");
  assert.equal(evUpdated.endTime, "12:00");
  assert.equal(evUpdated.notes, "改后备注");
  const rruleEvent = await dav("PUT", `${eventsPath}dav-event-rrule.ics`, {
    contentType: "text/calendar; charset=utf-8",
    body: vevent(
      "caldav-event-rrule@test",
      "循环日程",
      stamp("2030-02-03", "09:00"),
      stamp("2030-02-03", "10:00"),
      "RRULE:FREQ=DAILY\r\n",
    ),
  });
  assert.equal(rruleEvent.status, 400, rruleEvent.text);
  assert.ok(rruleEvent.text.includes("CALDAV_UNSUPPORTED"));

  const eventsSync2 = await dav("REPORT", eventsPath, {
    body: syncBody(`http://etoe.pidexe.eu.org/ns/sync/events/${evRev1}`),
  });
  assert.equal(eventsSync2.status, 207, eventsSync2.text);
  assert.ok(eventsSync2.text.includes("CalDAV 联调日程-改"));
  assert.ok(eventsSync2.text.includes("跨午夜日程"));
  const evRev2 = syncRev(eventsSync2.text, "events");
  assert.ok(evRev2 > evRev1);

  // DELETE 日程 → 时间块软删，同步返回 404 删除通知
  const ev1Now = (await dav("GET", `${eventsPath}dav-event-1.ics`)).headers.get("etag");
  assert.equal(
    (await dav("DELETE", `${eventsPath}dav-event-1.ics`, { headers: { "If-Match": ev1Now! } })).status,
    204,
  );
  assert.equal((await dav("GET", `${eventsPath}dav-event-1.ics`)).status, 404);
  const blocksAfterDelete = await admin.get("/blocks?from=2030-02-01&to=2030-02-01");
  assert.ok(!blocksAfterDelete.data.blocks.some((b: any) => b.title === "CalDAV 联调日程-改"));
  assert.ok(blocksAfterDelete.data.blocks.some((b: any) => b.title === "跨午夜日程"));
  const eventsSync3 = await dav("REPORT", eventsPath, {
    body: syncBody(`http://etoe.pidexe.eu.org/ns/sync/events/${evRev2}`),
  });
  assert.equal(eventsSync3.status, 207, eventsSync3.text);
  assert.ok(eventsSync3.text.includes("/caldav/calendars/admin/events/dav-event-1.ics"));
  assert.ok(eventsSync3.text.includes("HTTP/1.1 404 Not Found"));
});

test("Webhook 自定义请求头与编辑：校验、测试投递/事件投递携带、PATCH 更新与签名", async () => {
  const received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
  const receiver = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push({ headers: req.headers, body });
      res.writeHead(204);
      res.end();
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", () => resolve()));
  const port = (receiver.address() as net.AddressInfo).port;
  const hookUrl = `http://127.0.0.1:${port}/custom-headers`;
  try {
    const invalidCases: Record<string, unknown>[] = [
      ["Authorization: Bearer x"],
      { "X-eToe-Signature": "evil" },
      { "Content-Type": "text/plain" },
      { "User-Agent": "fake" },
      { "Bad Header": "x" },
      { "X-Test": "line1\nline2" },
      { "x-dup": "1", "X-Dup": "2" },
      Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`X-H${i}`, "v"])),
    ];
    for (const headers of invalidCases) {
      const r = await admin.post("/webhooks", {
        name: "非法请求头",
        url: hookUrl,
        events: ["task.created"],
        headers,
      });
      assert.equal(r.status, 400, `应拒绝非法 headers ${JSON.stringify(headers)}: ${r.text}`);
    }

    const created = await admin.post("/webhooks", {
      name: "自定义头测试",
      url: hookUrl,
      events: ["task.created", "inbox.captured"],
      headers: { Authorization: "Bearer hook-token", "X-Custom": "one" },
    });
    assert.equal(created.status, 201, created.text);
    assert.deepEqual(created.data.headers, { Authorization: "Bearer hook-token", "X-Custom": "one" });
    const endpointId = created.data.id as number;
    const secret = created.data.secret as string;

    const tested = await admin.post(`/webhooks/${endpointId}/test`, {});
    assert.equal(tested.status, 200, tested.text);
    assert.equal(tested.data.ok, true);
    assert.equal(received.length, 1);
    assert.equal(received[0].headers.authorization, "Bearer hook-token");
    assert.equal(received[0].headers["x-custom"], "one");
    assert.equal(received[0].headers["x-etoe-event"], "ping");
    assert.match(String(received[0].headers["x-etoe-signature"]), /^sha256=[0-9a-f]{64}$/);
    assert.equal(JSON.parse(received[0].body).event, "ping");

    // 触发 task.created 事件：同样携带自定义头，且保留头没有被覆盖
    const task = await createTask(admin, { title: "Webhook 自定义头任务", startDate: "2030-04-01" });
    for (let i = 0; i < 80 && received.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(received.length >= 2, "应收到 task.created 事件投递");
    const eventReq = received.find((r) => r.headers["x-etoe-event"] === "task.created");
    assert.ok(eventReq);
    assert.equal(eventReq.headers.authorization, "Bearer hook-token");
    assert.equal(eventReq.headers["x-custom"], "one");
    assert.equal(eventReq.headers["content-type"], "application/json");
    assert.equal(JSON.parse(eventReq.body).data.taskId, task.id);
    const expectedSig = "sha256=" + createHmac("sha256", secret).update(eventReq.body).digest("hex");
    assert.equal(eventReq.headers["x-etoe-signature"], expectedSig);

    // PATCH：编辑名称、地址、事件与自定义请求头，旧自定义头不再发送
    const beforePatch = received.length;
    const patched = await admin.patch(`/webhooks/${endpointId}`, {
      name: "自定义头测试-改",
      events: ["inbox.captured"],
      headers: { "X-New": "two" },
    });
    assert.equal(patched.status, 200, patched.text);
    assert.equal(patched.data.name, "自定义头测试-改");
    assert.deepEqual(patched.data.events, ["inbox.captured"]);
    assert.deepEqual(patched.data.headers, { "X-New": "two" });
    const test2 = await admin.post(`/webhooks/${endpointId}/test`, {});
    assert.equal(test2.status, 200, test2.text);
    assert.equal(received.length, beforePatch + 1);
    const req2 = received[received.length - 1];
    assert.equal(req2.headers["x-new"], "two");
    assert.equal(req2.headers["x-custom"], undefined);
    assert.equal(req2.headers.authorization, undefined);
    assert.equal(req2.headers["x-etoe-event"], "ping");

    // 清空自定义请求头并确认列表返回 {}；删除端点清理
    const cleared = await admin.patch(`/webhooks/${endpointId}`, { headers: {} });
    assert.equal(cleared.status, 200, cleared.text);
    assert.deepEqual(cleared.data.headers, {});
    const listed = (await admin.get("/webhooks")).data.items.find((x: any) => x.id === endpointId);
    assert.ok(listed);
    assert.deepEqual(listed.headers, {});
    assert.equal((await admin.delete(`/webhooks/${endpointId}`)).status, 200);
  } finally {
    await new Promise<void>((resolve) => receiver.close(() => resolve()));
  }
});

test("任务预计时长与时间块关联任务：校验、创建/更新、权限隔离、导出与导入映射", async () => {
  const proj = await admin.post("/projects", { name: "时长关联项目", color: "#336699" });
  assert.equal(proj.status, 201, proj.text);
  const task = await createTask(admin, {
    title: "预计时长任务",
    startDate: "2031-03-01",
    estimateMinutes: 90,
    projectId: proj.data.id,
  });
  assert.equal(task.estimateMinutes, 90);
  for (const estimateMinutes of [0, -5, 1441, 1.5, "abc"]) {
    const r = await admin.post("/tasks", { title: "坏时长", estimateMinutes });
    assert.equal(r.status, 400, `应拒绝非法预计时长 ${String(estimateMinutes)}：${r.text}`);
  }
  const patchedEst = await admin.patch(`/tasks/${task.id}`, { estimateMinutes: 45 });
  assert.equal(patchedEst.status, 200, patchedEst.text);
  assert.equal(patchedEst.data.estimateMinutes, 45);
  const revs = await admin.get(`/tasks/${task.id}/revisions`);
  assert.ok(revs.data.items.some((r: any) => r.summary.includes("预计时长")));
  assert.equal((await admin.patch(`/tasks/${task.id}`, { estimateMinutes: null })).data.estimateMinutes, null);

  const block = await admin.post("/blocks", {
    title: "预计时长任务",
    date: "2031-03-01",
    startTime: "09:00",
    endTime: "10:30",
    taskId: task.id,
  });
  assert.equal(block.status, 201, block.text);
  assert.equal(block.data.taskId, task.id);
  assert.equal(block.data.projectId, proj.data.id);
  const badLink = await admin.post("/blocks", {
    title: "坏关联",
    date: "2031-03-01",
    startTime: "11:00",
    endTime: "12:00",
    taskId: 999999,
  });
  assert.equal(badLink.status, 400, badLink.text);

  // 不能关联别人的任务
  const aliceClient = new Client();
  assert.equal(
    (await aliceClient.post("/auth/login", { username: "alice", password: "password123" })).status,
    200,
  );
  const cross = await aliceClient.post("/blocks", {
    title: "越权关联",
    date: "2031-03-01",
    startTime: "09:00",
    endTime: "10:00",
    taskId: task.id,
  });
  assert.equal(cross.status, 400, cross.text);

  // PATCH 只改标题保留关联，传 null 解除，再关联恢复
  const p1 = await admin.patch(`/blocks/${block.data.id}`, { title: "预计时长任务-改" });
  assert.equal(p1.status, 200, p1.text);
  assert.equal(p1.data.taskId, task.id);
  const p2 = await admin.patch(`/blocks/${block.data.id}`, { taskId: null });
  assert.equal(p2.data.taskId, null);
  const p3 = await admin.patch(`/blocks/${block.data.id}`, { taskId: task.id });
  assert.equal(p3.data.taskId, task.id);

  const exp = await admin.get("/export.json");
  const exTask = exp.data.tasks.find((t: any) => t.id === task.id);
  assert.ok(exTask && "estimateMinutes" in exTask);
  const exBlock = exp.data.timeBlocks.find((b: any) => b.id === block.data.id);
  assert.equal(exBlock.taskId, task.id);

  // 导入时把旧任务 ID 映射成新任务 ID，再写入时间块关联
  const imp = await admin.post("/import", {
    mode: "merge",
    confirm: "",
    data: {
      projects: [],
      tasks: [
        {
          id: 777001,
          title: "导入关联任务",
          startDate: "2031-03-02",
          kind: "once",
          estimateMinutes: 30,
        },
      ],
      instances: [],
      timeBlocks: [
        {
          title: "导入关联时间块",
          date: "2031-03-02",
          startTime: "08:00",
          endTime: "08:30",
          taskId: 777001,
        },
      ],
    },
  });
  assert.equal(imp.status, 200, imp.text);
  const importedTask = (await admin.get("/tasks?status=active")).data.find(
    (t: any) => t.title === "导入关联任务",
  );
  assert.ok(importedTask);
  assert.equal(importedTask.estimateMinutes, 30);
  const importedBlocks = (await admin.get("/blocks?from=2031-03-02&to=2031-03-02")).data.blocks;
  const importedBlock = importedBlocks.find((b: any) => b.title === "导入关联时间块");
  assert.ok(importedBlock);
  assert.equal(importedBlock.taskId, importedTask.id);
});

test("计划日期与截止日期分离、保存的筛选视图与移动端底部标签设置", async () => {
  const dueTask = await createTask(admin, {
    title: "截止日期任务",
    startDate: "2031-04-01",
    dueDate: "2031-04-05",
    priority: 2,
    tags: ["截止"],
  });
  assert.equal(dueTask.dueDate, "2031-04-05");
  for (const bad of [
    { title: "倒挂截止", startDate: "2031-04-10", dueDate: "2031-04-09" },
    { title: "坏格式截止", startDate: "2031-04-10", dueDate: "2031/04/11" },
  ]) {
    const r = await admin.post("/tasks", bad);
    assert.equal(r.status, 400, r.text);
  }
  const moveLate = await admin.patch(`/tasks/${dueTask.id}`, { startDate: "2031-04-06" });
  assert.equal(moveLate.status, 400, moveLate.text);

  const changed = await admin.patch(`/tasks/${dueTask.id}`, { dueDate: "2031-04-08" });
  assert.equal(changed.status, 200, changed.text);
  assert.equal(changed.data.dueDate, "2031-04-08");
  const revs = await admin.get(`/tasks/${dueTask.id}/revisions`);
  assert.ok(revs.data.items.some((r: any) => r.summary.includes("截止日期")));
  assert.equal(revs.data.items[0].snapshot.dueDate, "2031-04-08");
  const initial = revs.data.items[revs.data.items.length - 1];
  const restored = await admin.post(`/tasks/${dueTask.id}/revisions/${initial.id}/restore`);
  assert.equal(restored.status, 200, restored.text);
  assert.equal(restored.data.dueDate, "2031-04-05");

  const cleared = await admin.patch(`/tasks/${dueTask.id}`, { dueDate: null });
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(cleared.data.dueDate, null);
  const moved = await admin.patch(`/tasks/${dueTask.id}`, { startDate: "2031-04-06" });
  assert.equal(moved.status, 200, moved.text);
  assert.equal(moved.data.startDate, "2031-04-06");
  const dueAgain = await admin.patch(`/tasks/${dueTask.id}`, { dueDate: "2031-04-08" });
  assert.equal(dueAgain.status, 200, dueAgain.text);
  assert.equal(dueAgain.data.dueDate, "2031-04-08");

  // 保存的筛选视图：CRUD、条件归一化、部分更新合并、权限隔离与导出导入
  const viewRes = await admin.post("/saved-views", {
    name: "高优截止视图",
    icon: "🔥",
    filters: {
      q: " 周报 ",
      projectId: "none",
      tag: " #汇报 ",
      minPriority: 2,
      status: "active",
      due: "today",
      sort: "due",
      desc: true,
    },
  });
  assert.equal(viewRes.status, 201, viewRes.text);
  const view = viewRes.data;
  assert.equal(view.filters.q, "周报");
  assert.equal(view.filters.tag, "汇报");
  assert.equal(view.filters.due, "today");
  assert.equal(view.filters.desc, true);
  assert.equal(view.icon, "🔥");
  const dup = await admin.post("/saved-views", { name: "高优截止视图", filters: {} });
  assert.equal(dup.status, 409, dup.text);
  for (const badFilters of [
    { due: "never" },
    { status: "archived" },
    { minPriority: 9 },
    { projectId: -1 },
    { desc: "yes" },
    { sort: "random" },
  ]) {
    const r = await admin.post("/saved-views", { name: "坏视图", filters: badFilters });
    assert.equal(r.status, 400, `应拒绝非法筛选 ${JSON.stringify(badFilters)}: ${r.text}`);
  }
  const patched = await admin.patch(`/saved-views/${view.id}`, {
    name: "高优截止视图-改",
    filters: { due: "week", desc: false },
  });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.data.name, "高优截止视图-改");
  assert.equal(patched.data.filters.q, "周报");
  assert.equal(patched.data.filters.due, "week");
  assert.equal(patched.data.filters.desc, false);
  assert.ok((await admin.get("/saved-views")).data.items.some((v: any) => v.id === view.id));
  assert.ok((await bootstrap(admin)).savedViews.some((v: any) => v.id === view.id));

  assert.equal((await alice.get("/saved-views")).data.items.some((v: any) => v.id === view.id), false);
  assert.equal((await alice.patch(`/saved-views/${view.id}`, { name: "越权" })).status, 404);
  assert.equal((await alice.delete(`/saved-views/${view.id}`)).status, 404);
  const aliceViewRes = await alice.post("/saved-views", {
    name: "Alice 视图",
    filters: { projectId: "none" },
  });
  assert.equal(aliceViewRes.status, 201, aliceViewRes.text);
  assert.equal((await admin.patch(`/saved-views/${aliceViewRes.data.id}`, { name: "越权" })).status, 404);
  assert.equal((await alice.delete(`/saved-views/${aliceViewRes.data.id}`)).status, 200);

  const exp = await admin.get("/export.json");
  assert.equal(exp.data.schemaVersion, 6);
  assert.equal(exp.data.tasks.find((t: any) => t.id === dueTask.id).dueDate, "2031-04-08");
  assert.ok(exp.data.savedViews.some((v: any) => v.id === view.id));

  const imp = await admin.post("/import", {
    mode: "merge",
    confirm: "",
    data: {
      projects: [],
      tasks: [
        {
          id: 888001,
          title: "导入截止任务",
          startDate: "2031-05-01",
          dueDate: "2031-05-10",
          kind: "once",
        },
      ],
      instances: [],
      savedViews: [
        { name: "导入视图", icon: "⭐", filters: { due: "has", sort: "due" } },
        { name: "高优截止视图-改", filters: {} },
      ],
    },
  });
  assert.equal(imp.status, 200, imp.text);
  assert.equal(imp.data.imported.savedViews, 1);
  const importedTask = (await admin.get("/tasks?status=active")).data.find(
    (t: any) => t.title === "导入截止任务",
  );
  assert.ok(importedTask);
  assert.equal(importedTask.dueDate, "2031-05-10");
  const importedViews = (await admin.get("/saved-views")).data.items;
  const importedView = importedViews.find((v: any) => v.name === "导入视图");
  assert.ok(importedView);
  assert.equal(importedView.icon, "⭐");
  assert.equal(importedView.filters.due, "has");
  assert.equal(importedView.filters.sort, "due");
  assert.equal(importedViews.filter((v: any) => v.name === "高优截止视图-改").length, 1);

  // 移动端底部标签：内置页 + 保存视图 ID、数量限制与合法性校验
  const goodSettings = await admin.patch("/settings", {
    mobileTabs: ["today", `view:${view.id}`, "calendar"],
  });
  assert.equal(goodSettings.status, 200, goodSettings.text);
  assert.deepEqual(goodSettings.data.mobileTabs, ["today", `view:${view.id}`, "calendar"]);
  assert.deepEqual((await admin.get("/settings")).data.mobileTabs, [
    "today",
    `view:${view.id}`,
    "calendar",
  ]);
  for (const bad of [
    [],
    ["today", "calendar", "inbox", "goals", "history"],
    ["settings"],
    ["view:0"],
    ["view:abc"],
    "today",
  ]) {
    const r = await admin.patch("/settings", { mobileTabs: bad });
    assert.equal(r.status, 400, `应拒绝非法底部标签 ${JSON.stringify(bad)}: ${r.text}`);
  }
  const dedup = await admin.patch("/settings", { mobileTabs: ["today", "today", "calendar"] });
  assert.deepEqual(dedup.data.mobileTabs, ["today", "calendar"]);
  // 删除保存视图会同步清理移动端底部导航里对它的引用
  await admin.patch("/settings", { mobileTabs: ["today", `view:${view.id}`] });
  assert.equal((await admin.delete(`/saved-views/${view.id}`)).status, 200);
  assert.deepEqual((await admin.get("/settings")).data.mobileTabs, ["today"]);
  const reset = await admin.patch("/settings", {
    mobileTabs: ["today", "calendar", "inbox", "history"],
  });
  assert.deepEqual(reset.data.mobileTabs, ["today", "calendar", "inbox", "history"]);

  assert.equal((await admin.delete(`/saved-views/${importedView.id}`)).status, 200);
  assert.equal(
    (await admin.get("/saved-views")).data.items.some((v: any) => v.id === view.id),
    false,
  );
});

test("每日规划与日终收尾：重点任务校验、关闭重开、按任务专注汇总与导出导入", async () => {
  const boot = await bootstrap(admin);
  const today = boot.today;
  const tz = boot.user.timezone;
  const planDate = "2031-06-01";
  const t1 = await createTask(admin, { title: "规划重点一", startDate: planDate, estimateMinutes: 60 });
  const t2 = await createTask(admin, { title: "规划重点二", startDate: planDate });
  const t3 = await createTask(admin, { title: "规划重点三", startDate: planDate });
  const t4 = await createTask(admin, { title: "规划重点四", startDate: planDate });
  const archived = await createTask(admin, { title: "规划归档任务", startDate: planDate });
  await admin.delete(`/tasks/${archived.id}`);

  const before = await admin.get(`/daily-plans/${planDate}`);
  assert.equal(before.status, 200);
  assert.equal(before.data.plan, null);

  const put = await admin.raw("PUT", `/daily-plans/${planDate}`, {
    focusTaskIds: [t1.id, t2.id],
    planNote: "  今天优先写方案  ",
  });
  assert.equal(put.status, 200, put.text);
  assert.deepEqual(put.data.focusTaskIds, [t1.id, t2.id]);
  assert.equal(put.data.planNote, "今天优先写方案");
  assert.ok(put.data.plannedAt);
  assert.equal(put.data.shutdownAt, null);

  for (const bad of [
    { focusTaskIds: [t1.id, t2.id, t3.id, t4.id] },
    { focusTaskIds: [999999] },
    { focusTaskIds: [archived.id] },
    { focusTaskIds: "bad" },
    { closed: "yes" },
    { planNote: "x".repeat(501) },
    { shutdownNote: "x".repeat(1001) },
  ]) {
    const r = await admin.raw("PUT", `/daily-plans/${planDate}`, bad);
    assert.equal(r.status, 400, `应拒绝非法规划 ${JSON.stringify(bad)}: ${r.text}`);
  }

  // 重复 ID 去重；部分更新只改备注时保留重点与 plannedAt
  const dedup = await admin.raw("PUT", "/daily-plans/2031-06-04", {
    focusTaskIds: [t1.id, t1.id, t2.id],
  });
  assert.equal(dedup.status, 200, dedup.text);
  assert.deepEqual(dedup.data.focusTaskIds, [t1.id, t2.id]);

  const partial = await admin.raw("PUT", `/daily-plans/${planDate}`, { planNote: "只改备注" });
  assert.equal(partial.status, 200, partial.text);
  assert.deepEqual(partial.data.focusTaskIds, [t1.id, t2.id]);
  assert.equal(partial.data.planNote, "只改备注");
  assert.equal(partial.data.plannedAt, put.data.plannedAt);

  // 日终收尾：关闭、重复关闭时间不变、重新打开保留备注
  const closed = await admin.raw("PUT", `/daily-plans/${planDate}`, {
    closed: true,
    shutdownNote: "今天完成 A，明天继续 B",
  });
  assert.equal(closed.status, 200, closed.text);
  assert.ok(closed.data.shutdownAt);
  assert.equal(closed.data.shutdownNote, "今天完成 A，明天继续 B");
  const closedAgain = await admin.raw("PUT", `/daily-plans/${planDate}`, { closed: true });
  assert.equal(closedAgain.data.shutdownAt, closed.data.shutdownAt);
  const reopened = await admin.raw("PUT", `/daily-plans/${planDate}`, { closed: false });
  assert.equal(reopened.status, 200, reopened.text);
  assert.equal(reopened.data.shutdownAt, null);
  assert.equal(reopened.data.shutdownNote, "今天完成 A，明天继续 B");
  const closedFinal = await admin.raw("PUT", `/daily-plans/${planDate}`, { closed: true });
  assert.ok(closedFinal.data.shutdownAt);

  const range = await admin.get(`/daily-plans?from=${planDate}&to=2031-06-04`);
  assert.equal(range.status, 200, range.text);
  assert.equal(range.data.items.length, 2);
  assert.equal((await admin.get("/daily-plans?from=2031-06-10&to=2031-06-01")).status, 400);
  assert.equal((await admin.get("/daily-plans?from=2030-01-01&to=2031-06-01")).status, 400);

  // 今日规划随 bootstrap 返回
  const todayPlan = await admin.raw("PUT", `/daily-plans/${today}`, {
    focusTaskIds: [t1.id],
    planNote: "今日规划",
  });
  assert.equal(todayPlan.status, 200, todayPlan.text);
  const boot2 = await bootstrap(admin);
  assert.ok(boot2.dailyPlans.some((p: any) => p.date === today && p.planNote === "今日规划"));

  // 用户隔离：不能把别人的任务设为今日重点，也看不到别人的规划
  assert.equal((await alice.get(`/daily-plans/${planDate}`)).data.plan, null);
  const crossTask = await alice.raw("PUT", `/daily-plans/${planDate}`, {
    focusTaskIds: [t1.id],
  });
  assert.equal(crossTask.status, 400, crossTask.text);
  const alicePlan = await alice.raw("PUT", `/daily-plans/${planDate}`, { planNote: "alice 规划" });
  assert.equal(alicePlan.status, 200, alicePlan.text);
  const aliceList = await alice.get(`/daily-plans?from=${planDate}&to=${planDate}`);
  assert.equal(aliceList.data.items.length, 1);
  assert.equal(aliceList.data.items[0].planNote, "alice 规划");

  // 专注记录按任务汇总
  const start1 = zonedToUtc(today, "10:00", tz);
  const end1 = zonedToUtc(today, "10:05", tz);
  const start2 = zonedToUtc(today, "11:00", tz);
  const end2 = zonedToUtc(today, "11:02", tz);
  const fs1 = await admin.post("/focus/sessions", {
    taskId: t1.id,
    mode: "pomodoro",
    targetMinutes: 25,
    startedAt: start1,
    endedAt: end1,
    durationSeconds: 300,
  });
  assert.equal(fs1.status, 201, fs1.text);
  const fs2 = await admin.post("/focus/sessions", {
    taskId: t1.id,
    mode: "stopwatch",
    targetMinutes: null,
    startedAt: start2,
    endedAt: end2,
    durationSeconds: 120,
  });
  assert.equal(fs2.status, 201, fs2.text);
  const free = await admin.post("/focus/sessions", {
    mode: "stopwatch",
    targetMinutes: null,
    startedAt: start2,
    endedAt: end2,
    durationSeconds: 30,
  });
  assert.equal(free.status, 201, free.text);
  const focusRange = await admin.get(`/focus/sessions?from=${today}&to=${today}`);
  assert.equal(focusRange.status, 200, focusRange.text);
  const bucket = focusRange.data.byTask.find((x: any) => x.taskId === t1.id);
  assert.ok(bucket);
  assert.equal(bucket.title, "规划重点一");
  assert.equal(bucket.seconds, 420);
  assert.equal(bucket.sessions, 2);
  assert.equal(focusRange.data.byTask.some((x: any) => x.taskId === null), false);

  // 导出包含每日规划；合并导入按旧任务 ID 映射重点并跳过已有日期
  const exp = await admin.get("/export.json");
  assert.equal(exp.data.schemaVersion, 6);
  assert.ok(exp.data.dailyPlans.some((p: any) => p.date === planDate));
  const imp = await admin.post("/import", {
    mode: "merge",
    confirm: "",
    data: {
      projects: [],
      tasks: [
        {
          id: 991001,
          title: "导入规划任务",
          startDate: "2031-06-02",
          kind: "once",
        },
      ],
      instances: [],
      dailyPlans: [
        {
          date: "2031-06-03",
          focusTaskIds: [991001, 999999],
          planNote: "导入规划",
          plannedAt: "2031-06-03T00:00:00.000Z",
          shutdownAt: "2031-06-03T12:00:00.000Z",
          shutdownNote: "导入收尾",
        },
        { date: planDate, planNote: "重复日期应跳过" },
      ],
    },
  });
  assert.equal(imp.status, 200, imp.text);
  assert.equal(imp.data.imported.dailyPlans, 1);
  const importedTask = (await admin.get("/tasks?status=active")).data.find(
    (t: any) => t.title === "导入规划任务",
  );
  assert.ok(importedTask);
  const importedPlan = await admin.get("/daily-plans/2031-06-03");
  assert.equal(importedPlan.data.plan.planNote, "导入规划");
  assert.equal(importedPlan.data.plan.shutdownNote, "导入收尾");
  assert.ok(importedPlan.data.plan.shutdownAt);
  assert.deepEqual(importedPlan.data.plan.focusTaskIds, [importedTask.id]);
  assert.notEqual((await admin.get(`/daily-plans/${planDate}`)).data.plan.planNote, "重复日期应跳过");
});

test("子任务、任务复制与模板：保存、复制重置、模板创建/使用/改名/删除与导出导入", async () => {
  const proj = await admin.post("/projects", { name: "模板项目", color: "#225588" });
  assert.equal(proj.status, 201, proj.text);
  const task = await createTask(admin, {
    title: "模板源任务",
    startDate: "2031-08-01",
    dueDate: "2031-08-03",
    dueTime: "09:30",
    projectId: proj.data.id,
    priority: 2,
    tags: ["模板"],
    checklist: [{ text: "检查项", done: true }],
    subtasks: [
      { title: "子任务一", done: true },
      { title: "子任务二", done: false },
    ],
    estimateMinutes: 45,
  });
  assert.equal(task.subtasks.length, 2);
  assert.equal(task.subtasks[0].title, "子任务一");
  assert.equal(task.subtasks[0].done, true);
  assert.equal(task.subtasks[1].done, false);

  // 单独 PATCH 子任务也会递增版本并替换整组
  const patched = await admin.patch(`/tasks/${task.id}`, {
    subtasks: [{ title: "新的子任务", done: false }],
  });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.data.version, task.version + 1);
  assert.deepEqual(
    patched.data.subtasks.map((s: any) => ({ title: s.title, done: s.done })),
    [{ title: "新的子任务", done: false }],
  );
  for (const bad of [
    { subtasks: "bad" },
    { subtasks: Array.from({ length: 31 }, (_, i) => ({ title: `s${i}`, done: false })) },
    { subtasks: [{ title: "x".repeat(81), done: false }] },
  ]) {
    assert.equal((await admin.patch(`/tasks/${task.id}`, bad)).status, 400, JSON.stringify(bad));
  }

  // 复制任务：标题加（副本）、字段/项目/子任务复制且子任务与清单勾选重置
  const duplicated = await admin.post(`/tasks/${task.id}/duplicate`, {});
  assert.equal(duplicated.status, 201, duplicated.text);
  assert.equal(duplicated.data.title, "模板源任务（副本）");
  assert.equal(duplicated.data.projectId, proj.data.id);
  assert.equal(duplicated.data.dueTime, "09:30");
  assert.equal(duplicated.data.estimateMinutes, 45);
  assert.deepEqual(duplicated.data.tags, ["模板"]);
  assert.equal(duplicated.data.checklist[0].done, false);
  assert.deepEqual(
    duplicated.data.subtasks.map((s: any) => ({ title: s.title, done: s.done })),
    [{ title: "新的子任务", done: false }],
  );
  assert.equal(typeof duplicated.data.generated, "number");

  // 从任务保存模板：重名冲突、列表与 bootstrap
  const fromTask = await admin.post(`/tasks/${task.id}/template`, { name: "周报模板" });
  assert.equal(fromTask.status, 201, fromTask.text);
  assert.equal(fromTask.data.name, "周报模板");
  assert.equal(fromTask.data.data.title, "模板源任务");
  assert.equal(fromTask.data.data.projectId, proj.data.id);
  assert.equal(fromTask.data.data.estimateMinutes, 45);
  assert.deepEqual(fromTask.data.data.subtasks, ["新的子任务"]);
  assert.equal((await admin.post(`/tasks/${task.id}/template`, { name: "周报模板" })).status, 409);
  const tplList = await admin.get("/task-templates");
  assert.ok(tplList.data.items.some((t: any) => t.id === fromTask.data.id));
  assert.ok((await bootstrap(admin)).taskTemplates.some((t: any) => t.id === fromTask.data.id));

  // 使用模板创建任务（可指定 startDate），子任务/清单恢复为未完成
  const used = await admin.post(`/task-templates/${fromTask.data.id}/use`, {
    startDate: "2031-09-01",
  });
  assert.equal(used.status, 201, used.text);
  assert.equal(used.data.title, "模板源任务");
  assert.equal(used.data.startDate, "2031-09-01");
  assert.equal(used.data.dueDate, null);
  assert.equal(used.data.projectId, proj.data.id);
  assert.equal(used.data.estimateMinutes, 45);
  assert.equal(used.data.checklist[0].done, false);
  assert.deepEqual(
    used.data.subtasks.map((s: any) => ({ title: s.title, done: s.done })),
    [{ title: "新的子任务", done: false }],
  );
  assert.equal(typeof used.data.generated, "number");

  // 通用新建模板、PATCH 改名、克隆冲突与删除
  const customTpl = await admin.post("/task-templates", {
    name: "每周复盘",
    title: "写复盘",
    kind: "recurring",
    rrule: { type: "weekly", days: [1] },
    dueTime: "20:00",
    tags: ["复盘"],
    checklist: [{ text: "回顾", done: true }],
    subtasks: [{ title: "整理记录", done: true }],
  });
  assert.equal(customTpl.status, 201, customTpl.text);
  assert.equal(customTpl.data.data.kind, "recurring");
  assert.equal(customTpl.data.data.rrule.type, "weekly");
  assert.equal(customTpl.data.data.checklist[0].done, false);
  assert.deepEqual(customTpl.data.data.subtasks, ["整理记录"]);
  const renamed = await admin.patch(`/task-templates/${customTpl.data.id}`, { name: "每周复盘-改" });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(renamed.data.name, "每周复盘-改");
  assert.equal((await admin.patch(`/task-templates/${customTpl.data.id}`, { name: "周报模板" })).status, 409);
  assert.equal((await admin.delete(`/task-templates/${customTpl.data.id}`)).status, 200);
  assert.equal((await admin.post(`/task-templates/${customTpl.data.id}/use`, {})).status, 404);

  // 导出含子任务与模板；合并导入映射项目并导入子任务/模板
  const exp = await admin.get("/export.json");
  assert.equal(exp.data.schemaVersion, 6);
  const exTask = exp.data.tasks.find((t: any) => t.id === task.id);
  assert.equal(exTask.subtasks.length, 1);
  assert.ok(exp.data.taskTemplates.some((t: any) => t.id === fromTask.data.id));
  const imp = await admin.post("/import", {
    mode: "merge",
    confirm: "",
    data: {
      projects: [{ id: 7001, name: "导入模板项目", color: "#445566" }],
      tasks: [
        {
          id: 992001,
          title: "导入子任务任务",
          startDate: "2031-09-02",
          kind: "once",
          projectId: 7001,
          subtasks: [{ title: "导入子任务", done: true }],
        },
      ],
      instances: [],
      taskTemplates: [
        {
          name: "导入模板",
          data: {
            title: "导入模板任务",
            projectId: 7001,
            tags: ["导入"],
            subtasks: [{ title: "模板子步骤", done: true }],
            estimateMinutes: 30,
          },
        },
      ],
    },
  });
  assert.equal(imp.status, 200, imp.text);
  assert.equal(imp.data.imported.taskTemplates, 1);
  const importedTask = (await admin.get("/tasks?status=active")).data.find(
    (t: any) => t.title === "导入子任务任务",
  );
  assert.ok(importedTask);
  assert.deepEqual(
    importedTask.subtasks.map((s: any) => ({ title: s.title, done: s.done })),
    [{ title: "导入子任务", done: true }],
  );
  const tplsAfter = (await admin.get("/task-templates")).data.items;
  const importedTpl = tplsAfter.find((t: any) => t.name === "导入模板");
  assert.ok(importedTpl);
  assert.equal(importedTpl.data.projectId, imp.data.imported.projects ? importedTpl.data.projectId : null);
  assert.ok(importedTpl.data.projectId > 0);
  assert.deepEqual(importedTpl.data.subtasks, ["模板子步骤"]);
  assert.equal(importedTpl.data.estimateMinutes, 30);
});

test("任务规划增强：循环结束日期、暂停到指定日期、跳过本次与批量设置", async () => {
  const today = (await bootstrap(admin)).today as string;
  const end = addDays(today, 2);

  // 循环结束日期：格式与不能早于计划日期
  assert.equal(
    (
      await admin.post("/tasks", {
        title: "坏循环结束",
        kind: "recurring",
        startDate: today,
        rrule: { type: "daily", interval: 1, until: addDays(today, -1) },
      })
    ).status,
    400,
  );
  const rec = await createTask(admin, {
    title: "循环结束限制任务",
    kind: "recurring",
    startDate: today,
    rrule: { type: "daily", interval: 1, until: end },
  });
  assert.equal(rec.rrule.until, end);
  let boot = await bootstrap(admin);
  let recInsts = boot.instances.items
    .filter((i: any) => i.taskId === rec.id)
    .sort((a: any, b: any) => a.dueDate.localeCompare(b.dueDate));
  assert.deepEqual(
    recInsts.map((i: any) => i.dueDate),
    [today, addDays(today, 1), end],
  );
  assert.equal(
    (await admin.patch(`/tasks/${rec.id}`, { rrule: { type: "daily", interval: 1, until: addDays(today, -1) } })).status,
    400,
  );
  assert.equal((await admin.patch(`/tasks/${rec.id}`, { startDate: addDays(today, 3) })).status, 400);

  // 跳过某一次：只影响该实例，后续循环照常
  assert.equal((await admin.post(`/instances/${recInsts[0].id}/skip`, {})).status, 200);
  boot = await bootstrap(admin);
  recInsts = boot.instances.items
    .filter((i: any) => i.taskId === rec.id)
    .sort((a: any, b: any) => a.dueDate.localeCompare(b.dueDate));
  assert.equal(recInsts[0].status, "skipped");
  assert.equal(recInsts[1].status, "pending");

  // 暂停到指定日期：校验未来日期、清掉待办、导出包含 pauseUntil
  assert.equal((await admin.post(`/tasks/${rec.id}/pause`, { until: today })).status, 400);
  const until = addDays(today, 5);
  assert.equal((await admin.post(`/tasks/${rec.id}/pause`, { until })).status, 200);
  boot = await bootstrap(admin);
  let pausedTask = boot.tasks.find((t: any) => t.id === rec.id);
  assert.equal(pausedTask.status, "paused");
  assert.equal(pausedTask.pauseUntil, until);
  assert.equal(boot.instances.items.filter((i: any) => i.taskId === rec.id && i.status === "pending").length, 0);
  const exp = await admin.get("/export.json");
  assert.equal(exp.data.schemaVersion, 6);
  assert.equal(exp.data.tasks.find((t: any) => t.id === rec.id).pauseUntil, until);

  // 到期自动恢复：把 pause_until 改成今天并触发 materialize
  const db = new DatabaseSync(path.join(tmpDir, "app.db"));
  try {
    db.exec("PRAGMA busy_timeout = 3000");
    db.prepare("UPDATE task SET pause_until = ? WHERE id = ?").run(today, rec.id as number);
  } finally {
    db.close();
  }
  await createTask(admin, { title: "触发恢复物化", startDate: today });
  boot = await bootstrap(admin);
  pausedTask = boot.tasks.find((t: any) => t.id === rec.id);
  assert.equal(pausedTask.status, "active");
  assert.equal(pausedTask.pauseUntil, null);
  assert.equal(pausedTask.effectiveFrom, today);
  assert.ok(
    boot.instances.items.some(
      (i: any) => i.taskId === rec.id && i.dueDate === addDays(today, 1) && i.status === "pending",
    ),
  );

  // 导入支持 pauseUntil
  const imported = await admin.post("/import", {
    mode: "merge",
    confirm: "",
    data: {
      projects: [],
      tasks: [
        {
          id: 993001,
          title: "导入暂停任务",
          startDate: "2032-02-01",
          kind: "recurring",
          rrule: { type: "daily", interval: 1, until: "2032-02-10" },
          status: "paused",
          pauseUntil: "2032-02-05",
        },
      ],
      instances: [],
    },
  });
  assert.equal(imported.status, 200, imported.text);
  const importedPaused = (await admin.get("/tasks?status=paused")).data.find(
    (t: any) => t.title === "导入暂停任务",
  );
  assert.ok(importedPaused);
  assert.equal(importedPaused.status, "paused");
  assert.equal(importedPaused.pauseUntil, "2032-02-05");

  // 批量设置预计时长/截止日期
  const t1 = await createTask(admin, { title: "批量任务一", startDate: addDays(today, 1) });
  const t2 = await createTask(admin, { title: "批量任务二", startDate: addDays(today, 2) });
  assert.equal((await admin.post("/tasks/bulk-update", { ids: [t1.id, t2.id] })).status, 400);
  assert.equal(
    (await admin.post("/tasks/bulk-update", { ids: [t1.id], estimateMinutes: 0 })).status,
    400,
  );
  assert.equal(
    (await admin.post("/tasks/bulk-update", { ids: [t1.id], estimateMinutes: 30, dueDate: "2020-01-01" })).status,
    400,
  );
  const bulk = await admin.post("/tasks/bulk-update", {
    ids: [t1.id, t2.id],
    estimateMinutes: 45,
    dueDate: addDays(today, 3),
  });
  assert.equal(bulk.status, 200, bulk.text);
  assert.equal(bulk.data.affected, 2);
  let activeTasks = (await admin.get("/tasks?status=active")).data;
  for (const id of [t1.id, t2.id]) {
    const t = activeTasks.find((x: any) => x.id === id);
    assert.equal(t.estimateMinutes, 45);
    assert.equal(t.dueDate, addDays(today, 3));
  }
  assert.equal(
    (await admin.post("/tasks/bulk-update", { ids: [t1.id, t2.id], dueDate: addDays(today, 1) })).status,
    400,
  );
  const cleared = await admin.post("/tasks/bulk-update", {
    ids: [t1.id],
    estimateMinutes: null,
    dueDate: null,
  });
  assert.equal(cleared.status, 200, cleared.text);
  activeTasks = (await admin.get("/tasks?status=active")).data;
  const clearedTask = activeTasks.find((x: any) => x.id === t1.id);
  assert.equal(clearedTask.estimateMinutes, null);
  assert.equal(clearedTask.dueDate, null);
  const t1Revs = await admin.get(`/tasks/${t1.id}/revisions`);
  assert.equal(t1Revs.data.items[0].summary, "批量修改：预计时长、截止日期");
  // 不能批量改别人的任务
  assert.equal((await alice.post("/tasks/bulk-update", { ids: [t2.id], estimateMinutes: 20 })).status, 404);

  // clientKey 幂等创建：慢网超时重试不会产生重复任务
  const key = `android-${Date.now()}`;
  const first = await admin.post("/tasks", { title: "幂等任务", startDate: today, clientKey: key });
  assert.equal(first.status, 201, first.text);
  assert.equal(first.data.title, "幂等任务");
  const retry = await admin.post("/tasks", { title: "幂等任务", startDate: today, clientKey: key });
  assert.equal(retry.status, 200, retry.text);
  assert.equal(retry.data.id, first.data.id);
  assert.equal(retry.data.idempotent, true);
  const activeAfter = (await admin.get("/tasks?status=active")).data;
  assert.equal(activeAfter.filter((x: any) => x.title === "幂等任务").length, 1);
  assert.equal((await admin.post("/tasks", { title: "坏幂等键", clientKey: "bad key!" })).status, 400);
  // 另一个用户使用同一个 clientKey 不受影响
  const aliceKeyRes = await alice.post("/tasks", { title: "alice 幂等任务", startDate: today, clientKey: key });
  assert.equal(aliceKeyRes.status, 201, aliceKeyRes.text);
  assert.notEqual(aliceKeyRes.data.id, first.data.id);
});

test("模板内容编辑、任务覆盖更新与子任务版本恢复", async () => {
  const today = (await bootstrap(admin)).today as string;
  const proj = await admin.post("/projects", { name: "模板覆盖项目", color: "#336699" });
  assert.equal(proj.status, 201, proj.text);
  const source = await createTask(admin, {
    title: "模板覆盖源任务",
    startDate: "2032-03-01",
    projectId: proj.data.id,
    priority: 2,
    tags: ["覆盖"],
    checklist: [{ text: "覆盖清单", done: true }],
    subtasks: [{ title: "源子任务", done: true }],
    estimateMinutes: 60,
  });

  const tpl = await admin.post("/task-templates", {
    name: "可编辑模板",
    title: "旧模板标题",
    tags: ["旧"],
    estimateMinutes: 15,
    subtasks: ["旧子任务"],
  });
  assert.equal(tpl.status, 201, tpl.text);

  // PATCH 编辑名称与内容
  const updated = await admin.patch(`/task-templates/${tpl.data.id}`, {
    name: "可编辑模板改",
    data: {
      title: "新模板标题",
      estimateMinutes: 90,
      tags: ["新"],
      subtasks: [{ title: "新子任务一", done: true }],
      notes: "新备注",
    },
  });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.data.name, "可编辑模板改");
  assert.equal(updated.data.data.title, "新模板标题");
  assert.equal(updated.data.data.estimateMinutes, 90);
  assert.deepEqual(updated.data.data.tags, ["新"]);
  assert.deepEqual(updated.data.data.subtasks, ["新子任务一"]);
  assert.equal(updated.data.data.notes, "新备注");
  assert.equal(
    (await admin.patch(`/task-templates/${tpl.data.id}`, { data: { title: "" } })).status,
    400,
  );
  assert.equal(
    (await admin.patch(`/task-templates/${tpl.data.id}`, { data: { estimateMinutes: 2000 } })).status,
    400,
  );

  // 用任务覆盖更新模板：内容替换，模板名称不变
  const overwritten = await admin.raw("PUT", `/task-templates/${tpl.data.id}/from-task`, {
    taskId: source.id,
  });
  assert.equal(overwritten.status, 200, overwritten.text);
  assert.equal(overwritten.data.name, "可编辑模板改");
  assert.equal(overwritten.data.data.title, "模板覆盖源任务");
  assert.equal(overwritten.data.data.projectId, proj.data.id);
  assert.equal(overwritten.data.data.estimateMinutes, 60);
  assert.deepEqual(overwritten.data.data.tags, ["覆盖"]);
  assert.deepEqual(overwritten.data.data.subtasks, ["源子任务"]);
  assert.equal(overwritten.data.data.checklist[0].done, false);
  assert.equal(
    (await admin.raw("PUT", `/task-templates/${tpl.data.id}/from-task`, { taskId: 999999 })).status,
    400,
  );
  assert.equal(
    (await alice.raw("PUT", `/task-templates/${tpl.data.id}/from-task`, { taskId: source.id })).status,
    404,
  );

  // 模板循环结束日期早于所选开始日期时拒绝使用
  const untilTpl = await admin.post("/task-templates", {
    name: "带结束日期模板",
    title: "带结束日期任务",
    kind: "recurring",
    rrule: { type: "daily", interval: 1, until: "2032-04-01" },
  });
  assert.equal(untilTpl.status, 201, untilTpl.text);
  assert.equal(
    (await admin.post(`/task-templates/${untilTpl.data.id}/use`, { startDate: "2032-04-02" })).status,
    400,
  );

  // 子任务进入版本快照、摘要与恢复
  const task = await createTask(admin, {
    title: "子任务版本任务",
    startDate: today,
    subtasks: [{ title: "旧子任务A", done: true }],
  });
  const revBefore = await admin.get(`/tasks/${task.id}/revisions`);
  const initial = revBefore.data.items[0];
  assert.deepEqual(initial.snapshot.subtasks, [{ title: "旧子任务A", done: true }]);
  const patched = await admin.patch(`/tasks/${task.id}`, {
    subtasks: [{ title: "新子任务B", done: false }],
  });
  assert.equal(patched.status, 200, patched.text);
  const revAfter = await admin.get(`/tasks/${task.id}/revisions`);
  assert.equal(revAfter.data.items[0].summary, "修改：子任务");
  assert.deepEqual(revAfter.data.items[0].snapshot.subtasks, [{ title: "新子任务B", done: false }]);
  const restored = await admin.post(`/tasks/${task.id}/revisions/${initial.id}/restore`, {});
  assert.equal(restored.status, 200, restored.text);
  assert.deepEqual(
    restored.data.subtasks.map((s: any) => ({ title: s.title, done: s.done })),
    [{ title: "旧子任务A", done: true }],
  );
});

test("外部 ICS 日历聚合：SSRF 校验、抓取解析、时区/循环展开、刷新失败保留缓存与权限隔离", async () => {
  const { isPrivateIp } = await import("../apps/api/src/externalCalendar.ts");
  assert.equal(isPrivateIp("127.0.0.1"), true);
  assert.equal(isPrivateIp("10.1.2.3"), true);
  assert.equal(isPrivateIp("192.168.1.10"), true);
  assert.equal(isPrivateIp("8.8.8.8"), false);

  const feedState = {
    fail: false,
    badContent: false,
    ics: [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:single-1",
      "DTSTART:20310701T100000Z",
      "DTEND:20310701T113000Z",
      "SUMMARY:外部单次会议",
      "LOCATION:会议室 A",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:allday-1",
      "DTSTART;VALUE=DATE:20310702",
      "DTEND;VALUE=DATE:20310703",
      "SUMMARY:外部全天活动",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:recur-1",
      "DTSTART:20310701T090000Z",
      "DURATION:PT1H",
      "RRULE:FREQ=DAILY;INTERVAL=2;COUNT=4",
      "EXDATE:20310703T090000Z",
      "SUMMARY:隔天站会",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:tz-1",
      "DTSTART;TZID=Asia/Shanghai:20310704T100000",
      "DTEND;TZID=Asia/Shanghai:20310704T110000",
      "SUMMARY:上海时区日程",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:multi-1",
      "DTSTART;VALUE=DATE:20310710",
      "DTEND;VALUE=DATE:20310712",
      "SUMMARY:多日全天",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:cancel-1",
      "DTSTART:20310706T100000Z",
      "DTEND:20310706T110000Z",
      "SUMMARY:已取消日程",
      "STATUS:CANCELLED",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
  };
  const feedServer = createServer((req, res) => {
    if (feedState.fail) {
      res.writeHead(500);
      res.end("fail");
      return;
    }
    if (feedState.badContent) {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>not ics</html>");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/calendar; charset=utf-8" });
    res.end(feedState.ics);
  });
  await new Promise<void>((resolve) => feedServer.listen(0, "127.0.0.1", () => resolve()));
  const feedPort = (feedServer.address() as net.AddressInfo).port;
  const feedUrl = `http://127.0.0.1:${feedPort}/feed.ics`;
  try {
    const boot = await bootstrap(admin);
    const tz = boot.user.timezone as string;
    const localParts = (iso: string) => {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date(iso));
      const val = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
      return {
        date: `${val("year")}-${val("month")}-${val("day")}`,
        time: `${val("hour")}:${val("minute")}`,
      };
    };

    assert.equal((await admin.post("/external-calendars", { name: "坏地址", url: "ftp://x/cal.ics" })).status, 400);
    assert.equal((await admin.post("/external-calendars", { name: "坏颜色", url: feedUrl, color: "red" })).status, 400);
    feedState.badContent = true;
    const badContent = await admin.post("/external-calendars", { name: "非 ICS", url: feedUrl });
    assert.equal(badContent.status, 422, badContent.text);
    feedState.badContent = false;

    const created = await admin.post("/external-calendars", {
      name: "外部工作历",
      url: feedUrl,
      color: "#AA3366",
    });
    assert.equal(created.status, 201, created.text);
    const cal = created.data;
    assert.equal(cal.color, "#aa3366");
    assert.equal(cal.enabled, true);
    assert.equal(cal.lastStatus, 200);
    assert.equal(cal.lastError, null);
    assert.equal(cal.eventCount, 5);

    const range = await admin.get("/calendar?from=2031-07-01&to=2031-07-12");
    assert.equal(range.status, 200, range.text);
    assert.ok(range.data.externalCalendars.some((x: any) => x.id === cal.id && x.name === "外部工作历"));
    const evs = range.data.externalEvents as any[];
    assert.ok(evs.length > 0);
    const single = evs.find((e) => e.title === "外部单次会议");
    assert.ok(single);
    assert.equal(single.calendarName, "外部工作历");
    assert.equal(single.color, "#aa3366");
    const expSingleStart = localParts("2031-07-01T10:00:00.000Z");
    const expSingleEnd = localParts("2031-07-01T11:30:00.000Z");
    assert.equal(single.date, expSingleStart.date);
    assert.equal(single.startTime, expSingleStart.time);
    assert.equal(single.endTime, expSingleEnd.time);
    assert.equal(single.location, "会议室 A");

    const allDay = evs.filter((e) => e.title === "外部全天活动");
    assert.equal(allDay.length, 1);
    assert.equal(allDay[0].allDay, true);
    assert.equal(allDay[0].date, "2031-07-02");

    const recur = evs.filter((e) => e.title === "隔天站会");
    assert.deepEqual(
      recur.map((e) => e.date).sort(),
      ["2031-07-01", "2031-07-05", "2031-07-07"],
    );
    assert.equal(recur.every((e) => e.allDay === false), true);

    const tzEv = evs.find((e) => e.title === "上海时区日程");
    assert.ok(tzEv);
    const expTzStart = localParts(zonedToUtc("2031-07-04", "10:00", "Asia/Shanghai"));
    const expTzEnd = localParts(zonedToUtc("2031-07-04", "11:00", "Asia/Shanghai"));
    assert.equal(tzEv.date, expTzStart.date);
    assert.equal(tzEv.startTime, expTzStart.time);
    assert.equal(tzEv.endTime, expTzEnd.time);

    const multi = evs.filter((e) => e.title === "多日全天");
    assert.deepEqual(multi.map((e) => e.date).sort(), ["2031-07-10", "2031-07-11"]);
    assert.equal(evs.some((e) => e.title === "已取消日程"), false);

    // 修改名称/颜色/停用，日历聚合随之变化
    const renamed = await admin.patch(`/external-calendars/${cal.id}`, {
      name: "外部日历-改",
      color: "#123456",
    });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(renamed.data.name, "外部日历-改");
    const renamedRange = await admin.get("/calendar?from=2031-07-01&to=2031-07-01");
    assert.ok(renamedRange.data.externalEvents.some((e: any) => e.calendarName === "外部日历-改"));
    assert.equal((await admin.patch(`/external-calendars/${cal.id}`, { enabled: false })).status, 200);
    const disabledRange = await admin.get("/calendar?from=2031-07-01&to=2031-07-12");
    assert.equal(disabledRange.data.externalEvents.length, 0);
    assert.equal((await admin.patch(`/external-calendars/${cal.id}`, { enabled: true })).status, 200);

    // 全部刷新与自动刷新（刚抓取过不算陈旧；参数校验）
    const allRefresh = await admin.post("/external-calendars/refresh-all", {});
    assert.equal(allRefresh.status, 200, allRefresh.text);
    assert.equal(allRefresh.data.refreshed, 1);
    assert.equal(allRefresh.data.failed, 0);
    assert.equal(allRefresh.data.items[0].id, cal.id);
    const freshStale = await admin.post("/external-calendars/refresh-stale", { minutes: 30 });
    assert.equal(freshStale.status, 200, freshStale.text);
    assert.equal(freshStale.data.refreshed, 0);
    assert.equal((await admin.post("/external-calendars/refresh-stale", { minutes: 1 })).status, 400);

    // 日历视图隐藏的外部日历 id 设置校验与删除清理
    const hidden = await admin.patch("/settings", {
      hiddenExternalCalendarIds: [cal.id, cal.id],
    });
    assert.equal(hidden.status, 200, hidden.text);
    assert.deepEqual(hidden.data.hiddenExternalCalendarIds, [cal.id]);
    for (const bad of [[-1], ["x"], Array.from({ length: 101 }, (_, i) => i + 1)]) {
      assert.equal((await admin.patch("/settings", { hiddenExternalCalendarIds: bad })).status, 400);
    }

    // 刷新失败保留旧缓存并写 lastError；恢复后刷新成功
    feedState.fail = true;
    const failedRefresh = await admin.post(`/external-calendars/${cal.id}/refresh`, {});
    assert.equal(failedRefresh.status, 200, failedRefresh.text);
    assert.ok(failedRefresh.data.lastError);
    const staleRange = await admin.get("/calendar?from=2031-07-01&to=2031-07-01");
    assert.ok(staleRange.data.externalEvents.some((e: any) => e.title === "外部单次会议"));
    feedState.fail = false;
    feedState.ics = feedState.ics.replace("外部单次会议", "外部单次会议-更新");
    const refreshed = await admin.post(`/external-calendars/${cal.id}/refresh`, {});
    assert.equal(refreshed.data.lastError, null);
    assert.equal(refreshed.data.lastStatus, 200);
    const updatedRange = await admin.get("/calendar?from=2031-07-01&to=2031-07-01");
    assert.ok(updatedRange.data.externalEvents.some((e: any) => e.title === "外部单次会议-更新"));

    // 用户隔离
    assert.equal((await alice.get("/external-calendars")).data.items.some((x: any) => x.id === cal.id), false);
    assert.equal((await alice.patch(`/external-calendars/${cal.id}`, { name: "越权" })).status, 404);
    assert.equal((await alice.post(`/external-calendars/${cal.id}/refresh`, {})).status, 404);
    assert.equal((await alice.delete(`/external-calendars/${cal.id}`)).status, 404);
    assert.equal((await admin.delete(`/external-calendars/${cal.id}`)).status, 200);
    assert.equal((await admin.get("/external-calendars")).data.items.some((x: any) => x.id === cal.id), false);
    assert.equal(
      (await admin.get("/settings")).data.hiddenExternalCalendarIds.includes(cal.id),
      false,
    );
  } finally {
    await new Promise<void>((resolve) => feedServer.close(() => resolve()));
  }
});

test("复盘与统计洞察：专注按项目/任务汇总、每日规划/收尾摘要、Markdown 章节与每日容量设置", async () => {
  const boot = await bootstrap(admin);
  const today = boot.today as string;
  const tz = boot.user.timezone as string;
  const proj = await admin.post("/projects", { name: "洞察项目", color: "#336699" });
  assert.equal(proj.status, 201, proj.text);
  const task = await createTask(admin, {
    title: "洞察重点任务",
    startDate: today,
    dueTime: "10:00",
    projectId: proj.data.id,
    estimateMinutes: 45,
  });
  const inst = await findInstance(admin, task.id);
  assert.equal((await admin.post(`/instances/${inst.id}/done`, { by: "web" })).status, 200);

  const startIso = zonedToUtc(today, "10:00", tz);
  const endIso = zonedToUtc(today, "10:30", tz);
  const focus = await admin.post("/focus/sessions", {
    taskId: task.id,
    mode: "pomodoro",
    targetMinutes: 30,
    startedAt: startIso,
    endedAt: endIso,
    durationSeconds: 1800,
  });
  assert.equal(focus.status, 201, focus.text);

  const plan = await admin.raw("PUT", `/daily-plans/${today}`, {
    focusTaskIds: [task.id],
    planNote: "洞察规划意图",
    shutdownNote: "洞察收尾记录",
    closed: true,
  });
  assert.equal(plan.status, 200, plan.text);

  const review = await admin.get(`/review?from=${today}&to=${today}`);
  assert.equal(review.status, 200, review.text);
  const focusTask = review.data.focus.byTask.find((x: any) => x.taskId === task.id);
  assert.ok(focusTask);
  assert.equal(focusTask.seconds, 1800);
  assert.equal(focusTask.sessions, 1);
  assert.ok(review.data.focus.totalSeconds >= 1800);
  assert.ok(
    review.data.focus.byProject.some(
      (p: any) => p.projectId === proj.data.id && p.seconds >= 1800,
    ),
  );
  assert.ok(review.data.focus.byDay.find((d: any) => d.date === today).seconds >= 1800);
  assert.ok(review.data.planning.plannedDays >= 1);
  assert.ok(review.data.planning.shutdownDays >= 1);
  const planItem = review.data.planning.items.find((p: any) => p.date === today);
  assert.ok(planItem);
  assert.equal(planItem.focusDone, 1);
  assert.equal(planItem.focusTotal, 1);
  assert.ok(review.data.planning.focusDone >= 1);
  assert.ok(review.data.planning.focusRate >= 0);
  assert.match(review.data.markdown, /## 专注投入/);
  assert.match(review.data.markdown, /## 每日规划与收尾/);
  assert.match(review.data.markdown, /洞察重点任务/);
  assert.match(review.data.markdown, /洞察规划意图/);
  assert.match(review.data.markdown, /洞察收尾记录/);

  const stats = await admin.get("/stats?days=14");
  assert.equal(stats.status, 200, stats.text);
  assert.equal(stats.data.focusDaily.length, 14);
  const day = stats.data.focusDaily.find((d: any) => d.date === today);
  assert.ok(day && day.seconds >= 1800);
  assert.ok(stats.data.planStats.plannedDays >= 1);
  assert.ok(stats.data.planStats.shutdownDays >= 1);
  assert.ok(stats.data.planStats.shutdownStreak >= 1);
  assert.ok(stats.data.planStats.focusPlanTotal >= 1);
  assert.ok(stats.data.planStats.focusPlanDone >= 1);
  assert.ok(stats.data.planStats.focusPlanRate >= 0);

  const patch = await admin.patch("/settings", { dailyCapacityMinutes: 600 });
  assert.equal(patch.status, 200, patch.text);
  assert.equal(patch.data.dailyCapacityMinutes, 600);
  for (const bad of [30, 1441, 480.5, "480"]) {
    assert.equal((await admin.patch("/settings", { dailyCapacityMinutes: bad })).status, 400);
  }
  const reset = await admin.patch("/settings", { dailyCapacityMinutes: 480 });
  assert.equal(reset.data.dailyCapacityMinutes, 480);
});

test("外部日历 RRULE 扩展：RDATE 与每月第 N 个周几", async () => {
  const { parseIcsEvents, expandExternalCalendarEvents } = await import("../apps/api/src/externalCalendar.ts");
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:monthly-nth",
    "DTSTART:20260112T090000Z",
    "DTEND:20260112T100000Z",
    "SUMMARY:Monthly second Monday",
    "RRULE:FREQ=MONTHLY;BYDAY=2MO;COUNT=3",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:rdate-evt",
    "DTSTART;VALUE=DATE:20260101",
    "DTEND;VALUE=DATE:20260102",
    "SUMMARY:With RDATE",
    "RDATE;VALUE=DATE:20260105,20260110",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:rdate-rrule",
    "DTSTART;VALUE=DATE:20260201",
    "RDATE;VALUE=DATE:20260215",
    "RRULE:FREQ=DAILY;COUNT=2",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const defs = parseIcsEvents(ics, "UTC");
  const monthly = defs.find((d) => d.uid === "monthly-nth")!;
  assert.equal(monthly.rrule?.byDayNth?.[0]?.nth, 2);
  const cal = { id: 1, name: "Test", color: "#3B6FD4", events: JSON.stringify(defs) };
  const segs = expandExternalCalendarEvents([cal], "2026-01-01", "2026-03-31", "UTC");
  const datesFor = (uid: string) => [...new Set(segs.filter((s) => s.uid === uid).map((s) => s.date))].sort();
  assert.deepEqual(datesFor("monthly-nth"), ["2026-01-12", "2026-02-09", "2026-03-09"]);
  assert.deepEqual(datesFor("rdate-evt"), ["2026-01-01", "2026-01-05", "2026-01-10"]);
  assert.deepEqual(datesFor("rdate-rrule"), ["2026-02-01", "2026-02-02", "2026-02-15"]);
});

test("出站 Webhook：事件过滤、响应片段与投递历史上限", async () => {
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  let server: Server | null = null;
  const hits: { event: string; data: any }[] = [];
  const waitFor = async (fn: () => boolean, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail("等待过滤 Webhook 超时");
  };
  try {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        try {
          const parsed = JSON.parse(body) as { data?: unknown };
          hits.push({ event: String(req.headers["x-etoe-event"] ?? ""), data: parsed.data });
        } catch {
          /* 忽略非 JSON */
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true,"note":"pong-response"}');
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const url = `http://127.0.0.1:${port}/hook`;
    const proj = await c.post("/projects", { name: "Webhook过滤项目", color: "#3B6FD4" });
    assert.equal(proj.status, 201, proj.text);
    assert.equal((await c.post("/webhooks", { name: "坏过滤", url, filters: { projectIds: ["x"] } })).status, 400);
    const created = await c.post("/webhooks", {
      name: "过滤接收端",
      url,
      events: ["task.created", "task.completed", "task.skipped", "inbox.captured"],
      filters: { projectIds: [proj.data.id], minPriority: 2, tags: ["工作"] },
    });
    assert.equal(created.status, 201, created.text);
    const ep = created.data;
    assert.deepEqual(ep.filters, { projectIds: [proj.data.id], minPriority: 2, tags: ["工作"] });

    const today = (await bootstrap(c)).today as string;
    const t1 = await createTask(c, { title: "过滤排除任务", startDate: today, priority: 0, tags: ["生活"] });
    const i1 = await findInstance(c, t1.id);
    await c.post(`/instances/${i1.id}/done`, { by: "web" });
    await new Promise((r) => setTimeout(r, 160));
    assert.equal(hits.filter((h) => h.data?.title === "过滤排除任务").length, 0);

    const t2 = await createTask(c, {
      title: "过滤命中任务",
      startDate: today,
      priority: 2,
      tags: ["工作"],
      projectId: proj.data.id,
    });
    const i2 = await findInstance(c, t2.id);
    await c.post(`/instances/${i2.id}/done`, { by: "web" });
    await waitFor(() => hits.some((h) => h.event === "task.completed" && h.data?.title === "过滤命中任务"));
    const hit = hits.find((h) => h.event === "task.completed" && h.data?.title === "过滤命中任务")!;
    assert.equal(hit.data.projectId, proj.data.id);
    assert.equal(hit.data.priority, 2);
    assert.deepEqual(hit.data.tags, ["工作"]);

    await c.post("/inbox", { content: "过滤时收件箱仍投递" });
    await waitFor(() => hits.some((h) => h.event === "inbox.captured" && h.data?.content === "过滤时收件箱仍投递"));

    const hist = await c.get(`/webhooks/${ep.id}/deliveries?limit=200`);
    assert.equal(hist.status, 200, hist.text);
    assert.ok(hist.data.items.some((d: any) => String(d.lastResponse).includes("pong-response")));
    const capped = await c.get(`/webhooks/${ep.id}/deliveries?limit=9999`);
    assert.equal(capped.status, 200, capped.text);
    assert.ok(capped.data.items.length <= 200);

    const patched = await c.patch(`/webhooks/${ep.id}`, { filters: {} });
    assert.equal(patched.status, 200, patched.text);
    assert.deepEqual(patched.data.filters, { projectIds: [], minPriority: null, tags: [] });
    assert.equal((await c.delete(`/webhooks/${ep.id}`)).status, 200);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  }
});

test("CalDAV 任务扩展映射：项目、检查清单、子任务与提醒字段", async () => {
  const tokenRes = await admin.post("/tokens", { name: "CalDAV 扩展映射", scopes: ["read", "write"], expiresInDays: 30 });
  assert.equal(tokenRes.status, 201, tokenRes.text);
  const token = tokenRes.data.token as string;
  const proj = await admin.post("/projects", { name: "CalDAV项目", color: "#1F6F5C" });
  assert.equal(proj.status, 201, proj.text);
  const auth = "Basic " + Buffer.from(`admin:${token}`).toString("base64");
  const stamp = Date.now();
  const uid = `caldav-ext-${stamp}@test`;
  const href = `/api/v1/caldav/calendars/admin/tasks/ext-${stamp}.ics`;
  const title = `扩展映射任务-${stamp}`;
  const body = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VTODO\r\nUID:${uid}\r\nDTSTAMP:20300101T000000Z\r\nSUMMARY:${title}\r\nDUE;VALUE=DATE:20300115\r\nX-ETOE-PROJECT:CalDAV项目\r\nX-ETOE-CHECKLIST;DONE=TRUE:整理资料\r\nX-ETOE-CHECKLIST;DONE=FALSE:发送邮件\r\nX-ETOE-SUBTASK;DONE=FALSE:子任务一\r\nX-ETOE-REMIND-OFFSETS:0,-30,-60\r\nX-ETOE-REMIND-MAX:4\r\nX-ETOE-REMIND-AT:08:30\r\nEND:VTODO\r\nEND:VCALENDAR\r\n`;
  const put = await fetch(baseUrl + href, {
    method: "PUT",
    headers: { Authorization: auth, "Content-Type": "text/calendar; charset=utf-8" },
    body,
  });
  assert.ok(put.status === 201 || put.status === 204, `CalDAV PUT 失败 ${put.status} ${await put.text()}`);
  const list = await admin.get("/tasks?status=active");
  const found = list.data.find((t: any) => t.title === title);
  assert.ok(found, "应创建任务");
  assert.equal(found.projectId, proj.data.id);
  assert.deepEqual(found.checklist, [
    { text: "整理资料", done: true },
    { text: "发送邮件", done: false },
  ]);
  assert.deepEqual(
    found.subtasks.map((s: any) => ({ title: s.title, done: s.done })),
    [{ title: "子任务一", done: false }],
  );
  assert.deepEqual(found.remindOffsets, [0, -30, -60]);
  assert.equal(found.remindMax, 4);
  assert.equal(found.remindAt, "08:30");

  const got = await fetch(baseUrl + href, { headers: { Authorization: auth } });
  assert.equal(got.status, 200);
  const ics = await got.text();
  assert.match(ics, /X-ETOE-PROJECT:CalDAV项目/);
  assert.match(ics, /X-ETOE-CHECKLIST;DONE=TRUE:整理资料/);
  assert.match(ics, /X-ETOE-SUBTASK;DONE=FALSE:子任务一/);
  assert.match(ics, /X-ETOE-REMIND-OFFSETS:0,-30,-60/);

  // 外部客户端编辑时未带 X-ETOE-* 字段：保留 eToe 扩展字段
  const title2 = `扩展映射改名-${stamp}`;
  const body2 = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VTODO\r\nUID:${uid}\r\nDTSTAMP:20300101T000000Z\r\nSUMMARY:${title2}\r\nDUE;VALUE=DATE:20300115\r\nEND:VTODO\r\nEND:VCALENDAR\r\n`;
  const put2 = await fetch(baseUrl + href, {
    method: "PUT",
    headers: { Authorization: auth, "Content-Type": "text/calendar; charset=utf-8", "If-Match": "*" },
    body: body2,
  });
  assert.ok(put2.status === 200 || put2.status === 204, `CalDAV PUT2 失败 ${put2.status} ${await put2.text()}`);
  const list2 = await admin.get("/tasks?status=active");
  const updated = list2.data.find((t: any) => t.title === title2);
  assert.ok(updated, "改名后任务应存在");
  assert.equal(updated.projectId, proj.data.id);
  assert.deepEqual(updated.checklist, [
    { text: "整理资料", done: true },
    { text: "发送邮件", done: false },
  ]);
  assert.deepEqual(
    updated.subtasks.map((s: any) => ({ title: s.title, done: s.done })),
    [{ title: "子任务一", done: false }],
  );
  assert.deepEqual(updated.remindOffsets, [0, -30, -60]);
});
test("自动跟随设备时区：登录按开关切换并忽略非法时区", async () => {
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  assert.equal((await c.get("/settings")).data.autoTimezone, false);
  assert.equal((await c.patch("/settings", { autoTimezone: "yes" })).status, 400);
  assert.equal((await c.patch("/settings", { autoTimezone: true })).status, 200);
  await c.patch("/auth/timezone", { timezone: "Asia/Shanghai" });

  const c2 = new Client();
  const login = await c2.post("/auth/login", {
    username: "tzuser",
    password: "password123",
    timezone: "America/New_York",
  });
  assert.equal(login.status, 200, login.text);
  assert.equal(login.data.user.timezone, "America/New_York");

  await c2.patch("/settings", { autoTimezone: false });
  const c3 = new Client();
  const login2 = await c3.post("/auth/login", {
    username: "tzuser",
    password: "password123",
    timezone: "Europe/London",
  });
  assert.equal(login2.status, 200, login2.text);
  assert.equal(login2.data.user.timezone, "America/New_York");

  await c2.patch("/settings", { autoTimezone: true });
  const c4 = new Client();
  const login3 = await c4.post("/auth/login", {
    username: "tzuser",
    password: "password123",
    timezone: "Not/AZone",
  });
  assert.equal(login3.status, 200, login3.text);
  assert.equal(login3.data.user.timezone, "America/New_York");

  await c4.patch("/auth/timezone", { timezone: "Asia/Shanghai" });
  assert.equal((await c4.patch("/settings", { autoTimezone: false })).data.autoTimezone, false);
});
test("管理端操作审计：记录管理员操作与账号安全变更并仅管理员可读", async () => {
  const suffix = String(Date.now()).slice(-6);
  const uname = `audit_${suffix}`;
  const before = await admin.get("/admin/users");
  const originalMax = before.data.maxUsers as number;
  if (before.data.items.length >= originalMax) {
    assert.equal((await admin.patch("/admin/settings", { maxUsers: originalMax + 1 })).status, 200);
  }
  const created = await admin.post("/admin/users", { username: uname, password: "password123", role: "member" });
  if (before.data.items.length >= originalMax) {
    await admin.patch("/admin/settings", { maxUsers: originalMax });
  }
  assert.equal(created.status, 201, created.text);
  const uid = created.data.id as number;
  assert.equal((await admin.post(`/admin/users/${uid}/disable`, {})).status, 200);
  assert.equal((await admin.post(`/admin/users/${uid}/enable`, {})).status, 200);

  const self = new Client();
  assert.equal((await self.post("/auth/login", { username: uname, password: "password123" })).status, 200);
  const renamed = `audit_${suffix}_r`;
  assert.equal((await self.post("/auth/username", { username: renamed, password: "password123" })).status, 200);
  assert.equal(
    (await self.post("/auth/password", { current: "password123", next: "password456" })).status,
    200,
  );
  assert.equal((await admin.delete(`/admin/users/${uid}`)).status, 200);

  const log = await admin.get("/admin/audit?limit=30");
  assert.equal(log.status, 200, log.text);
  const actions = log.data.items.map((x: any) => x.action);
  for (const a of [
    "admin.user.create",
    "admin.user.disable",
    "admin.user.enable",
    "auth.username.change",
    "auth.password.change",
    "admin.user.delete",
  ]) {
    assert.ok(actions.includes(a), `缺少审计动作 ${a}`);
  }
  const createdEntry = log.data.items.find((x: any) => x.action === "admin.user.create");
  assert.ok(createdEntry.actorName, "审计应包含操作者用户名");

  const member = new Client();
  assert.equal((await member.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  assert.equal((await member.get("/admin/audit")).status, 403);
  assert.equal((await new Client().get("/admin/audit")).status, 401);
});
test("回收站自动清理与备份校验提示", async () => {
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  assert.equal((await c.get("/settings")).data.trashRetentionDays, 0);
  assert.equal((await c.patch("/settings", { trashRetentionDays: 366 })).status, 400);
  assert.equal((await c.patch("/settings", { trashRetentionDays: 7 })).status, 200);

  const today = (await bootstrap(c)).today as string;
  const task = await createTask(c, { title: "自动清理测试任务", startDate: today });
  assert.equal((await c.delete(`/tasks/${task.id}`)).status, 200);
  const inbox = await c.post("/inbox", { content: "自动清理测试速记" });
  assert.equal(inbox.status, 201, inbox.text);

  const dbPath = path.join(tmpDir, "app.db");
  const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
  const raw = new DatabaseSync(dbPath);
  raw.exec("PRAGMA busy_timeout = 3000");
  const uid = (raw.prepare("SELECT id FROM user WHERE username = 'tzuser'").get() as { id: number }).id;
  raw.prepare("UPDATE task SET status = 'archived', deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
    old,
    old,
    task.id,
    uid,
  );
  raw.prepare("UPDATE inbox_item SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
    old,
    old,
    inbox.data.id,
    uid,
  );
  raw.close();

  const waitUntil = async (fn: () => Promise<boolean>, timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await fn()) return;
      await new Promise((r) => setTimeout(r, 60));
    }
    assert.fail("等待回收站自动清理超时");
  };
  await waitUntil(async () => {
    const trash = await c.get("/trash");
    return (
      !trash.data.items.tasks.some((t: any) => t.id === task.id) &&
      !trash.data.items.inbox.some((i: any) => i.id === inbox.data.id)
    );
  });

  // 关闭自动清理后，旧回收站内容不再被删
  assert.equal((await c.patch("/settings", { trashRetentionDays: 0 })).status, 200);
  const keepTask = await createTask(c, { title: "关闭清理保留任务", startDate: today });
  assert.equal((await c.delete(`/tasks/${keepTask.id}`)).status, 200);
  const raw2 = new DatabaseSync(dbPath);
  raw2.exec("PRAGMA busy_timeout = 3000");
  raw2.prepare("UPDATE task SET status = 'archived', deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
    old,
    old,
    keepTask.id,
    uid,
  );
  raw2.close();
  await new Promise((r) => setTimeout(r, 450));
  const trashAfter = await c.get("/trash");
  assert.ok(trashAfter.data.items.tasks.some((t: any) => t.id === keepTask.id), "关闭保留后不应清理");

  // 备份校验：生成一份一致的备份快照后管理员校验通过并记录审计
  const bdir = path.join(tmpDir, "backup");
  mkdirSync(bdir, { recursive: true });
  const bfile = path.join(bdir, "app-2026-12-22.db");
  const src = new DatabaseSync(dbPath);
  src.exec("PRAGMA busy_timeout = 3000");
  src.exec(`VACUUM INTO '${bfile.replace(/\\/g, "/").replace(/'/g, "''")}'`);
  src.close();
  const vr = await admin.post("/admin/backup/verify", {});
  assert.equal(vr.status, 200, vr.text);
  assert.equal(vr.data.ok, true, `${vr.data.error} ${vr.data.integrity}`);
  assert.equal(vr.data.integrity, "ok");
  assert.equal(vr.data.file, "app-2026-12-22.db");
  assert.ok(vr.data.counts.tasks <= vr.data.liveCounts.tasks);
  assert.ok(vr.data.liveCounts.users >= 1);
  const audit = await admin.get("/admin/audit?limit=10");
  assert.ok(audit.data.items.some((e: any) => e.action === "admin.backup.verify"));
  const member = new Client();
  assert.equal((await member.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  assert.equal((await member.post("/admin/backup/verify", {})).status, 403);
});
test("Passkeys：注册/登录选项、挑战一次性与回调白名单", async () => {
  const anon = new Client();
  assert.equal((await anon.get("/auth/passkeys")).status, 401);
  assert.equal((await anon.post("/auth/passkeys/register/options", {})).status, 401);
  const c = new Client();
  assert.equal((await c.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  const ro = await c.post("/auth/passkeys/register/options", {});
  assert.equal(ro.status, 200, ro.text);
  assert.equal(typeof ro.data.challengeId, "string");
  assert.ok(ro.data.options.challenge);
  assert.ok(ro.data.options.rp.id);
  const bad = await c.post("/auth/passkeys/register/verify", {
    challengeId: ro.data.challengeId,
    response: { id: "x", rawId: "x", type: "public-key", response: {}, clientExtensionResults: {} },
  });
  assert.equal(bad.status, 400);
  const reuse = await c.post("/auth/passkeys/register/verify", {
    challengeId: ro.data.challengeId,
    response: {},
  });
  assert.equal(reuse.status, 400);
  assert.deepEqual((await c.get("/auth/passkeys")).data.items, []);
  assert.equal((await c.patch("/auth/passkeys/99999", { name: "x" })).status, 404);
  assert.equal((await c.delete("/auth/passkeys/99999")).status, 404);

  const lo = await c.post("/auth/passkeys/login/options", {});
  assert.equal(lo.status, 200, lo.text);
  assert.ok(lo.data.options.challenge);
  assert.equal(
    (await c.post("/auth/passkeys/login/options", { redirect: "https://evil.example/x" })).status,
    400,
  );
  const lo2 = await c.post("/auth/passkeys/login/options", {
    redirect: "etoe://auth/callback?state=abcdefgh12345678",
  });
  assert.equal(lo2.status, 200, lo2.text);
  const lv = await c.post("/auth/passkeys/login/verify", {
    challengeId: lo.data.challengeId,
    response: { id: "unknown", rawId: "unknown", type: "public-key", response: {}, clientExtensionResults: {} },
  });
  assert.equal(lv.status, 401);
  assert.equal(
    (await anon.post("/auth/passkey/exchange", { code: "bad", device: { name: "x", platform: "android" } }))
      .status,
    401,
  );
  assert.equal((await anon.post("/auth/passkey/exchange", { code: "bad" })).status, 400);
});
test("协作共享清单：邀请接受、角色权限、条目增删改与导出排除", async () => {
  const invitee = new Client();
  assert.equal((await invitee.post("/auth/login", { username: "tzuser", password: "password123" })).status, 200);
  const created = await admin.post("/shared-lists", { name: `周末采购-${Date.now()}`, color: "#1F6F5C" });
  assert.equal(created.status, 201, created.text);
  const list = created.data.lists.find((l: any) => l.name.startsWith("周末采购-"));
  assert.ok(list && list.role === "owner");
  assert.equal((await admin.post(`/shared-lists/${list.id}/invite`, { username: "nobody_xyz" })).status, 404);
  assert.equal((await admin.post(`/shared-lists/${list.id}/invite`, { username: "admin" })).status, 400);
  const inv = await admin.post(`/shared-lists/${list.id}/invite`, { username: "tzuser", role: "editor" });
  assert.equal(inv.status, 200, inv.text);
  assert.ok(
    inv.data.lists
      .find((l: any) => l.id === list.id)
      .members.some((m: any) => m.username === "tzuser" && m.status === "invited"),
  );
  const invList = await invitee.get("/shared-lists");
  assert.ok(invList.data.invitations.some((i: any) => i.listId === list.id && i.role === "editor"));
  assert.ok(!invList.data.lists.some((l: any) => l.id === list.id));
  assert.equal((await invitee.post(`/shared-lists/${list.id}/items`, { text: "x" })).status, 404);

  const acc = await invitee.post(`/shared-lists/${list.id}/respond`, { accept: true });
  assert.equal(acc.status, 200, acc.text);
  assert.ok(acc.data.lists.some((l: any) => l.id === list.id && l.role === "editor"));
  const added = await invitee.post(`/shared-lists/${list.id}/items`, { text: "买牛奶" });
  assert.equal(added.status, 200, added.text);
  const item = added.data.lists.find((l: any) => l.id === list.id).items[0];
  assert.equal(item.text, "买牛奶");
  assert.equal(item.createdByName, "tzuser");

  const done = await admin.patch(`/shared-lists/${list.id}/items/${item.id}`, { done: true });
  assert.equal(done.status, 200, done.text);
  assert.equal(done.data.lists.find((l: any) => l.id === list.id).items.find((i: any) => i.id === item.id).done, true);

  const ownerSnap = await admin.get("/shared-lists");
  const uid = ownerSnap.data.lists
    .find((l: any) => l.id === list.id)
    .members.find((m: any) => m.username === "tzuser").userId;
  assert.equal((await admin.patch(`/shared-lists/${list.id}/members/${uid}`, { role: "viewer" })).status, 200);
  assert.equal((await invitee.post(`/shared-lists/${list.id}/items`, { text: "不应写入" })).status, 403);
  assert.equal((await invitee.patch(`/shared-lists/${list.id}/items/${item.id}`, { done: false })).status, 403);

  const left = await invitee.post(`/shared-lists/${list.id}/leave`, {});
  assert.equal(left.status, 200, left.text);
  assert.ok(!left.data.lists.some((l: any) => l.id === list.id));
  assert.ok(!left.data.invitations.some((i: any) => i.listId === list.id));

  const exp = await admin.get("/export.json");
  assert.equal(exp.text.includes(list.name), false, "共享清单不应进入个人导出备份");
  assert.equal((await admin.delete(`/shared-lists/${list.id}`)).status, 200);
  const after = await invitee.get("/shared-lists");
  assert.ok(!after.data.lists.some((l: any) => l.id === list.id));
});
test("BYOK AI：默认关闭、密钥加密掩码、显式调用解析/拆解/复盘草稿与审计不泄漏", async () => {
  const captured: { path: string; auth: string; body: any }[] = [];
  const aiServer = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = JSON.parse(raw || "{}");
    captured.push({ path: req.url ?? "", auth: String(req.headers.authorization ?? ""), body });
    const system = String(body.messages?.[0]?.content ?? "");
    const userText = String(body.messages?.[1]?.content ?? "");
    let content = "{}";
    if (system.includes("快速记")) {
      let projects: string[] = [];
      try {
        projects = JSON.parse(userText).projects ?? [];
      } catch {
        /* ignore */
      }
      content = JSON.stringify({
        title: "交周报",
        date: "2031-07-02",
        time: "09:00",
        projectName: projects[0] ?? "不存在的项目",
        tags: ["#汇报", " 工作 ", "", 123, "#汇报"],
        priority: 2,
        estimateMinutes: 90,
        remindOffsets: [-60, 0, -60, 5],
      });
    } else if (system.includes("拆解")) {
      content = "```json\n" + JSON.stringify({ steps: ["   1. 列出要点", "完成初稿", "完成初稿", "2、 校对并发送", "归档"] }) + "\n```";
    } else if (system.includes("复盘")) {
      content = "## 本周期亮点\n- 按计划完成\n## 卡点\n- 无\n## 下周期三个重点\n- 继续推进";
    } else {
      content = "OK";
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise<void>((resolve) => aiServer.listen(0, "127.0.0.1", () => resolve()));
  const aiPort = (aiServer.address() as net.AddressInfo).port;
  const base = `http://127.0.0.1:${aiPort}/v1`;
  const secret = "sk-test-secret-1234";
  try {
    const beforeCfg = await admin.post("/ai/quick-parse", { text: "明天 9 点交周报" });
    assert.equal(beforeCfg.status, 409, beforeCfg.text);
    assert.equal(beforeCfg.data.error.code, "AI_NOT_CONFIGURED");

    const save = await admin.raw("PUT", "/ai/config", {
      baseUrl: base,
      model: "mock-1",
      apiKey: secret,
      enabled: false,
    });
    assert.equal(save.status, 200, save.text);
    assert.equal(save.data.enabled, false);
    assert.equal(save.data.hasApiKey, true);
    assert.equal(save.data.apiKeyHint, "••••1234");
    assert.equal(save.text.includes(secret), false, "保存响应不能回显密钥");
    assert.equal((await admin.post("/ai/test", {})).status, 409, "未启用时拒绝调用");
    assert.equal(captured.length, 0, "未启用时不应向外发请求");

    const enable = await admin.raw("PUT", "/ai/config", { enabled: true });
    assert.equal(enable.status, 200, enable.text);
    assert.equal(enable.data.configured, true);
    assert.equal(enable.text.includes(secret), false);

    const ping = await admin.post("/ai/test", {});
    assert.equal(ping.status, 200, ping.text);
    assert.equal(ping.data.reply, "OK");
    assert.equal(captured.at(-1)!.auth, `Bearer ${secret}`);
    assert.equal(captured.at(-1)!.path, "/v1/chat/completions");

    const qp = await admin.post("/ai/quick-parse", { text: "明天 9 点交周报 @项目 #汇报 90分钟 提前1小时" });
    assert.equal(qp.status, 200, qp.text);
    assert.equal(qp.data.result.title, "交周报");
    assert.equal(qp.data.result.date, "2031-07-02");
    assert.equal(qp.data.result.time, "09:00");
    assert.equal(qp.data.result.priority, 2);
    assert.equal(qp.data.result.estimateMinutes, 90);
    assert.deepEqual(qp.data.result.tags, ["汇报", "工作"]);
    assert.ok(Array.isArray(qp.data.result.remindOffsets));
    assert.ok(qp.data.result.remindOffsets.every((n: number) => typeof n === "number" && n <= 0));
    const boot = await bootstrap(admin);
    const firstProject = boot.projects[0]?.name ?? null;
    assert.equal(qp.data.result.projectName, firstProject);

    const tb = await admin.post("/ai/task-breakdown", { title: "写周报", notes: "本周进展", count: 5 });
    assert.equal(tb.status, 200, tb.text);
    assert.deepEqual(tb.data.steps, ["列出要点", "完成初稿", "校对并发送", "归档"]);

    const rd = await admin.post("/ai/review-draft", { markdown: "# 周报\n完成 3 件" });
    assert.equal(rd.status, 200, rd.text);
    assert.ok(rd.data.draft.includes("本周期亮点"));

    const cfgGet = await admin.get("/ai/config");
    assert.equal(cfgGet.text.includes(secret), false, "读取配置不能返回明文密钥");
    const audit = await admin.get("/admin/audit?limit=50");
    assert.equal(audit.status, 200, audit.text);
    assert.equal(audit.text.includes(secret), false, "审计日志不能记录密钥");

    const incomplete = await admin.raw("PUT", "/ai/config", { clearApiKey: true, enabled: true });
    assert.equal(incomplete.status, 400, incomplete.text);
    assert.equal(incomplete.data.error.code, "AI_CONFIG_INCOMPLETE");
    const cleared = await admin.raw("PUT", "/ai/config", { clearApiKey: true, enabled: false });
    assert.equal(cleared.status, 200, cleared.text);
    assert.equal(cleared.data.hasApiKey, false);
    assert.equal((await admin.post("/ai/quick-parse", { text: "测试" })).status, 409);
  } finally {
    await new Promise<void>((resolve) => aiServer.close(() => resolve()));
  }
});