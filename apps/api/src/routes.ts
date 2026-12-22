import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { readdirSync, statfsSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
import { materialize, rezonePendingInstances } from "./materialize.ts";
import { validateRrule, type Rrule } from "./recurrence.ts";
import { addDays, diffDays, localDate, localTime, nowIso, zonedToUtc } from "./time.ts";
import { addClient, addStream, clientCount, clientCounts } from "./realtime.ts";
import { backupInfo } from "./backupInfo.ts";
import { backupDir } from "./backupInfo.ts";
import { generateRecoveryCodes, generateTotpSecret, normalizeRecoveryCode, otpauthUri, verifyTotp } from "./totp.ts";
import {
  dispatchWebhookEvent,
  deliverTestWebhook,
  listWebhookDeliveries,
  retryWebhookDelivery,
  webhookDeliveryOut,
  webhookEndpointById,
  webhookEndpointOut,
  webhookFiltersField,
  webhookHeadersField,
  webhookSecret,
  WEBHOOK_EVENTS,
} from "./webhooks.ts";
import { claimReminder, getReminderPolicy, logReminderEvent } from "./reminders.ts";
import { tokenScopesForCreate, tokenScopesList } from "./tokens.ts";
import {
  captureTaskSnapshot,
  ensureTaskRevisionBaseline,
  getTaskRevision,
  listTaskRevisions,
  recordTaskRevision,
  restoreTaskFieldsFromRevision,
} from "./revisions.ts";
import {
  assertEnabled,
  cookieIsSecure,
  currentUser,
  deviceIdOf,
  requireAdmin,
  requireUser,
  revokeAll,
  startSession,
} from "./session.ts";
import { fetchIcsText, parseFeedUrl, parseIcsEvents, expandExternalCalendarEvents, type ExternalEventDef } from "./externalCalendar.ts";
import { ApiError, bad, icsEscape, str, intIn, dateStr, timeStr, isPlainObject, boolField, validTimezone, tagsField, checklistField, subtasksField, subtasksForTask, taskTemplateOut, externalCalendarOut, offsetsField, estimateMinutesField, optionalDateField, positiveIntArrayField, DEFAULT_SETTINGS, normalizeSettingsPatch, normalizeSavedViewFilters, DEFAULT_SAVED_VIEW_FILTERS, savedViewOut, dailyPlanOut, getSettings, putSettings, projectOut, goalOut, blockOut, focusSessionOut, deviceOut, snoozeMinutesFor, repeatLabel, taskOut, instanceOut, instanceById, type JoinedInstance } from "./domain.ts";

function focusDurationText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s <= 0) return "0 分钟";
  if (s < 60) return `${s} 秒`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} 分钟`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

/** 基础审计日志：管理员操作与账号安全变更（最多保留最近 5000 条，失败不影响主流程） */
export function recordAuditEvent(
  actorId: number | null,
  targetUserId: number | null,
  action: string,
  detail: string,
  req?: FastifyRequest,
): void {
  try {
    const ip = req && typeof req.ip === "string" ? req.ip.slice(0, 64) : "";
    db.prepare(
      "INSERT INTO audit_log(actor_id, user_id, action, detail, ip, created_at) VALUES(?,?,?,?,?,?)",
    ).run(actorId, targetUserId, action, detail.slice(0, 300), ip, nowIso());
    db.prepare(
      "DELETE FROM audit_log WHERE id NOT IN (SELECT id FROM audit_log ORDER BY id DESC LIMIT 5000)",
    ).run();
  } catch {
    /* 审计失败不影响主流程 */
  }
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

  const recordAudit = recordAuditEvent;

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
    const timezone =
      typeof body.timezone === "string" && body.timezone.trim() ? body.timezone.trim() : "Asia/Shanghai";
    if (timezone.length > 64 || !validTimezone(timezone)) throw bad("时区不合法", "timezone");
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
      const okTotp = /^\d{6}$/.test(totp) && verifyTotp(user.totp_secret, totp);
      const okRecovery = !okTotp && consumeRecoveryCode(user, totp);
      if (!okTotp && !okRecovery) {
        noteFailure(key);
        throw new ApiError(401, "TOTP_INVALID", "两步验证码或恢复码不对");
      }
    }
    loginAttempts.delete(key);
    db.prepare("UPDATE user SET last_login_at = ? WHERE id = ?").run(nowIso(), user.id);

    // 「自动跟随设备时区」：登录时设备上报 IANA 时区，开启后自动切换并重排未完成实例
    const clientTz = typeof body.timezone === "string" ? body.timezone.trim() : "";
    if (clientTz && clientTz.length <= 64 && validTimezone(clientTz) && clientTz !== user.timezone) {
      try {
        const userSettings = getSettings(user.id);
        if (userSettings.autoTimezone) {
          const oldTz = user.timezone;
          db.prepare("UPDATE user SET timezone = ? WHERE id = ?").run(clientTz, user.id);
          user.timezone = clientTz;
          rezonePendingInstances(user, oldTz, clientTz);
          materialize(user);
          bumpPlan(user.id);
        }
      } catch {
        /* 自动时区失败不阻塞登录 */
      }
    }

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
        "SELECT id, name, platform, app_version, last_seen_at, mute_until, is_primary, created_at, expires_at, revoked_at FROM device WHERE user_id = ? AND revoked_at IS NULL ORDER BY (is_primary = 1) DESC, id",
      )
      .all(user.id) as unknown as Record<string, unknown>[];
    return rows.map(deviceOut);

  });

  app.post("/api/v1/devices/:id/primary", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const row = db
      .prepare("SELECT id FROM device WHERE id = ? AND user_id = ? AND revoked_at IS NULL")
      .get(id, user.id);
    if (!row) throw new ApiError(404, "NOT_FOUND", "设备不存在");
    db.exec("BEGIN");
    try {
      db.prepare("UPDATE device SET is_primary = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE user_id = ?").run(
        id,
        user.id,
      );
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    bumpPlan(user.id);
    return { ok: true, primaryDeviceId: id };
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
  /** 校验并消费一个一次性恢复码：成功后从库中移除该码并返回 true */
  function consumeRecoveryCode(user: UserRow, input: string): boolean {
    if (!user.totp_recovery_hash) return false;
    const code = normalizeRecoveryCode(input);
    if (code.length < 6) return false;
    let hashes: string[];
    try {
      const parsed = JSON.parse(user.totp_recovery_hash) as unknown;
      hashes = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return false;
    }
    for (let i = 0; i < hashes.length; i++) {
      if (verifyPassword(code, hashes[i])) {
        hashes.splice(i, 1);
        db.prepare("UPDATE user SET totp_recovery_hash = ? WHERE id = ?").run(JSON.stringify(hashes), user.id);
        return true;
      }
    }
    return false;
  }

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
    // 恢复码只在开启时返回一次（明文），库里只存 scrypt 哈希
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!verifyTotp(secret, code)) throw bad("验证码不对，请检查身份验证器时间是否准确", "code");
    const recoveryCodes = generateRecoveryCodes(10);
    const recoveryHash = JSON.stringify(
      recoveryCodes.map((c) => hashPassword(normalizeRecoveryCode(c))),
    );
    db.prepare("UPDATE user SET totp_secret = ?, totp_recovery_hash = ? WHERE id = ?").run(
      secret,
      recoveryHash,
      user.id,
    );
    recordAudit(user.id, user.id, "auth.totp.enable", "开启两步验证", req);
    return { ok: true, totpEnabled: true, recoveryCodes };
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
    db.prepare("UPDATE user SET totp_secret = NULL, totp_recovery_hash = NULL WHERE id = ?").run(user.id);
    recordAudit(user.id, user.id, "auth.totp.disable", "关闭两步验证", req);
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
        "SELECT id, name, platform, app_version, last_seen_at, mute_until, is_primary, created_at, expires_at, revoked_at FROM device WHERE user_id = ? AND revoked_at IS NULL ORDER BY (is_primary = 1) DESC, id",
      )
      .all(user.id) as unknown as Record<string, unknown>[];
    const inbox = db
      .prepare(
        "SELECT id, content, created_at, updated_at, converted_at FROM inbox_item WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC",
      )
      .all(user.id) as unknown as InboxRow[];
    const goals = db
      .prepare(
        "SELECT * FROM goal WHERE user_id = ? AND deleted_at IS NULL ORDER BY (status = 'done'), sort, id",
      )
      .all(user.id) as unknown as Record<string, unknown>[];
    const savedViews = db
      .prepare("SELECT * FROM saved_view WHERE user_id = ? ORDER BY id")
      .all(user.id) as unknown as Record<string, unknown>[];
    const dailyPlans = db
      .prepare(
        "SELECT * FROM daily_plan WHERE user_id = ? AND date BETWEEN ? AND ? ORDER BY date DESC",
      )
      .all(user.id, addDays(today, -30), addDays(today, 1)) as unknown as Record<string, unknown>[];
    const taskTemplates = db
      .prepare("SELECT * FROM task_template WHERE user_id = ? ORDER BY updated_at DESC, id DESC")
      .all(user.id) as unknown as Record<string, unknown>[];

    const trashTotal =
      (db.prepare("SELECT COUNT(*) AS n FROM task WHERE user_id = ? AND status = 'archived'").get(user.id) as { n: number }).n +
      (db.prepare("SELECT COUNT(*) AS n FROM project WHERE user_id = ? AND deleted_at IS NOT NULL").get(user.id) as { n: number }).n +
      (db.prepare("SELECT COUNT(*) AS n FROM goal WHERE user_id = ? AND deleted_at IS NOT NULL").get(user.id) as { n: number }).n +
      (db.prepare("SELECT COUNT(*) AS n FROM time_block WHERE user_id = ? AND deleted_at IS NOT NULL").get(user.id) as { n: number }).n +
      (db.prepare("SELECT COUNT(*) AS n FROM inbox_item WHERE user_id = ? AND deleted_at IS NOT NULL").get(user.id) as { n: number }).n;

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
      inbox: inbox.map(inboxItemOut),
      goals: goals.map(goalOut),
      savedViews: savedViews.map(savedViewOut),
      dailyPlans: dailyPlans.map(dailyPlanOut),
      taskTemplates: taskTemplates.map(taskTemplateOut),
      trashCount: trashTotal,
    };
  });

  // ---------- 收件箱速记 ----------
  interface InboxRow {
    id: number;
    content: string;
    created_at: string;
    updated_at: string;
    converted_at: string | null;
  }
  function inboxItemOut(r: InboxRow) {
    return {
      id: r.id,
      content: r.content,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      convertedAt: r.converted_at,
    };
  }

  app.get("/api/v1/inbox", async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare(
        "SELECT id, content, created_at, updated_at, converted_at FROM inbox_item WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC",
      )
      .all(user.id) as unknown as InboxRow[];
    return { items: rows.map(inboxItemOut) };
  });

  app.post("/api/v1/inbox", async (req, reply) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const content = str(body.content, "content", 1, 2000);
    const ts = nowIso();
    const info = db
      .prepare("INSERT INTO inbox_item(user_id, content, created_at, updated_at) VALUES(?,?,?,?)")
      .run(user.id, content, ts, ts);
    bumpPlan(user.id);
    const item = inboxItemOut({
      id: Number(info.lastInsertRowid),
      content,
      created_at: ts,
      updated_at: ts,
      converted_at: null,
    });
    dispatchWebhookEvent(user.id, "inbox.captured", { inboxId: item.id, content, source: "web" });
    return reply.status(201).send(item);
  });

  app.patch("/api/v1/inbox/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const existing = db
      .prepare("SELECT id FROM inbox_item WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
      .get(id, user.id);
    if (!existing) throw new ApiError(404, "NOT_FOUND", "这条速记不存在");
    const content = str(body.content, "content", 1, 2000);
    const ts = nowIso();
    db.prepare("UPDATE inbox_item SET content = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
      content,
      ts,
      id,
      user.id,
    );
    bumpPlan(user.id);
    const row = db
      .prepare("SELECT id, content, created_at, updated_at, converted_at FROM inbox_item WHERE id = ?")
      .get(id) as unknown as InboxRow;
    return inboxItemOut(row);
  });

  app.delete("/api/v1/inbox/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const hard = q.hard === "1";
    const info = hard
      ? db
          .prepare("DELETE FROM inbox_item WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
          .run(id, user.id)
      : (() => {
          const ts = nowIso();
          return db
            .prepare(
              "UPDATE inbox_item SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
            )
            .run(ts, ts, id, user.id);
        })();
    if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "这条速记不存在");
    bumpPlan(user.id);
    return { ok: true };
  });

  // ---------- API 令牌 / Webhook 收集 ----------
  function apiTokenOut(r: Record<string, unknown>) {
    const expiresAt = (r.expires_at as string | null) ?? null;
    return {
      id: r.id as number,
      name: r.name as string,
      kind: r.kind as "api" | "webhook",
      scopes: tokenScopesList((r.scopes as string | null) ?? "[]"),
      expiresAt,
      expired: expiresAt ? Date.parse(expiresAt) <= Date.now() : false,
      createdAt: r.created_at as string,
      lastUsedAt: (r.last_used_at as string) ?? null,
    };
  }

  app.get("/api/v1/tokens", async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare(
        "SELECT id, name, kind, scopes, expires_at, created_at, last_used_at FROM api_token WHERE user_id = ? AND revoked_at IS NULL ORDER BY id DESC",
      )
      .all(user.id) as unknown as Record<string, unknown>[];
    return { items: rows.map(apiTokenOut) };
  });

  app.post("/api/v1/tokens", async (req, reply) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = str(body.name, "name", 1, 40);
    const kind = body.kind === undefined ? "api" : body.kind;
    if (kind !== "api" && kind !== "webhook") throw bad("令牌类型只能是 api 或 webhook", "kind");
    const active = (
      db
        .prepare("SELECT COUNT(*) AS n FROM api_token WHERE user_id = ? AND revoked_at IS NULL")
        .get(user.id) as { n: number }
    ).n;
    if (active >= 20) throw new ApiError(400, "TOKEN_LIMIT", "最多同时保留 20 个令牌，请先撤销不用的");
    const scopes = tokenScopesForCreate(kind, user.role, body.scopes);
    let expiresAt: string | null = null;
    if (body.expiresInDays !== undefined && body.expiresInDays !== null && body.expiresInDays !== "") {
      const days = Number(body.expiresInDays);
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        throw bad("有效期天数要在 1–3650 之间，或传 null 表示永不过期", "expiresInDays");
      }
      expiresAt = new Date(Date.now() + days * 24 * 3600_000).toISOString();
    }
    const token = (kind === "webhook" ? "eth_" : "etp_") + newToken();
    const ts = nowIso();
    const info = db
      .prepare(
        "INSERT INTO api_token(user_id, name, kind, token_hash, scopes, expires_at, created_at) VALUES(?,?,?,?,?,?,?)",
      )
      .run(user.id, name, kind, hashToken(token), JSON.stringify(scopes), expiresAt, ts);
    const row = db.prepare("SELECT * FROM api_token WHERE id = ?").get(Number(info.lastInsertRowid)) as unknown as Record<
      string,
      unknown
    >;
    return reply.status(201).send({ ...apiTokenOut(row), token });
  });

  app.delete("/api/v1/tokens/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const info = db
      .prepare(
        "UPDATE api_token SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
      )
      .run(nowIso(), id, user.id);
    if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "令牌不存在或已撤销");
    return { ok: true };
  });

  // Webhook 快速收集：只写收件箱，不暴露读取接口；令牌可放 Authorization Bearer 或 ?token=
  app.post("/api/v1/webhook/capture", async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const auth = req.headers.authorization;
    const headerToken = auth && auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const token = headerToken || (typeof q.token === "string" ? q.token.trim() : "");
    if (!token) throw new ApiError(401, "UNAUTHENTICATED", "缺少 Webhook 令牌");
    const row = db
      .prepare(
        `SELECT u.*, t.id AS token_id, t.last_used_at AS token_last_used_at
           FROM api_token t JOIN user u ON u.id = t.user_id
          WHERE t.token_hash = ? AND t.kind = 'webhook' AND t.revoked_at IS NULL
            AND (t.expires_at IS NULL OR t.expires_at > ?)`,
      )
      .get(hashToken(token), nowIso()) as unknown as
      | (UserRow & { token_id: number; token_last_used_at: string | null })
      | undefined;
    if (!row) throw new ApiError(401, "UNAUTHENTICATED", "Webhook 令牌无效、已过期或已撤销");
    if (row.status === "disabled") throw new ApiError(403, "ACCOUNT_DISABLED", "账号已停用，请联系管理员");
    const now = Date.now();
    if (!row.token_last_used_at || now - Date.parse(row.token_last_used_at) > 60_000) {
      db.prepare("UPDATE api_token SET last_used_at = ? WHERE id = ?").run(
        new Date(now).toISOString(),
        row.token_id,
      );
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const content = str(body.content ?? body.text, "content", 1, 2000);
    const ts = nowIso();
    const info = db
      .prepare("INSERT INTO inbox_item(user_id, content, created_at, updated_at) VALUES(?,?,?,?)")
      .run(row.id, content, ts, ts);
    bumpPlan(row.id);
    const item = inboxItemOut({
      id: Number(info.lastInsertRowid),
      content,
      created_at: ts,
      updated_at: ts,
      converted_at: null,
    });
    dispatchWebhookEvent(row.id, "inbox.captured", { inboxId: item.id, content, source: "webhook" });
    return reply.status(201).send({ ok: true, item });
  });

  // ---------- 出站 Webhook ----------
  function webhookUrlField(v: unknown): string {
    if (typeof v !== "string") throw bad("Webhook 地址不能为空", "url");
    const url = v.trim();
    if (!url || url.length > 500) throw bad("Webhook 地址长度要在 1–500 之间", "url");
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw bad("Webhook 地址格式不对", "url");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw bad("Webhook 地址只支持 http/https", "url");
    }
    if (parsed.username || parsed.password) throw bad("Webhook 地址不能包含用户名密码", "url");
    return url;
  }

  function webhookEventsField(v: unknown): string[] {
    if (v === undefined) return [...WEBHOOK_EVENTS];
    if (!Array.isArray(v)) throw bad("事件列表格式不对", "events");
    const out: string[] = [];
    for (const item of v) {
      if (typeof item !== "string" || !(WEBHOOK_EVENTS as readonly string[]).includes(item)) {
        throw bad("包含不支持的 Webhook 事件", "events");
      }
      if (!out.includes(item)) out.push(item);
    }
    if (out.length === 0) throw bad("至少选择 1 个事件", "events");
    return out;
  }

  app.get("/api/v1/webhooks", async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare("SELECT * FROM webhook_endpoint WHERE user_id = ? AND deleted_at IS NULL ORDER BY id DESC")
      .all(user.id) as unknown as Record<string, unknown>[];
    return { items: rows.map(webhookEndpointOut) };
  });

  app.post("/api/v1/webhooks", async (req, reply) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = str(body.name, "name", 1, 40);
    const url = webhookUrlField(body.url);
    const events = webhookEventsField(body.events);
    const headers = webhookHeadersField(body.headers);
    const filters = webhookFiltersField(body.filters);
    const count = (
      db
        .prepare("SELECT COUNT(*) AS n FROM webhook_endpoint WHERE user_id = ? AND deleted_at IS NULL")
        .get(user.id) as { n: number }
    ).n;
    if (count >= 10) throw new ApiError(400, "WEBHOOK_LIMIT", "最多同时配置 10 个 Webhook，请先删除不用的");
    const ts = nowIso();
    const info = db
      .prepare(
        `INSERT INTO webhook_endpoint(user_id, name, url, secret, events, headers, filters, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
      )
      .run(user.id, name, url, webhookSecret(), JSON.stringify(events), JSON.stringify(headers), JSON.stringify(filters), ts, ts);
    const row = db.prepare("SELECT * FROM webhook_endpoint WHERE id = ?").get(Number(info.lastInsertRowid)) as unknown as Record<
      string,
      unknown
    >;
    return reply.status(201).send(webhookEndpointOut(row));
  });

  app.patch("/api/v1/webhooks/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const row = webhookEndpointById(user.id, id);
    if (!row) throw new ApiError(404, "NOT_FOUND", "Webhook 不存在");
    const name = body.name !== undefined ? str(body.name, "name", 1, 40) : row.name;
    const url = body.url !== undefined ? webhookUrlField(body.url) : row.url;
    const events =
      body.events !== undefined
        ? webhookEventsField(body.events)
        : (JSON.parse(row.events) as string[]);
    const headersJson =
      body.headers !== undefined ? JSON.stringify(webhookHeadersField(body.headers)) : (row.headers ?? "{}");
    const filtersJson =
      body.filters !== undefined ? JSON.stringify(webhookFiltersField(body.filters)) : (row.filters ?? "{}");
    db.prepare(
      "UPDATE webhook_endpoint SET name = ?, url = ?, events = ?, headers = ?, filters = ?, updated_at = ? WHERE id = ? AND user_id = ?",
    ).run(name, url, JSON.stringify(events), headersJson, filtersJson, nowIso(), id, user.id);
    const next = webhookEndpointById(user.id, id)!;
    return webhookEndpointOut(next as unknown as Record<string, unknown>);
  });

  app.delete("/api/v1/webhooks/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const ts = nowIso();
    const info = db
      .prepare(
        "UPDATE webhook_endpoint SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
      )
      .run(ts, ts, id, user.id);
    if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "Webhook 不存在");
    db.prepare("DELETE FROM webhook_delivery WHERE endpoint_id = ? AND user_id = ?").run(id, user.id);
    return { ok: true };
  });

  app.get("/api/v1/webhooks/:id/deliveries", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const row = webhookEndpointById(user.id, id);
    if (!row) throw new ApiError(404, "NOT_FOUND", "Webhook 不存在");
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 20) || 20));
    return { endpointId: id, items: listWebhookDeliveries(user.id, id, limit).map(webhookDeliveryOut) };
  });

  app.post("/api/v1/webhooks/deliveries/:id/retry", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id) || id <= 0) throw new ApiError(404, "NOT_FOUND", "投递记录不存在");
    const result = await retryWebhookDelivery(user.id, id);
    if (result.kind === "not_found") throw new ApiError(404, "NOT_FOUND", "投递记录不存在");
    if (result.kind === "pending") {
      throw new ApiError(409, "DELIVERY_PENDING", "这条投递正在重试队列中，请稍后再看");
    }
    return webhookDeliveryOut(result.delivery);
  });

  app.post("/api/v1/webhooks/:id/test", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const row = webhookEndpointById(user.id, id);
    if (!row) throw new ApiError(404, "NOT_FOUND", "Webhook 不存在");
    const result = await deliverTestWebhook(row);
    return { endpointId: row.id, ...result };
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
    const ts = nowIso();
    db.prepare("UPDATE task SET project_id = NULL, updated_at = ? WHERE project_id = ? AND user_id = ?").run(
      ts,
      id,
      user.id,
    );
    db.prepare("UPDATE goal SET project_id = NULL, updated_at = ? WHERE project_id = ? AND user_id = ?").run(
      ts,
      id,
      user.id,
    );
    db.prepare("UPDATE time_block SET project_id = NULL, updated_at = ? WHERE project_id = ? AND user_id = ?").run(
      ts,
      id,
      user.id,
    );
    db.prepare("UPDATE project SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
      ts,
      ts,
      id,
      user.id,
    );
    bumpPlan(user.id);
    return { ok: true };
  });

  // ---------- 目标任务 ----------
  function goalValue(v: unknown, field: string, min: number, max: number): number {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
    if (!Number.isFinite(n) || n < min || n > max) throw bad(`取值要在 ${min}–${max}`, field);
    return Math.round(n * 100) / 100;
  }

  function goalProjectId(v: unknown, userId: number): number | null {
    if (v === null || v === undefined || v === "") return null;
    const id = Number(v);
    if (!Number.isInteger(id) || id <= 0) throw bad("项目不合法", "projectId");
    const row = db
      .prepare("SELECT id FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
      .get(id, userId);
    if (!row) throw bad("项目不存在", "projectId");
    return id;
  }

  app.get("/api/v1/goals", async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare(
        "SELECT * FROM goal WHERE user_id = ? AND deleted_at IS NULL ORDER BY (status = 'done'), sort, id",
      )
      .all(user.id) as unknown as Record<string, unknown>[];
    return { items: rows.map(goalOut) };
  });

  app.post("/api/v1/goals", async (req, reply) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const title = str(body.title, "title", 1, 60);
    const notes = typeof body.notes === "string" ? body.notes.trim().slice(0, 1000) : null;
    const targetValue = body.targetValue === undefined ? 1 : goalValue(body.targetValue, "targetValue", 0.01, 1e9);
    const currentValue = body.currentValue === undefined ? 0 : goalValue(body.currentValue, "currentValue", 0, 1e9);
    const unit = typeof body.unit === "string" ? body.unit.trim().slice(0, 12) : null;
    const dueDate =
      body.dueDate === undefined || body.dueDate === null || body.dueDate === ""
        ? null
        : dateStr(body.dueDate, "dueDate");
    const projectId = goalProjectId(body.projectId, user.id);
    if (body.status !== undefined && body.status !== "active" && body.status !== "done") {
      throw bad("目标状态只能是 active 或 done", "status");
    }
    const status = body.status === "done" ? "done" : "active";
    const ts = nowIso();
    const info = db
      .prepare(
        `INSERT INTO goal(user_id, title, notes, target_value, current_value, unit, due_date, project_id,
                          status, sort, created_at, updated_at, completed_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        user.id,
        title,
        notes,
        targetValue,
        currentValue,
        unit,
        dueDate,
        projectId,
        status,
        intIn(body.sort, "sort", 0, 9999, 0),
        ts,
        ts,
        status === "done" ? ts : null,
      );
    bumpPlan(user.id);
    const row = db.prepare("SELECT * FROM goal WHERE id = ?").get(Number(info.lastInsertRowid)) as unknown as Record<
      string,
      unknown
    >;
    return reply.status(201).send(goalOut(row));
  });

  app.patch("/api/v1/goals/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const row = db
      .prepare("SELECT * FROM goal WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
      .get(id, user.id) as unknown as Record<string, unknown> | undefined;
    if (!row) throw new ApiError(404, "NOT_FOUND", "目标不存在");
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (body.title !== undefined) {
      sets.push("title = ?");
      vals.push(str(body.title, "title", 1, 60));
    }
    if (body.notes !== undefined) {
      sets.push("notes = ?");
      vals.push(body.notes === null ? null : typeof body.notes === "string" ? body.notes.trim().slice(0, 1000) : null);
    }
    if (body.targetValue !== undefined) {
      sets.push("target_value = ?");
      vals.push(goalValue(body.targetValue, "targetValue", 0.01, 1e9));
    }
    if (body.currentValue !== undefined) {
      sets.push("current_value = ?");
      vals.push(goalValue(body.currentValue, "currentValue", 0, 1e9));
    }
    if (body.unit !== undefined) {
      sets.push("unit = ?");
      vals.push(body.unit === null ? null : typeof body.unit === "string" ? body.unit.trim().slice(0, 12) : null);
    }
    if (body.dueDate !== undefined) {
      sets.push("due_date = ?");
      vals.push(body.dueDate === null || body.dueDate === "" ? null : dateStr(body.dueDate, "dueDate"));
    }
    if (body.projectId !== undefined) {
      sets.push("project_id = ?");
      vals.push(goalProjectId(body.projectId, user.id));
    }
    if (body.sort !== undefined) {
      sets.push("sort = ?");
      vals.push(intIn(body.sort, "sort", 0, 9999, 0));
    }
    if (body.status !== undefined) {
      if (body.status !== "active" && body.status !== "done") {
        throw bad("目标状态只能是 active 或 done", "status");
      }
      const ts = nowIso();
      sets.push("status = ?", "completed_at = ?");
      if (body.status === "done") {
        vals.push("done", row.status === "done" && row.completed_at ? row.completed_at : ts);
      } else {
        vals.push("active", null);
      }
    }
    const ts = nowIso();
    sets.push("updated_at = ?");
    vals.push(ts);
    db.prepare(`UPDATE goal SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`).run(...(vals as never[]), id, user.id);
    bumpPlan(user.id);
    const next = db.prepare("SELECT * FROM goal WHERE id = ?").get(id) as unknown as Record<string, unknown>;
    return goalOut(next);
  });

  app.delete("/api/v1/goals/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const ts = nowIso();
    const info = db
      .prepare(
        "UPDATE goal SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
      )
      .run(ts, ts, id, user.id);
    if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "目标不存在");
    bumpPlan(user.id);
    return { ok: true };
  });

  // ---------- 时间块（日程规划） ----------
  function clockMinutes(t: string): number {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
  }

  /** 时间块的绝对墙钟分钟区间：结束早于开始表示跨到次日；开始等于结束无效返回 null */
  function blockSpan(date: string, startTime: string, endTime: string): { start: number; end: number } | null {
    const s = clockMinutes(startTime);
    const e = clockMinutes(endTime);
    if (s === e) return null;
    const [y, m, d] = date.split("-").map(Number);
    const day = Math.floor(Date.UTC(y, m - 1, d) / 86_400_000) * 1440;
    const duration = e > s ? e - s : 1440 - s + e;
    return { start: day + s, end: day + s + duration };
  }

  function assertBlockSlot(
    userId: number,
    date: string,
    startTime: string,
    endTime: string,
    excludeId = 0,
  ): void {
    if (startTime === endTime) {
      throw bad("开始时间和结束时间不能相同（跨午夜请让结束时间早于开始时间）", "endTime");
    }
    const candidate = blockSpan(date, startTime, endTime);
    if (!candidate) throw bad("时间不合法", "endTime");
    const rows = db
      .prepare(
        `SELECT id, title, date, start_time, end_time FROM time_block
          WHERE user_id = ? AND deleted_at IS NULL AND date BETWEEN ? AND ? AND id <> ?`,
      )
      .all(userId, addDays(date, -1), addDays(date, 1), excludeId) as unknown as {
      id: number;
      title: string;
      date: string;
      start_time: string;
      end_time: string;
    }[];
    for (const row of rows) {
      const span = blockSpan(row.date, row.start_time, row.end_time);
      if (!span) continue;
      if (candidate.start < span.end && candidate.end > span.start) {
        const nextDay = row.end_time < row.start_time ? " 次日" : "";
        throw new ApiError(
          409,
          "BLOCK_CONFLICT",
          `与「${row.title}」（${row.date} ${row.start_time}–${row.end_time}${nextDay}）时间冲突`,
          "startTime",
        );
      }
    }
  }

  /** 时间块关联任务：返回校验后的任务 ID 与任务所属项目（未提供 taskId 时 taskId=null） */
  function blockTaskLink(raw: unknown, userId: number): { taskId: number | null; projectId: number | null | undefined } {
    if (raw === undefined) return { taskId: null, projectId: undefined };
    if (raw === null || raw === "") return { taskId: null, projectId: undefined };
    const tid = Number(raw);
    if (!Number.isInteger(tid) || tid <= 0) throw bad("关联任务不存在", "taskId");
    const task = db
      .prepare("SELECT id, project_id FROM task WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND status <> 'archived'")
      .get(tid, userId) as { id: number; project_id: number | null } | undefined;
    if (!task) throw bad("关联任务不存在", "taskId");
    return { taskId: task.id, projectId: task.project_id ?? null };
  }

  function blocksInRange(userId: number, from: string, to: string): Record<string, unknown>[] {
    // 同时带上 from 前一天跨午夜延续到 from 的时间块，日历可在首日显示续接段
    return db
      .prepare(
        `SELECT * FROM time_block
         WHERE user_id = ? AND deleted_at IS NULL
           AND ((date BETWEEN ? AND ?) OR (date = ? AND end_time < start_time))
         ORDER BY date, start_time, id`,
      )
      .all(userId, from, to, addDays(from, -1)) as unknown as Record<string, unknown>[];
  }

  app.get("/api/v1/blocks", async (req) => {
    const user = requireUser(req);
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const from = dateStr(q.from, "from");
    const to = dateStr(q.to, "to");
    const span = diffDays(from, to);
    if (span < 0 || span > 366) throw bad("时间块范围要在 0–366 天内", "from");
    return { from, to, blocks: blocksInRange(user.id, from, to).map(blockOut) };
  });

  app.post("/api/v1/blocks", async (req, reply) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const title = str(body.title, "title", 1, 60);
    const notes = typeof body.notes === "string" ? body.notes.trim().slice(0, 1000) : null;
    const date = dateStr(body.date, "date");
    const startTime = timeStr(body.startTime, "startTime");
    const endTime = timeStr(body.endTime, "endTime");
    const link = blockTaskLink(body.taskId, user.id);
    const projectId =
      body.projectId !== undefined
        ? goalProjectId(body.projectId, user.id)
        : link.taskId !== null
          ? (link.projectId ?? null)
          : null;
    assertBlockSlot(user.id, date, startTime, endTime);
    const ts = nowIso();
    const info = db
      .prepare(
        `INSERT INTO time_block(user_id, title, notes, date, start_time, end_time, project_id, task_id, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(user.id, title, notes, date, startTime, endTime, projectId, link.taskId, ts, ts);
    bumpPlan(user.id);
    const row = db.prepare("SELECT * FROM time_block WHERE id = ?").get(Number(info.lastInsertRowid)) as unknown as Record<
      string,
      unknown
    >;
    return reply.status(201).send(blockOut(row));
  });

  app.patch("/api/v1/blocks/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const row = db
      .prepare("SELECT * FROM time_block WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
      .get(id, user.id) as unknown as Record<string, unknown> | undefined;
    if (!row) throw new ApiError(404, "NOT_FOUND", "时间块不存在");
    const nextTitle = body.title !== undefined ? str(body.title, "title", 1, 60) : (row.title as string);
    const nextNotes =
      body.notes !== undefined
        ? body.notes === null
          ? null
          : typeof body.notes === "string"
            ? body.notes.trim().slice(0, 1000)
            : null
        : ((row.notes as string | null) ?? null);
    const nextDate = body.date !== undefined ? dateStr(body.date, "date") : (row.date as string);
    const nextStart = body.startTime !== undefined ? timeStr(body.startTime, "startTime") : (row.start_time as string);
    const nextEnd = body.endTime !== undefined ? timeStr(body.endTime, "endTime") : (row.end_time as string);
    const link = blockTaskLink(body.taskId, user.id);
    const nextTask = body.taskId !== undefined ? link.taskId : ((row.task_id as number | null) ?? null);
    const nextProject =
      body.projectId !== undefined
        ? goalProjectId(body.projectId, user.id)
        : body.taskId !== undefined && link.taskId !== null
          ? (link.projectId ?? null)
          : ((row.project_id as number | null) ?? null);
    assertBlockSlot(user.id, nextDate, nextStart, nextEnd, id);
    db.prepare(
      `UPDATE time_block
          SET title = ?, notes = ?, date = ?, start_time = ?, end_time = ?, project_id = ?, task_id = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`,
    ).run(nextTitle, nextNotes, nextDate, nextStart, nextEnd, nextProject, nextTask, nowIso(), id, user.id);
    bumpPlan(user.id);
    const next = db.prepare("SELECT * FROM time_block WHERE id = ?").get(id) as unknown as Record<string, unknown>;
    return blockOut(next);
  });

  app.delete("/api/v1/blocks/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const ts = nowIso();
    const info = db
      .prepare(
        "UPDATE time_block SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
      )
      .run(ts, ts, id, user.id);
    if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "时间块不存在");
    bumpPlan(user.id);
    return { ok: true };
  });

  // ---------- 保存的筛选视图 ----------
  function savedViewRow(userId: number, id: number): Record<string, unknown> | undefined {
    return db.prepare("SELECT * FROM saved_view WHERE id = ? AND user_id = ?").get(id, userId) as unknown as
      | Record<string, unknown>
      | undefined;
  }

  function assertSavedViewNameFree(userId: number, name: string, exceptId?: number): void {
    const existing = db
      .prepare("SELECT id FROM saved_view WHERE user_id = ? AND name = ? COLLATE NOCASE")
      .get(userId, name) as { id: number } | undefined;
    if (existing && existing.id !== exceptId) {
      throw new ApiError(409, "NAME_CONFLICT", "已有同名视图", "name");
    }
  }

  function savedViewIcon(v: unknown): string | null {
    if (v === undefined || v === null || v === "") return null;
    if (typeof v !== "string") throw bad("图标格式不对", "icon");
    const icon = v.trim();
    if (icon.length > 8) throw bad("图标最多 8 个字符", "icon");
    return icon || null;
  }

  app.get("/api/v1/saved-views", async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare("SELECT * FROM saved_view WHERE user_id = ? ORDER BY id")
      .all(user.id) as unknown as Record<string, unknown>[];
    return { items: rows.map(savedViewOut) };
  });

  app.post("/api/v1/saved-views", async (req, reply) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = str(body.name, "name", 1, 30);
    const icon = savedViewIcon(body.icon);
    const filters = normalizeSavedViewFilters(body.filters ?? {});
    const count = (
      db.prepare("SELECT COUNT(*) AS n FROM saved_view WHERE user_id = ?").get(user.id) as { n: number }
    ).n;
    if (count >= 30) throw new ApiError(400, "VIEW_LIMIT", "最多保存 30 个视图，请先删除不用的");
    assertSavedViewNameFree(user.id, name);
    const ts = nowIso();
    const info = db
      .prepare(
        "INSERT INTO saved_view(user_id, name, icon, filters, created_at, updated_at) VALUES(?,?,?,?,?,?)",
      )
      .run(user.id, name, icon, JSON.stringify(filters), ts, ts);
    bumpPlan(user.id);
    return reply.status(201).send(savedViewOut(savedViewRow(user.id, Number(info.lastInsertRowid))!));
  });

  app.patch("/api/v1/saved-views/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const existingRow = savedViewRow(user.id, id);
    if (!existingRow) throw new ApiError(404, "NOT_FOUND", "视图不存在");
    const existing = savedViewOut(existingRow);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (body.name !== undefined) {
      const name = str(body.name, "name", 1, 30);
      assertSavedViewNameFree(user.id, name, id);
      sets.push("name = ?");
      vals.push(name);
    }
    if (body.icon !== undefined) {
      sets.push("icon = ?");
      vals.push(savedViewIcon(body.icon));
    }
    if (body.filters !== undefined) {
      const filters = normalizeSavedViewFilters(body.filters, existing.filters);
      sets.push("filters = ?");
      vals.push(JSON.stringify(filters));
    }
    if (sets.length === 0) return existing;
    sets.push("updated_at = ?");
    vals.push(nowIso(), id, user.id);
    db.prepare(`UPDATE saved_view SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`).run(
      ...(vals as never[]),
    );
    bumpPlan(user.id);
    return savedViewOut(savedViewRow(user.id, id)!);
  });

  app.delete("/api/v1/saved-views/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const info = db.prepare("DELETE FROM saved_view WHERE id = ? AND user_id = ?").run(id, user.id);
    if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "视图不存在");
    // 清理移动端底部标签里对已删除视图的引用，避免占位导致无法再选新标签
    const settings = getSettings(user.id);
    const key = `view:${id}`;
    if (Array.isArray(settings.mobileTabs) && settings.mobileTabs.includes(key)) {
      const remaining = settings.mobileTabs.filter((x) => x !== key);
      putSettings(user.id, {
        mobileTabs: remaining.length ? remaining : ["today", "calendar", "inbox", "history"],
      });
    }
    bumpPlan(user.id);
    return { ok: true };
  });

  // ---------- 每日规划 / 日终收尾 ----------
  function dailyPlanRow(userId: number, date: string): Record<string, unknown> | undefined {
    return db
      .prepare("SELECT * FROM daily_plan WHERE user_id = ? AND date = ?")
      .get(userId, date) as unknown as Record<string, unknown> | undefined;
  }

  function focusTaskIdsField(v: unknown): number[] {
    if (!Array.isArray(v)) throw bad("今日重点格式不对", "focusTaskIds");
    if (v.length > 3) throw bad("今日重点最多选 3 件", "focusTaskIds");
    const ids: number[] = [];
    for (const raw of v) {
      if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
        throw bad("重点任务不合法", "focusTaskIds");
      }
      if (!ids.includes(raw)) ids.push(raw);
    }
    return ids;
  }

  function planNoteField(v: unknown, field: string, max: number): string {
    if (v === null || v === undefined) return "";
    if (typeof v !== "string") throw bad("文字内容格式不对", field);
    const s = v.trim();
    if (s.length > max) throw bad(`最多 ${max} 个字`, field);
    return s;
  }

  app.get("/api/v1/daily-plans", async (req) => {
    const user = requireUser(req);
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const today = localDate(user.timezone);
    const from = q.from ? dateStr(q.from, "from") : addDays(today, -29);
    const to = q.to ? dateStr(q.to, "to") : addDays(today, 1);
    const span = diffDays(from, to);
    if (span < 0 || span > 366) throw bad("规划查询范围要在 0–366 天内", "from");
    const rows = db
      .prepare(
        "SELECT * FROM daily_plan WHERE user_id = ? AND date BETWEEN ? AND ? ORDER BY date DESC",
      )
      .all(user.id, from, to) as unknown as Record<string, unknown>[];
    return { from, to, today, items: rows.map(dailyPlanOut) };
  });

  app.get("/api/v1/daily-plans/:date", async (req) => {
    const user = requireUser(req);
    const date = dateStr((req.params as { date: string }).date, "date");
    const row = dailyPlanRow(user.id, date);
    return { date, plan: row ? dailyPlanOut(row) : null };
  });

  app.put("/api/v1/daily-plans/:date", async (req) => {
    const user = requireUser(req);
    const date = dateStr((req.params as { date: string }).date, "date");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const existingRow = dailyPlanRow(user.id, date);
    const existing = existingRow ? dailyPlanOut(existingRow) : null;
    const now = nowIso();

    let focusTaskIds = existing?.focusTaskIds ?? [];
    let planNote = existing?.planNote ?? "";
    let plannedAt = existing?.plannedAt ?? null;
    let shutdownAt = existing?.shutdownAt ?? null;
    let shutdownNote = existing?.shutdownNote ?? "";
    let touchesPlan = false;

    if (body.focusTaskIds !== undefined) {
      focusTaskIds = focusTaskIdsField(body.focusTaskIds);
      for (const id of focusTaskIds) {
        const owned = db
          .prepare(
            "SELECT id FROM task WHERE id = ? AND user_id = ? AND status <> 'archived' AND deleted_at IS NULL",
          )
          .get(id, user.id);
        if (!owned) throw bad("重点任务不存在或已归档", "focusTaskIds");
      }
      touchesPlan = true;
    }
    if (body.planNote !== undefined) {
      planNote = planNoteField(body.planNote, "planNote", 500);
      touchesPlan = true;
    }
    if (body.shutdownNote !== undefined) {
      shutdownNote = planNoteField(body.shutdownNote, "shutdownNote", 1000);
    }
    if (body.closed !== undefined) {
      if (typeof body.closed !== "boolean") throw bad("closed 必须是 true 或 false", "closed");
      if (body.closed) shutdownAt = shutdownAt ?? now;
      else shutdownAt = null;
    }
    if (touchesPlan && !plannedAt) plannedAt = now;

    db.prepare(
      `INSERT INTO daily_plan(user_id, date, focus_task_ids, plan_note, planned_at, shutdown_at, shutdown_note, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?)
       ON CONFLICT(user_id, date) DO UPDATE SET
         focus_task_ids = excluded.focus_task_ids,
         plan_note = excluded.plan_note,
         planned_at = excluded.planned_at,
         shutdown_at = excluded.shutdown_at,
         shutdown_note = excluded.shutdown_note,
         updated_at = excluded.updated_at`,
    ).run(
      user.id,
      date,
      JSON.stringify(focusTaskIds),
      planNote,
      plannedAt,
      shutdownAt,
      shutdownNote,
      existingRow ? (existingRow.created_at as string) : now,
      now,
    );
    bumpPlan(user.id);
    return dailyPlanOut(dailyPlanRow(user.id, date)!);
  });

  // ---------- 外部日历订阅聚合 ----------
  function externalCalendarRow(userId: number, id: number): Record<string, unknown> | undefined {
    return db
      .prepare("SELECT * FROM external_calendar WHERE id = ? AND user_id = ?")
      .get(id, userId) as unknown as Record<string, unknown> | undefined;
  }

  function calendarColorField(v: unknown, fallback = "#7c5cd6"): string {
    if (v === undefined || v === null || v === "") return fallback;
    if (typeof v !== "string" || !/^#[0-9a-fA-F]{6}$/.test(v.trim())) {
      throw bad("颜色格式要是 #RRGGBB", "color");
    }
    return v.trim().toLowerCase();
  }

  function parseFeedUrlChecked(raw: string): URL {
    return parseFeedUrl(raw);
  }

  async function fetchFeedEvents(url: string, timezone: string): Promise<ExternalEventDef[]> {
    const { text } = await fetchIcsText(url);
    return parseIcsEvents(text, timezone);
  }

  async function fetchFeedOrThrow(url: string, timezone: string): Promise<ExternalEventDef[]> {
    try {
      return await fetchFeedEvents(url, timezone);
    } catch (err) {
      throw new ApiError(422, "CALENDAR_FETCH_FAILED", err instanceof Error ? err.message : "获取外部日历失败", "url");
    }
  }

  app.get("/api/v1/external-calendars", async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare("SELECT * FROM external_calendar WHERE user_id = ? ORDER BY id")
      .all(user.id) as unknown as Record<string, unknown>[];
    return { items: rows.map(externalCalendarOut) };
  });

  app.post("/api/v1/external-calendars", async (req, reply) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = str(body.name, "name", 1, 40);
    const rawUrl = str(body.url, "url", 1, 1000);
    const color = calendarColorField(body.color);
    const count = (
      db.prepare("SELECT COUNT(*) AS n FROM external_calendar WHERE user_id = ?").get(user.id) as { n: number }
    ).n;
    if (count >= 10) throw new ApiError(400, "CALENDAR_LIMIT", "最多添加 10 个外部日历");
    try {
      parseFeedUrlChecked(rawUrl);
    } catch (err) {
      throw bad(err instanceof Error ? err.message : "日历地址不合法", "url");
    }
    const events = await fetchFeedOrThrow(rawUrl, user.timezone);
    const ts = nowIso();
    const info = db
      .prepare(
        `INSERT INTO external_calendar(user_id, name, url, color, enabled, events, last_fetched_at, last_status, last_error, created_at, updated_at)
         VALUES(?,?,?,?,1,?,?,200,NULL,?,?)`,
      )
      .run(user.id, name, rawUrl.trim(), color, JSON.stringify(events), ts, ts, ts);
    bumpPlan(user.id);
    return reply.status(201).send(externalCalendarOut(externalCalendarRow(user.id, Number(info.lastInsertRowid))!));
  });

  app.patch("/api/v1/external-calendars/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const row = externalCalendarRow(user.id, id);
    if (!row) throw new ApiError(404, "NOT_FOUND", "外部日历不存在");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (body.name !== undefined) {
      sets.push("name = ?");
      vals.push(str(body.name, "name", 1, 40));
    }
    if (body.color !== undefined) {
      sets.push("color = ?");
      vals.push(calendarColorField(body.color, row.color as string));
    }
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== "boolean") throw bad("enabled 必须是 true 或 false", "enabled");
      sets.push("enabled = ?");
      vals.push(body.enabled ? 1 : 0);
    }
    if (body.url !== undefined) {
      const rawUrl = str(body.url, "url", 1, 1000).trim();
      try {
        parseFeedUrlChecked(rawUrl);
      } catch (err) {
        throw bad(err instanceof Error ? err.message : "日历地址不合法", "url");
      }
      if (rawUrl !== row.url) {
        const events = await fetchFeedOrThrow(rawUrl, user.timezone);
        const ts = nowIso();
        sets.push("url = ?", "events = ?", "last_fetched_at = ?", "last_status = ?", "last_error = NULL");
        vals.push(rawUrl, JSON.stringify(events), ts, 200);
      }
    }
    if (!sets.length) return externalCalendarOut(row);
    sets.push("updated_at = ?");
    vals.push(nowIso(), id, user.id);
    db.prepare(`UPDATE external_calendar SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`).run(
      ...(vals as never[]),
    );
    bumpPlan(user.id);
    return externalCalendarOut(externalCalendarRow(user.id, id)!);
  });

  async function performExternalRefresh(
    user: UserRow,
    row: Record<string, unknown>,
  ): Promise<{ ok: boolean; row: Record<string, unknown> }> {
    const id = row.id as number;
    const ts = nowIso();
    try {
      const events = await fetchFeedEvents(row.url as string, user.timezone);
      db.prepare(
        "UPDATE external_calendar SET events = ?, last_fetched_at = ?, last_status = 200, last_error = NULL, updated_at = ? WHERE id = ? AND user_id = ?",
      ).run(JSON.stringify(events), ts, ts, id, user.id);
      return { ok: true, row: externalCalendarRow(user.id, id)! };
    } catch (err) {
      const message = err instanceof Error ? err.message : "获取外部日历失败";
      db.prepare(
        "UPDATE external_calendar SET last_status = 0, last_error = ?, updated_at = ? WHERE id = ? AND user_id = ?",
      ).run(message, ts, id, user.id);
      return { ok: false, row: externalCalendarRow(user.id, id)! };
    }
  }

  app.post("/api/v1/external-calendars/refresh-all", async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare("SELECT * FROM external_calendar WHERE user_id = ? ORDER BY id")
      .all(user.id) as unknown as Record<string, unknown>[];
    let refreshed = 0;
    let failed = 0;
    const items: Record<string, unknown>[] = [];
    for (const row of rows) {
      const result = await performExternalRefresh(user, row);
      if (result.ok) refreshed += 1;
      else failed += 1;
      items.push(result.row);
    }
    if (rows.length > 0) bumpPlan(user.id);
    return { refreshed, failed, items: items.map(externalCalendarOut) };
  });

  app.post("/api/v1/external-calendars/refresh-stale", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    let staleMinutes = 30;
    if (body.minutes !== undefined) {
      const n = Number(body.minutes);
      if (!Number.isInteger(n) || n < 5 || n > 1440) {
        throw bad("自动刷新间隔要在 5–1440 分钟之间", "minutes");
      }
      staleMinutes = n;
    }
    const rows = db
      .prepare("SELECT * FROM external_calendar WHERE user_id = ? AND enabled = 1 ORDER BY id")
      .all(user.id) as unknown as Record<string, unknown>[];
    const now = Date.now();
    const stale = rows.filter((row) => {
      const fetched = row.last_fetched_at ? Date.parse(String(row.last_fetched_at)) : 0;
      const updated = row.updated_at ? Date.parse(String(row.updated_at)) : 0;
      const failedRecently =
        (row.last_status as number | null) === 0 && updated > now - 10 * 60_000;
      return (!fetched || now - fetched > staleMinutes * 60_000) && !failedRecently;
    });
    let refreshed = 0;
    let failed = 0;
    const items: Record<string, unknown>[] = [];
    for (const row of stale) {
      const result = await performExternalRefresh(user, row);
      if (result.ok) refreshed += 1;
      else failed += 1;
      items.push(result.row);
    }
    if (stale.length > 0) bumpPlan(user.id);
    return { refreshed, failed, items: items.map(externalCalendarOut) };
  });

  app.post("/api/v1/external-calendars/:id/refresh", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const row = externalCalendarRow(user.id, id);
    if (!row) throw new ApiError(404, "NOT_FOUND", "外部日历不存在");
    const result = await performExternalRefresh(user, row);
    bumpPlan(user.id);
    return externalCalendarOut(result.row);
  });

  app.delete("/api/v1/external-calendars/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const info = db
      .prepare("DELETE FROM external_calendar WHERE id = ? AND user_id = ?")
      .run(id, user.id);
    if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "外部日历不存在");
    const settings = getSettings(user.id);
    if (Array.isArray(settings.hiddenExternalCalendarIds) && settings.hiddenExternalCalendarIds.includes(id)) {
      putSettings(user.id, {
        hiddenExternalCalendarIds: settings.hiddenExternalCalendarIds.filter((x) => x !== id),
      });
    }
    bumpPlan(user.id);
    return { ok: true };
  });

  // ---------- 子任务 / 任务模板 ----------
  function replaceSubtasks(userId: number, taskId: number, items: { title: string; done: boolean }[]): void {
    db.prepare("DELETE FROM task_subtask WHERE task_id = ? AND user_id = ?").run(taskId, userId);
    const stmt = db.prepare(
      "INSERT INTO task_subtask(user_id, task_id, title, done, sort, created_at) VALUES(?,?,?,?,?,?)",
    );
    const ts = nowIso();
    items.forEach((item, idx) => stmt.run(userId, taskId, item.title, item.done ? 1 : 0, idx, ts));
  }

  function parseTaskJson<T>(raw: unknown, fallback: T): T {
    if (typeof raw !== "string" || !raw) return fallback;
    try {
      const parsed = JSON.parse(raw) as T;
      return parsed ?? fallback;
    } catch {
      return fallback;
    }
  }

  interface TaskInsertFields {
    projectId: number | null;
    title: string;
    notes: string | null;
    priority: number;
    tags: string[];
    checklist: { text: string; done: boolean }[];
    kind: "once" | "recurring";
    startDate: string;
    dueDate: string | null;
    dueTime: string | null;
    remindAt: string | null;
    rrule: unknown | null;
    remindOffsets: number[];
    remindMax: number;
    estimateMinutes: number | null;
  }

  function insertTaskFromFields(userId: number, f: TaskInsertFields): TaskRow {
    const ts = nowIso();
    const info = db
      .prepare(
        `INSERT INTO task(user_id, project_id, title, notes, priority, tags, checklist, kind, start_date,
                          due_date, due_time, remind_at, rrule, remind_offsets, remind_max, estimate_minutes,
                          status, version, effective_from, sort, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'active', 1, ?, 0, ?, ?)`,
      )
      .run(
        userId,
        f.projectId,
        f.title,
        f.notes,
        f.priority,
        JSON.stringify(f.tags),
        JSON.stringify(f.checklist),
        f.kind,
        f.startDate,
        f.dueDate,
        f.dueTime,
        f.remindAt,
        f.kind === "recurring" && f.rrule ? JSON.stringify(f.rrule) : null,
        JSON.stringify(f.remindOffsets),
        f.remindMax,
        f.estimateMinutes,
        f.startDate,
        ts,
        ts,
      );
    return db.prepare("SELECT * FROM task WHERE id = ?").get(Number(info.lastInsertRowid)) as unknown as TaskRow;
  }

  function normalizeTemplateData(body: Record<string, unknown>, userId: number) {
    const title = str(body.title, "title", 1, 80);
    let projectId: number | null = null;
    if (body.projectId !== undefined && body.projectId !== null && body.projectId !== "") {
      const pid = Number(body.projectId);
      if (!Number.isInteger(pid) || pid <= 0) throw bad("项目不存在", "projectId");
      const owned = db
        .prepare("SELECT id FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
        .get(pid, userId);
      if (!owned) throw bad("项目不存在", "projectId");
      projectId = pid;
    }
    const notes = body.notes === undefined || body.notes === null ? "" : String(body.notes).slice(0, 2000);
    const priority = intIn(body.priority, "priority", 0, 2, 1);
    const tags = body.tags === undefined ? [] : tagsField(body.tags, "tags");
    const checklist = (body.checklist === undefined ? [] : checklistField(body.checklist, "checklist")).map(
      (c) => ({ text: c.text, done: false }),
    );
    const rawSubtasks = body.subtasks === undefined ? [] : body.subtasks;
    if (!Array.isArray(rawSubtasks)) throw bad("子任务格式不对", "subtasks");
    if (rawSubtasks.length > 30) throw bad("子任务最多 30 项", "subtasks");
    const subtasks: string[] = [];
    for (const item of rawSubtasks) {
      let title = "";
      if (typeof item === "string") title = item.trim();
      else if (isPlainObject(item) && typeof item.title === "string") title = item.title.trim();
      else throw bad("子任务格式不对", "subtasks");
      if (!title) continue;
      if (title.length > 80) throw bad("每个子任务最多 80 个字", "subtasks");
      subtasks.push(title);
    }
    const kind: "once" | "recurring" = body.kind === "recurring" ? "recurring" : "once";
    if (body.kind !== undefined && body.kind !== "once" && body.kind !== "recurring") {
      throw bad("循环类型只能是 once 或 recurring", "kind");
    }
    const rrule = body.rrule ?? null;
    if (kind === "recurring") {
      const err = validateRrule(rrule);
      if (err) throw bad(err, "rrule");
    }
    const dueTime = body.dueTime === null || body.dueTime === undefined || body.dueTime === ""
      ? null
      : timeStr(body.dueTime, "dueTime");
    const remindAt = body.remindAt === null || body.remindAt === undefined || body.remindAt === ""
      ? null
      : timeStr(body.remindAt, "remindAt");
    const remindOffsets = body.remindOffsets === undefined ? [0] : offsetsField(body.remindOffsets, "remindOffsets");
    const remindMax = intIn(body.remindMax, "remindMax", 1, 5, 3);
    const estimateMinutes = estimateMinutesField(body.estimateMinutes);
    return {
      title,
      projectId,
      notes,
      priority,
      tags,
      checklist,
      subtasks,
      kind,
      rrule: kind === "recurring" ? rrule : null,
      dueTime,
      remindAt,
      remindOffsets,
      remindMax,
      estimateMinutes,
    };
  }

  function templateDataFromTaskRow(row: TaskRow, userId: number): Record<string, unknown> {
    const tags = parseTaskJson<unknown>(row.tags, []);
    const checklistRaw = parseTaskJson<unknown>(row.checklist, []);
    const checklist = Array.isArray(checklistRaw)
      ? checklistRaw
          .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
          .map((x) => ({ text: String(x.text ?? ""), done: false }))
          .filter((x) => x.text)
      : [];
    const offsets = parseTaskJson<unknown>(row.remind_offsets, [0]);
    const rrule = parseTaskJson<unknown>(row.rrule, null);
    const projectAlive = row.project_id
      ? db
          .prepare("SELECT id FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
          .get(row.project_id, userId)
      : null;
    const subtasks = (
      db
        .prepare("SELECT title FROM task_subtask WHERE task_id = ? AND user_id = ? ORDER BY sort, id")
        .all(row.id, userId) as unknown as { title: string }[]
    ).map((s) => s.title);
    return normalizeTemplateData(
      {
        title: row.title,
        projectId: projectAlive ? row.project_id : null,
        notes: row.notes ?? "",
        priority: row.priority,
        tags: Array.isArray(tags) ? tags : [],
        checklist,
        subtasks: subtasks.map((title) => ({ title, done: false })),
        kind: row.kind,
        rrule,
        dueTime: row.due_time,
        remindAt: row.remind_at,
        remindOffsets: Array.isArray(offsets) ? offsets : [0],
        remindMax: row.remind_max,
        estimateMinutes: row.estimate_minutes,
      },
      userId,
    );
  }

  function templateDataForUse(input: unknown, userId: number): ReturnType<typeof normalizeTemplateData> {
    const raw = isPlainObject(input) ? input : {};
    let projectId: unknown = raw.projectId ?? null;
    if (projectId !== null) {
      const owned = db
        .prepare("SELECT id FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
        .get(Number(projectId), userId);
      if (!owned) projectId = null;
    }
    try {
      return normalizeTemplateData({ ...raw, projectId }, userId);
    } catch {
      return normalizeTemplateData({ title: typeof raw.title === "string" ? raw.title : "模板任务" }, userId);
    }
  }

  function templateNameTaken(userId: number, name: string, exceptId?: number): boolean {
    const row = db
      .prepare("SELECT id FROM task_template WHERE user_id = ? AND name = ? COLLATE NOCASE")
      .get(userId, name) as { id: number } | undefined;
    return !!row && row.id !== exceptId;
  }

  function templateRow(userId: number, id: number): Record<string, unknown> | undefined {
    return db
      .prepare("SELECT * FROM task_template WHERE id = ? AND user_id = ?")
      .get(id, userId) as unknown as Record<string, unknown> | undefined;
  }

  function assertTemplateNameFree(userId: number, name: string, exceptId?: number): void {
    if (templateNameTaken(userId, name, exceptId)) {
      throw new ApiError(409, "NAME_CONFLICT", "已有同名模板", "name");
    }
  }

  function assertTemplateLimit(userId: number): void {
    const n = (
      db.prepare("SELECT COUNT(*) AS n FROM task_template WHERE user_id = ?").get(userId) as { n: number }
    ).n;
    if (n >= 50) throw new ApiError(400, "TEMPLATE_LIMIT", "最多保存 50 个模板");
  }

  app.get("/api/v1/task-templates", async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare("SELECT * FROM task_template WHERE user_id = ? ORDER BY updated_at DESC, id DESC")
      .all(user.id) as unknown as Record<string, unknown>[];
    return { items: rows.map(taskTemplateOut) };
  });

  app.post("/api/v1/task-templates", async (req, reply) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = str(body.name, "name", 1, 40);
    assertTemplateNameFree(user.id, name);
    assertTemplateLimit(user.id);
    const data = normalizeTemplateData(body, user.id);
    const ts = nowIso();
    const info = db
      .prepare("INSERT INTO task_template(user_id, name, data, created_at, updated_at) VALUES(?,?,?,?,?)")
      .run(user.id, name, JSON.stringify(data), ts, ts);
    bumpPlan(user.id);
    return reply.status(201).send(taskTemplateOut(templateRow(user.id, Number(info.lastInsertRowid))!));
  });

  app.post("/api/v1/tasks/:id/template", async (req, reply) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const row = db
      .prepare("SELECT * FROM task WHERE id = ? AND user_id = ? AND status <> 'archived'")
      .get(id, user.id) as unknown as TaskRow | undefined;
    if (!row) throw new ApiError(404, "NOT_FOUND", "任务不存在");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = body.name !== undefined ? str(body.name, "name", 1, 40) : row.title.slice(0, 40);
    assertTemplateNameFree(user.id, name);
    assertTemplateLimit(user.id);
    const data = templateDataFromTaskRow(row, user.id);
    const ts = nowIso();
    const info = db
      .prepare("INSERT INTO task_template(user_id, name, data, created_at, updated_at) VALUES(?,?,?,?,?)")
      .run(user.id, name, JSON.stringify(data), ts, ts);
    bumpPlan(user.id);
    return reply.status(201).send(taskTemplateOut(templateRow(user.id, Number(info.lastInsertRowid))!));
  });

  app.patch("/api/v1/task-templates/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const existing = templateRow(user.id, id);
    if (!existing) throw new ApiError(404, "NOT_FOUND", "模板不存在");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (body.name !== undefined) {
      const name = str(body.name, "name", 1, 40);
      assertTemplateNameFree(user.id, name, id);
      sets.push("name = ?");
      vals.push(name);
    }
    if (body.data !== undefined) {
      if (!isPlainObject(body.data)) throw bad("模板内容格式不对", "data");
      const current = taskTemplateOut(existing).data;
      const rawData = body.data;
      let projectId = rawData.projectId !== undefined ? rawData.projectId : current.projectId;
      if (projectId !== null && projectId !== undefined && projectId !== "") {
        const owned = db
          .prepare("SELECT id FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
          .get(Number(projectId), user.id);
        if (!owned) projectId = null;
      } else {
        projectId = null;
      }
      const merged = normalizeTemplateData(
        {
          ...current,
          ...rawData,
          projectId,
          subtasks:
            rawData.subtasks !== undefined
              ? rawData.subtasks
              : Array.isArray(current.subtasks)
                ? current.subtasks.map((title) => ({ title: String(title), done: false }))
                : [],
        },
        user.id,
      );
      sets.push("data = ?");
      vals.push(JSON.stringify(merged));
    }
    if (sets.length === 0) return taskTemplateOut(existing);
    sets.push("updated_at = ?");
    vals.push(nowIso(), id, user.id);
    db.prepare(`UPDATE task_template SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`).run(
      ...(vals as never[]),
    );
    bumpPlan(user.id);
    return taskTemplateOut(templateRow(user.id, id)!);
  });

  app.put("/api/v1/task-templates/:id/from-task", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const tpl = templateRow(user.id, id);
    if (!tpl) throw new ApiError(404, "NOT_FOUND", "模板不存在");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const taskId = Number(body.taskId);
    if (!Number.isInteger(taskId) || taskId <= 0) throw bad("任务不合法", "taskId");
    const task = db
      .prepare("SELECT * FROM task WHERE id = ? AND user_id = ? AND status <> 'archived'")
      .get(taskId, user.id) as unknown as TaskRow | undefined;
    if (!task) throw bad("任务不存在或已归档", "taskId");
    const data = templateDataFromTaskRow(task, user.id);
    db.prepare("UPDATE task_template SET data = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
      JSON.stringify(data),
      nowIso(),
      id,
      user.id,
    );
    bumpPlan(user.id);
    return taskTemplateOut(templateRow(user.id, id)!);
  });

  app.delete("/api/v1/task-templates/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const info = db.prepare("DELETE FROM task_template WHERE id = ? AND user_id = ?").run(id, user.id);
    if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "模板不存在");
    bumpPlan(user.id);
    return { ok: true };
  });

  app.post("/api/v1/task-templates/:id/use", async (req, reply) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const tpl = templateRow(user.id, id);
    if (!tpl) throw new ApiError(404, "NOT_FOUND", "模板不存在");
    const parsed = taskTemplateOut(tpl);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const startDate =
      body.startDate === undefined || body.startDate === null || body.startDate === ""
        ? localDate(user.timezone)
        : dateStr(body.startDate, "startDate");
    const data = templateDataForUse(parsed.data, user.id);
    const dataRrule = data.rrule as Rrule | null;
    if (data.kind === "recurring" && dataRrule?.until && dataRrule.until < startDate) {
      throw bad("模板循环结束日期早于开始日期，请先编辑模板或选择更早的开始日期", "startDate");
    }
    const created = insertTaskFromFields(user.id, {
      projectId: data.projectId,
      title: data.title,
      notes: data.notes || null,
      priority: data.priority,
      tags: data.tags,
      checklist: data.checklist,
      kind: data.kind,
      startDate,
      dueDate: null,
      dueTime: data.dueTime,
      remindAt: data.remindAt,
      rrule: data.rrule,
      remindOffsets: data.remindOffsets,
      remindMax: data.remindMax,
      estimateMinutes: data.estimateMinutes,
    });
    replaceSubtasks(
      user.id,
      created.id,
      data.subtasks.map((title) => ({ title, done: false })),
    );
    recordTaskRevision(null, created);
    const generated = materialize(user);
    bumpPlan(user.id);
    dispatchWebhookEvent(user.id, "task.created", {
      taskId: created.id,
      title: created.title,
      projectId: created.project_id,
      kind: created.kind,
      startDate: created.start_date,
      dueDate: created.due_date,
      dueTime: created.due_time,
    });
    return reply.status(201).send({ ...taskOut(created), generated });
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
    let clientKey: string | null = null;
    if (body.clientKey !== undefined && body.clientKey !== null && body.clientKey !== "") {
      if (typeof body.clientKey !== "string" || !/^[A-Za-z0-9._:-]{1,80}$/.test(body.clientKey)) {
        throw bad("clientKey 格式不对", "clientKey");
      }
      clientKey = body.clientKey;
      const existing = db
        .prepare("SELECT * FROM task WHERE user_id = ? AND client_key = ?")
        .get(user.id, clientKey) as unknown as TaskRow | undefined;
      if (existing) return { ...taskOut(existing), generated: 0, idempotent: true };
    }
    const title = str(body.title, "title", 1, 80);
    if (body.kind !== undefined && body.kind !== "once" && body.kind !== "recurring") {
      throw bad("循环类型只能是 once 或 recurring", "kind");
    }
    const kind: "once" | "recurring" = body.kind === "recurring" ? "recurring" : "once";
    const startDate = body.startDate ? dateStr(body.startDate, "startDate") : localDate(user.timezone);
    const dueDate = optionalDateField(body.dueDate, "dueDate");
    if (dueDate && dueDate < startDate) throw bad("截止日期不能早于计划日期", "dueDate");
    const dueTime = body.dueTime === null || body.dueTime === undefined ? null : timeStr(body.dueTime, "dueTime");
    const remindAt = body.remindAt ? timeStr(body.remindAt, "remindAt") : null;
    const rrule = body.rrule ?? null;
    if (kind === "recurring") {
      const err = validateRrule(rrule);
      if (err) throw bad(err, "rrule");
      const until = (rrule as Rrule).until;
      if (until && until < startDate) throw bad("循环结束日期不能早于计划日期", "rrule");
    }
    const offsets = body.remindOffsets === undefined ? [0] : offsetsField(body.remindOffsets, "remindOffsets");
    const tags = body.tags === undefined ? [] : tagsField(body.tags, "tags");
    const checklist = body.checklist === undefined ? [] : checklistField(body.checklist, "checklist");
    const subtasks = body.subtasks === undefined ? [] : subtasksField(body.subtasks, "subtasks");
    const estimateMinutes = estimateMinutesField(body.estimateMinutes);
    const projectId = body.projectId === null || body.projectId === undefined ? null : Number(body.projectId);
    if (projectId !== null) {
      const p = db.prepare("SELECT id FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(projectId, user.id);
      if (!p) throw bad("项目不存在", "projectId");
    }
    const ts = nowIso();
    const info = db
      .prepare(
        `INSERT INTO task(user_id, project_id, title, notes, priority, tags, checklist, kind, start_date,
                          due_date, due_time, remind_at, rrule, remind_offsets, remind_max, estimate_minutes,
                          client_key, status, version, effective_from, sort, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'active', 1, ?, 0, ?, ?)`,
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
        dueDate,
        dueTime,
        remindAt,
        kind === "recurring" ? JSON.stringify(rrule) : null,
        JSON.stringify(offsets),
        intIn(body.remindMax, "remindMax", 1, 5, 3),
        estimateMinutes,
        clientKey,
        startDate,
        ts,
        ts,
      );
    const created = db.prepare("SELECT * FROM task WHERE id = ?").get(Number(info.lastInsertRowid)) as unknown as TaskRow;
    if (subtasks.length > 0) replaceSubtasks(user.id, created.id, subtasks);
    recordTaskRevision(null, created);
    const generated = materialize(user);
    dispatchWebhookEvent(user.id, "task.created", {
      taskId: created.id,
      title: created.title,
      projectId: created.project_id,
      kind: created.kind,
      startDate: created.start_date,
      dueDate: created.due_date,
      dueTime: created.due_time,
    });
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
    if (body.estimateMinutes !== undefined) set("estimate_minutes", estimateMinutesField(body.estimateMinutes));
    const nextSubtasks = body.subtasks === undefined ? null : subtasksField(body.subtasks, "subtasks");
    if (body.dueTime !== undefined) set("due_time", body.dueTime === null ? null : timeStr(body.dueTime, "dueTime"));
    if (body.remindAt !== undefined) set("remind_at", body.remindAt === null ? null : timeStr(body.remindAt, "remindAt"));
    let nextStartDate = row.start_date;
    if (body.startDate !== undefined) {
      nextStartDate = dateStr(body.startDate, "startDate");
      set("start_date", nextStartDate);
    }
    let nextDueDate = row.due_date ?? null;
    if (body.dueDate !== undefined) {
      nextDueDate = optionalDateField(body.dueDate, "dueDate");
      set("due_date", nextDueDate);
    }
    if (nextDueDate && nextDueDate < nextStartDate) {
      throw bad("截止日期不能早于计划日期", "dueDate");
    }

    // kind 与 rrule 必须保持一致：循环任务必须有合法 rrule，一次性任务清空 rrule
    if (body.kind !== undefined && body.kind !== "once" && body.kind !== "recurring") {
      throw bad("循环类型只能是 once 或 recurring", "kind");
    }
    let finalKind: "once" | "recurring" = row.kind;
    let finalRrule: Rrule | null = null;
    try {
      finalRrule = row.rrule ? (JSON.parse(row.rrule) as Rrule) : null;
    } catch {
      finalRrule = null;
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
        finalKind = "recurring";
        finalRrule = rrule as Rrule;
        set("rrule", JSON.stringify(rrule));
        set("kind", "recurring");
      } else {
        finalKind = "once";
        finalRrule = null;
        set("rrule", null);
        set("kind", "once");
      }
    }
    if (finalKind === "recurring" && finalRrule?.until && finalRrule.until < nextStartDate) {
      throw bad("循环结束日期不能早于计划日期", "rrule");
    }

    if (!sets.length && nextSubtasks === null) return taskOut(row);

    const beforeSnapshot = captureTaskSnapshot(row);
    if (effectiveFrom) set("effective_from", effectiveFrom);
    set("version", row.version + 1);
    set("updated_at", nowIso());
    vals.push(id, user.id);
    db.prepare(`UPDATE task SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`).run(...(vals as never[]));

    const updated = db.prepare("SELECT * FROM task WHERE id = ?").get(id) as unknown as TaskRow;
    if (nextSubtasks !== null) replaceSubtasks(user.id, id, nextSubtasks);

    // 元数据（标题）立即反映到未完成的实例上
    if (body.title !== undefined) {
      db.prepare("UPDATE task_instance SET title_snapshot = ? WHERE task_id = ? AND status = 'pending'").run(
        updated.title,
        id,
      );
    }

    recordTaskRevision(row, updated, { beforeSnapshot });
    materialize(user);
    bumpPlan(user.id);
    return taskOut(updated);
  });

  // 批量设置预计时长/截止日期：任务列表多选后一次提交
  app.post("/api/v1/tasks/bulk-update", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const raw = Array.isArray(body.ids) ? body.ids : [];
    const ids = [
      ...new Set(raw.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0)),
    ].slice(0, 200);
    if (!ids.length) throw new ApiError(400, "EMPTY", "没有选中任何任务");
    const hasEstimate = Object.prototype.hasOwnProperty.call(body, "estimateMinutes");
    const hasDue = Object.prototype.hasOwnProperty.call(body, "dueDate");
    if (!hasEstimate && !hasDue) throw bad("请指定要批量修改的字段");
    const estimate = hasEstimate ? estimateMinutesField(body.estimateMinutes) : undefined;
    const dueDate = hasDue
      ? body.dueDate === null || body.dueDate === undefined || body.dueDate === ""
        ? null
        : dateStr(body.dueDate, "dueDate")
      : undefined;

    const rows: TaskRow[] = [];
    for (const id of ids) {
      const row = db
        .prepare("SELECT * FROM task WHERE id = ? AND user_id = ? AND status <> 'archived'")
        .get(id, user.id) as unknown as TaskRow | undefined;
      if (row) rows.push(row);
    }
    if (!rows.length) throw new ApiError(404, "NOT_FOUND", "所选任务不存在或已归档");
    if (hasDue && dueDate) {
      const invalid = rows.find((r) => dueDate < r.start_date);
      if (invalid) throw bad(`截止日期不能早于计划日期（${invalid.title}）`, "dueDate");
    }

    const ts = nowIso();
    let affected = 0;
    db.exec("BEGIN");
    try {
      for (const row of rows) {
        const sets: string[] = [];
        const vals: unknown[] = [];
        if (hasEstimate && (row.estimate_minutes ?? null) !== estimate) {
          sets.push("estimate_minutes = ?");
          vals.push(estimate);
        }
        if (hasDue && (row.due_date ?? null) !== dueDate) {
          sets.push("due_date = ?");
          vals.push(dueDate);
        }
        if (!sets.length) continue;
        sets.push("version = ?", "updated_at = ?");
        vals.push(row.version + 1, ts, row.id, user.id);
        db.prepare(`UPDATE task SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`).run(...(vals as never[]));
        const updated = db.prepare("SELECT * FROM task WHERE id = ?").get(row.id) as unknown as TaskRow;
        const labels: string[] = [];
        if (hasEstimate && (row.estimate_minutes ?? null) !== estimate) labels.push("预计时长");
        if (hasDue && (row.due_date ?? null) !== dueDate) labels.push("截止日期");
        recordTaskRevision(row, updated, { summary: `批量修改：${labels.join("、")}`, createdAt: ts });
        affected += 1;
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    if (affected > 0) bumpPlan(user.id);
    return { ok: true, affected };
  });

  app.post("/api/v1/tasks/:id/duplicate", async (req, reply) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const row = db
      .prepare("SELECT * FROM task WHERE id = ? AND user_id = ? AND status <> 'archived'")
      .get(id, user.id) as unknown as TaskRow | undefined;
    if (!row) throw new ApiError(404, "NOT_FOUND", "任务不存在");
    const today = localDate(user.timezone);
    const suffix = "（副本）";
    const title = row.title.slice(0, 80 - suffix.length) + suffix;
    const startDate = row.kind === "once" && row.start_date < today ? today : row.start_date;
    let dueDate = row.due_date ?? null;
    if (dueDate && dueDate < startDate) dueDate = null;
    const tagsRaw = parseTaskJson<unknown>(row.tags, []);
    const checklistRaw = parseTaskJson<unknown>(row.checklist, []);
    const offsetsRaw = parseTaskJson<unknown>(row.remind_offsets, [0]);
    const rrule = parseTaskJson<unknown>(row.rrule, null);
    const checklist = Array.isArray(checklistRaw)
      ? checklistRaw
          .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
          .map((x) => ({ text: String(x.text ?? ""), done: false }))
          .filter((x) => x.text)
      : [];
    const created = insertTaskFromFields(user.id, {
      projectId: row.project_id,
      title,
      notes: row.notes,
      priority: row.priority,
      tags: Array.isArray(tagsRaw) ? tagsRaw.filter((x): x is string => typeof x === "string") : [],
      checklist,
      kind: row.kind,
      startDate,
      dueDate,
      dueTime: row.due_time,
      remindAt: row.remind_at,
      rrule,
      remindOffsets: Array.isArray(offsetsRaw)
        ? offsetsRaw.filter((x): x is number => typeof x === "number")
        : [0],
      remindMax: row.remind_max,
      estimateMinutes: row.estimate_minutes,
    });
    const sourceSubs = db
      .prepare("SELECT title FROM task_subtask WHERE task_id = ? AND user_id = ? ORDER BY sort, id")
      .all(id, user.id) as unknown as { title: string }[];
    if (sourceSubs.length > 0) {
      replaceSubtasks(
        user.id,
        created.id,
        sourceSubs.map((s) => ({ title: s.title, done: false })),
      );
    }
    recordTaskRevision(null, created);
    const generated = materialize(user);
    bumpPlan(user.id);
    dispatchWebhookEvent(user.id, "task.created", {
      taskId: created.id,
      title: created.title,
      projectId: created.project_id,
      kind: created.kind,
      startDate: created.start_date,
      dueDate: created.due_date,
      dueTime: created.due_time,
    });
    return reply.status(201).send({ ...taskOut(created), generated });
  });

  app.get("/api/v1/tasks/:id/revisions", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const task = db.prepare("SELECT * FROM task WHERE id = ? AND user_id = ?").get(id, user.id) as unknown as
      | TaskRow
      | undefined;
    if (!task) throw new ApiError(404, "NOT_FOUND", "任务不存在");
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 30) || 30));
    return { taskId: id, currentVersion: task.version, items: listTaskRevisions(task, limit) };
  });

  app.post("/api/v1/tasks/:id/revisions/:rid/restore", async (req) => {
    const user = requireUser(req);
    const params = req.params as { id: string; rid: string };
    const id = Number(params.id);
    const rid = Number(params.rid);
    if (!Number.isInteger(rid) || rid <= 0) throw new ApiError(404, "NOT_FOUND", "历史版本不存在");
    const before = db.prepare("SELECT * FROM task WHERE id = ? AND user_id = ?").get(id, user.id) as unknown as
      | TaskRow
      | undefined;
    if (!before) throw new ApiError(404, "NOT_FOUND", "任务不存在");
    ensureTaskRevisionBaseline(before);
    const revision = getTaskRevision(user.id, id, rid);
    if (!revision) throw new ApiError(404, "NOT_FOUND", "历史版本不存在");
    const fields = restoreTaskFieldsFromRevision(before, revision);
    const beforeSnapshot = captureTaskSnapshot(before);
    const ts = nowIso();
    db.prepare(
      `UPDATE task
          SET title = ?, project_id = ?, notes = ?, priority = ?, tags = ?, checklist = ?, kind = ?,
              start_date = ?, due_date = ?, due_time = ?, remind_at = ?, rrule = ?, remind_offsets = ?, remind_max = ?,
              estimate_minutes = ?, effective_from = ?, version = ?, updated_at = ?
        WHERE id = ? AND user_id = ?`,
    ).run(
      fields.title,
      fields.projectId,
      fields.notes,
      fields.priority,
      fields.tags,
      fields.checklist,
      fields.kind,
      fields.startDate,
      fields.dueDate,
      fields.dueTime,
      fields.remindAt,
      fields.rrule,
      fields.remindOffsets,
      fields.remindMax,
      fields.estimateMinutes,
      localDate(user.timezone),
      before.version + 1,
      ts,
      id,
      user.id,
    );
    const updated = db.prepare("SELECT * FROM task WHERE id = ?").get(id) as unknown as TaskRow;
    replaceSubtasks(user.id, id, fields.subtasks);
    db.prepare("UPDATE task_instance SET title_snapshot = ? WHERE task_id = ? AND status = 'pending'").run(
      updated.title,
      id,
    );
    materialize(user);
    bumpPlan(user.id);
    recordTaskRevision(before, updated, {
      summary: `恢复到版本 v${revision.version}`,
      createdAt: ts,
      beforeSnapshot,
    });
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
        const body = (req.body ?? {}) as Record<string, unknown>;
        let pauseUntil: string | null = null;
        if (body.until !== undefined && body.until !== null && body.until !== "") {
          pauseUntil = dateStr(body.until, "until");
          if (pauseUntil <= localDate(user.timezone)) {
            throw bad("暂停结束日期要晚于今天", "until");
          }
        }
        db.prepare(
          "UPDATE task SET status = 'paused', pause_until = ?, updated_at = ? WHERE id = ? AND user_id = ?",
        ).run(pauseUntil, ts, id, user.id);
        db.prepare("DELETE FROM task_instance WHERE task_id = ? AND user_id = ? AND status = 'pending'").run(id, user.id);
      } else {
        db.prepare(
          "UPDATE task SET status = 'active', pause_until = NULL, effective_from = ?, updated_at = ? WHERE id = ? AND user_id = ?",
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

  // ---------- 回收站（软删内容统一查看 / 恢复 / 彻底删除） ----------
  type TrashKind = "task" | "project" | "goal" | "block" | "inbox";
  const TRASH_KINDS: TrashKind[] = ["task", "project", "goal", "block", "inbox"];
  function parseTrashKind(raw: string): TrashKind {
    if (!TRASH_KINDS.includes(raw as TrashKind)) {
      throw new ApiError(404, "NOT_FOUND", "回收站类型不存在");
    }
    return raw as TrashKind;
  }
  function countRows(userId: number): Record<TrashKind, number> {
    const one = (sql: string) => (db.prepare(sql).get(userId) as { n: number }).n;
    return {
      task: one("SELECT COUNT(*) AS n FROM task WHERE user_id = ? AND status = 'archived'"),
      project: one("SELECT COUNT(*) AS n FROM project WHERE user_id = ? AND deleted_at IS NOT NULL"),
      goal: one("SELECT COUNT(*) AS n FROM goal WHERE user_id = ? AND deleted_at IS NOT NULL"),
      block: one("SELECT COUNT(*) AS n FROM time_block WHERE user_id = ? AND deleted_at IS NOT NULL"),
      inbox: one("SELECT COUNT(*) AS n FROM inbox_item WHERE user_id = ? AND deleted_at IS NOT NULL"),
    };
  }

  app.get("/api/v1/trash", async (req) => {
    const user = requireUser(req);
    const LIMIT = 200;
    const taskRows = db
      .prepare(
        "SELECT * FROM task WHERE user_id = ? AND status = 'archived' ORDER BY COALESCE(deleted_at, updated_at) DESC, id DESC LIMIT ?",
      )
      .all(user.id, LIMIT) as unknown as TaskRow[];
    const projectRows = db
      .prepare(
        "SELECT * FROM project WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC LIMIT ?",
      )
      .all(user.id, LIMIT) as unknown as (Record<string, unknown> & { deleted_at: string })[];
    const goalRows = db
      .prepare(
        "SELECT * FROM goal WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC LIMIT ?",
      )
      .all(user.id, LIMIT) as unknown as (Record<string, unknown> & { deleted_at: string })[];
    const blockRows = db
      .prepare(
        "SELECT * FROM time_block WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC LIMIT ?",
      )
      .all(user.id, LIMIT) as unknown as (Record<string, unknown> & { deleted_at: string })[];
    const inboxRows = db
      .prepare(
        "SELECT id, content, created_at, updated_at, converted_at, deleted_at FROM inbox_item WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC LIMIT ?",
      )
      .all(user.id, LIMIT) as unknown as (InboxRow & { deleted_at: string })[];

    const counts = countRows(user.id);
    return {
      items: {
        tasks: taskRows.map((t) => ({ ...taskOut(t), deletedAt: t.deleted_at ?? t.updated_at })),
        projects: projectRows.map((p) => ({ ...projectOut(p), deletedAt: p.deleted_at })),
        goals: goalRows.map((g) => ({ ...goalOut(g), deletedAt: g.deleted_at })),
        blocks: blockRows.map((b) => ({ ...blockOut(b), deletedAt: b.deleted_at })),
        inbox: inboxRows.map((i) => ({ ...inboxItemOut(i), deletedAt: i.deleted_at })),
      },
      counts: {
        tasks: counts.task,
        projects: counts.project,
        goals: counts.goal,
        blocks: counts.block,
        inbox: counts.inbox,
        total: TRASH_KINDS.reduce((sum, k) => sum + counts[k], 0),
      },
      limit: LIMIT,
    };
  });

  app.post("/api/v1/trash/:kind/:id/restore", async (req) => {
    const user = requireUser(req);
    const params = req.params as { kind: string; id: string };
    const kind = parseTrashKind(params.kind);
    const id = Number(params.id);
    if (!Number.isInteger(id) || id <= 0) throw new ApiError(404, "NOT_FOUND", "回收站项目不存在");
    const ts = nowIso();
    const projectAlive = (projectId: number | null | undefined) => {
      if (projectId === null || projectId === undefined) return null;
      const row = db
        .prepare("SELECT id FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
        .get(projectId, user.id);
      return row ? projectId : null;
    };

    switch (kind) {
      case "task": {
        const row = db
          .prepare("SELECT * FROM task WHERE id = ? AND user_id = ? AND status = 'archived'")
          .get(id, user.id) as TaskRow | undefined;
        if (!row) throw new ApiError(404, "NOT_FOUND", "任务不在回收站");
        db.prepare(
          `UPDATE task
              SET status = 'active', deleted_at = NULL, project_id = ?, effective_from = ?, updated_at = ?
            WHERE id = ? AND user_id = ?`,
        ).run(projectAlive(row.project_id), localDate(user.timezone), ts, id, user.id);
        materialize(user);
        break;
      }
      case "project": {
        const row = db
          .prepare("SELECT id, name FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL")
          .get(id, user.id) as { id: number; name: string } | undefined;
        if (!row) throw new ApiError(404, "NOT_FOUND", "项目不在回收站");
        const clash = db
          .prepare("SELECT id FROM project WHERE user_id = ? AND name = ? AND deleted_at IS NULL")
          .get(user.id, row.name);
        if (clash) {
          throw new ApiError(409, "NAME_CONFLICT", "已有同名项目，请先改名或彻底删除现有项目", "name");
        }
        db.prepare("UPDATE project SET deleted_at = NULL, updated_at = ? WHERE id = ? AND user_id = ?").run(
          ts,
          id,
          user.id,
        );
        break;
      }
      case "goal": {
        const row = db
          .prepare("SELECT * FROM goal WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL")
          .get(id, user.id) as Record<string, unknown> | undefined;
        if (!row) throw new ApiError(404, "NOT_FOUND", "目标不在回收站");
        db.prepare("UPDATE goal SET deleted_at = NULL, project_id = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
          projectAlive((row.project_id as number | null) ?? null),
          ts,
          id,
          user.id,
        );
        break;
      }
      case "block": {
        const row = db
          .prepare("SELECT * FROM time_block WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL")
          .get(id, user.id) as Record<string, unknown> | undefined;
        if (!row) throw new ApiError(404, "NOT_FOUND", "时间块不在回收站");
        assertBlockSlot(user.id, row.date as string, row.start_time as string, row.end_time as string, id);
        db.prepare(
          "UPDATE time_block SET deleted_at = NULL, project_id = ?, updated_at = ? WHERE id = ? AND user_id = ?",
        ).run(projectAlive((row.project_id as number | null) ?? null), ts, id, user.id);
        break;
      }
      case "inbox": {
        const info = db
          .prepare(
            "UPDATE inbox_item SET deleted_at = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL",
          )
          .run(ts, id, user.id);
        if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "速记不在回收站");
        break;
      }
    }
    bumpPlan(user.id);
    return { ok: true };
  });

  app.delete("/api/v1/trash/:kind/:id", async (req) => {
    const user = requireUser(req);
    const params = req.params as { kind: string; id: string };
    const kind = parseTrashKind(params.kind);
    const id = Number(params.id);
    if (!Number.isInteger(id) || id <= 0) throw new ApiError(404, "NOT_FOUND", "回收站项目不存在");
    switch (kind) {
      case "task": {
        const row = db
          .prepare("SELECT id FROM task WHERE id = ? AND user_id = ? AND status = 'archived'")
          .get(id, user.id);
        if (!row) throw new ApiError(404, "NOT_FOUND", "任务不在回收站");
        db.prepare("DELETE FROM task_subtask WHERE task_id = ? AND user_id = ?").run(id, user.id);
        db.prepare("DELETE FROM task_revision WHERE task_id = ? AND user_id = ?").run(id, user.id);
        db.prepare("DELETE FROM task_instance WHERE task_id = ? AND user_id = ?").run(id, user.id);
        db.prepare("DELETE FROM task WHERE id = ? AND user_id = ?").run(id, user.id);
        break;
      }
      case "project": {
        const row = db
          .prepare("SELECT id FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL")
          .get(id, user.id);
        if (!row) throw new ApiError(404, "NOT_FOUND", "项目不在回收站");
        const ts = nowIso();
        db.prepare("UPDATE task SET project_id = NULL, updated_at = ? WHERE project_id = ? AND user_id = ?").run(
          ts,
          id,
          user.id,
        );
        db.prepare("UPDATE goal SET project_id = NULL, updated_at = ? WHERE project_id = ? AND user_id = ?").run(
          ts,
          id,
          user.id,
        );
        db.prepare("UPDATE time_block SET project_id = NULL, updated_at = ? WHERE project_id = ? AND user_id = ?").run(
          ts,
          id,
          user.id,
        );
        db.prepare("DELETE FROM project WHERE id = ? AND user_id = ?").run(id, user.id);
        break;
      }
      case "goal": {
        const info = db
          .prepare("DELETE FROM goal WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL")
          .run(id, user.id);
        if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "目标不在回收站");
        break;
      }
      case "block": {
        const info = db
          .prepare("DELETE FROM time_block WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL")
          .run(id, user.id);
        if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "时间块不在回收站");
        break;
      }
      case "inbox": {
        const info = db
          .prepare("DELETE FROM inbox_item WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL")
          .run(id, user.id);
        if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "速记不在回收站");
        break;
      }
    }
    bumpPlan(user.id);
    return { ok: true };
  });

  app.post("/api/v1/trash/empty", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.confirm !== "清空回收站") {
      throw new ApiError(400, "CONFIRM_MISMATCH", "请输入「清空回收站」确认", "confirm");
    }
    const counts = countRows(user.id);
    const removed = { tasks: 0, instances: 0, projects: counts.project, goals: counts.goal, blocks: counts.block, inbox: counts.inbox };
    db.exec("BEGIN");
    try {
      removed.tasks = counts.task;
      removed.instances = (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM task_instance WHERE user_id = ? AND task_id IN (SELECT id FROM task WHERE user_id = ? AND status = 'archived')",
          )
          .get(user.id, user.id) as { n: number }
      ).n;
      db.prepare(
        "DELETE FROM task_subtask WHERE user_id = ? AND task_id IN (SELECT id FROM task WHERE user_id = ? AND status = 'archived')",
      ).run(user.id, user.id);
      db.prepare(
        "DELETE FROM task_revision WHERE user_id = ? AND task_id IN (SELECT id FROM task WHERE user_id = ? AND status = 'archived')",
      ).run(user.id, user.id);
      db.prepare(
        "DELETE FROM task_instance WHERE user_id = ? AND task_id IN (SELECT id FROM task WHERE user_id = ? AND status = 'archived')",
      ).run(user.id, user.id);
      db.prepare("DELETE FROM task WHERE user_id = ? AND status = 'archived'").run(user.id);
      db.prepare("DELETE FROM project WHERE user_id = ? AND deleted_at IS NOT NULL").run(user.id);
      db.prepare("DELETE FROM goal WHERE user_id = ? AND deleted_at IS NOT NULL").run(user.id);
      db.prepare("DELETE FROM time_block WHERE user_id = ? AND deleted_at IS NOT NULL").run(user.id);
      db.prepare("DELETE FROM inbox_item WHERE user_id = ? AND deleted_at IS NOT NULL").run(user.id);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    bumpPlan(user.id);
    return { ok: true, removed };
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

  function tagArg(v: unknown, field: string): string {
    const tag = typeof v === "string" ? v.trim().replace(/^#/, "") : "";
    if (!tag) throw bad("标签不能为空", field);
    if (tag.length > 12) throw bad("每个标签最多 12 个字", field);
    return tag;
  }

  /** 批量改名/删除标签：作用于当前用户所有未归档任务，保留其余标签并去重 */
  function rewriteTaskTags(userId: number, rewrite: (tags: string[]) => string[]): number {
    const rows = db
      .prepare("SELECT id, tags FROM task WHERE user_id = ? AND status <> 'archived' AND deleted_at IS NULL")
      .all(userId) as unknown as { id: number; tags: string }[];
    let updated = 0;
    const ts = nowIso();
    const stmt = db.prepare(
      "UPDATE task SET tags = ?, version = version + 1, updated_at = ? WHERE id = ? AND user_id = ?",
    );
    db.exec("BEGIN");
    try {
      for (const row of rows) {
        let parsed: string[] = [];
        try {
          const raw = JSON.parse(row.tags ?? "[]");
          if (Array.isArray(raw)) parsed = raw.filter((x): x is string => typeof x === "string");
        } catch {
          parsed = [];
        }
        const next: string[] = [];
        for (const t of rewrite(parsed)) {
          if (t && !next.includes(t)) next.push(t);
        }
        if (JSON.stringify(next) === JSON.stringify(parsed)) continue;
        stmt.run(JSON.stringify(next), ts, row.id, userId);
        updated++;
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    if (updated > 0) bumpPlan(userId);
    return updated;
  }

  app.post("/api/v1/tags/rename", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const from = tagArg(body.from, "from");
    const to = tagArg(body.to, "to");
    if (from === to) return { ok: true, updated: 0, from, to };
    const updated = rewriteTaskTags(user.id, (tags) => tags.map((t) => (t === from ? to : t)));
    return { ok: true, updated, from, to };
  });

  app.post("/api/v1/tags/delete", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = tagArg(body.name, "name");
    const updated = rewriteTaskTags(user.id, (tags) => tags.filter((t) => t !== name));
    return { ok: true, updated, name };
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

  // 日历视图按任意区间取实例；额外带上所有「被顺延/改期过且仍待办」的实例，
  // 客户端据此知道某天的那次发生已经挪走，不会再按循环规则补出幽灵项。
  app.get("/api/v1/calendar", async (req) => {
    const user = requireUser(req);
    const q = req.query as Record<string, string | undefined>;
    const from = dateStr(q.from, "from");
    const to = dateStr(q.to, "to");
    const span = diffDays(from, to);
    if (span < 0 || span > 62) throw bad("日历范围要在 0–62 天内", "from");
    const today = localDate(user.timezone);
    materialize(user);
    const rows = db
      .prepare(
        `SELECT i.*, t.title AS task_title, t.kind AS kind, t.rrule AS rrule, t.remind_max AS remind_max,
                p.id AS project_id, p.name AS project_name, p.color AS project_color
           FROM task_instance i
           JOIN task t ON t.id = i.task_id
           LEFT JOIN project p ON p.id = t.project_id
          WHERE i.user_id = ?
            AND (i.due_date BETWEEN ? AND ?
                 OR (i.status = 'pending' AND i.moved_from IS NOT NULL))
          ORDER BY i.due_date, i.due_at`,
      )
      .all(user.id, from, to) as unknown as JoinedInstance[];
    const externalFeeds = db
      .prepare("SELECT id, name, color, events FROM external_calendar WHERE user_id = ? AND enabled = 1 ORDER BY id")
      .all(user.id) as unknown as { id: number; name: string; color: string; events: string }[];
    return {
      from,
      to,
      today,
      planVersion: planVersion(user.id),
      items: rows.map(instanceOut),
      blocks: blocksInRange(user.id, from, to).map(blockOut),
      externalEvents: expandExternalCalendarEvents(externalFeeds, from, to, user.timezone),
      externalCalendars: externalFeeds.map((f) => ({ id: f.id, name: f.name, color: f.color })),
    };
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
    const events: { event: "task.completed" | "task.skipped"; data: Record<string, unknown> }[] = [];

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
          events.push({
            event: "task.completed",
            data: {
              instanceId: id,
              taskId: inst.task_id,
              title: inst.title_snapshot || inst.task_title,
              dueDate: inst.due_date,
              doneAt: ts,
              projectName: inst.project_name,
            },
          });
        } else if (action === "skip") {
          db.prepare(
            "UPDATE task_instance SET status = 'skipped', skip_reason = 'user', acted_kind = 'skip' WHERE id = ?",
          ).run(id);
          affected += 1;
          events.push({
            event: "task.skipped",
            data: {
              instanceId: id,
              taskId: inst.task_id,
              title: inst.title_snapshot || inst.task_title,
              dueDate: inst.due_date,
              reason: "user",
              skippedAt: ts,
            },
          });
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
    for (const ev of events) dispatchWebhookEvent(user.id, ev.event, ev.data);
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
    const base = {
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
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    if (q.claim === "1") {
      const slot = typeof q.slot === "string" ? q.slot : "default";
      const deferred = q.deferred === "1" || q.deferred === "true";
      const claim = claimReminder(
        user.id,
        deviceIdOf(user),
        id,
        slot,
        deferred,
        inst.title_snapshot || inst.task_title,
      );
      return { ...base, ...claim };
    }
    return base;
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
        if (via === "notification") {
          logReminderEvent(user.id, {
            instanceId: id,
            title: inst.title_snapshot || inst.task_title,
            deviceId: deviceIdOf(user),
            event: "action",
            detail: "mute",
          });
        }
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
        logReminderEvent(user.id, {
          instanceId: id,
          title: inst.title_snapshot || inst.task_title,
          deviceId: deviceIdOf(user),
          event: "fired",
          detail: kind,
        });
        // 计数变了要让其他设备跟着刷新（否则界面上「已提醒 N 次」一直不动）
        bumpPlan(user.id);
        return { ...instanceOut(instanceById(id, user.id)!), remindersLeft: Math.max(0, max - next) };
      }
      default:
        throw new ApiError(404, "NOT_FOUND", "没有这个操作");
    }

    bumpPlan(user.id);
    const updated = instanceById(id, user.id)!;
    if (via === "notification" && ["done", "skip", "snooze"].includes(action)) {
      const detail =
        action === "snooze" && typeof body.minutes === "number" ? `snooze ${body.minutes}分钟` : action;
      logReminderEvent(user.id, {
        instanceId: id,
        title: updated.title_snapshot || updated.task_title,
        deviceId: deviceIdOf(user),
        event: "action",
        detail,
      });
    }
    if (action === "done" && inst.status !== "done") {
      dispatchWebhookEvent(user.id, "task.completed", {
        instanceId: updated.id,
        taskId: updated.task_id,
        title: updated.title_snapshot || updated.task_title,
        dueDate: updated.due_date,
        doneAt: updated.done_at,
        projectName: updated.project_name,
      });
    } else if (action === "skip" && inst.status !== "skipped") {
      dispatchWebhookEvent(user.id, "task.skipped", {
        instanceId: updated.id,
        taskId: updated.task_id,
        title: updated.title_snapshot || updated.task_title,
        dueDate: updated.due_date,
        reason: updated.skip_reason,
        skippedAt: nowIso(),
      });
    }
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
    const updated = instanceById(id, user.id)!;
    if (body.via === "notification") {
      logReminderEvent(user.id, {
        instanceId: id,
        title: updated.title_snapshot || updated.task_title,
        deviceId: deviceIdOf(user),
        event: "action",
        detail: "tomorrow",
      });
    }
    return instanceOut(updated);
  });

  // ---------- 提醒排障 ----------
  app.get("/api/v1/reminders/diagnostics", async (req) => {
    const user = requireUser(req);
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const limit = Math.min(200, Math.max(10, Number(q.limit ?? 80) || 80));
    const settings = getSettings(user.id);
    const policy = getReminderPolicy(user.id, user.timezone, settings);
    const devices = db
      .prepare(
        `SELECT id, name, platform, is_primary, last_seen_at
           FROM device
          WHERE user_id = ? AND revoked_at IS NULL
          ORDER BY (is_primary = 1) DESC, id`,
      )
      .all(user.id) as unknown as {
      id: number;
      name: string;
      platform: string;
      is_primary: number;
      last_seen_at: string | null;
    }[];
    const eventRows = db
      .prepare(
        `SELECT id, instance_id, task_title, device_id, device_name, event, detail, created_at
           FROM reminder_event
          WHERE user_id = ?
          ORDER BY id DESC
          LIMIT ?`,
      )
      .all(user.id, limit) as unknown as {
      id: number;
      instance_id: number | null;
      task_title: string | null;
      device_id: number | null;
      device_name: string | null;
      event: string;
      detail: string | null;
      created_at: string;
    }[];
    const countRows = db
      .prepare(
        `SELECT event, COUNT(*) AS n
           FROM reminder_event
          WHERE user_id = ? AND created_at >= ?
          GROUP BY event`,
      )
      .all(user.id, new Date(Date.now() - 24 * 3600_000).toISOString()) as unknown as {
      event: string;
      n: number;
    }[];
    const counts24h: Record<string, number> = {};
    for (const r of countRows) counts24h[r.event] = Number(r.n);
    return {
      serverTime: nowIso(),
      policy,
      devices: devices.map((d) => ({
        id: d.id,
        name: d.name,
        platform: d.platform,
        isPrimary: d.is_primary === 1,
        lastSeenAt: d.last_seen_at,
      })),
      events: eventRows.map((e) => ({
        id: e.id,
        instanceId: e.instance_id,
        taskTitle: e.task_title,
        deviceId: e.device_id,
        deviceName: e.device_name,
        event: e.event,
        detail: e.detail,
        createdAt: e.created_at,
      })),
      counts24h,
    };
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
        reminderPolicy: getReminderPolicy(user.id, user.timezone, settings),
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
    const likeTaskRows = () =>
      db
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
    let taskRows: (TaskRow & { project_name: string | null })[];
    if ([...q].length >= 3) {
      try {
        const ftsQuery = `"${q.replace(/"/g, '""')}"`;
        taskRows = db
          .prepare(
            `SELECT t.*, p.name AS project_name
               FROM task t
               LEFT JOIN project p ON p.id = t.project_id
              WHERE t.user_id = ?
                AND (t.id IN (SELECT rowid FROM task_fts WHERE task_fts MATCH ?)
                     OR p.name LIKE ? ESCAPE '\\')
              ORDER BY (t.status = 'archived'), t.updated_at DESC
              LIMIT 20`,
          )
          .all(user.id, ftsQuery, like) as unknown as (TaskRow & { project_name: string | null })[];
      } catch {
        // 极老 SQLite 不支持 FTS5 trigram 时退回 LIKE
        taskRows = likeTaskRows();
      }
    } else {
      taskRows = likeTaskRows();
    }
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

    const focusStartUtc = zonedToUtc(from, "00:00", user.timezone);
    const focusEndUtc = zonedToUtc(addDays(today, 1), "00:00", user.timezone);
    const focus = db
      .prepare(
        `SELECT COALESCE(SUM(duration_seconds), 0) AS seconds, COUNT(*) AS n
           FROM focus_session
          WHERE user_id = ? AND started_at >= ? AND started_at < ?`,
      )
      .get(user.id, focusStartUtc, focusEndUtc) as { seconds: number; n: number };
    const focusRows = db
      .prepare(
        `SELECT started_at, duration_seconds FROM focus_session
          WHERE user_id = ? AND started_at >= ? AND started_at < ?
          LIMIT 20000`,
      )
      .all(user.id, focusStartUtc, focusEndUtc) as unknown as {
      started_at: string;
      duration_seconds: number;
    }[];
    const focusDayMap = new Map<string, { seconds: number; sessions: number }>();
    for (const r of focusRows) {
      const date = localDate(user.timezone, new Date(r.started_at));
      const cur = focusDayMap.get(date) ?? { seconds: 0, sessions: 0 };
      cur.seconds += Number(r.duration_seconds ?? 0);
      cur.sessions += 1;
      focusDayMap.set(date, cur);
    }
    const focusDaily = daily.map((d) => ({
      date: d.date,
      seconds: focusDayMap.get(d.date)?.seconds ?? 0,
      sessions: focusDayMap.get(d.date)?.sessions ?? 0,
    }));

    // 每日规划 / 收尾统计
    const planRows = db
      .prepare(
        "SELECT * FROM daily_plan WHERE user_id = ? AND date BETWEEN ? AND ? ORDER BY date",
      )
      .all(user.id, from, today) as unknown as Record<string, unknown>[];
    const plans = planRows.map(dailyPlanOut);
    const closedDays = new Set(plans.filter((p) => !!p.shutdownAt).map((p) => p.date));
    let shutdownStreak = 0;
    for (let i = 0; i < days; i++) {
      const d = addDays(today, -i);
      if (closedDays.has(d)) shutdownStreak++;
      else if (i === 0) continue;
      else break;
    }
    const doneInstances = db
      .prepare(
        "SELECT task_id, due_date FROM task_instance WHERE user_id = ? AND status = 'done' AND due_date BETWEEN ? AND ?",
      )
      .all(user.id, from, today) as unknown as { task_id: number; due_date: string }[];
    const doneInstanceSet = new Set(doneInstances.map((r) => `${r.task_id}@${r.due_date}`));
    let focusPlanTotal = 0;
    let focusPlanDone = 0;
    for (const p of plans) {
      for (const id of p.focusTaskIds) {
        focusPlanTotal += 1;
        if (doneInstanceSet.has(`${id}@${p.date}`)) focusPlanDone += 1;
      }
    }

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
      focusSeconds: Number(focus.seconds ?? 0),
      focusSessions: Number(focus.n ?? 0),
      focusDaily,
      planStats: {
        plannedDays: plans.filter((p) => !!p.plannedAt).length,
        shutdownDays: plans.filter((p) => !!p.shutdownAt).length,
        shutdownStreak,
        focusPlanTotal,
        focusPlanDone,
        focusPlanRate: focusPlanTotal > 0 ? Math.round((focusPlanDone / focusPlanTotal) * 100) : 0,
      },
      activeTasks: (
        db.prepare("SELECT COUNT(*) AS n FROM task WHERE user_id = ? AND status = 'active'").get(user.id) as { n: number }
      ).n,
      archived: (
        db.prepare("SELECT COUNT(*) AS n FROM task WHERE user_id = ? AND status = 'archived'").get(user.id) as { n: number }
      ).n,
    };
  });

  // ---------- 专注计时 / 耗时记录 ----------
  app.post("/api/v1/focus/sessions", async (req, reply) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const mode = body.mode;
    if (mode !== "pomodoro" && mode !== "stopwatch") {
      throw bad("专注模式只能是 pomodoro 或 stopwatch", "mode");
    }
    const durationRaw = Number(body.durationSeconds);
    if (!Number.isInteger(durationRaw) || durationRaw < 1 || durationRaw > 86400) {
      throw bad("专注时长要在 1–86400 秒之间", "durationSeconds");
    }
    let targetMinutes: number | null = null;
    if (mode === "pomodoro") {
      const t = body.targetMinutes === undefined || body.targetMinutes === null ? 25 : Number(body.targetMinutes);
      if (!Number.isInteger(t) || t < 1 || t > 180) throw bad("番茄钟时长要在 1–180 分钟之间", "targetMinutes");
      targetMinutes = t;
    }
    const startedDate = new Date(typeof body.startedAt === "string" ? body.startedAt : "");
    const endedDate = new Date(typeof body.endedAt === "string" ? body.endedAt : "");
    if (Number.isNaN(startedDate.getTime())) throw bad("开始时间格式不对", "startedAt");
    if (Number.isNaN(endedDate.getTime())) throw bad("结束时间格式不对", "endedAt");
    if (endedDate.getTime() < startedDate.getTime()) throw bad("结束时间不能早于开始时间", "endedAt");

    let taskId: number | null = null;
    let title = "";
    if (body.taskId !== undefined && body.taskId !== null && body.taskId !== "") {
      const id = Number(body.taskId);
      if (!Number.isInteger(id) || id <= 0) throw bad("任务不合法", "taskId");
      const task = db.prepare("SELECT id, title FROM task WHERE id = ? AND user_id = ?").get(id, user.id) as
        | { id: number; title: string }
        | undefined;
      if (!task) throw bad("关联的任务不存在", "taskId");
      taskId = task.id;
      title = task.title;
    } else {
      title = typeof body.title === "string" ? body.title.trim().slice(0, 80) : "";
      if (!title) title = "自由专注";
    }
    const ts = nowIso();
    const info = db
      .prepare(
        `INSERT INTO focus_session(user_id, task_id, title, mode, target_minutes, started_at, ended_at, duration_seconds, created_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        user.id,
        taskId,
        title,
        mode,
        targetMinutes,
        startedDate.toISOString(),
        endedDate.toISOString(),
        durationRaw,
        ts,
      );
    const row = db.prepare("SELECT * FROM focus_session WHERE id = ?").get(Number(info.lastInsertRowid)) as unknown as Record<
      string,
      unknown
    >;
    return reply.status(201).send(focusSessionOut(row));
  });

  app.get("/api/v1/focus/sessions", async (req) => {
    const user = requireUser(req);
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const today = localDate(user.timezone);
    const from = q.from ? dateStr(q.from, "from") : today;
    const to = q.to ? dateStr(q.to, "to") : today;
    const span = diffDays(from, to);
    if (span < 0 || span > 366) throw bad("专注记录范围要在 0–366 天内", "from");
    const startUtc = zonedToUtc(from, "00:00", user.timezone);
    const endUtc = zonedToUtc(addDays(to, 1), "00:00", user.timezone);
    const totals = db
      .prepare(
        `SELECT COALESCE(SUM(duration_seconds), 0) AS seconds, COUNT(*) AS n
           FROM focus_session
          WHERE user_id = ? AND started_at >= ? AND started_at < ?`,
      )
      .get(user.id, startUtc, endUtc) as { seconds: number; n: number };
    const rows = db
      .prepare(
        `SELECT * FROM focus_session
          WHERE user_id = ? AND started_at >= ? AND started_at < ?
          ORDER BY started_at DESC
          LIMIT 500`,
      )
      .all(user.id, startUtc, endUtc) as unknown as Record<string, unknown>[];
    const sessions = rows.map(focusSessionOut);
    const byTaskMap = new Map<number, { taskId: number; title: string; seconds: number; sessions: number }>();
    for (const s of sessions) {
      if (s.taskId === null) continue;
      const cur = byTaskMap.get(s.taskId) ?? {
        taskId: s.taskId,
        title: s.title,
        seconds: 0,
        sessions: 0,
      };
      cur.seconds += s.durationSeconds;
      cur.sessions += 1;
      byTaskMap.set(s.taskId, cur);
    }
    return {
      from,
      to,
      today,
      totalSeconds: Number(totals.seconds ?? 0),
      totalSessions: Number(totals.n ?? 0),
      sessions,
      byTask: [...byTaskMap.values()].sort((a, b) => b.seconds - a.seconds),
    };
  });

  // ---------- 周 / 月复盘报告 ----------
  app.get("/api/v1/review", async (req) => {
    const user = requireUser(req);
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const from = dateStr(q.from, "from");
    const to = dateStr(q.to, "to");
    const span = diffDays(from, to);
    if (span < 0 || span > 366) throw bad("复盘范围要在 0–366 天内", "from");
    const days = span + 1;
    const today = localDate(user.timezone);

    const rows = db
      .prepare(
        `SELECT i.id, i.task_id, i.due_date, i.due_at, i.status, i.done_at, i.done_by, i.skip_reason,
                i.moved_from, i.is_overridden, i.title_snapshot,
                t.title AS task_title, t.kind AS kind, t.rrule AS rrule, t.status AS task_status,
                p.id AS project_id, p.name AS project_name, p.color AS project_color
           FROM task_instance i
           JOIN task t ON t.id = i.task_id
           LEFT JOIN project p ON p.id = t.project_id
          WHERE i.user_id = ? AND i.due_date BETWEEN ? AND ?
          ORDER BY i.due_date, i.due_at`,
      )
      .all(user.id, from, to) as unknown as (JoinedInstance & { task_status: string })[];

    const dailyMap = new Map<string, { date: string; total: number; done: number; skipped: number; pending: number }>();
    for (let i = 0; i < days; i++) {
      const date = addDays(from, i);
      dailyMap.set(date, { date, total: 0, done: 0, skipped: 0, pending: 0 });
    }
    const projectCount = new Map<number, { name: string; color: string; done: number }>();
    const habitRows = new Map<
      number,
      { taskId: number; title: string; occurrences: { date: string; status: string }[] }
    >();
    const completions: {
      id: number;
      title: string;
      dueDate: string;
      dueAt: string;
      doneAt: string | null;
      projectName: string | null;
      projectColor: string | null;
      repeatLabel: string;
    }[] = [];

    let doneTotal = 0;
    let skippedTotal = 0;
    let onTime = 0;

    for (const r of rows) {
      const day = dailyMap.get(r.due_date);
      if (day) day.total += 1;
      if (r.status === "done") {
        if (day) day.done += 1;
        doneTotal += 1;
        if (r.done_at && new Date(r.done_at).getTime() <= new Date(r.due_at).getTime()) onTime += 1;
        const key = r.project_id ?? 0;
        const rec = projectCount.get(key) ?? {
          name: r.project_name ?? "收件箱",
          color: r.project_color ?? "#94a3b8",
          done: 0,
        };
        rec.done += 1;
        projectCount.set(key, rec);
        completions.push({
          id: r.id,
          title: r.title_snapshot || r.task_title,
          dueDate: r.due_date,
          dueAt: r.due_at,
          doneAt: r.done_at,
          projectName: r.project_name,
          projectColor: r.project_color,
          repeatLabel: repeatLabel(r.kind, r.rrule),
        });
      } else if (r.status === "skipped") {
        if (day) day.skipped += 1;
        skippedTotal += 1;
      }
      if (r.kind === "recurring" && r.task_status !== "archived") {
        let habit = habitRows.get(r.task_id);
        if (!habit) {
          habit = { taskId: r.task_id, title: r.title_snapshot || r.task_title, occurrences: [] };
          habitRows.set(r.task_id, habit);
        }
        habit.occurrences.push({ date: r.due_date, status: r.status });
      }
    }
    for (const day of dailyMap.values()) day.pending = day.total - day.done - day.skipped;
    const daily = [...dailyMap.values()];
    const byProject = [...projectCount.values()].sort((a, b) => b.done - a.done);

    const habits = [...habitRows.values()]
      .map((h) => {
        const occ = [...h.occurrences].sort((a, b) => a.date.localeCompare(b.date));
        const total = occ.length;
        const done = occ.filter((o) => o.status === "done").length;
        const skipped = occ.filter((o) => o.status === "skipped").length;
        let bestStreak = 0;
        let run = 0;
        for (const o of occ) {
          if (o.status === "done") {
            run += 1;
            if (run > bestStreak) bestStreak = run;
          } else {
            run = 0;
          }
        }
        let currentStreak = 0;
        for (let i = occ.length - 1; i >= 0; i--) {
          const o = occ[i];
          if (o.date > today) continue;
          if (o.date === today && o.status === "pending") continue;
          if (o.status === "done") currentStreak += 1;
          else break;
        }
        return {
          taskId: h.taskId,
          title: h.title,
          total,
          done,
          skipped,
          rate: total > 0 ? Math.round((done / total) * 100) : 0,
          bestStreak,
          currentStreak,
        };
      })
      .sort((a, b) => b.done - a.done || b.total - a.total || a.title.localeCompare(b.title))
      .slice(0, 30);

    const goalRows = db
      .prepare(
        `SELECT g.*, p.name AS project_name, p.color AS project_color
           FROM goal g
           LEFT JOIN project p ON p.id = g.project_id
          WHERE g.user_id = ? AND g.deleted_at IS NULL
          ORDER BY (g.status = 'done'), g.sort, g.id`,
      )
      .all(user.id) as unknown as Record<string, unknown>[];
    const goals = goalRows.map((g) => ({
      ...goalOut(g),
      projectName: (g.project_name as string) ?? null,
      projectColor: (g.project_color as string) ?? null,
    }));

    const doneDays = new Set(daily.filter((d) => d.done > 0).map((d) => d.date));
    let streak = 0;
    for (let i = 0; i < days; i++) {
      const d = addDays(today, -i);
      if (doneDays.has(d)) streak += 1;
      else if (i === 0) continue;
      else break;
    }
    const total = rows.length;
    const onTimeRate = doneTotal > 0 ? Math.round((onTime / doneTotal) * 100) : 0;
    const activeDays = daily.filter((d) => d.done > 0).length;

    // 复盘：专注投入（按日 / 项目 / 任务）
    const focusStartUtc = zonedToUtc(from, "00:00", user.timezone);
    const focusEndUtc = zonedToUtc(addDays(to, 1), "00:00", user.timezone);
    const focusRows = db
      .prepare(
        `SELECT f.started_at, f.duration_seconds, f.task_id, f.title,
                t.title AS current_task_title,
                p.id AS project_id, p.name AS project_name, p.color AS project_color
           FROM focus_session f
           LEFT JOIN task t ON t.id = f.task_id
           LEFT JOIN project p ON p.id = t.project_id
          WHERE f.user_id = ? AND f.started_at >= ? AND f.started_at < ?
          ORDER BY f.started_at`,
      )
      .all(user.id, focusStartUtc, focusEndUtc) as unknown as {
      started_at: string;
      duration_seconds: number;
      task_id: number | null;
      title: string;
      current_task_title: string | null;
      project_id: number | null;
      project_name: string | null;
      project_color: string | null;
    }[];
    const focusDayMap = new Map<string, { seconds: number; sessions: number }>();
    const focusProjectMap = new Map<
      string,
      { projectId: number | null; name: string; color: string; seconds: number; sessions: number }
    >();
    const focusTaskMap = new Map<number, { taskId: number; title: string; seconds: number; sessions: number }>();
    let focusTotalSeconds = 0;
    for (const r of focusRows) {
      const seconds = Number(r.duration_seconds ?? 0);
      focusTotalSeconds += seconds;
      const day = localDate(user.timezone, new Date(r.started_at));
      const d = focusDayMap.get(day) ?? { seconds: 0, sessions: 0 };
      d.seconds += seconds;
      d.sessions += 1;
      focusDayMap.set(day, d);
      const pKey = r.project_id !== null ? `p:${r.project_id}` : `x:${r.task_id !== null ? "inbox" : "free"}`;
      const pName =
        r.project_id !== null ? (r.project_name ?? "项目") : r.task_id !== null ? "收件箱" : "自由专注";
      const pColor = r.project_id !== null ? (r.project_color ?? "#94a3b8") : r.task_id !== null ? "#64748b" : "#94a3b8";
      const pRec = focusProjectMap.get(pKey) ?? {
        projectId: r.project_id,
        name: pName,
        color: pColor,
        seconds: 0,
        sessions: 0,
      };
      pRec.seconds += seconds;
      pRec.sessions += 1;
      focusProjectMap.set(pKey, pRec);
      if (r.task_id !== null) {
        const tRec = focusTaskMap.get(r.task_id) ?? {
          taskId: r.task_id,
          title: r.current_task_title ?? r.title,
          seconds: 0,
          sessions: 0,
        };
        tRec.seconds += seconds;
        tRec.sessions += 1;
        focusTaskMap.set(r.task_id, tRec);
      }
    }
    const focus = {
      totalSeconds: focusTotalSeconds,
      sessions: focusRows.length,
      byDay: daily.map((d) => ({
        date: d.date,
        seconds: focusDayMap.get(d.date)?.seconds ?? 0,
        sessions: focusDayMap.get(d.date)?.sessions ?? 0,
      })),
      byProject: [...focusProjectMap.values()].sort((a, b) => b.seconds - a.seconds),
      byTask: [...focusTaskMap.values()].sort((a, b) => b.seconds - a.seconds).slice(0, 20),
    };

    // 复盘：每日规划 / 收尾记录与重点任务完成情况
    const planRows = db
      .prepare(
        "SELECT * FROM daily_plan WHERE user_id = ? AND date BETWEEN ? AND ? ORDER BY date",
      )
      .all(user.id, from, to) as unknown as Record<string, unknown>[];
    const doneByDate = new Map<string, Set<number>>();
    for (const r of rows) {
      if (r.status !== "done") continue;
      const set = doneByDate.get(r.due_date) ?? new Set<number>();
      set.add(r.task_id);
      doneByDate.set(r.due_date, set);
    }
    const planningItems = planRows.map(dailyPlanOut).map((p) => {
      const doneSet = doneByDate.get(p.date) ?? new Set<number>();
      const focusDone = p.focusTaskIds.filter((id) => doneSet.has(id)).length;
      return {
        ...p,
        focusTotal: p.focusTaskIds.length,
        focusDone,
      };
    });
    const plannedDays = planningItems.filter((p) => !!p.plannedAt).length;
    const shutdownDays = planningItems.filter((p) => !!p.shutdownAt).length;
    const planFocusTotal = planningItems.reduce((n, p) => n + p.focusTotal, 0);
    const planFocusDone = planningItems.reduce((n, p) => n + p.focusDone, 0);
    const planning = {
      plannedDays,
      shutdownDays,
      focusTotal: planFocusTotal,
      focusDone: planFocusDone,
      focusRate: planFocusTotal > 0 ? Math.round((planFocusDone / planFocusTotal) * 100) : 0,
      items: planningItems,
    };

    const clean = (s: string) => s.replace(/\s+/g, " ").trim();
    const cell = (s: string) => clean(s).replace(/\|/g, "\\|");
    const numLabel = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));
    const valueLabel = (current: number, target: number, unit: string) => {
      const suffix = unit ? ` ${unit}` : "";
      return `${numLabel(current)} / ${numLabel(target)}${suffix}`;
    };
    const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    const weekdayOf = (key: string) => {
      const [y, m, d] = key.split("-").map(Number);
      return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    };

    const md: string[] = [];
    md.push(`# eToe 复盘报告（${from} ~ ${to}）`);
    md.push("");
    md.push(`- 区间天数：${days} 天`);
    md.push(`- 共安排 ${total} 条，完成 ${doneTotal} 条，跳过 ${skippedTotal} 条，未完成 ${total - doneTotal - skippedTotal} 条`);
    md.push(`- 按时完成率：${onTimeRate}%（${onTime}/${doneTotal}）`);
    md.push(`- 有完成记录的天数：${activeDays}/${days}，当前连续完成天数：${streak}`);
    md.push(`- 专注投入：${focusDurationText(focus.totalSeconds)}（${focus.sessions} 次）`);
    md.push(
      `- 每日规划：规划 ${planning.plannedDays} 天，收尾 ${planning.shutdownDays} 天，重点任务完成 ${planning.focusDone}/${planning.focusTotal}${
        planning.focusTotal > 0 ? `（${planning.focusRate}%）` : ""
      }`,
    );
    md.push("");
    md.push("## 每日记录");
    md.push("");
    md.push("| 日期 | 星期 | 安排 | 完成 | 跳过 | 未完成 |");
    md.push("|---|---|---|---|---|---|");
    for (const d of daily) {
      md.push(`| ${d.date} | ${weekdayOf(d.date)} | ${d.total} | ${d.done} | ${d.skipped} | ${d.pending} |`);
    }
    md.push("");
    md.push("## 专注投入");
    md.push("");
    if (focus.sessions === 0) md.push("本区间没有专注记录。");
    else {
      md.push(`- 总专注：${focusDurationText(focus.totalSeconds)}（${focus.sessions} 次）`);
      md.push("");
      md.push("### 按项目");
      md.push("");
      for (const p of focus.byProject) {
        md.push(`- ${clean(p.name)}：${focusDurationText(p.seconds)}（${p.sessions} 次）`);
      }
      if (focus.byTask.length > 0) {
        md.push("");
        md.push("### 重点任务");
        md.push("");
        for (const t of focus.byTask) {
          md.push(`- ${clean(t.title)}：${focusDurationText(t.seconds)}（${t.sessions} 次）`);
        }
      }
    }
    md.push("");
    md.push("## 每日规划与收尾");
    md.push("");
    if (planning.items.length === 0) md.push("本区间没有每日规划记录。");
    else {
      for (const p of planning.items) {
        const status = p.plannedAt ? "已规划" : "未规划";
        const shut = p.shutdownAt ? "已收尾" : "未收尾";
        const note = p.planNote ? ` · 意图：${clean(p.planNote).slice(0, 80)}` : "";
        const shutNote = p.shutdownNote ? ` · 收尾：${clean(p.shutdownNote).slice(0, 120)}` : "";
        md.push(
          `- ${p.date} · ${status} · ${shut} · 重点 ${p.focusDone}/${p.focusTotal}${note}${shutNote}`,
        );
      }
    }
    md.push("");
    md.push("## 项目分布");
    md.push("");
    if (byProject.length === 0) md.push("本区间没有已完成的项目记录。");
    else for (const p of byProject) md.push(`- ${clean(p.name)}：${p.done} 件`);
    md.push("");
    md.push("## 目标任务");
    md.push("");
    if (goals.length === 0) md.push("还没有设定目标。");
    else {
      for (const g of goals) {
        const mark = g.status === "done" ? "x" : " ";
        const due = g.status === "done" ? `已完成` : g.dueDate ? `截止 ${g.dueDate}` : "未设截止日期";
        const proj = g.projectName ? ` · ${clean(g.projectName)}` : "";
        md.push(`- [${mark}] ${clean(g.title)}：${valueLabel(g.currentValue, g.targetValue, g.unit)}（${due}${proj}）`);
      }
    }
    md.push("");
    md.push("## 习惯 / 循环任务");
    md.push("");
    if (habits.length === 0) md.push("本区间没有循环任务记录。");
    else {
      md.push("| 任务 | 完成/安排 | 完成率 | 最长连续 | 当前连续 |");
      md.push("|---|---|---|---|---|");
      for (const h of habits) {
        md.push(`| ${cell(h.title)} | ${h.done}/${h.total} | ${h.rate}% | ${h.bestStreak} | ${h.currentStreak} |`);
      }
    }
    md.push("");
    md.push("## 完成清单");
    md.push("");
    if (completions.length === 0) md.push("本区间没有完成记录。");
    else {
      for (const c of completions) {
        const proj = c.projectName ? `（${clean(c.projectName)}）` : "";
        md.push(`- ${c.dueDate} ${clean(c.title)}${proj}`);
      }
    }

    return {
      from,
      to,
      days,
      generatedAt: nowIso(),
      summary: {
        total,
        done: doneTotal,
        skipped: skippedTotal,
        pending: total - doneTotal - skippedTotal,
        onTime,
        onTimeRate,
        activeDays,
        streak,
      },
      daily,
      byProject,
      habits,
      goals,
      completions,
      focus,
      planning,
      markdown: md.join("\n") + "\n",
    };
  });

  // ---------- 日历订阅与导出 iCalendar ----------
  function icsUtc(iso: string): string {
    return iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  }

  function buildIcsForUser(user: UserRow): string {
    const tasks = db
      .prepare("SELECT * FROM task WHERE user_id = ? AND status = 'active' AND deleted_at IS NULL ORDER BY id")
      .all(user.id) as unknown as TaskRow[];
    const blocks = db
      .prepare(
        `SELECT b.*, p.name AS project_name
           FROM time_block b
           LEFT JOIN project p ON p.id = b.project_id
          WHERE b.user_id = ? AND b.deleted_at IS NULL
          ORDER BY b.date, b.start_time, b.id`,
      )
      .all(user.id) as unknown as {
      id: number;
      title: string;
      notes: string | null;
      date: string;
      start_time: string;
      end_time: string;
      project_name: string | null;
    }[];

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
        lines.push(`DTSTART:${icsUtc(utc)}`);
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
        if (rrule.until) {
          if (t.due_time) {
            // 定时事件按 RFC 用 UTC DATE-TIME；全天事件用 DATE
            parts.push(`UNTIL=${icsUtc(zonedToUtc(rrule.until, t.due_time, user.timezone))}`);
          } else {
            parts.push(`UNTIL=${rrule.until.replace(/-/g, "")}`);
          }
        }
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

    for (const b of blocks) {
      lines.push("BEGIN:VEVENT");
      lines.push(`UID:etoe-block-${b.id}@etoe`);
      lines.push(`DTSTAMP:${stamp}`);
      lines.push(`DTSTART:${icsUtc(zonedToUtc(b.date, b.start_time, user.timezone))}`);
      const blockEndDate = b.end_time < b.start_time ? addDays(b.date, 1) : b.date;
      lines.push(`DTEND:${icsUtc(zonedToUtc(blockEndDate, b.end_time, user.timezone))}`);
      lines.push(`SUMMARY:${icsEscape(b.title)}`);
      const desc = [b.notes?.trim(), b.project_name ? `#${b.project_name}` : ""].filter(Boolean).join(" ");
      if (desc) lines.push(`DESCRIPTION:${icsEscape(desc)}`);
      lines.push("TRANSP:OPAQUE");
      lines.push("END:VEVENT");
    }

    lines.push("END:VCALENDAR");
    return lines.join("\r\n") + "\r\n";
  }

  app.get("/api/v1/calendar-subscription", async (req) => {
    const user = requireUser(req);
    const row = db
      .prepare("SELECT token, created_at, updated_at, last_accessed_at FROM calendar_subscription WHERE user_id = ?")
      .get(user.id) as
      | { token: string; created_at: string; updated_at: string; last_accessed_at: string | null }
      | undefined;
    return {
      url: row ? `/api/v1/calendar.ics?token=${encodeURIComponent(row.token)}` : null,
      createdAt: row?.created_at ?? null,
      lastAccessedAt: row?.last_accessed_at ?? null,
    };
  });

  app.post("/api/v1/calendar-subscription", async (req) => {
    const user = requireUser(req);
    const token = "cal_" + newToken();
    const ts = nowIso();
    db.prepare(
      `INSERT INTO calendar_subscription(user_id, token, created_at, updated_at, last_accessed_at)
       VALUES(?,?,?,?,NULL)
       ON CONFLICT(user_id) DO UPDATE SET
         token = excluded.token,
         created_at = excluded.created_at,
         updated_at = excluded.updated_at,
         last_accessed_at = NULL`,
    ).run(user.id, token, ts, ts);
    return {
      url: `/api/v1/calendar.ics?token=${encodeURIComponent(token)}`,
      createdAt: ts,
      lastAccessedAt: null,
    };
  });

  app.delete("/api/v1/calendar-subscription", async (req) => {
    const user = requireUser(req);
    db.prepare("DELETE FROM calendar_subscription WHERE user_id = ?").run(user.id);
    return { ok: true };
  });

  app.get("/api/v1/calendar.ics", async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const token = typeof q.token === "string" ? q.token.trim() : "";
    if (!token) throw new ApiError(401, "UNAUTHENTICATED", "缺少订阅令牌");
    const user = db
      .prepare(
        `SELECT u.*, c.last_accessed_at AS sub_last_accessed_at
           FROM calendar_subscription c JOIN user u ON u.id = c.user_id
          WHERE c.token = ?`,
      )
      .get(token) as unknown as (UserRow & { sub_last_accessed_at: string | null }) | undefined;
    if (!user) throw new ApiError(401, "UNAUTHENTICATED", "订阅地址无效或已停用");
    if (user.status === "disabled") throw new ApiError(403, "ACCOUNT_DISABLED", "账号已停用");
    const now = Date.now();
    if (!user.sub_last_accessed_at || now - Date.parse(user.sub_last_accessed_at) > 60_000) {
      db.prepare("UPDATE calendar_subscription SET last_accessed_at = ? WHERE user_id = ?").run(
        new Date(now).toISOString(),
        user.id,
      );
    }
    reply.header("Content-Type", "text/calendar; charset=utf-8");
    reply.header("Content-Disposition", 'inline; filename="etoe.ics"');
    reply.header("Cache-Control", "no-cache");
    return buildIcsForUser(user);
  });

  app.get("/api/v1/export.ics", async (req, reply) => {
    const user = requireUser(req);
    const body = buildIcsForUser(user);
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
    const inbox = db
      .prepare(
        "SELECT id, content, created_at, updated_at, converted_at FROM inbox_item WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC",
      )
      .all(user.id) as unknown as InboxRow[];
    const goals = db
      .prepare("SELECT * FROM goal WHERE user_id = ? AND deleted_at IS NULL ORDER BY (status = 'done'), sort, id")
      .all(user.id) as unknown as Record<string, unknown>[];
    const focusRows = db
      .prepare("SELECT * FROM focus_session WHERE user_id = ? ORDER BY started_at")
      .all(user.id) as unknown as Record<string, unknown>[];
    const blockRows = db
      .prepare("SELECT * FROM time_block WHERE user_id = ? AND deleted_at IS NULL ORDER BY date, start_time, id")
      .all(user.id) as unknown as Record<string, unknown>[];
    const savedViews = db
      .prepare("SELECT * FROM saved_view WHERE user_id = ? ORDER BY id")
      .all(user.id) as unknown as Record<string, unknown>[];
    const dailyPlans = db
      .prepare("SELECT * FROM daily_plan WHERE user_id = ? ORDER BY date")
      .all(user.id) as unknown as Record<string, unknown>[];
    const taskTemplates = db
      .prepare("SELECT * FROM task_template WHERE user_id = ? ORDER BY id")
      .all(user.id) as unknown as Record<string, unknown>[];
    reply.header("Content-Disposition", 'attachment; filename="etoe-export.json"');
    return {
      schemaVersion: 6,
      exportedAt: nowIso(),
      user: { username: user.username, timezone: user.timezone },
      projects,
      tasks: tasks.map(taskOut),
      instances,
      inbox: inbox.map(inboxItemOut),
      goals: goals.map(goalOut),
      focusSessions: focusRows.map(focusSessionOut),
      timeBlocks: blockRows.map(blockOut),
      savedViews: savedViews.map(savedViewOut),
      dailyPlans: dailyPlans.map(dailyPlanOut),
      taskTemplates: taskTemplates.map(taskTemplateOut),
      settings: getSettings(user.id),
      serverTime: localTime(user.timezone),
    };
  });

  // ---------- 导入恢复（覆盖当前账号的项目 / 任务 / 实例 / 设置） ----------
  app.post("/api/v1/import", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const mode = body.mode === undefined ? "replace" : body.mode;
    if (mode !== "replace" && mode !== "merge") {
      throw bad("导入模式只能是 replace 或 merge", "mode");
    }
    const confirm = typeof body.confirm === "string" ? body.confirm : "";
    if (mode === "replace" && confirm !== user.username) {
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
    const rawInbox = Array.isArray(data.inbox) ? data.inbox : [];
    const rawGoals = Array.isArray(data.goals) ? data.goals : [];
    const rawFocus = Array.isArray(data.focusSessions) ? data.focusSessions : [];
    const rawBlocks = Array.isArray(data.timeBlocks) ? data.timeBlocks : [];
    const rawSavedViews = Array.isArray(data.savedViews) ? data.savedViews : [];
    const rawDailyPlans = Array.isArray(data.dailyPlans) ? data.dailyPlans : [];
    const rawTaskTemplates = Array.isArray(data.taskTemplates) ? data.taskTemplates : [];
    if (
      rawProjects.length > 500 ||
      rawTasks.length > 5000 ||
      rawInstances.length > 100000 ||
      rawInbox.length > 5000 ||
      rawGoals.length > 1000 ||
      rawFocus.length > 50000 ||
      rawBlocks.length > 20000 ||
      rawSavedViews.length > 100 ||
      rawDailyPlans.length > 5000 ||
      rawTaskTemplates.length > 100
    ) {
      throw bad("导入数据量过大", "data");
    }
    const now = nowIso();
    const ts = (v: unknown, fallback: string) => (typeof v === "string" && v ? v : fallback);
    const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : fallback);
    const isoOrNull = (v: unknown) => (typeof v === "string" && v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

    const counts = {
      projects: 0,
      tasks: 0,
      instances: 0,
      inbox: 0,
      goals: 0,
      focusSessions: 0,
      timeBlocks: 0,
      savedViews: 0,
      dailyPlans: 0,
      taskTemplates: 0,
    };
    const merge = mode === "merge";
    let importedTz: string | null = null;
    db.exec("BEGIN");
    try {
      if (!merge) {
        db.prepare("DELETE FROM task_subtask WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM task_template WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM daily_plan WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM saved_view WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM time_block WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM focus_session WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM goal WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM inbox_item WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM task_revision WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM task_instance WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM task WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM project WHERE user_id = ?").run(user.id);
      }

      const existingProjects = new Map<string, number>();
      if (merge) {
        const rows = db
          .prepare("SELECT id, name FROM project WHERE user_id = ? AND deleted_at IS NULL")
          .all(user.id) as unknown as { id: number; name: string }[];
        for (const r of rows) existingProjects.set(r.name.toLowerCase(), r.id);
      }
      const projectMap = new Map<number, number>();
      const insertProject = db.prepare(
        "INSERT INTO project(user_id, name, color, icon, sort, created_at, updated_at, deleted_at) VALUES(?,?,?,?,?,?,?,?)",
      );
      for (const raw of rawProjects) {
        if (!isPlainObject(raw)) throw bad("项目数据格式不对", "projects");
        const name = str(raw.name, "projects.name", 1, 20);
        const deletedAt = ts(raw.deleted_at ?? raw.deletedAt, "") || null;
        if (merge && !deletedAt) {
          const existingId = existingProjects.get(name.toLowerCase());
          if (existingId) {
            if (typeof raw.id === "number") projectMap.set(raw.id, existingId);
            continue;
          }
        }
        const info = insertProject.run(
          user.id,
          name,
          typeof raw.color === "string" ? raw.color : "#64748b",
          raw.icon === null || raw.icon === undefined ? null : String(raw.icon),
          num(raw.sort, 0),
          ts(raw.created_at ?? raw.createdAt, now),
          ts(raw.updated_at ?? raw.updatedAt, now),
          deletedAt,
        );
        const newId = Number(info.lastInsertRowid);
        if (!deletedAt) existingProjects.set(name.toLowerCase(), newId);
        if (typeof raw.id === "number") projectMap.set(raw.id, newId);
        counts.projects++;
      }

      const taskMap = new Map<number, number>();
      const insertTask = db.prepare(
        `INSERT INTO task(user_id, project_id, title, notes, priority, tags, checklist, kind, start_date,
                          due_date, due_time, remind_at, rrule, remind_offsets, remind_max, estimate_minutes,
                          pause_until, status, version, effective_from, sort, created_at, updated_at, deleted_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      const taskStatuses = new Set(["active", "paused", "archived"]);
      const insertImportedSubtask = db.prepare(
        "INSERT INTO task_subtask(user_id, task_id, title, done, sort, created_at) VALUES(?,?,?,?,?,?)",
      );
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
        if (kind === "recurring" && (rrule as Rrule)?.until && (rrule as Rrule).until! < startDate) {
          throw bad("循环结束日期不能早于计划日期", "tasks.rrule");
        }
        const rawDueDate = raw.dueDate ?? raw.due_date;
        const dueDate =
          rawDueDate === null || rawDueDate === undefined || rawDueDate === ""
            ? null
            : dateStr(rawDueDate, "tasks.dueDate");
        if (dueDate && dueDate < startDate) throw bad("截止日期不能早于计划日期", "tasks.dueDate");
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
        const rawPause = raw.pauseUntil ?? raw.pause_until;
        const pauseUntil =
          status === "paused" && rawPause !== null && rawPause !== undefined && rawPause !== ""
            ? dateStr(rawPause, "tasks.pauseUntil")
            : null;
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
          dueDate,
          dueTime,
          remindAt,
          kind === "recurring" ? JSON.stringify(rrule) : null,
          JSON.stringify(offsets),
          intIn(raw.remindMax ?? raw.remind_max, "tasks.remindMax", 1, 5, 3),
          estimateMinutesField(raw.estimateMinutes ?? raw.estimate_minutes, "tasks.estimateMinutes"),
          pauseUntil,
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
        const importedSubtasks =
          raw.subtasks === undefined ? [] : subtasksField(raw.subtasks, "tasks.subtasks");
        importedSubtasks.forEach((s, idx) => {
          insertImportedSubtask.run(user.id, newId, s.title, s.done ? 1 : 0, idx, now);
        });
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

      const insertInbox = db.prepare(
        "INSERT INTO inbox_item(user_id, content, created_at, updated_at, converted_at, deleted_at) VALUES(?,?,?,?,?,?)",
      );
      for (const raw of rawInbox) {
        if (!isPlainObject(raw)) throw bad("速记数据格式不对", "inbox");
        const content = str(raw.content, "inbox.content", 1, 2000);
        const createdAt = ts(raw.createdAt ?? raw.created_at, now);
        const updatedAt = ts(raw.updatedAt ?? raw.updated_at, createdAt);
        const convertedAt = isoOrNull(raw.convertedAt ?? raw.converted_at);
        insertInbox.run(user.id, content, createdAt, updatedAt, convertedAt, null);
        counts.inbox++;
      }

      const insertGoal = db.prepare(
        `INSERT INTO goal(user_id, title, notes, target_value, current_value, unit, due_date, project_id,
                          status, sort, created_at, updated_at, completed_at, deleted_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const raw of rawGoals) {
        if (!isPlainObject(raw)) throw bad("目标数据格式不对", "goals");
        const title = str(raw.title, "goals.title", 1, 60);
        const notes = typeof raw.notes === "string" ? raw.notes.slice(0, 1000) : null;
        const targetValue =
          raw.targetValue === undefined && raw.target_value === undefined
            ? 1
            : goalValue(raw.targetValue ?? raw.target_value, "goals.targetValue", 0.01, 1e9);
        const currentValue =
          raw.currentValue === undefined && raw.current_value === undefined
            ? 0
            : goalValue(raw.currentValue ?? raw.current_value, "goals.currentValue", 0, 1e9);
        const unit = typeof raw.unit === "string" ? raw.unit.slice(0, 12) : null;
        const dueRaw = raw.dueDate ?? raw.due_date;
        const dueDate = dueRaw === null || dueRaw === undefined || dueRaw === "" ? null : dateStr(dueRaw, "goals.dueDate");
        const oldProject = raw.projectId ?? raw.project_id;
        const projectId = typeof oldProject === "number" ? projectMap.get(oldProject) ?? null : null;
        const status = raw.status === "done" ? "done" : "active";
        const createdAt = ts(raw.createdAt ?? raw.created_at, now);
        const updatedAt = ts(raw.updatedAt ?? raw.updated_at, createdAt);
        const completedAt = status === "done" ? isoOrNull(raw.completedAt ?? raw.completed_at) ?? updatedAt : null;
        insertGoal.run(
          user.id,
          title,
          notes,
          targetValue,
          currentValue,
          unit,
          dueDate,
          projectId,
          status,
          num(raw.sort, 0),
          createdAt,
          updatedAt,
          completedAt,
          null,
        );
        counts.goals++;
      }

      const insertFocus = db.prepare(
        `INSERT INTO focus_session(user_id, task_id, title, mode, target_minutes, started_at, ended_at, duration_seconds, created_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
      );
      for (const raw of rawFocus) {
        if (!isPlainObject(raw)) throw bad("专注记录格式不对", "focusSessions");
        const mode = raw.mode === "stopwatch" ? "stopwatch" : raw.mode === "pomodoro" ? "pomodoro" : null;
        if (!mode) throw bad("专注模式不合法", "focusSessions.mode");
        const startedDate = new Date(String(raw.startedAt ?? raw.started_at ?? ""));
        const endedDate = new Date(String(raw.endedAt ?? raw.ended_at ?? ""));
        if (Number.isNaN(startedDate.getTime())) throw bad("专注开始时间不合法", "focusSessions.startedAt");
        if (Number.isNaN(endedDate.getTime())) throw bad("专注结束时间不合法", "focusSessions.endedAt");
        const durationSeconds = Math.round(Number(raw.durationSeconds ?? raw.duration_seconds));
        if (!Number.isFinite(durationSeconds) || durationSeconds < 1 || durationSeconds > 86400) {
          throw bad("专注时长不合法", "focusSessions.durationSeconds");
        }
        const targetRaw = raw.targetMinutes ?? raw.target_minutes;
        let targetMinutes: number | null = null;
        if (mode === "pomodoro") {
          const t = Number(targetRaw ?? 25);
          targetMinutes = Number.isFinite(t) ? Math.min(180, Math.max(1, Math.trunc(t))) : 25;
        }
        const titleRaw = typeof raw.title === "string" ? raw.title.trim().slice(0, 80) : "";
        const title = titleRaw || "自由专注";
        const oldTaskId = raw.taskId ?? raw.task_id;
        const taskId = typeof oldTaskId === "number" ? taskMap.get(oldTaskId) ?? null : null;
        const createdAt = ts(raw.createdAt ?? raw.created_at, startedDate.toISOString());
        insertFocus.run(
          user.id,
          taskId,
          title,
          mode,
          targetMinutes,
          startedDate.toISOString(),
          endedDate.toISOString(),
          durationSeconds,
          createdAt,
        );
        counts.focusSessions++;
      }

      const insertBlock = db.prepare(
        `INSERT INTO time_block(user_id, title, notes, date, start_time, end_time, project_id, task_id, created_at, updated_at, deleted_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const raw of rawBlocks) {
        if (!isPlainObject(raw)) throw bad("时间块数据格式不对", "timeBlocks");
        const title = str(raw.title, "timeBlocks.title", 1, 60);
        const notes = typeof raw.notes === "string" ? raw.notes.slice(0, 1000) : null;
        const date = dateStr(raw.date, "timeBlocks.date");
        const startTime = timeStr(raw.startTime ?? raw.start_time, "timeBlocks.startTime");
        const endTime = timeStr(raw.endTime ?? raw.end_time, "timeBlocks.endTime");
        if (endTime === startTime) throw bad("开始时间和结束时间不能相同", "timeBlocks.endTime");
        const oldProject = raw.projectId ?? raw.project_id;
        const projectId = typeof oldProject === "number" ? projectMap.get(oldProject) ?? null : null;
        const oldTask = raw.taskId ?? raw.task_id;
        const taskId = typeof oldTask === "number" ? taskMap.get(oldTask) ?? null : null;
        const createdAt = ts(raw.createdAt ?? raw.created_at, now);
        const updatedAt = ts(raw.updatedAt ?? raw.updated_at, createdAt);
        insertBlock.run(
          user.id,
          title,
          notes,
          date,
          startTime,
          endTime,
          projectId,
          taskId,
          createdAt,
          updatedAt,
          null,
        );
        counts.timeBlocks++;
      }

      const existingViewNames = new Set<string>();
      if (merge) {
        const rows = db
          .prepare("SELECT name FROM saved_view WHERE user_id = ?")
          .all(user.id) as unknown as { name: string }[];
        for (const r of rows) existingViewNames.add(r.name.toLowerCase());
      }
      const insertSavedView = db.prepare(
        "INSERT INTO saved_view(user_id, name, icon, filters, created_at, updated_at) VALUES(?,?,?,?,?,?)",
      );
      for (const raw of rawSavedViews) {
        if (!isPlainObject(raw)) throw bad("视图数据格式不对", "savedViews");
        const name = str(raw.name, "savedViews.name", 1, 30);
        if (merge && existingViewNames.has(name.toLowerCase())) continue;
        const icon =
          raw.icon === null || raw.icon === undefined || raw.icon === ""
            ? null
            : String(raw.icon).trim().slice(0, 8) || null;
        const filters = normalizeSavedViewFilters(raw.filters ?? {}, DEFAULT_SAVED_VIEW_FILTERS);
        const createdAt = ts(raw.createdAt ?? raw.created_at, now);
        const updatedAt = ts(raw.updatedAt ?? raw.updated_at, createdAt);
        insertSavedView.run(user.id, name, icon, JSON.stringify(filters), createdAt, updatedAt);
        existingViewNames.add(name.toLowerCase());
        counts.savedViews++;
      }

      const existingPlanDates = new Set<string>();
      if (merge) {
        const rows = db
          .prepare("SELECT date FROM daily_plan WHERE user_id = ?")
          .all(user.id) as unknown as { date: string }[];
        for (const r of rows) existingPlanDates.add(r.date);
      }
      const insertDailyPlan = db.prepare(
        `INSERT INTO daily_plan(user_id, date, focus_task_ids, plan_note, planned_at, shutdown_at, shutdown_note, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
      );
      for (const raw of rawDailyPlans) {
        if (!isPlainObject(raw)) throw bad("每日规划数据格式不对", "dailyPlans");
        const date = dateStr(raw.date, "dailyPlans.date");
        if (merge && existingPlanDates.has(date)) continue;
        const rawIds = Array.isArray(raw.focusTaskIds) ? raw.focusTaskIds : [];
        const ids: number[] = [];
        for (const old of rawIds) {
          if (typeof old !== "number") continue;
          const mapped = taskMap.get(old);
          if (typeof mapped === "number" && !ids.includes(mapped)) ids.push(mapped);
        }
        if (ids.length > 3) throw bad("每日规划重点任务最多 3 件", "dailyPlans.focusTaskIds");
        const planNote = planNoteField(raw.planNote ?? raw.plan_note, "dailyPlans.planNote", 500);
        const shutdownNote = planNoteField(
          raw.shutdownNote ?? raw.shutdown_note,
          "dailyPlans.shutdownNote",
          1000,
        );
        const plannedAt = isoOrNull(raw.plannedAt ?? raw.planned_at);
        const shutdownAt = isoOrNull(raw.shutdownAt ?? raw.shutdown_at);
        const createdAt = ts(raw.createdAt ?? raw.created_at, now);
        const updatedAt = ts(raw.updatedAt ?? raw.updated_at, createdAt);
        insertDailyPlan.run(
          user.id,
          date,
          JSON.stringify(ids),
          planNote,
          plannedAt,
          shutdownAt,
          shutdownNote,
          createdAt,
          updatedAt,
        );
        existingPlanDates.add(date);
        counts.dailyPlans++;
      }

      const existingTemplateNames = new Set<string>();
      if (merge) {
        const rows = db
          .prepare("SELECT name FROM task_template WHERE user_id = ?")
          .all(user.id) as unknown as { name: string }[];
        for (const r of rows) existingTemplateNames.add(r.name.toLowerCase());
      }
      const insertTemplate = db.prepare(
        "INSERT INTO task_template(user_id, name, data, created_at, updated_at) VALUES(?,?,?,?,?)",
      );
      for (const raw of rawTaskTemplates) {
        if (!isPlainObject(raw)) throw bad("模板数据格式不对", "taskTemplates");
        const name = str(raw.name, "taskTemplates.name", 1, 40);
        if (merge && existingTemplateNames.has(name.toLowerCase())) continue;
        const rawData = isPlainObject(raw.data) ? raw.data : {};
        let projectId: number | null = null;
        if (typeof rawData.projectId === "number") {
          projectId = projectMap.get(rawData.projectId) ?? null;
        }
        const data = normalizeTemplateData({ ...rawData, projectId }, user.id);
        const createdAt = ts(raw.createdAt ?? raw.created_at, now);
        const updatedAt = ts(raw.updatedAt ?? raw.updated_at, createdAt);
        insertTemplate.run(user.id, name, JSON.stringify(data), createdAt, updatedAt);
        existingTemplateNames.add(name.toLowerCase());
        counts.taskTemplates++;
      }

      if (!merge && data.settings !== undefined && isPlainObject(data.settings)) {
        const normalized = normalizeSettingsPatch(data.settings, DEFAULT_SETTINGS);
        db.prepare("DELETE FROM setting WHERE user_id = ?").run(user.id);
        putSettings(user.id, normalized);
        if (normalized.allDayRemindAt !== undefined) {
          db.prepare("UPDATE user SET all_day_remind_at = ? WHERE id = ?").run(normalized.allDayRemindAt, user.id);
        }
      }
      if (!merge && isPlainObject(data.user)) {
        const tzRaw = data.user.timezone;
        if (typeof tzRaw === "string" && tzRaw.trim()) {
          const tz = tzRaw.trim();
          if (tz.length > 64 || !validTimezone(tz)) throw bad("时区不合法", "user.timezone");
          db.prepare("UPDATE user SET timezone = ? WHERE id = ?").run(tz, user.id);
          importedTz = tz;
        }
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      if (err instanceof ApiError) throw err;
      req.log.warn({ err }, "import failed");
      throw new ApiError(400, "IMPORT_FAILED", "导入失败：数据格式不正确或已损坏");
    }
    if (importedTz) user.timezone = importedTz;
    materialize(user);
    bumpPlan(user.id);
    return { ok: true, mode, imported: counts };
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
    // API / Webhook 令牌没有「当前设备」，改密码后一并吊销
    db.prepare("UPDATE api_token SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(ts, user.id);
    recordAudit(user.id, user.id, "auth.password.change", "修改密码并吊销其它登录与 API 令牌", req);
    return { ok: true };
  });

  // ---------- 自助：切换用户时区 ----------
  app.patch("/api/v1/auth/timezone", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const tz = typeof body.timezone === "string" ? body.timezone.trim() : "";
    if (!tz || tz.length > 64 || !validTimezone(tz)) {
      throw bad("时区不合法，请使用 IANA 时区名（例如 Asia/Shanghai）", "timezone");
    }
    if (tz === user.timezone) {
      return { timezone: user.timezone, today: localDate(user.timezone), changed: false, updatedInstances: 0 };
    }
    const oldTz = user.timezone;
    db.prepare("UPDATE user SET timezone = ? WHERE id = ?").run(tz, user.id);
    user.timezone = tz;
    const updatedInstances = rezonePendingInstances(user, oldTz, tz);
    materialize(user);
    bumpPlan(user.id);
    return { timezone: tz, today: localDate(tz), changed: true, updatedInstances };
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
    recordAudit(user.id, user.id, "auth.username.change", `修改用户名为 ${username}`, req);
    return { ok: true, username };
  });

  // ---------- 自助：注销自己的账号 ----------
  app.post("/api/v1/auth/account/delete", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const password = typeof body.password === "string" ? body.password : "";
    const confirm = typeof body.confirm === "string" ? body.confirm : "";
    if (confirm !== user.username) {
      throw new ApiError(400, "CONFIRM_MISMATCH", "确认用户名不匹配", "confirm");
    }
    if (!verifyPassword(password, user.password_hash)) {
      throw new ApiError(400, "WRONG_PASSWORD", "当前密码不对", "password");
    }
    if (user.role === "admin") {
      const others = (
        db.prepare("SELECT COUNT(*) AS n FROM user WHERE role = 'admin' AND id <> ?").get(user.id) as { n: number }
      ).n;
      if (others === 0) throw new ApiError(400, "LAST_ADMIN", "至少保留一个管理员账号");
    }
    purgeUserAccount(user.id);
    recordAudit(user.id, user.id, "auth.account.delete", "自助注销账号并清空全部数据", req);
    return { ok: true };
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
          "DELETE FROM task_revision WHERE task_id IN (SELECT id FROM task WHERE user_id = ? AND status = 'archived')",
        ).run(user.id);
        db.prepare(
          "DELETE FROM task_subtask WHERE user_id = ? AND task_id IN (SELECT id FROM task WHERE user_id = ? AND status = 'archived')",
        ).run(user.id, user.id);
        db.prepare(
          "DELETE FROM task_instance WHERE task_id IN (SELECT id FROM task WHERE user_id = ? AND status = 'archived')",
        ).run(user.id);
        db.prepare("DELETE FROM task WHERE user_id = ? AND status = 'archived'").run(user.id);
      } else {
        removed.tasks = count("SELECT COUNT(*) AS n FROM task WHERE user_id = ?");
        removed.instances = count("SELECT COUNT(*) AS n FROM task_instance WHERE user_id = ?");
        removed.projects = count("SELECT COUNT(*) AS n FROM project WHERE user_id = ?");
        db.prepare("UPDATE goal SET project_id = NULL, updated_at = ? WHERE user_id = ?").run(nowIso(), user.id);
        db.prepare("UPDATE time_block SET project_id = NULL, updated_at = ? WHERE user_id = ?").run(nowIso(), user.id);
        db.prepare("DELETE FROM task_subtask WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM task_template WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM task_revision WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM task_instance WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM task WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM project WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM saved_view WHERE user_id = ?").run(user.id);
        db.prepare("DELETE FROM daily_plan WHERE user_id = ?").run(user.id);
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

  app.get("/api/v1/admin/audit", async (req) => {
    requireAdmin(req);
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const limit = Math.min(500, Math.max(1, Number(q.limit ?? 100) || 100));
    const rows = db
      .prepare(
        `SELECT a.id, a.actor_id, a.user_id, a.action, a.detail, a.ip, a.created_at, u.username AS actor_name
           FROM audit_log a
           LEFT JOIN user u ON u.id = a.actor_id
          ORDER BY a.id DESC
          LIMIT ?`,
      )
      .all(limit) as unknown as Record<string, unknown>[];
    return {
      items: rows.map((r) => ({
        id: r.id as number,
        actorId: (r.actor_id as number | null) ?? null,
        actorName: (r.actor_name as string | null) ?? null,
        userId: (r.user_id as number | null) ?? null,
        action: r.action as string,
        detail: r.detail as string,
        ip: r.ip as string,
        createdAt: r.created_at as string,
      })),
    };
  });

  app.post("/api/v1/admin/backup/verify", async (req) => {
    const me = requireAdmin(req);
    const info = backupInfo();
    if (!info.latestFile) throw new ApiError(404, "NOT_FOUND", "还没有可校验的备份文件");
    const file = join(backupDir(), info.latestFile);
    let integrity = "";
    let ok = false;
    let error = "";
    let counts = { users: 0, tasks: 0, instances: 0 };
    let liveCounts = { users: 0, tasks: 0, instances: 0 };
    try {
      const bdb = new DatabaseSync(file, { readOnly: true });
      try {
        const row = bdb.prepare("PRAGMA integrity_check").get() as { integrity_check?: string } | undefined;
        integrity = row?.integrity_check ?? "";
        const countOf = (conn: DatabaseSync, table: string): number => {
          try {
            return Number((conn.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
          } catch {
            return 0;
          }
        };
        counts = {
          users: countOf(bdb, "user"),
          tasks: countOf(bdb, "task"),
          instances: countOf(bdb, "task_instance"),
        };
        liveCounts = {
          users: countOf(db, "user"),
          tasks: countOf(db, "task"),
          instances: countOf(db, "task_instance"),
        };
        // 备份是较早的快照：完整性 ok 且各关键表数量不超过当前主库即认为可用于恢复
        ok =
          integrity === "ok" &&
          counts.users <= liveCounts.users &&
          counts.tasks <= liveCounts.tasks &&
          counts.instances <= liveCounts.instances;
      } finally {
        bdb.close();
      }
    } catch (err) {
      error = err instanceof Error ? err.message : "备份校验失败";
      ok = false;
    }
    recordAudit(me.id, null, "admin.backup.verify", `校验备份 ${info.latestFile}：${ok ? "通过" : "失败"}`, req);
    return { ok, file: info.latestFile, integrity, counts, liveCounts, checkedAt: nowIso(), error };
  });

  app.post("/api/v1/admin/users", async (req, reply) => {
    const me = requireAdmin(req);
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
    recordAudit(me.id, created.id, "admin.user.create", `创建用户 ${username}（${role}）`, req);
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
    recordAudit(me.id, id, "admin.user.disable", `停用用户 ${target.username} 并吊销全部登录态`, req);
    return { ok: true };
  });

  app.post("/api/v1/admin/users/:id/enable", async (req) => {
    const me = requireAdmin(req);
    const id = Number((req.params as { id: string }).id);
    const target = db.prepare("SELECT id, username FROM user WHERE id = ?").get(id) as
      | { id: number; username: string }
      | undefined;
    if (!target) throw new ApiError(404, "NOT_FOUND", "用户不存在");
    db.prepare("UPDATE user SET status = 'active', disabled_at = NULL WHERE id = ?").run(id);
    recordAudit(me.id, id, "admin.user.enable", `恢复用户 ${target.username}`, req);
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
    db.prepare(
      "UPDATE user SET password_hash = ?, totp_secret = NULL, totp_recovery_hash = NULL WHERE id = ?",
    ).run(hashPassword(password), id);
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
      db.prepare("UPDATE api_token SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(nowIso(), id);
    }
    recordAudit(me.id, id, "admin.user.reset_password", `重置用户 ${target.username} 密码并清除两步验证`, req);
    return { ok: true };
  });

  function purgeUserAccount(id: number): void {
    db.exec("BEGIN");
    try {
      db.prepare("DELETE FROM setting WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM saved_view WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM daily_plan WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM task_subtask WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM task_template WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM external_calendar WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM passkey WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM passkey_challenge WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM passkey_login_code WHERE user_id = ?").run(id);
      db.prepare(
        "DELETE FROM shared_list_item WHERE list_id IN (SELECT id FROM shared_list WHERE owner_id = ?)",
      ).run(id);
      db.prepare(
        "DELETE FROM shared_list_member WHERE list_id IN (SELECT id FROM shared_list WHERE owner_id = ?)",
      ).run(id);
      db.prepare("DELETE FROM shared_list_member WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM shared_list WHERE owner_id = ?").run(id);
      db.prepare("DELETE FROM ai_config WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM calendar_subscription WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM webhook_endpoint WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM api_token WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM time_block WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM focus_session WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM goal WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM inbox_item WHERE user_id = ?").run(id);
      db.prepare("DELETE FROM task_revision WHERE user_id = ?").run(id);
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
  }

  app.delete("/api/v1/admin/users/:id", async (req) => {
    const me = requireAdmin(req);
    const id = Number((req.params as { id: string }).id);
    if (id === me.id) throw new ApiError(400, "CANNOT_DELETE_SELF", "不能删除自己");
    const target = db.prepare("SELECT * FROM user WHERE id = ?").get(id) as unknown as UserRow | undefined;
    if (!target) throw new ApiError(404, "NOT_FOUND", "用户不存在");
    purgeUserAccount(id);
    recordAudit(me.id, null, "admin.user.delete", `删除用户 ${target.username} (#${id}) 并清空其全部数据`, req);
    return { ok: true };
  });

  app.patch("/api/v1/admin/settings", async (req) => {
    const me = requireAdmin(req);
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
    recordAudit(me.id, null, "admin.settings.update", `全局设置：maxUsers=${maxUsers()} syncMinutes=${syncMinutes()}`, req);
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

export { ApiError } from "./domain.ts";
