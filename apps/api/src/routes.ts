import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { readdirSync, statfsSync, statSync } from "node:fs";
import {
  db,
  bumpAllPlans,
  bumpPlan,
  dbFile,
  getState,
  globalPlanVersion,
  planVersion,
  setState,
  type InstanceRow,
  type TaskRow,
  type UserRow,
} from "./db.ts";
import { hashPassword, hashToken, newToken, verifyPassword } from "./auth.ts";
import { materialize } from "./materialize.ts";
import { validateRrule, type Rrule } from "./recurrence.ts";
import { addDays, localDate, localTime, nowIso, zonedToUtc } from "./time.ts";
import { addClient, addStream, clientCount, clientCounts } from "./realtime.ts";
import { backupInfo } from "./backupInfo.ts";
import { generateTotpSecret, otpauthUri, verifyTotp } from "./totp.ts";

// 线上是「宿主机 Caddy(https) → web 容器 Caddy(http) → api」两跳反代，
// 内层 Caddy 可能把 X-Forwarded-Proto 覆盖成 http，所以生产 compose 里显式设
// ETOE_COOKIE_SECURE=1，保证会话 Cookie 一定带 Secure 标记。
const forceSecureCookie = ["1", "true", "on", "yes"].includes(
  (process.env.ETOE_COOKIE_SECURE ?? "").toLowerCase(),
);
const cookieIsSecure = (req: FastifyRequest): boolean => forceSecureCookie || req.protocol === "https";

class ApiError extends Error {
  status: number;
  code: string;
  field?: string;
  constructor(status: number, code: string, message: string, field?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

const bad = (message: string, field?: string) => new ApiError(400, "VALIDATION_FAILED", message, field);

/** iCal 文本转义：反斜杠、分号、逗号、换行 */
function icsEscape(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

function str(v: unknown, field: string, min: number, max: number): string {
  if (typeof v !== "string") throw bad("不能为空", field);
  const s = v.trim();
  if (s.length < min) throw bad(min > 1 ? `至少 ${min} 个字` : "不能为空", field);
  if (s.length > max) throw bad(`最多 ${max} 个字`, field);
  return s;
}

function intIn(v: unknown, field: string, min: number, max: number, fallback: number): number {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
    throw bad(`取值要在 ${min}–${max}`, field);
  }
  return v;
}

function dateStr(v: unknown, field: string): string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad("日期格式要是 YYYY-MM-DD", field);
  return v;
}

function timeStr(v: unknown, field: string): string {
  if (typeof v !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw bad("时间格式要是 HH:mm", field);
  return v;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function boolField(v: unknown, field: string): boolean {
  if (typeof v !== "boolean") throw bad("必须是 true 或 false", field);
  return v;
}

function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/** 标签：最多 5 个、每个最多 12 字、去重（去掉开头的 #） */
function tagsField(v: unknown, field: string): string[] {
  if (!Array.isArray(v)) throw bad("标签格式不对", field);
  if (v.length > 5) throw bad("最多 5 个标签", field);
  const out: string[] = [];
  for (const raw of v) {
    if (typeof raw !== "string") throw bad("标签必须是文字", field);
    const tag = raw.trim().replace(/^#/, "");
    if (!tag) continue;
    if (tag.length > 12) throw bad("每个标签最多 12 个字", field);
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

/** 检查清单：最多 20 项、每项最多 60 字 */
function checklistField(v: unknown, field: string): { text: string; done: boolean }[] {
  if (!Array.isArray(v)) throw bad("检查清单格式不对", field);
  if (v.length > 20) throw bad("检查清单最多 20 项", field);
  const out: { text: string; done: boolean }[] = [];
  for (const item of v) {
    if (!isPlainObject(item)) throw bad("检查清单项格式不对", field);
    if (typeof item.text !== "string") throw bad("检查清单内容必须是文字", field);
    const text = item.text.trim();
    if (text.length > 60) throw bad("检查清单每项最多 60 个字", field);
    if (!text) continue;
    out.push({ text, done: item.done === true });
  }
  return out;
}

/** 提醒偏移：最多 5 档，整数分钟，范围 -1440..1440，去重 */
function offsetsField(v: unknown, field: string): number[] {
  if (!Array.isArray(v)) throw bad("提醒偏移格式不对", field);
  if (v.length > 5) throw bad("最多 5 档提醒", field);
  const out: number[] = [];
  for (const o of v) {
    if (typeof o !== "number" || !Number.isInteger(o) || o < -1440 || o > 1440) {
      throw bad("提醒偏移不合法", field);
    }
    if (!out.includes(o)) out.push(o);
  }
  return out;
}

function positiveIntArrayField(v: unknown, field: string, maxLen: number, minLen: number): number[] {
  if (!Array.isArray(v)) throw bad("格式不对", field);
  if (v.length < minLen || v.length > maxLen) {
    throw bad(minLen === maxLen ? `需要 ${maxLen} 项` : `项目数要在 ${minLen}–${maxLen}`, field);
  }
  const out: number[] = [];
  for (const m of v) {
    if (typeof m !== "number" || !Number.isInteger(m) || m < 1 || m > 1440) {
      throw bad("取值要在 1–1440 分钟", field);
    }
    if (!out.includes(m)) out.push(m);
  }
  return out;
}

const DEFAULT_SETTINGS = {
  quietHours: { enabled: true, from: "23:00", to: "07:30" },
  digestMorning: { enabled: true, time: "07:30" },
  digestEvening: { enabled: true, time: "21:30" },
  allDayRemindAt: "09:00",
  muteUntil: null as string | null,
  snoozeOptions: [10, 30, 60],
  overduePromptDays: 7,
  // 逾期催促：过点没做就再追两次（+30 / +90 分钟），
  // 不占用"每天最多响几次"的额度，23:00 之后不再催
  overdueNudge: { enabled: true, offsets: [30, 90] },
};

type Settings = typeof DEFAULT_SETTINGS;

function projectOut(p: Record<string, unknown> & { task_count?: number }) {
  return {
    id: p.id as number,
    name: p.name as string,
    color: p.color as string,
    icon: (p.icon as string) ?? null,
    sort: p.sort as number,
    taskCount: p.task_count ?? 0,
  };
}

function deviceOut(d: Record<string, unknown>) {
  return {
    id: d.id,
    name: d.name,
    platform: d.platform,
    appVersion: d.app_version,
    lastSeenAt: d.last_seen_at,
    muteUntil: d.mute_until,
    createdAt: d.created_at,
    expiresAt: d.expires_at,
  };
}

/** 通知上「N 分钟后」用哪一档：取用户设置 snoozeOptions 的第一个（默认 10） */
function snoozeMinutesFor(userId: number): number {
  const list = getSettings(userId).snoozeOptions;
  const first = Array.isArray(list) ? Number(list[0]) : NaN;
  return Number.isFinite(first) && first >= 1 && first <= 1440 ? first : 10;
}

function getSettings(userId: number): Settings {  const rows = db.prepare("SELECT key, value FROM setting WHERE user_id = ?").all(userId) as unknown as {
    key: string;
    value: string;
  }[];
  const out: Settings = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    try {
      (out as Record<string, unknown>)[r.key] = JSON.parse(r.value);
    } catch {
      /* 坏值忽略 */
    }
  }
  return out;
}

function putSettings(userId: number, patch: Record<string, unknown>) {
  const stmt = db.prepare(
    "INSERT INTO setting(user_id, key, value) VALUES(?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value",
  );
  for (const [k, v] of Object.entries(patch)) stmt.run(userId, k, JSON.stringify(v));
}

const SETTING_KEYS = [
  "quietHours",
  "digestMorning",
  "digestEvening",
  "allDayRemindAt",
  "muteUntil",
  "snoozeOptions",
  "overduePromptDays",
  "overdueNudge",
] as const;

/** 白名单校验并归一化设置补丁：拒绝未知字段，嵌套结构按当前值合并后校验 */
function normalizeSettingsPatch(input: unknown, current: Settings): Partial<Settings> {
  if (!isPlainObject(input)) throw bad("设置格式不对");
  for (const key of Object.keys(input)) {
    if (!(SETTING_KEYS as readonly string[]).includes(key)) {
      throw new ApiError(400, "VALIDATION_FAILED", `不支持的设置项：${key}`, key);
    }
  }
  const out: Partial<Settings> = {};

  if (input.quietHours !== undefined) {
    const v = input.quietHours;
    if (!isPlainObject(v)) throw bad("免打扰设置格式不对", "quietHours");
    const next = { ...current.quietHours };
    if (v.enabled !== undefined) next.enabled = boolField(v.enabled, "quietHours.enabled");
    if (v.from !== undefined) next.from = timeStr(v.from, "quietHours.from");
    if (v.to !== undefined) next.to = timeStr(v.to, "quietHours.to");
    out.quietHours = next;
  }

  for (const key of ["digestMorning", "digestEvening"] as const) {
    const raw = input[key];
    if (raw === undefined) continue;
    if (!isPlainObject(raw)) throw bad("汇总设置格式不对", key);
    const next = { ...current[key] };
    if (raw.enabled !== undefined) next.enabled = boolField(raw.enabled, `${key}.enabled`);
    if (raw.time !== undefined) next.time = timeStr(raw.time, `${key}.time`);
    out[key] = next;
  }

  if (input.allDayRemindAt !== undefined) {
    out.allDayRemindAt = timeStr(input.allDayRemindAt, "allDayRemindAt");
  }

  if (input.muteUntil !== undefined) {
    if (input.muteUntil === null) out.muteUntil = null;
    else {
      if (typeof input.muteUntil !== "string" || Number.isNaN(Date.parse(input.muteUntil))) {
        throw bad("静默截止时间格式不对", "muteUntil");
      }
      out.muteUntil = new Date(input.muteUntil).toISOString();
    }
  }

  if (input.snoozeOptions !== undefined) {
    out.snoozeOptions = positiveIntArrayField(input.snoozeOptions, "snoozeOptions", 3, 1);
  }

  if (input.overduePromptDays !== undefined) {
    const n = input.overduePromptDays;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 30) {
      throw bad("取值要在 1–30 天", "overduePromptDays");
    }
    out.overduePromptDays = n;
  }

  if (input.overdueNudge !== undefined) {
    const v = input.overdueNudge;
    if (!isPlainObject(v)) throw bad("逾期催促设置格式不对", "overdueNudge");
    const next = { ...current.overdueNudge };
    if (v.enabled !== undefined) next.enabled = boolField(v.enabled, "overdueNudge.enabled");
    if (v.offsets !== undefined) {
      next.offsets = positiveIntArrayField(v.offsets, "overdueNudge.offsets", 3, 0).sort((a, b) => a - b);
    }
    out.overdueNudge = next;
  }

  return out;
}

function repeatLabel(kind: string, rrule: string | null): string {
  if (kind === "once") return "不循环";
  let r: Rrule | null = null;
  try {
    r = rrule ? (JSON.parse(rrule) as Rrule) : null;
  } catch {
    return "";
  }
  if (!r) return "";
  if (r.type === "daily") return (r.interval ?? 1) === 1 ? "每天" : `每 ${r.interval} 天`;
  if (r.type === "weekly") {
    const days = [...(r.days ?? [])].sort((a, b) => a - b);
    if (days.length === 7) return "每天";
    if (days.length === 5 && days.every((d) => d <= 5)) return "工作日";
    return `每周${days.map((d) => "日一二三四五六"[d % 7]).join("、")}`;
  }
  return `每月 ${r.day} 号`;
}

function taskOut(t: TaskRow) {
  return {
    id: t.id,
    projectId: t.project_id,
    title: t.title,
    notes: t.notes ?? "",
    priority: t.priority,
    tags: JSON.parse(t.tags) as string[],
    checklist: JSON.parse(t.checklist) as { text: string; done: boolean }[],
    kind: t.kind,
    startDate: t.start_date,
    dueTime: t.due_time,
    remindAt: t.remind_at,
    rrule: t.rrule ? (JSON.parse(t.rrule) as Rrule) : null,
    remindOffsets: JSON.parse(t.remind_offsets) as number[],
    remindMax: t.remind_max,
    status: t.status,
    version: t.version,
    effectiveFrom: t.effective_from,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
  };
}

type JoinedInstance = InstanceRow & {
  task_title: string;
  kind: string;
  rrule: string | null;
  remind_max: number;
  project_id: number | null;
  project_name: string | null;
  project_color: string | null;
};

function instanceOut(i: JoinedInstance) {
  return {
    id: i.id,
    taskId: i.task_id,
    dueDate: i.due_date,
    dueAt: i.due_at,
    status: i.status,
    doneAt: i.done_at,
    doneBy: i.done_by,
    skipReason: i.skip_reason,
    snoozeUntil: i.snooze_until,
    snoozeCount: i.snooze_count,
    muteUntil: i.mute_until,
    fireCount: i.fire_count,
    remindCount: i.remind_count,
    remindMax: i.remind_max,
    promptedAt: i.prompted_at,
    isOverridden: i.is_overridden === 1,
    movedFrom: i.moved_from ? i.moved_from.split(",").filter(Boolean) : [],
    title: i.title_snapshot || i.task_title,
    projectId: i.project_id,
    projectName: i.project_name,
    projectColor: i.project_color,
    repeatLabel: repeatLabel(i.kind, i.rrule),
  };
}

function instanceById(id: number, userId: number): JoinedInstance | undefined {
  return db
    .prepare(
      `SELECT i.*, t.title AS task_title, t.kind AS kind, t.rrule AS rrule, t.remind_max AS remind_max,
              p.id AS project_id, p.name AS project_name, p.color AS project_color
         FROM task_instance i
         JOIN task t ON t.id = i.task_id
         LEFT JOIN project p ON p.id = t.project_id
        WHERE i.id = ? AND i.user_id = ?`,
    )
    .get(id, userId) as unknown as JoinedInstance | undefined;
}

export async function registerRoutes(app: FastifyInstance) {
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ApiError) {
      return reply.status(err.status).send({ error: { code: err.code, message: err.message, field: err.field } });
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    const status = e.statusCode ?? 500;
    if (status >= 400 && status < 500) {
      return reply.status(status).send({
        error: { code: e.code ?? "BAD_REQUEST", message: e.message ?? "请求有误" },
      });
    }
    req.log.error({ err }, "unhandled");
    return reply.status(500).send({ error: { code: "INTERNAL", message: "服务器出错了" } });
  });

  // ---------- 会话 ----------
  function currentUser(req: FastifyRequest): UserRow | null {
    // 客户端（Android/Windows）：Authorization: Bearer <设备令牌>
    const auth = req.headers.authorization;
    if (auth && auth.startsWith("Bearer ")) {
      const token = auth.slice(7).trim();
      if (!token) return null;
      const row = db
        .prepare(
          `SELECT u.*, d.id AS device_id, d.last_seen_at AS device_last_seen_at
             FROM device d JOIN user u ON u.id = d.user_id
            WHERE d.token_hash = ? AND d.revoked_at IS NULL AND d.expires_at > ?`,
        )
        .get(hashToken(token), nowIso()) as unknown as
        | (UserRow & { device_id: number; device_last_seen_at: string | null })
        | undefined;
      if (!row) return null;
      const now = Date.now();
      // 每个请求都写一次 last_seen_at 会造成无谓的 WAL 写放大：60 秒内只写一次
      if (!row.device_last_seen_at || now - Date.parse(row.device_last_seen_at) > 60_000) {
        db.prepare("UPDATE device SET last_seen_at = ? WHERE id = ?").run(new Date(now).toISOString(), row.device_id);
      }
      assertEnabled(row);
      return row;
    }

    // Web：Cookie
    const token = (req.cookies as Record<string, string | undefined> | undefined)?.sid;
    if (!token) return null;
    const row = db
      .prepare(
        `SELECT u.*, s.last_used_at AS session_last_used_at FROM session s JOIN user u ON u.id = s.user_id
          WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?`,
      )
      .get(hashToken(token), nowIso()) as unknown as (UserRow & { session_last_used_at: string | null }) | undefined;
    if (!row) return null;
    const now = Date.now();
    if (!row.session_last_used_at || now - Date.parse(row.session_last_used_at) > 60_000) {
      db.prepare("UPDATE session SET last_used_at = ? WHERE token_hash = ?").run(
        new Date(now).toISOString(),
        hashToken(token),
      );
    }
    assertEnabled(row);
    return row;
  }

  /** 被停用的账号即使还拿着有效令牌也不能用 */
  function assertEnabled(user: UserRow): void {
    if (user.status === "disabled") {
      throw new ApiError(403, "ACCOUNT_DISABLED", "账号已停用，请联系管理员");
    }
  }

  function requireUser(req: FastifyRequest): UserRow {
    const user = currentUser(req);
    if (!user) throw new ApiError(401, "UNAUTHENTICATED", "请先登录");
    return user;
  }

  function requireAdmin(req: FastifyRequest): UserRow {
    const user = requireUser(req);
    if (user.role !== "admin") throw new ApiError(403, "FORBIDDEN", "需要管理员权限");
    return user;
  }

  /** 吊销某个用户的全部登录态（停用、重置密码时用） */
  function revokeAll(userId: number): void {
    const ts = nowIso();
    db.prepare("UPDATE session SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(ts, userId);
    db.prepare("UPDATE device SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(ts, userId);
  }

  function startSession(userId: number, req: FastifyRequest, reply: FastifyReply): void {
    const token = newToken();
    const expires = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    db.prepare(
      "INSERT INTO session(user_id, token_hash, ua, ip, created_at, last_used_at, expires_at) VALUES(?,?,?,?,?,?,?)",
    ).run(userId, hashToken(token), req.headers["user-agent"] ?? null, req.ip, nowIso(), nowIso(), expires);
    reply.setCookie("sid", token, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 7 * 24 * 3600,
      secure: cookieIsSecure(req),
    });
  }

  app.get("/api/v1/health", async () => {
    const initialized = (db.prepare("SELECT COUNT(*) AS n FROM user").get() as { n: number }).n > 0;
    return {
      ok: true,
      version: "0.1.0",
      db: "ok",
      initialized,
      planVersion: globalPlanVersion(),
      lastTickAt: getState("last_tick_at", ""),
      wsClients: clientCount(),
      realtime: clientCounts(),
      backup: backupInfo(),
    };
  });

  /**
   * 实时通道。认证沿用两种方式：
   * - 浏览器：Cookie（同源 ws 会自动带上）
   * - 手机/电脑：?token=<设备令牌>
   * 连上后服务端只推 {type:"plan",version}，客户端比对版本决定要不要重拉。
   */
  app.get("/api/v1/ws", { websocket: true }, (socket, req) => {
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    // 三种认证都要认：
    // - 浏览器：Cookie（同源握手自动带）
    // - Android：?token=（WebView 拿不到自定义头）
    // - Windows：Authorization 头（ClientWebSocket 可以设头，之前漏了导致它一直 4401）
    const auth = req.headers.authorization;
    const headerToken = auth && auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const queryToken = q.token ?? "";

    let user: UserRow | null = null;
    for (const token of [headerToken, queryToken]) {
      if (!token || user) continue;
      user =
        (db
          .prepare(
            `SELECT u.* FROM device d JOIN user u ON u.id = d.user_id
              WHERE d.token_hash = ? AND d.revoked_at IS NULL AND d.expires_at > ?`,
          )
          .get(hashToken(token), nowIso()) as unknown as UserRow | undefined) ?? null;
    }
    if (!user) {
      const sid = (req.cookies as Record<string, string | undefined> | undefined)?.sid;
      if (sid) {
        user =
          (db
            .prepare(
              `SELECT u.* FROM session s JOIN user u ON u.id = s.user_id
                WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?`,
            )
            .get(hashToken(sid), nowIso()) as unknown as UserRow | undefined) ?? null;
      }
    }
    if (!user || user.status !== "active") {
      socket.close(4401, "unauthorized");
      return;
    }

    const remove = addClient(socket as never, user.id);
    // 只发版本号，不发业务数据
    try {
      socket.send(JSON.stringify({ type: "plan", version: planVersion(user.id) }));
    } catch {
      /* 忽略 */
    }
    socket.on("close", remove);
    socket.on("error", remove);
    // 客户端可以发 ping 保活；这里只吞掉，不做业务处理
    socket.on("message", () => undefined);
  });

  /**
   * SSE 版本：手机后台常驻服务用的长连接。
   * 和 WebSocket 等价（只推版本号），但客户端只要一个 HttpURLConnection，
   * 不依赖任何 WebSocket 库。
   */
  app.get("/api/v1/events", async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const auth = req.headers.authorization;
    const headerToken = auth && auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const queryToken = q.token ?? "";

    let user: UserRow | null = null;
    for (const token of [headerToken, queryToken]) {
      if (!token || user) continue;
      user =
        (db
          .prepare(
            `SELECT u.* FROM device d JOIN user u ON u.id = d.user_id
              WHERE d.token_hash = ? AND d.revoked_at IS NULL AND d.expires_at > ?`,
          )
          .get(hashToken(token), nowIso()) as unknown as UserRow | undefined) ?? null;
    }
    if (!user) {
      const sid = (req.cookies as Record<string, string | undefined> | undefined)?.sid;
      if (sid) {
        user =
          (db
            .prepare(
              `SELECT u.* FROM session s JOIN user u ON u.id = s.user_id
                WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?`,
            )
            .get(hashToken(sid), nowIso()) as unknown as UserRow | undefined) ?? null;
      }
    }
    if (!user || user.status !== "active") {
      reply.code(401).send({ error: { code: "UNAUTHENTICATED", message: "请先登录" } });
      return;
    }

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write(`retry: 3000\n\n`);
    res.write(`data: ${JSON.stringify({ type: "plan", version: planVersion(user.id) })}\n\n`);

    const remove = addStream(res, user.id);
    // 20 秒一个心跳：既保活又让客户端知道连接还在（不用太频繁，省电）
    const heartbeat = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        /* 断开由 close 处理 */
      }
    }, 20_000);

    const cleanup = () => {
      clearInterval(heartbeat);
      remove();
    };
    req.raw.on("close", cleanup);
    req.raw.on("error", cleanup);
  });

  app.post("/api/v1/auth/setup", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const count = (db.prepare("SELECT COUNT(*) AS n FROM user").get() as { n: number }).n;
    if (count > 0) throw new ApiError(409, "SETUP_DONE", "已经初始化过了，请直接登录");

    const username = str(body.username, "username", 3, 32);
    const password = str(body.password, "password", 8, 128);
    const timezone = typeof body.timezone === "string" && body.timezone ? body.timezone : "Asia/Shanghai";
    if (!validTimezone(timezone)) throw bad("时区不合法", "timezone");
    const createdAt = nowIso();

    const info = db
      .prepare(
        "INSERT INTO user(username, password_hash, timezone, all_day_remind_at, created_at, role, status) VALUES(?,?,?,?,?,'admin','active')",
      )
      .run(username, hashPassword(password), timezone, "09:00", createdAt);

    const user = db.prepare("SELECT * FROM user WHERE id = ?").get(Number(info.lastInsertRowid)) as unknown as UserRow;
    startSession(user.id, req, reply);
    return reply.status(201).send({ user: { id: user.id, username: user.username, timezone: user.timezone } });
  });

  // ---------- 登录限流（内存，重启清零） ----------
  const loginAttempts = new Map<string, { count: number; until: number }>();
  const WINDOW_MS = 15 * 60_000;
  const MAX_FAILS = 5;

  function throttleKey(req: FastifyRequest, username: string): string {
    return `${req.ip}:${username.toLowerCase()}`;
  }
  function checkThrottle(key: string): void {
    const rec = loginAttempts.get(key);
    if (rec && rec.until > Date.now() && rec.count >= MAX_FAILS) {
      throw new ApiError(429, "TOO_MANY_ATTEMPTS", "尝试太多次了，15 分钟后再试");
    }
  }
  function noteFailure(key: string): void {
    const now = Date.now();
    const rec = loginAttempts.get(key);
    if (!rec || rec.until < now) loginAttempts.set(key, { count: 1, until: now + WINDOW_MS });
    else rec.count += 1;

    // 被扫号时这张表会一直涨，顺手清掉过期的
    if (loginAttempts.size > 500) {
      for (const [k, v] of loginAttempts) {
        if (v.until < now) loginAttempts.delete(k);
      }
    }
  }

  app.post("/api/v1/auth/login", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = str(body.username, "username", 1, 64);
    const password = typeof body.password === "string" ? body.password : "";
    const key = throttleKey(req, username);
    checkThrottle(key);

    const user = db.prepare("SELECT * FROM user WHERE username = ?").get(username) as unknown as UserRow | undefined;
    if (!user || !verifyPassword(password, user.password_hash)) {
      noteFailure(key);
      throw new ApiError(401, "UNAUTHENTICATED", "用户名或密码不对");
    }
    assertEnabled(user);
    if (user.totp_secret) {
      const totp = typeof body.totp === "string" ? body.totp.trim() : "";
      if (!totp) throw new ApiError(401, "TOTP_REQUIRED", "请输入两步验证码");
      if (!verifyTotp(user.totp_secret, totp)) {
        noteFailure(key);
        throw new ApiError(401, "TOTP_INVALID", "两步验证码不对");
      }
    }
    loginAttempts.delete(key);
    db.prepare("UPDATE user SET last_login_at = ? WHERE id = ?").run(nowIso(), user.id);

    // 客户端登录：带 device 字段就发设备令牌（90 天），不下发 Cookie
    const device = body.device as { name?: string; platform?: string } | undefined;
    if (device && (device.platform === "android" || device.platform === "windows")) {
      const token = newToken();
      const expires = new Date(Date.now() + 90 * 24 * 3600_000).toISOString();
      const info = db
        .prepare(
          "INSERT INTO device(user_id, name, platform, token_hash, created_at, expires_at) VALUES(?,?,?,?,?,?)",
        )
        .run(user.id, String(device.name ?? "未命名设备").slice(0, 40), device.platform, hashToken(token), nowIso(), expires);
      return {
        user: { id: user.id, username: user.username, timezone: user.timezone, totpEnabled: !!user.totp_secret },
        device: {
          id: Number(info.lastInsertRowid),
          name: String(device.name ?? "未命名设备"),
          platform: device.platform,
          token,
          expiresAt: expires,
        },
      };
    }

    startSession(user.id, req, reply);
    return {
      user: { id: user.id, username: user.username, timezone: user.timezone, totpEnabled: !!user.totp_secret },
    };
  });

  app.get("/api/v1/devices", async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare(
        "SELECT id, name, platform, app_version, last_seen_at, mute_until, created_at, expires_at, revoked_at FROM device WHERE user_id = ? AND revoked_at IS NULL ORDER BY id",
      )
      .all(user.id) as unknown as Record<string, unknown>[];
    return rows.map(deviceOut);

  });

  app.delete("/api/v1/devices/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    db.prepare("UPDATE device SET revoked_at = ? WHERE id = ? AND user_id = ?").run(nowIso(), id, user.id);
    return { ok: true };
  });

  app.post("/api/v1/devices/heartbeat", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const clientVersion = typeof body.planVersion === "number" ? body.planVersion : 0;
    const version = planVersion(user.id);
    return {
      serverTime: nowIso(),
      planVersion: version,
      changed: clientVersion !== version,
      today: localDate(user.timezone),
      settings: getSettings(user.id),
    };
  });

  app.post("/api/v1/auth/logout", async (req, reply) => {
    const token = (req.cookies as Record<string, string | undefined> | undefined)?.sid;
    if (token) db.prepare("UPDATE session SET revoked_at = ? WHERE token_hash = ?").run(nowIso(), hashToken(token));
    reply.clearCookie("sid", {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: cookieIsSecure(req),
    });
    return { ok: true };
  });

  app.get("/api/v1/auth/me", async (req) => {
    const user = requireUser(req);
    return {
      user: {
        id: user.id,
        username: user.username,
        timezone: user.timezone,
        role: user.role,
        totpEnabled: !!user.totp_secret,
      },
      client: { syncMinutes: syncMinutes() },
      settings: getSettings(user.id),
      planVersion: planVersion(user.id),
      serverTime: nowIso(),
    };
  });

  // ---------- 两步验证（TOTP） ----------
  app.post("/api/v1/auth/totp/setup", async (req) => {
    const user = requireUser(req);
    if (user.totp_secret) throw new ApiError(409, "TOTP_ALREADY_ENABLED", "两步验证已经开启了");
    const secret = generateTotpSecret();
    return { secret, uri: otpauthUri("eToe", user.username, secret) };
  });

  app.post("/api/v1/auth/totp/enable", async (req) => {
    const user = requireUser(req);
    if (user.totp_secret) throw new ApiError(409, "TOTP_ALREADY_ENABLED", "两步验证已经开启了");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const secret = typeof body.secret === "string" ? body.secret.trim().toUpperCase() : "";
    if (!/^[A-Z2-7]{16,64}$/.test(secret)) throw bad("密钥格式不对", "secret");
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!verifyTotp(secret, code)) throw bad("验证码不对，请检查身份验证器时间是否准确", "code");
    db.prepare("UPDATE user SET totp_secret = ? WHERE id = ?").run(secret, user.id);
    return { ok: true, totpEnabled: true };
  });

  app.post("/api/v1/auth/totp/disable", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const password = typeof body.password === "string" ? body.password : "";
    if (!verifyPassword(password, user.password_hash)) {
      throw new ApiError(400, "WRONG_PASSWORD", "当前密码不对", "password");
    }
    if (!user.totp_secret) return { ok: true, totpEnabled: false };
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!verifyTotp(user.totp_secret, code)) throw bad("两步验证码不对", "code");
    db.prepare("UPDATE user SET totp_secret = NULL WHERE id = ?").run(user.id);
    return { ok: true, totpEnabled: false };
  });

  // ---------- 首屏聚合 ----------
  // 网页打开时本来要发 6 个请求（projects/tasks×2/instances/me/devices），
  // 到美西 RTT 200ms 左右，串起来的感知很明显。这里合成一次返回。
  app.get("/api/v1/bootstrap", async (req) => {
    const user = requireUser(req);
    const q = req.query as Record<string, string | undefined>;
    const today = localDate(user.timezone);
    const from = q.from ?? addDays(today, -10);
    // 网页首屏包含今日/逾期和「接下来 7 天」视图（明天 ~ 今天+7）
    const to = q.to ?? addDays(today, 7);
    materialize(user);

    const projects = db
      .prepare(
        `SELECT p.*,
                (SELECT COUNT(*) FROM task t WHERE t.project_id = p.id AND t.status = 'active' AND t.deleted_at IS NULL) AS task_count
           FROM project p
          WHERE p.user_id = ? AND p.deleted_at IS NULL
          ORDER BY p.sort, p.id`,
      )
      .all(user.id) as unknown as (Record<string, unknown> & { task_count: number })[];

    const taskRows = db
      .prepare("SELECT * FROM task WHERE user_id = ? ORDER BY sort, id")
      .all(user.id) as unknown as TaskRow[];

    const instanceRows = db
      .prepare(
        `SELECT i.*, t.title AS task_title, t.kind AS kind, t.rrule AS rrule, t.remind_max AS remind_max,
                p.id AS project_id, p.name AS project_name, p.color AS project_color
           FROM task_instance i
           JOIN task t ON t.id = i.task_id
           LEFT JOIN project p ON p.id = t.project_id
          WHERE i.user_id = ?
            AND (i.due_date BETWEEN ? AND ?
                 OR (i.status = 'pending' AND i.due_date < ? AND i.due_date >= ?)
                 OR t.kind = 'once')
          ORDER BY i.due_date, i.due_at`,
      )
      .all(user.id, from, to, from, addDays(today, -365)) as unknown as JoinedInstance[];

    const devices = db
      .prepare(
        "SELECT id, name, platform, app_version, last_seen_at, mute_until, created_at, expires_at, revoked_at FROM device WHERE user_id = ? AND revoked_at IS NULL ORDER BY id",
      )
      .all(user.id) as unknown as Record<string, unknown>[];

    return {
      today,
      planVersion: planVersion(user.id),
      serverTime: nowIso(),
      user: {
        id: user.id,
        username: user.username,
        timezone: user.timezone,
        role: user.role,
        totpEnabled: !!user.totp_secret,
      },
      client: { syncMinutes: syncMinutes() },
      settings: getSettings(user.id),
      projects: projects.map(projectOut),
      tasks: taskRows.map(taskOut),
      instances: { today, planVersion: planVersion(user.id), items: instanceRows.map(instanceOut) },
      devices: devices.map(deviceOut),
    };
  });

  // ---------- 项目 ----------
  app.get("/api/v1/projects", async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare(
        `SELECT p.*,
                (SELECT COUNT(*) FROM task t WHERE t.project_id = p.id AND t.status = 'active' AND t.deleted_at IS NULL) AS task_count
           FROM project p
          WHERE p.user_id = ? AND p.deleted_at IS NULL
          ORDER BY p.sort, p.id`,
      )
      .all(user.id) as unknown as (Record<string, unknown> & { task_count: number })[];
    return rows.map(projectOut);
  });

  app.post("/api/v1/projects", async (req, reply) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = str(body.name, "name", 1, 20);
    const color = typeof body.color === "string" ? body.color : "#64748b";
    const icon = typeof body.icon === "string" ? body.icon : null;
    const dup = db
      .prepare("SELECT id FROM project WHERE user_id = ? AND name = ? AND deleted_at IS NULL")
      .get(user.id, name);
    if (dup) throw new ApiError(400, "VALIDATION_FAILED", "已有同名项目", "name");
    const ts = nowIso();
    const info = db
      .prepare("INSERT INTO project(user_id, name, color, icon, sort, created_at, updated_at) VALUES(?,?,?,?,?,?,?)")
      .run(user.id, name, color, icon, 0, ts, ts);
    bumpPlan(user.id);
    return reply.status(201).send({ id: Number(info.lastInsertRowid), name, color, icon, sort: 0, taskCount: 0 });
  });

  app.patch("/api/v1/projects/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const row = db.prepare("SELECT * FROM project WHERE id = ? AND user_id = ?").get(id, user.id) as
      | { id: number }
      | undefined;
    if (!row) throw new ApiError(404, "NOT_FOUND", "项目不存在");
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (body.name !== undefined) {
      sets.push("name = ?");
      vals.push(str(body.name, "name", 1, 20));
    }
    if (body.color !== undefined) {
      sets.push("color = ?");
      vals.push(String(body.color));
    }
    if (body.icon !== undefined) {
      sets.push("icon = ?");
      vals.push(body.icon === null ? null : String(body.icon));
    }
    if (body.sort !== undefined) {
      sets.push("sort = ?");
      vals.push(intIn(body.sort, "sort", 0, 9999, 0));
    }
    if (!sets.length) return { ok: true };
    sets.push("updated_at = ?");
    vals.push(nowIso(), id, user.id);
    db.prepare(`UPDATE project SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`).run(...(vals as never[]));
    bumpPlan(user.id);
    return { ok: true };
  });

  app.delete("/api/v1/projects/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const row = db
      .prepare("SELECT id FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
      .get(id, user.id);
    if (!row) throw new ApiError(404, "NOT_FOUND", "项目不存在");
    db.prepare("UPDATE task SET project_id = NULL, updated_at = ? WHERE project_id = ? AND user_id = ?").run(
      nowIso(),
      id,
      user.id,
    );
    db.prepare("UPDATE project SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
      nowIso(),
      nowIso(),
      id,
      user.id,
    );
    bumpPlan(user.id);
    return { ok: true };
  });

  // ---------- 任务 ----------
  app.get("/api/v1/tasks", async (req) => {
    const user = requireUser(req);
    const q = req.query as Record<string, string | undefined>;
    const status = q.status ?? "active";
    let sql = "SELECT * FROM task WHERE user_id = ? AND status = ?";
    const args: unknown[] = [user.id, status];
    if (q.projectId === "null") {
      sql += " AND project_id IS NULL";
    } else if (q.projectId) {
      sql += " AND project_id = ?";
      args.push(Number(q.projectId));
    }
    sql += " ORDER BY sort, id";
    const rows = db.prepare(sql).all(...(args as never[])) as unknown as TaskRow[];
    const needle = q.q?.toLowerCase();
    return rows
      .map(taskOut)
      .filter(
        (t) =>
          !needle ||
          t.title.toLowerCase().includes(needle) ||
          t.tags.some((tag) => tag.toLowerCase().includes(needle)),
      )
      .filter((t) => !q.tag || t.tags.includes(q.tag));
  });

  app.get("/api/v1/tasks/:id", async (req) => {
    const user = requireUser(req);
    const row = db
      .prepare("SELECT * FROM task WHERE id = ? AND user_id = ?")
      .get(Number((req.params as { id: string }).id), user.id) as unknown as TaskRow | undefined;
    if (!row) throw new ApiError(404, "NOT_FOUND", "任务不存在");
    return taskOut(row);
  });

  app.post("/api/v1/tasks", async (req, reply) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const title = str(body.title, "title", 1, 80);
    if (body.kind !== undefined && body.kind !== "once" && body.kind !== "recurring") {
      throw bad("循环类型只能是 once 或 recurring", "kind");
    }
    const kind: "once" | "recurring" = body.kind === "recurring" ? "recurring" : "once";
    const startDate = body.startDate ? dateStr(body.startDate, "startDate") : localDate(user.timezone);
    const dueTime = body.dueTime === null || body.dueTime === undefined ? null : timeStr(body.dueTime, "dueTime");
    const remindAt = body.remindAt ? timeStr(body.remindAt, "remindAt") : null;
    const rrule = body.rrule ?? null;
    if (kind === "recurring") {
      const err = validateRrule(rrule);
      if (err) throw bad(err, "rrule");
    }
    const offsets = body.remindOffsets === undefined ? [0] : offsetsField(body.remindOffsets, "remindOffsets");
    const tags = body.tags === undefined ? [] : tagsField(body.tags, "tags");
    const checklist = body.checklist === undefined ? [] : checklistField(body.checklist, "checklist");
    const projectId = body.projectId === null || body.projectId === undefined ? null : Number(body.projectId);
    if (projectId !== null) {
      const p = db.prepare("SELECT id FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(projectId, user.id);
      if (!p) throw bad("项目不存在", "projectId");
    }
    const ts = nowIso();
    const info = db
      .prepare(
        `INSERT INTO task(user_id, project_id, title, notes, priority, tags, checklist, kind, start_date,
                          due_time, remind_at, rrule, remind_offsets, remind_max, status, version,
                          effective_from, sort, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'active', 1, ?, 0, ?, ?)`,
      )
      .run(
        user.id,
        projectId,
        title,
        typeof body.notes === "string" ? body.notes.slice(0, 2000) : null,
        intIn(body.priority, "priority", 0, 2, 1),
        JSON.stringify(tags),
        JSON.stringify(checklist),
        kind,
        startDate,
        dueTime,
        remindAt,
        kind === "recurring" ? JSON.stringify(rrule) : null,
        JSON.stringify(offsets),
        intIn(body.remindMax, "remindMax", 1, 5, 3),
        startDate,
        ts,
        ts,
      );
    const created = db.prepare("SELECT * FROM task WHERE id = ?").get(Number(info.lastInsertRowid)) as unknown as TaskRow;
    const generated = materialize(user);
    return reply.status(201).send({ ...taskOut(created), generated });
  });

  app.patch("/api/v1/tasks/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const row = db.prepare("SELECT * FROM task WHERE id = ? AND user_id = ?").get(id, user.id) as unknown as
      | TaskRow
      | undefined;
    if (!row) throw new ApiError(404, "NOT_FOUND", "任务不存在");

    const ifMatch = (req.headers["if-match"] as string | undefined)?.replace(/"/g, "");
    if (ifMatch && Number(ifMatch) !== row.version) {
      throw new ApiError(409, "CONFLICT", "这条任务在别处改过了");
    }

    const effectiveFrom = body.effectiveFrom === "tomorrow" ? addDays(localDate(user.timezone), 1) : null;

    const sets: string[] = [];
    const vals: unknown[] = [];
    const set = (col: string, value: unknown) => {
      sets.push(`${col} = ?`);
      vals.push(value);
    };

    if (body.title !== undefined) set("title", str(body.title, "title", 1, 80));
    if (body.notes !== undefined) set("notes", body.notes === null ? null : String(body.notes).slice(0, 2000));
    if (body.projectId !== undefined) {
      if (body.projectId === null) {
        set("project_id", null);
      } else {
        // 必须是自己名下的项目，否则会把别人的项目名/颜色串到自己列表里
        const pid = Number(body.projectId);
        const owned = db
          .prepare("SELECT id FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
          .get(pid, user.id);
        if (!owned) throw bad("项目不存在", "projectId");
        set("project_id", pid);
      }
    }
    if (body.priority !== undefined) set("priority", intIn(body.priority, "priority", 0, 2, 1));
    if (body.tags !== undefined) set("tags", JSON.stringify(tagsField(body.tags, "tags")));
    if (body.checklist !== undefined) set("checklist", JSON.stringify(checklistField(body.checklist, "checklist")));
    if (body.remindOffsets !== undefined) {
      set("remind_offsets", JSON.stringify(offsetsField(body.remindOffsets, "remindOffsets")));
    }
    if (body.remindMax !== undefined) set("remind_max", intIn(body.remindMax, "remindMax", 1, 5, 3));
    if (body.dueTime !== undefined) set("due_time", body.dueTime === null ? null : timeStr(body.dueTime, "dueTime"));
    if (body.remindAt !== undefined) set("remind_at", body.remindAt === null ? null : timeStr(body.remindAt, "remindAt"));
    if (body.startDate !== undefined) set("start_date", dateStr(body.startDate, "startDate"));

    // kind 与 rrule 必须保持一致：循环任务必须有合法 rrule，一次性任务清空 rrule
    if (body.kind !== undefined && body.kind !== "once" && body.kind !== "recurring") {
      throw bad("循环类型只能是 once 或 recurring", "kind");
    }
    if (body.rrule !== undefined || body.kind !== undefined) {
      let nextKind: "once" | "recurring" = row.kind;
      if (body.kind !== undefined) nextKind = body.kind as "once" | "recurring";
      // 只传 rrule 时按它推导循环类型（null 即一次性）
      if (body.rrule !== undefined && body.kind === undefined) nextKind = body.rrule === null ? "once" : "recurring";
      if (nextKind === "recurring") {
        let rrule = body.rrule;
        if (rrule === undefined) {
          try {
            rrule = row.rrule ? JSON.parse(row.rrule) : null;
          } catch {
            rrule = null;
          }
        }
        const err = validateRrule(rrule);
        if (err) throw bad(err, "rrule");
        set("rrule", JSON.stringify(rrule));
        set("kind", "recurring");
      } else {
        set("rrule", null);
        set("kind", "once");
      }
    }

    if (!sets.length) return taskOut(row);

    if (effectiveFrom) set("effective_from", effectiveFrom);
    set("version", row.version + 1);
    set("updated_at", nowIso());
    vals.push(id, user.id);
    db.prepare(`UPDATE task SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`).run(...(vals as never[]));

    const updated = db.prepare("SELECT * FROM task WHERE id = ?").get(id) as unknown as TaskRow;

    // 元数据（标题）立即反映到未完成的实例上
    if (body.title !== undefined) {
      db.prepare("UPDATE task_instance SET title_snapshot = ? WHERE task_id = ? AND status = 'pending'").run(
        updated.title,
        id,
      );
    }

    materialize(user);
    return taskOut(updated);
  });

  app.delete("/api/v1/tasks/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const owned = db.prepare("SELECT id FROM task WHERE id = ? AND user_id = ?").get(id, user.id);
    if (!owned) throw new ApiError(404, "NOT_FOUND", "任务不存在");
    const ts = nowIso();
    db.prepare("UPDATE task SET status = 'archived', deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
      ts,
      ts,
      id,
      user.id,
    );
    // 必须带 user_id：否则传入别人的 task_id 会删掉对方的待办实例
    db.prepare("DELETE FROM task_instance WHERE task_id = ? AND user_id = ? AND status = 'pending'").run(id, user.id);
    bumpPlan(user.id);
    return { ok: true };
  });

  for (const action of ["pause", "resume"] as const) {
    app.post(`/api/v1/tasks/:id/${action}`, async (req) => {
      const user = requireUser(req);
      const id = Number((req.params as { id: string }).id);
      const owned = db.prepare("SELECT id FROM task WHERE id = ? AND user_id = ?").get(id, user.id);
      if (!owned) throw new ApiError(404, "NOT_FOUND", "任务不存在");
      const ts = nowIso();
      if (action === "pause") {
        db.prepare("UPDATE task SET status = 'paused', updated_at = ? WHERE id = ? AND user_id = ?").run(ts, id, user.id);
        db.prepare("DELETE FROM task_instance WHERE task_id = ? AND user_id = ? AND status = 'pending'").run(id, user.id);
      } else {
        db.prepare(
          "UPDATE task SET status = 'active', effective_from = ?, updated_at = ? WHERE id = ? AND user_id = ?",
        ).run(localDate(user.timezone), ts, id, user.id);
      }
      materialize(user);
      bumpPlan(user.id);
      return { ok: true };
    });
  }

  app.post("/api/v1/tasks/:id/restore", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const owned = db.prepare("SELECT id FROM task WHERE id = ? AND user_id = ?").get(id, user.id);
    if (!owned) throw new ApiError(404, "NOT_FOUND", "任务不存在");
    db.prepare(
      "UPDATE task SET status = 'active', deleted_at = NULL, effective_from = ?, updated_at = ? WHERE id = ? AND user_id = ?",
    ).run(localDate(user.timezone), nowIso(), id, user.id);
    materialize(user);
    bumpPlan(user.id);
    return { ok: true };
  });

  app.get("/api/v1/tags", async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare("SELECT tags FROM task WHERE user_id = ? AND status = 'active' AND deleted_at IS NULL")
      .all(user.id) as unknown as { tags: string }[];
    const counts = new Map<string, number>();
    for (const r of rows) {
      for (const tag of JSON.parse(r.tags) as string[]) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
  });

  // ---------- 实例 ----------
  app.get("/api/v1/instances", async (req) => {
    const user = requireUser(req);
    const q = req.query as Record<string, string | undefined>;
    const today = localDate(user.timezone);
    const from = q.from ?? addDays(today, -10);
    // 网页已改走 /bootstrap，这里只剩小部件缓存和调试用，窗口同样收窄
    const to = q.to ?? addDays(today, 2);
    materialize(user);
    // 窗口外的「未完成」也要带回来：一次性任务逾期超过 from 之后
    // 会从这里消失，但它在界面上属于"逾期"，不能凭空没了
    const staleFloor = addDays(today, -365);
    const rows = db
      .prepare(
        `SELECT i.*, t.title AS task_title, t.kind AS kind, t.rrule AS rrule, t.remind_max AS remind_max,
                p.id AS project_id, p.name AS project_name, p.color AS project_color
           FROM task_instance i
           JOIN task t ON t.id = i.task_id
           LEFT JOIN project p ON p.id = t.project_id
          WHERE i.user_id = ?
            AND (i.due_date BETWEEN ? AND ?
                 OR (i.status = 'pending' AND i.due_date < ? AND i.due_date >= ?)
                 OR t.kind = 'once')
          ORDER BY i.due_date, i.due_at`,
      )
      .all(user.id, from, to, from, staleFloor) as unknown as JoinedInstance[];
    return { today, planVersion: planVersion(user.id), items: rows.map(instanceOut) };
  });

  // 批量处理：逾期堆了一屏时，一条条点要发几十个请求
  app.post("/api/v1/instances/bulk", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const action = String(body.action ?? "");
    const raw = Array.isArray(body.ids) ? body.ids : [];
    const ids = raw.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0).slice(0, 200);
    if (!ids.length) throw new ApiError(400, "EMPTY", "没有选中任何待办");
    if (!["done", "skip", "postpone", "undone"].includes(action)) {
      throw new ApiError(400, "BAD_ACTION", "不支持的操作");
    }

    const ts = nowIso();
    const today = localDate(user.timezone);
    let affected = 0;

    db.exec("BEGIN");
    try {
      for (const id of ids) {
        const inst = instanceById(id, user.id);
        if (!inst) continue;

        if (action === "undone") {
          db.prepare(
            `UPDATE task_instance
                SET status = 'pending', done_at = NULL, done_by = NULL,
                    skip_reason = NULL, snooze_until = NULL, prompted_at = NULL,
                    acted_kind = NULL
              WHERE id = ?`,
          ).run(id);
          affected += 1;
          continue;
        }

        // 已经处理过的不再覆盖（和单条接口保持一致）
        if (inst.status !== "pending") continue;

        if (action === "done") {
          db.prepare(
            "UPDATE task_instance SET status = 'done', done_at = ?, done_by = ?, acted_kind = 'done' WHERE id = ?",
          ).run(ts, typeof body.by === "string" ? body.by : "web", id);
          affected += 1;
        } else if (action === "skip") {
          db.prepare(
            "UPDATE task_instance SET status = 'skipped', skip_reason = 'user', acted_kind = 'skip' WHERE id = ?",
          ).run(id);
          affected += 1;
        } else if (action === "postpone") {
          if (inst.due_date === today) continue;
          const clash = db
            .prepare("SELECT id FROM task_instance WHERE task_id = ? AND due_date = ?")
            .get(inst.task_id, today) as { id: number } | undefined;
          if (clash) {
            // 今天已经有一条了：把旧的合并掉，不报错
            db.prepare(
              "UPDATE task_instance SET status = 'skipped', skip_reason = 'merged', prompted_at = ? WHERE id = ?",
            ).run(ts, id);
            affected += 1;
            continue;
          }
          const task = db.prepare("SELECT * FROM task WHERE id = ?").get(inst.task_id) as unknown as TaskRow;
          const clock = task.due_time ?? task.remind_at ?? user.all_day_remind_at;
          db.prepare(
            `UPDATE task_instance
                SET due_date = ?, due_at = ?, is_overridden = 1, prompted_at = ?,
                    moved_from = CASE
                      WHEN moved_from IS NULL OR moved_from = '' THEN ?
                      ELSE moved_from || ',' || ?
                    END,
                    remind_count = 0, last_reminded_at = NULL,
                    snooze_until = NULL, snooze_count = 0,
                    mute_until = NULL, acted_kind = NULL
              WHERE id = ?`,
          ).run(today, zonedToUtc(today, clock, user.timezone), ts, inst.due_date, inst.due_date, id);
          affected += 1;
        }
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    if (affected > 0) bumpPlan(user.id);
    return { ok: true, affected };
  });

  // 闹钟响之前的最后一道核对：别的设备可能已经完成/推迟/静音了。
  // 返回得越小越好，客户端在弹通知前同步问一次。
  app.get("/api/v1/instances/:id/state", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const inst = instanceById(id, user.id);
    if (!inst) throw new ApiError(404, "NOT_FOUND", "这条待办不存在");
    const nowMs = Date.now();
    const snoozeAt = inst.snooze_until ? new Date(inst.snooze_until).getTime() : 0;
    const muteAt = inst.mute_until ? new Date(inst.mute_until).getTime() : 0;
    return {
      id: inst.id,
      status: inst.status,
      dueAt: inst.due_at,
      // 这两个为 true 时客户端不应再弹
      snoozed: snoozeAt > nowMs,
      muted: muteAt > nowMs,
      snoozeUntil: inst.snooze_until,
      muteUntil: inst.mute_until,
      remindCount: inst.remind_count,
      remindMax: inst.remind_max,
    };
  });

  app.post("/api/v1/instances/:id/:action", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const action = (req.params as { action: string }).action;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const inst = instanceById(id, user.id);
    if (!inst) throw new ApiError(404, "NOT_FOUND", "这条待办不存在");
    const ts = nowIso();

    // 状态机守卫：已经处理过的实例不让再"跳过/推迟"，
    // 否则 done 会被 skipped 覆盖，完成记录就丢了
    const isPending = inst.status === "pending";
    if ((action === "skip" || action === "snooze") && !isPending) {
      throw new ApiError(409, "ALREADY_SETTLED", "这条已经处理过了");
    }

    // 「首次选择优先」：通知栏上的操作只认第一条。
    // 手机上点了推迟，电脑上同一批通知再点完成 / 放弃，直接拒绝，
    // 而不是让后到的动作覆盖先到的意图。
    // 只约束通知栏操作（via=notification）；App 内的主动操作不受限，
    // 否则「推迟完想直接勾完成」都会被拦。
    const via = typeof body.via === "string" ? body.via : "";
    const actedKind = (inst as unknown as { acted_kind?: string | null }).acted_kind ?? null;
    if (via === "notification" && actedKind && actedKind !== action && ["done", "skip", "snooze"].includes(action)) {
      const label = actedKind === "done" ? "完成" : actedKind === "skip" ? "放弃" : "推迟";
      throw new ApiError(409, "ALREADY_ACTED", `另一台设备已经选了「${label}」`, "acted");
    }

    switch (action) {
      case "done":
        db.prepare(
          "UPDATE task_instance SET status = 'done', done_at = ?, done_by = ?, acted_kind = 'done' WHERE id = ? AND status <> 'done'",
        ).run(ts, typeof body.by === "string" ? body.by : "web", id);
        break;
      case "undone":
        // 撤销时把推迟/跳过的残留一起清掉，避免复活后还带着旧状态
        db.prepare(
          `UPDATE task_instance
              SET status = 'pending', done_at = NULL, done_by = NULL,
                  skip_reason = NULL, snooze_until = NULL, prompted_at = NULL,
                  acted_kind = NULL
            WHERE id = ?`,
        ).run(id);
        break;
      case "skip":
        db.prepare(
          "UPDATE task_instance SET status = 'skipped', skip_reason = ?, acted_kind = 'skip' WHERE id = ?",
        ).run(typeof body.reason === "string" ? body.reason : "user", id);
        break;
      case "mute": {
        // 今天不再提醒：任务还是待办，只是今天不再弹。
        // 默认到本地当天 23:59:59，也可以传 minutes 精确控制
        const minutes = body.minutes === undefined ? null : intIn(body.minutes, "minutes", 1, 1440, 60);
        const until =
          minutes === null
            ? new Date(zonedToUtc(localDate(user.timezone), "23:59", user.timezone)).toISOString()
            : new Date(Date.now() + minutes * 60_000).toISOString();
        db.prepare("UPDATE task_instance SET mute_until = ?, snooze_until = NULL WHERE id = ?").run(until, id);
        bumpPlan(user.id);
        return { ...instanceOut(instanceById(id, user.id)!), mutedUntil: until };
      }
      case "unmute":
        db.prepare("UPDATE task_instance SET mute_until = NULL WHERE id = ?").run(id);
        bumpPlan(user.id);
        return instanceOut(instanceById(id, user.id)!);
      case "snooze": {
        const minutes = intIn(body.minutes, "minutes", 1, 1440, snoozeMinutesFor(user.id));
        const nowMs = Date.now();
        const activeUntil = inst.snooze_until ? new Date(inst.snooze_until).getTime() : 0;
        // 已经推迟过、且还没到点：多半是在另一台设备上又点了一次，
        // 只顺延时间，不再扣配额（否则一次意图会被记成两次）
        if (activeUntil > nowMs) {
          const extended = new Date(Math.max(activeUntil, nowMs + minutes * 60_000)).toISOString();
          // 主动推迟一条被静音的实例时，应恢复它，否则状态核对仍认为 muted 不会响
          db.prepare(
            "UPDATE task_instance SET snooze_until = ?, acted_kind = 'snooze', mute_until = NULL WHERE id = ?",
          ).run(extended, id);
          break;
        }
        if (inst.snooze_count >= 3) throw new ApiError(409, "SNOOZE_LIMIT", "已经推迟 3 次了，要不要改到明天？");
        const until = new Date(nowMs + minutes * 60_000).toISOString();
        db.prepare(
          "UPDATE task_instance SET snooze_until = ?, snooze_count = snooze_count + 1, acted_kind = 'snooze', mute_until = NULL WHERE id = ?",
        ).run(until, id);
        break;
      }
      case "reminded": {
        // 客户端响一次报一次。kind 决定这次算不算「每日额度」：
        //   auto   = 排好的自动提醒（占额度）
        //   snooze = 用户点的「稍后再提醒」（不占额度，但要计入「已提醒次数」）
        //   nudge  = 逾期催促（同上）
        const task = db.prepare("SELECT remind_max FROM task WHERE id = ?").get(inst.task_id) as
          | { remind_max: number }
          | undefined;
        const max = task?.remind_max ?? 3;
        const kind = typeof body.kind === "string" ? body.kind : "auto";
        // 已经完成/跳过的就别再记账了（客户端可能在另一台设备完成之后才上报）
        if (!isPending) {
          return { ...instanceOut(inst), remindersLeft: Math.max(0, max - inst.remind_count) };
        }
        const next = kind === "auto" ? Math.min(max, inst.remind_count + 1) : inst.remind_count;
        db.prepare(
          `UPDATE task_instance
              SET remind_count = ?, fire_count = fire_count + 1, last_reminded_at = ?,
                  acted_kind = NULL
            WHERE id = ?`,
        ).run(next, nowIso(), id);
        // 计数变了要让其他设备跟着刷新（否则界面上「已提醒 N 次」一直不动）
        bumpPlan(user.id);
        return { ...instanceOut(instanceById(id, user.id)!), remindersLeft: Math.max(0, max - next) };
      }
      default:
        throw new ApiError(404, "NOT_FOUND", "没有这个操作");
    }

    bumpPlan(user.id);
    const updated = instanceById(id, user.id)!;
    return instanceOut(updated);
  });

  app.patch("/api/v1/instances/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const inst = instanceById(id, user.id);
    if (!inst) throw new ApiError(404, "NOT_FOUND", "这条待办不存在");

    const task = db.prepare("SELECT * FROM task WHERE id = ?").get(inst.task_id) as unknown as TaskRow;
    const dueDate = body.dueDate ? dateStr(body.dueDate, "dueDate") : inst.due_date;
    if (dueDate !== inst.due_date) {
      const clash = db
        .prepare("SELECT id FROM task_instance WHERE task_id = ? AND due_date = ?")
        .get(inst.task_id, dueDate) as { id: number } | undefined;
      // 目标日期已经有这条任务了（比如每天重复的任务），
      // 顺延没法放两条，就把旧的这条标记跳过，而不是报错
      if (clash) {
        db.prepare(
          "UPDATE task_instance SET status = 'skipped', skip_reason = 'merged', prompted_at = ? WHERE id = ?",
        ).run(nowIso(), id);
        bumpPlan(user.id);
        return instanceOut(instanceById(Number(clash.id), user.id)!);
      }
    }
    const clock = task.due_time ?? task.remind_at ?? user.all_day_remind_at;
    let dueAt: string;
    if (body.dueAt !== undefined && body.dueAt !== null) {
      const parsed = new Date(String(body.dueAt));
      if (Number.isNaN(parsed.getTime())) throw bad("时间格式不对", "dueAt");
      dueAt = parsed.toISOString();
    } else {
      dueAt = zonedToUtc(dueDate, clock, user.timezone);
    }

    db.prepare(
      `UPDATE task_instance
          SET due_date = ?, due_at = ?, is_overridden = 1, prompted_at = ?,
              moved_from = CASE
                WHEN moved_from IS NULL OR moved_from = '' THEN ?
                ELSE moved_from || ',' || ?
              END,
              remind_count = 0, last_reminded_at = NULL,
              snooze_until = NULL, snooze_count = 0,
              mute_until = NULL, acted_kind = NULL
        WHERE id = ?`,
    ).run(dueDate, dueAt, nowIso(), inst.due_date, inst.due_date, id);
    bumpPlan(user.id);
    return instanceOut(instanceById(id, user.id)!);
  });

  // ---------- 提醒计划 ----------
  app.get("/api/v1/plan", async (req, reply) => {
    const user = requireUser(req);
    const q = req.query as Record<string, string | undefined>;
    const today = localDate(user.timezone);
    const from = q.from ?? today;
    const to = q.to ?? addDays(today, 14);

    // 先补齐实例，再读版本号，避免返回的版本比实际落后一代
    materialize(user);
    const version = planVersion(user.id);
    const etag = `"plan-${version}"`;
    if (req.headers["if-none-match"] === etag) {
      return reply.status(304).header("ETag", etag).send();
    }

    const rows = db
      .prepare(
        `SELECT i.*, t.title AS task_title, t.kind AS kind, t.rrule AS rrule,
                t.remind_offsets AS remind_offsets, t.remind_max AS remind_max,
                p.id AS project_id, p.name AS project_name, p.color AS project_color
           FROM task_instance i
           JOIN task t ON t.id = i.task_id
           LEFT JOIN project p ON p.id = t.project_id
          WHERE i.user_id = ? AND i.status = 'pending' AND i.due_date BETWEEN ? AND ?
          ORDER BY i.due_at`,
      )
      .all(user.id, from, to) as unknown as (JoinedInstance & { remind_offsets: string; remind_max: number })[];

    const settings = getSettings(user.id);
    return reply.header("ETag", etag).send({
      planVersion: version,
      client: {
        syncMinutes: syncMinutes(),
        quietHours: settings.quietHours,
        // 通知上「N 分钟后」用哪一档：取用户设置里的第一个
        snoozeMinutes: snoozeMinutesFor(user.id),
        // 完整可选时长列表（1–3 档）：Windows Toast 直接列出，Android 点「稍后…」弹出选择
        snoozeOptions: settings.snoozeOptions,
        // 逾期催促的规则（客户端据此排闹钟）：[30, 90] 分钟，到 23:00 为止
        overdueNudge: settings.overdueNudge ?? { enabled: true, offsets: [30, 90] },
        // 早间汇总 / 晚间复盘：客户端按这两个开关在本地生成通知
        digestMorning: settings.digestMorning,
        digestEvening: settings.digestEvening,
        // 全局静默（专题模式）截止时刻；客户端期间跳过所有提醒，解除后发一条汇总
        muteUntil: settings.muteUntil ?? null,
      },
      serverTime: nowIso(),
      generatedAt: nowIso(),
      items: rows.map((i) => ({
        instanceId: i.id,
        taskId: i.task_id,
        dueAt: i.due_at,
        title: i.title_snapshot || i.task_title,
        projectName: i.project_name,
        projectColor: i.project_color,
        repeatLabel: repeatLabel(i.kind, i.rrule),
        remindOffsets: JSON.parse(i.remind_offsets) as number[],
        remindMax: i.remind_max,
        remindCount: i.remind_count,
        status: i.status,
        snoozeUntil: i.snooze_until,
        snoozeCount: i.snooze_count,
        muteUntil: i.mute_until,
        fireCount: i.fire_count,
        isOverridden: i.is_overridden === 1,
      })),
    });
  });

  // ---------- 设置 ----------
  app.get("/api/v1/settings", async (req) => {
    const user = requireUser(req);
    return getSettings(user.id);
  });

  app.patch("/api/v1/settings", async (req) => {
    const user = requireUser(req);
    const body = req.body ?? {};
    const patch = normalizeSettingsPatch(body, getSettings(user.id));
    if (Object.keys(patch).length === 0) return getSettings(user.id);
    putSettings(user.id, patch);
    // allDayRemindAt 是「用户默认全天提醒时刻」，materialize/顺延兜底直接读 user 表
    if (patch.allDayRemindAt !== undefined) {
      db.prepare("UPDATE user SET all_day_remind_at = ? WHERE id = ?").run(patch.allDayRemindAt, user.id);
    }
    // 免打扰/推迟时长/催促规则等都随 /plan 的 client 字段下发，改完要通知其他设备重拉
    bumpPlan(user.id);
    return getSettings(user.id);
  });

  // ---------- 全局搜索（任务 + 历史实例） ----------
  app.get("/api/v1/search", async (req) => {
    const user = requireUser(req);
    const q = String((req.query as Record<string, unknown>)?.q ?? "").trim().slice(0, 60);
    if (!q) return { q: "", tasks: [], instances: [] };
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const taskRows = db
      .prepare(
        `SELECT t.*, p.name AS project_name
           FROM task t
           LEFT JOIN project p ON p.id = t.project_id
          WHERE t.user_id = ?
            AND (t.title LIKE ? ESCAPE '\\' OR t.notes LIKE ? ESCAPE '\\'
                 OR t.tags LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')
          ORDER BY (t.status = 'archived'), t.updated_at DESC
          LIMIT 20`,
      )
      .all(user.id, like, like, like, like) as unknown as (TaskRow & { project_name: string | null })[];
    const instanceRows = db
      .prepare(
        `SELECT i.id, i.task_id, i.due_date, i.status, i.title_snapshot,
                t.title AS task_title, p.name AS project_name
           FROM task_instance i
           JOIN task t ON t.id = i.task_id
           LEFT JOIN project p ON p.id = t.project_id
          WHERE i.user_id = ?
            AND (i.title_snapshot LIKE ? ESCAPE '\\' OR t.title LIKE ? ESCAPE '\\'
                 OR t.notes LIKE ? ESCAPE '\\' OR p.name LIKE ? ESCAPE '\\')
          ORDER BY i.due_date DESC, i.due_at DESC
          LIMIT 30`,
      )
      .all(user.id, like, like, like, like) as unknown as {
      id: number;
      task_id: number;
      due_date: string;
      status: string;
      title_snapshot: string;
      task_title: string;
      project_name: string | null;
    }[];
    return {
      q,
      tasks: taskRows.map((t) => ({ ...taskOut(t), projectName: t.project_name })),
      instances: instanceRows.map((i) => ({
        id: i.id,
        taskId: i.task_id,
        dueDate: i.due_date,
        status: i.status,
        title: i.title_snapshot || i.task_title,
        projectName: i.project_name,
      })),
    };
  });

  // ---------- 统计 ----------
  app.get("/api/v1/stats", async (req) => {
    const user = requireUser(req);
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const days = Math.min(365, Math.max(7, Number(q.days ?? 30) || 30));
    const today = localDate(user.timezone);
    const from = addDays(today, -(days - 1));

    const series = db
      .prepare(
        `SELECT due_date AS date,
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done,
                SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped
           FROM task_instance
          WHERE user_id = ? AND due_date BETWEEN ? AND ?
          GROUP BY due_date
          ORDER BY due_date`,
      )
      .all(user.id, from, today) as unknown as { date: string; total: number; done: number; skipped: number }[];

    const byDate = new Map(series.map((r) => [r.date, r]));
    const daily: { date: string; total: number; done: number; skipped: number }[] = [];
    for (let i = 0; i < days; i++) {
      const d = addDays(from, i);
      daily.push(byDate.get(d) ?? { date: d, total: 0, done: 0, skipped: 0 });
    }

    // 连续天数：从今天往回数，出现"没有完成记录"的一天就停
    const doneDays = new Set(daily.filter((d) => d.done > 0).map((d) => d.date));
    let streak = 0;
    for (let i = 0; i < days; i++) {
      const d = addDays(today, -i);
      if (doneDays.has(d)) streak++;
      else if (i === 0) continue; // 今天还没做不算断
      else break;
    }

    const onTime = (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM task_instance
            WHERE user_id = ? AND status = 'done' AND done_at IS NOT NULL
              AND due_date BETWEEN ? AND ? AND done_at <= due_at`,
        )
        .get(user.id, from, today) as { n: number }
    ).n;
    const doneTotal = daily.reduce((s, d) => s + d.done, 0);

    const byProject = db
      .prepare(
        `SELECT COALESCE(p.name, '收件箱') AS name, COALESCE(p.color, '#94a3b8') AS color, COUNT(*) AS done
           FROM task_instance i
           JOIN task t ON t.id = i.task_id
           LEFT JOIN project p ON p.id = t.project_id
          WHERE i.user_id = ? AND i.status = 'done' AND i.due_date BETWEEN ? AND ?
          GROUP BY p.id
          ORDER BY done DESC
          LIMIT 8`,
      )
      .all(user.id, from, today) as unknown as { name: string; color: string; done: number }[];

    // 按小时分布要换算成本地时间，SQL 里做不了时区
    const doneRows = db
      .prepare(
        `SELECT done_at FROM task_instance
          WHERE user_id = ? AND status = 'done' AND done_at IS NOT NULL AND due_date BETWEEN ? AND ?`,
      )
      .all(user.id, from, today) as unknown as { done_at: string }[];
    const hourMap = new Map<string, number>();
    for (const row of doneRows) {
      const hour = localTime(user.timezone, new Date(row.done_at)).slice(0, 2);
      hourMap.set(hour, (hourMap.get(hour) ?? 0) + 1);
    }
    const byHour = [...hourMap.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([hour, n]) => ({ hour, n }));

    return {
      days,
      from,
      to: today,
      daily,
      streak,
      doneTotal,
      onTime,
      onTimeRate: doneTotal > 0 ? Math.round((onTime / doneTotal) * 100) : 0,
      byProject,
      byHour,
      activeTasks: (
        db.prepare("SELECT COUNT(*) AS n FROM task WHERE user_id = ? AND status = 'active'").get(user.id) as { n: number }
      ).n,
      archived: (
        db.prepare("SELECT COUNT(*) AS n FROM task WHERE user_id = ? AND status = 'archived'").get(user.id) as { n: number }
      ).n,
    };
  });

  // ---------- 导出 iCalendar ----------
  app.get("/api/v1/export.ics", async (req, reply) => {
    const user = requireUser(req);
    const tasks = db
      .prepare("SELECT * FROM task WHERE user_id = ? AND status = 'active' AND deleted_at IS NULL ORDER BY id")
      .all(user.id) as unknown as TaskRow[];

    const stamp = nowIso().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const lines: string[] = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//eToe//Task Reminder//CN",
      "CALSCALE:GREGORIAN",
      "X-WR-CALNAME:eToe",
      "X-WR-TIMEZONE:" + user.timezone,
    ];

    for (const t of tasks) {
      const rrule = t.rrule ? (JSON.parse(t.rrule) as Rrule) : null;
      lines.push("BEGIN:VEVENT");
      lines.push(`UID:etoe-${t.id}@etoe`);
      lines.push(`DTSTAMP:${stamp}`);

      if (t.due_time) {
        const utc = zonedToUtc(t.start_date, t.due_time, user.timezone);
        lines.push(`DTSTART:${utc.replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`);
        lines.push("DURATION:PT15M");
      } else {
        // 全天任务用 DATE，结束日期是第二天（iCal 的约定）
        lines.push(`DTSTART;VALUE=DATE:${t.start_date.replace(/-/g, "")}`);
        lines.push(`DTEND;VALUE=DATE:${addDays(t.start_date, 1).replace(/-/g, "")}`);
      }

      if (rrule) {
        const parts = [`FREQ=${rrule.type.toUpperCase()}`];
        if (rrule.interval && rrule.interval > 1) parts.push(`INTERVAL=${rrule.interval}`);
        if (rrule.type === "weekly" && rrule.days?.length) {
          const map = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
          parts.push(`BYDAY=${rrule.days.map((d) => map[d % 7]).join(",")}`);
        }
        if (rrule.type === "monthly" && rrule.day) parts.push(`BYMONTHDAY=${rrule.day}`);
        if (rrule.until) parts.push(`UNTIL=${rrule.until.replace(/-/g, "")}T235959Z`);
        lines.push(`RRULE:${parts.join(";")}`);
      }

      lines.push(`SUMMARY:${icsEscape(t.title)}`);
      const desc = [t.notes?.trim(), ...(JSON.parse(t.tags) as string[]).map((x) => `#${x}`)]
        .filter(Boolean)
        .join(" ");
      if (desc) lines.push(`DESCRIPTION:${icsEscape(desc)}`);
      lines.push(`TRANSP:TRANSPARENT`);
      lines.push("END:VEVENT");
    }

    lines.push("END:VCALENDAR");
    // iCal 要求 CRLF
    const body = lines.join("\r\n") + "\r\n";
    reply.header("Content-Type", "text/calendar; charset=utf-8");
    reply.header("Content-Disposition", 'attachment; filename="etoe.ics"');
    return body;
  });

  // ---------- 导出 ----------
  app.get("/api/v1/export.json", async (req, reply) => {
    const user = requireUser(req);
    const tasks = db.prepare("SELECT * FROM task WHERE user_id = ?").all(user.id) as unknown as TaskRow[];
    const instances = db
      .prepare("SELECT * FROM task_instance WHERE user_id = ? ORDER BY due_date")
      .all(user.id) as unknown as InstanceRow[];
    const projects = db.prepare("SELECT * FROM project WHERE user_id = ?").all(user.id);
    reply.header("Content-Disposition", 'attachment; filename="etoe-export.json"');
    return {
      exportedAt: nowIso(),
      user: { username: user.username, timezone: user.timezone },
      projects,
      tasks: tasks.map(taskOut),
      instances,
      settings: getSettings(user.id),
      serverTime: localTime(user.timezone),
    };
  });

  // ---------- 导入恢复（覆盖当前账号的项目 / 任务 / 实例 / 设置） ----------
  app.post("/api/v1/import", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const confirm = typeof body.confirm === "string" ? body.confirm : "";
    if (confirm !== user.username) {
      throw new ApiError(400, "CONFIRM_MISMATCH", "确认文字不匹配", "confirm");
    }
    const data = body.data;
    if (!isPlainObject(data)) throw bad("导入文件格式不对", "data");
    if (!Array.isArray(data.projects) || !Array.isArray(data.tasks) || !Array.isArray(data.instances)) {
      throw bad("导入文件缺少 projects / tasks / instances", "data");
    }
    const rawProjects = data.projects;
    const rawTasks = data.tasks;
    const rawInstances = data.instances;
    if (rawProjects.length > 500 || rawTasks.length > 5000 || rawInstances.length > 100000) {
      throw bad("导入数据量过大", "data");
    }
    const now = nowIso();
    const ts = (v: unknown, fallback: string) => (typeof v === "string" && v ? v : fallback);
    const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : fallback);
    const isoOrNull = (v: unknown) => (typeof v === "string" && v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

    const counts = { projects: 0, tasks: 0, instances: 0 };
    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM task_instance WHERE user_id = ?").run(user.id);
      db.prepare("DELETE FROM task WHERE user_id = ?").run(user.id);
      db.prepare("DELETE FROM project WHERE user_id = ?").run(user.id);

      const projectMap = new Map<number, number>();
      const insertProject = db.prepare(
        "INSERT INTO project(user_id, name, color, icon, sort, created_at, updated_at, deleted_at) VALUES(?,?,?,?,?,?,?,?)",
      );
      for (const raw of rawProjects) {
        if (!isPlainObject(raw)) throw bad("项目数据格式不对", "projects");
        const name = str(raw.name, "projects.name", 1, 20);
        const info = insertProject.run(
          user.id,
          name,
          typeof raw.color === "string" ? raw.color : "#64748b",
          raw.icon === null || raw.icon === undefined ? null : String(raw.icon),
          num(raw.sort, 0),
          ts(raw.created_at ?? raw.createdAt, now),
          ts(raw.updated_at ?? raw.updatedAt, now),
          ts(raw.deleted_at ?? raw.deletedAt, "") || null,
        );
        const newId = Number(info.lastInsertRowid);
        if (typeof raw.id === "number") projectMap.set(raw.id, newId);
        counts.projects++;
      }

      const taskMap = new Map<number, number>();
      const insertTask = db.prepare(
        `INSERT INTO task(user_id, project_id, title, notes, priority, tags, checklist, kind, start_date,
                          due_time, remind_at, rrule, remind_offsets, remind_max, status, version,
                          effective_from, sort, created_at, updated_at, deleted_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      const taskStatuses = new Set(["active", "paused", "archived"]);
      for (const raw of rawTasks) {
        if (!isPlainObject(raw)) throw bad("任务数据格式不对", "tasks");
        const title = str(raw.title, "tasks.title", 1, 80);
        const kind = raw.kind === "recurring" ? "recurring" : "once";
        const rrule = raw.rrule ?? null;
        if (kind === "recurring") {
          const err = validateRrule(rrule);
          if (err) throw bad(err, "tasks.rrule");
        }
        const startDate = dateStr(raw.startDate ?? raw.start_date, "tasks.startDate");
        const dueTime =
          raw.dueTime === null || raw.dueTime === undefined ? null : timeStr(raw.dueTime, "tasks.dueTime");
        const remindAt =
          raw.remindAt === null || raw.remindAt === undefined ? null : timeStr(raw.remindAt, "tasks.remindAt");
        const offsets = raw.remindOffsets === undefined ? [0] : offsetsField(raw.remindOffsets, "tasks.remindOffsets");
        const tags = raw.tags === undefined ? [] : tagsField(raw.tags, "tasks.tags");
        const checklist =
          raw.checklist === undefined ? [] : checklistField(raw.checklist, "tasks.checklist");
        const status =
          typeof raw.status === "string" && taskStatuses.has(raw.status) ? raw.status : "active";
        const oldProject = raw.projectId ?? raw.project_id;
        const projectId = typeof oldProject === "number" ? projectMap.get(oldProject) ?? null : null;
        const updatedAt = ts(raw.updatedAt ?? raw.updated_at, now);
        const info = insertTask.run(
          user.id,
          projectId,
          title,
          typeof raw.notes === "string" ? raw.notes.slice(0, 2000) : null,
          intIn(raw.priority, "tasks.priority", 0, 2, 1),
          JSON.stringify(tags),
          JSON.stringify(checklist),
          kind,
          startDate,
          dueTime,
          remindAt,
          kind === "recurring" ? JSON.stringify(rrule) : null,
          JSON.stringify(offsets),
          intIn(raw.remindMax ?? raw.remind_max, "tasks.remindMax", 1, 5, 3),
          status,
          Math.max(1, num(raw.version, 1)),
          dateStr(raw.effectiveFrom ?? raw.effective_from ?? startDate, "tasks.effectiveFrom"),
          num(raw.sort, 0),
          ts(raw.createdAt ?? raw.created_at, now),
          updatedAt,
          status === "archived" ? ts(raw.deletedAt ?? raw.deleted_at, updatedAt) : null,
        );
        const newId = Number(info.lastInsertRowid);
        if (typeof raw.id === "number") taskMap.set(raw.id, newId);
        counts.tasks++;
      }

      const insertInstance = db.prepare(
        `INSERT INTO task_instance
           (task_id, user_id, due_date, due_at, is_overridden, title_snapshot, status,
            done_at, done_by, skip_reason, snooze_until, snooze_count, mute_until,
            remind_count, fire_count, acted_kind, last_reminded_at, prompted_at,
            created_at, moved_from)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      const instanceStatuses = new Set(["pending", "done", "skipped"]);
      for (const raw of rawInstances) {
        if (!isPlainObject(raw)) throw bad("实例数据格式不对", "instances");
        const oldTaskId = raw.taskId ?? raw.task_id;
        const taskId = typeof oldTaskId === "number" ? taskMap.get(oldTaskId) : undefined;
        if (!taskId) continue; // 找不到对应任务的历史孤儿实例直接跳过
        const dueDate = dateStr(raw.dueDate ?? raw.due_date, "instances.dueDate");
        const rawDueAt = raw.dueAt ?? raw.due_at;
        const dueAtDate = new Date(String(rawDueAt ?? ""));
        if (Number.isNaN(dueAtDate.getTime())) throw bad("实例时间格式不对", "instances.dueAt");
        const status =
          typeof raw.status === "string" && instanceStatuses.has(raw.status) ? raw.status : "pending";
        insertInstance.run(
          taskId,
          user.id,
          dueDate,
          dueAtDate.toISOString(),
          raw.is_overridden === true || raw.is_overridden === 1 ? 1 : 0,
          typeof (raw.title_snapshot ?? raw.title) === "string" ? String(raw.title_snapshot ?? raw.title) : "",
          status,
          isoOrNull(raw.done_at ?? raw.doneAt),
          typeof raw.done_by === "string" ? raw.done_by : null,
          typeof raw.skip_reason === "string" ? raw.skip_reason : null,
          isoOrNull(raw.snooze_until ?? raw.snoozeUntil),
          num(raw.snooze_count ?? raw.snoozeCount, 0),
          isoOrNull(raw.mute_until ?? raw.muteUntil),
          num(raw.remind_count ?? raw.remindCount, 0),
          num(raw.fire_count ?? raw.fireCount, 0),
          typeof raw.acted_kind === "string" ? raw.acted_kind : null,
          isoOrNull(raw.last_reminded_at),
          isoOrNull(raw.prompted_at ?? raw.promptedAt),
          ts(raw.created_at ?? raw.createdAt, now),
          typeof raw.moved_from === "string" ? raw.moved_from : null,
        );
        counts.instances++;
      }

      if (data.settings !== undefined && isPlainObject(data.settings)) {
        const normalized = normalizeSettingsPatch(data.settings, DEFAULT_SETTINGS);
        db.prepare("DELETE FROM setting WHERE user_id = ?").run(user.id);
        putSettings(user.id, normalized);
        if (normalized.allDayRemindAt !== undefined) {
          db.prepare("UPDATE user SET all_day_remind_at = ? WHERE id = ?").run(normalized.allDayRemindAt, user.id);
        }
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      if (err instanceof ApiError) throw err;
      req.log.warn({ err }, "import failed");
      throw new ApiError(400, "IMPORT_FAILED", "导入失败：数据格式不正确或已损坏");
    }
    materialize(user);
    bumpPlan(user.id);
    return { ok: true, imported: counts };
  });

  // ---------- 自助：修改自己的密码 ----------
  app.post("/api/v1/auth/password", async (req, reply) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const current = typeof body.current === "string" ? body.current : "";
    const next = str(body.next, "next", 8, 128);

    if (!verifyPassword(current, user.password_hash)) {
      throw new ApiError(400, "WRONG_PASSWORD", "当前密码不对", "current");
    }
    db.prepare("UPDATE user SET password_hash = ? WHERE id = ?").run(hashPassword(next), user.id);

    // 改完密码要踢掉其它登录——包括手机/电脑的设备令牌，
    // 否则密码泄露后改了密码，旧设备的令牌还能用 90 天
    const ts = nowIso();
    const sid = (req.cookies as Record<string, string | undefined> | undefined)?.sid;
    db.prepare(
      "UPDATE session SET revoked_at = ? WHERE user_id = ? AND token_hash <> ? AND revoked_at IS NULL",
    ).run(ts, user.id, sid ? hashToken(sid) : "");

    const auth = req.headers.authorization;
    const bearer = auth?.startsWith("Bearer ") ? hashToken(auth.slice(7).trim()) : "";
    db.prepare(
      "UPDATE device SET revoked_at = ? WHERE user_id = ? AND token_hash <> ? AND revoked_at IS NULL",
    ).run(ts, user.id, bearer);
    return { ok: true };
  });

  // ---------- 自助：改用户名 ----------
  app.post("/api/v1/auth/username", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const password = typeof body.password === "string" ? body.password : "";
    const username = str(body.username, "username", 3, 32);

    if (!verifyPassword(password, user.password_hash)) {
      throw new ApiError(400, "WRONG_PASSWORD", "当前密码不对", "password");
    }
    if (username.toLowerCase() === user.username.toLowerCase()) return { ok: true, username: user.username };

    const taken = db.prepare("SELECT id FROM user WHERE username = ? AND id <> ?").get(username, user.id);
    if (taken) throw new ApiError(409, "USERNAME_TAKEN", "这个用户名已经有人用了", "username");

    db.prepare("UPDATE user SET username = ? WHERE id = ?").run(username, user.id);
    return { ok: true, username };
  });

  // ---------- 自助：清空自己的数据 ----------
  app.post("/api/v1/me/clear", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const scope = body.scope === "archived" ? "archived" : "tasks";
    const confirm = typeof body.confirm === "string" ? body.confirm : "";
    // 危险操作：必须原样输入自己的用户名
    if (confirm !== user.username) {
      throw new ApiError(400, "CONFIRM_MISMATCH", "确认文字不匹配", "confirm");
    }

    const count = (sql: string) => (db.prepare(sql).get(user.id) as { n: number }).n;
    const removed = { tasks: 0, instances: 0, projects: 0 };

    db.exec("BEGIN");
    try {
      if (scope === "archived") {
        removed.tasks = count("SELECT COUNT(*) AS n FROM task WHERE user_id = ? AND status = 'archived'");
        removed.instances = count(
          "SELECT COUNT(*) AS n FROM task_instance WHERE user_id = ? AND task_id IN (SELECT id FROM task WHERE user_id = ? AND status = 'archived')",
        );
        db.prepare(
          "DELETE FROM task_instance WHERE task_id IN (SELECT id FROM task WHERE user_id = ? AND status = 'archived')",
        ).run(user.id);
        db.prepare("DELETE FROM task WHERE user_id = ? AND status = 'archived'").run(user.id);
      } else {
        removed.tasks = count("SELECT COUNT(*) AS n FROM task WHERE user_id = ?");
        removed.instances = count("SELECT COUNT(*) AS n FROM task_instance WHERE user_id = ?");
        removed.projects = count("SELECT COUNT(*) AS n FROM project WHERE user_id = ?");
        db.prepare("DELETE FROM task_instance WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM task WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM project WHERE user_id = ?").run(user.id);
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    bumpPlan(user.id);
    return { ok: true, removed };
  });

  // ---------- 管理员：用户管理 ----------
  const maxUsers = () => Number(getState("max_users", "5"));

  /** 建议的客户端同步间隔（分钟）。Android 侧会被夹到 ≥15（WorkManager 限制） */
  const syncMinutes = () => Math.min(240, Math.max(15, Number(getState("sync_interval_minutes", "15")) || 15));

  function userOut(u: UserRow) {
    const count = (sql: string) => (db.prepare(sql).get(u.id) as { n: number }).n;
    return {
      id: u.id,
      username: u.username,
      role: u.role,
      status: u.status,
      createdAt: u.created_at,
      lastLoginAt: u.last_login_at,
      disabledAt: u.disabled_at,
      tasks: count("SELECT COUNT(*) AS n FROM task WHERE user_id = ? AND status <> 'archived'"),
      instances: count("SELECT COUNT(*) AS n FROM task_instance WHERE user_id = ?"),
      projects: count("SELECT COUNT(*) AS n FROM project WHERE user_id = ? AND deleted_at IS NULL"),
      devices: count("SELECT COUNT(*) AS n FROM device WHERE user_id = ? AND revoked_at IS NULL"),
    };
  }

  app.get("/api/v1/admin/users", async (req) => {
    requireAdmin(req);
    const users = db.prepare("SELECT * FROM user ORDER BY id").all() as unknown as UserRow[];
    return { items: users.map(userOut), maxUsers: maxUsers() };
  });

  app.post("/api/v1/admin/users", async (req, reply) => {
    requireAdmin(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = str(body.username, "username", 3, 32);
    const password = str(body.password, "password", 8, 128);
    const role = body.role === "admin" ? "admin" : "member";

    const total = (db.prepare("SELECT COUNT(*) AS n FROM user").get() as { n: number }).n;
    if (total >= maxUsers()) {
      throw new ApiError(409, "USER_LIMIT", `最多 ${maxUsers()} 个账号，要加请先提高上限`);
    }
    const exists = db.prepare("SELECT id FROM user WHERE username = ?").get(username);
    if (exists) throw new ApiError(409, "USERNAME_TAKEN", "这个用户名已经有人用了", "username");

    const info = db
      .prepare(
        "INSERT INTO user(username, password_hash, timezone, all_day_remind_at, created_at, role, status) VALUES(?,?,?,?,?,?,'active')",
      )
      .run(username, hashPassword(password), "Asia/Shanghai", "09:00", nowIso(), role);

    const created = db.prepare("SELECT * FROM user WHERE id = ?").get(Number(info.lastInsertRowid)) as unknown as UserRow;
    return reply.status(201).send(userOut(created));
  });

  app.post("/api/v1/admin/users/:id/disable", async (req) => {
    const me = requireAdmin(req);
    const id = Number((req.params as { id: string }).id);
    if (id === me.id) throw new ApiError(400, "CANNOT_DISABLE_SELF", "不能停用自己");
    const target = db.prepare("SELECT * FROM user WHERE id = ?").get(id) as unknown as UserRow | undefined;
    if (!target) throw new ApiError(404, "NOT_FOUND", "用户不存在");

    db.prepare("UPDATE user SET status = 'disabled', disabled_at = ? WHERE id = ?").run(nowIso(), id);
    revokeAll(id);
    return { ok: true };
  });

  app.post("/api/v1/admin/users/:id/enable", async (req) => {
    requireAdmin(req);
    const id = Number((req.params as { id: string }).id);
    const target = db.prepare("SELECT id FROM user WHERE id = ?").get(id);
    if (!target) throw new ApiError(404, "NOT_FOUND", "用户不存在");
    db.prepare("UPDATE user SET status = 'active', disabled_at = NULL WHERE id = ?").run(id);
    return { ok: true };
  });

  app.post("/api/v1/admin/users/:id/password", async (req) => {
    const me = requireAdmin(req);
    const id = Number((req.params as { id: string }).id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const password = str(body.password, "password", 8, 128);
    const target = db.prepare("SELECT * FROM user WHERE id = ?").get(id) as unknown as UserRow | undefined;
    if (!target) throw new ApiError(404, "NOT_FOUND", "用户不存在");

    // 管理员重置密码同时清掉 TOTP（用户丢失身份验证器时的兜底恢复手段）
    db.prepare("UPDATE user SET password_hash = ?, totp_secret = NULL WHERE id = ?").run(hashPassword(password), id);
    // 改别人的密码会踢掉他所有设备；改自己的会踢掉除当前会话外的其它会话
    if (id !== me.id) {
      revokeAll(id);
    } else {
      const keep = (req.cookies as Record<string, string | undefined> | undefined)?.sid;
      if (keep) {
        db.prepare("UPDATE session SET revoked_at = ? WHERE user_id = ? AND token_hash <> ? AND revoked_at IS NULL").run(
          nowIso(),
          id,
          hashToken(keep),
        );
      }
    }
    return { ok: true };
  });

  app.delete("/api/v1/admin/users/:id", async (req) => {
    const me = requireAdmin(req);
    const id = Number((req.params as { id: string }).id);
    if (id === me.id) throw new ApiError(400, "CANNOT_DELETE_SELF", "不能删除自己");
    const target = db.prepare("SELECT * FROM user WHERE id = ?").get(id) as unknown as UserRow | undefined;
    if (!target) throw new ApiError(404, "NOT_FOUND", "用户不存在");

    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM setting WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM task_instance WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM task WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM project WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM device WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM session WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM user WHERE id = ?").run(id);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return { ok: true };
  });

  app.patch("/api/v1/admin/settings", async (req) => {
    requireAdmin(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    let syncChanged = false;

    if (body.syncMinutes !== undefined) {
      const next = intIn(body.syncMinutes, "syncMinutes", 15, 240, syncMinutes());
      if (next !== syncMinutes()) syncChanged = true;
      setState("sync_interval_minutes", String(next));
    }
    if (body.maxUsers !== undefined) {
      const next = intIn(body.maxUsers, "maxUsers", 1, 100, maxUsers());
      const total = (db.prepare("SELECT COUNT(*) AS n FROM user").get() as { n: number }).n;
      if (next < total) throw bad(`当前已经有 ${total} 个账号，上限不能低于这个数`, "maxUsers");
      setState("max_users", String(next));
    }
    // 同步间隔是全局策略：每个用户都要重拉 /plan 才能拿到新的 client.syncMinutes
    if (syncChanged) bumpAllPlans();
    return { maxUsers: maxUsers(), syncMinutes: syncMinutes() };
  });

  app.get("/api/v1/admin/overview", async (req) => {
    requireAdmin(req);
    const base = dbFile.replace(/[\\/][^\\/]+$/, "");
    const sizeOf = (p: string) => {
      try {
        return statSync(p).size;
      } catch {
        return 0;
      }
    };
    const backup = backupInfo();
    let diskFreeBytes = 0;
    let diskTotalBytes = 0;
    try {
      const s = statfsSync(base);
      diskFreeBytes = Number(s.bavail) * Number(s.bsize);
      diskTotalBytes = Number(s.blocks) * Number(s.bsize);
    } catch {
      // 拿不到磁盘信息就返回 0
    }

    return {
      dbBytes: sizeOf(dbFile),
      backupBytes: backup.totalBytes,
      backups: backup.count,
      backupOk: backup.ok,
      backupLatestAt: backup.latestAt,
      backupAgeHours: backup.ageHours,
      syncMinutes: syncMinutes(),
      diskFreeBytes,
      diskTotalBytes,
      users: (db.prepare("SELECT COUNT(*) AS n FROM user").get() as { n: number }).n,
      maxUsers: maxUsers(),
      activeUsers: (db.prepare("SELECT COUNT(*) AS n FROM user WHERE status = 'active'").get() as { n: number }).n,
      tasks: (db.prepare("SELECT COUNT(*) AS n FROM task WHERE status <> 'archived'").get() as { n: number }).n,
      instances: (db.prepare("SELECT COUNT(*) AS n FROM task_instance").get() as { n: number }).n,
      logins: (db.prepare("SELECT COUNT(*) AS n FROM session WHERE revoked_at IS NULL AND expires_at > ?").get(nowIso()) as { n: number }).n,
    };
  });
}

export { ApiError };
