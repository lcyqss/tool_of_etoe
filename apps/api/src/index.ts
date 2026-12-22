import Fastify from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import { db, setState, type UserRow } from "./db.ts";
import { registerRoutes, recordAuditEvent } from "./routes.ts";
import { registerPasskeyRoutes } from "./passkeys.ts";
import { registerSharedListRoutes } from "./sharedLists.ts";
import { registerAiRoutes } from "./ai.ts";
import { registerCalDav } from "./caldav.ts";
import { materialize } from "./materialize.ts";
import { runDueWebhookDeliveries } from "./webhooks.ts";
import { refreshStaleExternalCalendars } from "./externalCalendar.ts";
import { purgeExpiredTrash } from "./maintenance.ts";
import { nowIso } from "./time.ts";

// 线上 API 在 Caddy / web 容器反代后面：信任 X-Forwarded-* 才能拿到真实客户端 IP、
// 识别 https（Secure Cookie）。直接暴露 API 端口时可设 ETOE_TRUST_PROXY=0 关掉。
const trustProxyEnv = (process.env.ETOE_TRUST_PROXY ?? "").toLowerCase();
const trustProxy = !["0", "false", "off", "no"].includes(trustProxyEnv);

// 导入 JSON 备份可能大于 1MB，放宽到 10MB
const app = Fastify({ logger: true, bodyLimit: 10_000_000, trustProxy });

await app.register(cookie);
// 实时通道：/api/v1/ws。报文只有 {type,version}，不传业务数据
await app.register(websocket, {
  options: { maxPayload: 4096 },
});

// 容忍"声明了 JSON 但没有 body"的请求（DELETE 等）：当成 {} 处理，
// 否则 Fastify 会以 FST_ERR_CTP_EMPTY_JSON_BODY 直接 400
app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
  const text = typeof body === "string" ? body.trim() : "";
  if (!text) return done(null, {});
  try {
    done(null, JSON.parse(text));
  } catch {
    // 带上 statusCode，否则错误处理器会当成 500
    done(Object.assign(new Error("请求体不是合法 JSON"), { statusCode: 400, code: "INVALID_JSON" }), undefined);
  }
});
// CalDAV：PROPFIND/REPORT 的 XML 与 PUT 的 iCalendar 都是文本请求体
const caldavBodyParser = (_req: unknown, body: string | Buffer, done: (err: null, value: string) => void) => {
  done(null, typeof body === "string" ? body : body.toString("utf8"));
};
for (const contentType of ["application/xml", "text/xml", "text/calendar"]) {
  app.addContentTypeParser(contentType, { parseAs: "string" }, caldavBodyParser as never);
}

// Capacitor WebView 的页面来源是 https://localhost / capacitor://localhost，
// 跨源调 API 必须放行（客户端用 Bearer，不依赖 Cookie）
await app.register(cors, {
  origin: [
    "https://localhost",
    "http://localhost",
    "capacitor://localhost",
    "https://etoe.pidexe.eu.org",
    "http://127.0.0.1:5177",
  ],
  methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS", "PROPFIND", "REPORT", "PROPPATCH", "MKCOL"],
  allowedHeaders: ["Content-Type", "Authorization", "If-Match", "Idempotency-Key", "If-None-Match"],
  exposedHeaders: ["ETag"],
  maxAge: 600,
});
await registerRoutes(app);
registerPasskeyRoutes(app, recordAuditEvent);
registerSharedListRoutes(app, recordAuditEvent);
registerAiRoutes(app, recordAuditEvent);
registerCalDav(app);

/** 调度 tick：补齐实例 + 心跳时间（docs/spec/02 §2.1） */
function tick() {
  try {
    const users = db.prepare("SELECT * FROM user").all() as unknown as UserRow[];
    for (const user of users) materialize(user);
    setState("last_tick_at", nowIso());
  } catch (err) {
    app.log.error({ err }, "tick failed");
  }
}

tick();
const timer = setInterval(tick, 30_000);
timer.unref();

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";

await app.listen({ port, host });
app.log.info(`eToe API → http://${host}:${port}/api/v1/health`);

// 出站 Webhook 重试 worker：默认每 5 秒扫一次到期投递；进程重启后也会继续未完成的退避重试
const webhookWorkerRaw = Number(process.env.ETOE_WEBHOOK_WORKER_MS ?? 5000);
const webhookWorkerMs = Number.isFinite(webhookWorkerRaw) && webhookWorkerRaw >= 20 ? webhookWorkerRaw : 5000;
const webhookTimer = setInterval(() => {
  void runDueWebhookDeliveries();
}, webhookWorkerMs);
webhookTimer.unref();
void runDueWebhookDeliveries();

// 外部日历后台刷新 worker：默认每 10 分钟扫一次超过 30 分钟未抓取的启用订阅（失败 10 分钟内不重试）
const calendarWorkerRaw = Number(process.env.ETOE_EXTERNAL_CALENDAR_WORKER_MS ?? 10 * 60_000);
if (Number.isFinite(calendarWorkerRaw) && calendarWorkerRaw > 0) {
  const calendarTimer = setInterval(() => {
    void refreshStaleExternalCalendars(30).catch((err) => app.log.error({ err }, "calendar worker failed"));
  }, Math.max(1000, calendarWorkerRaw));
  calendarTimer.unref();
}

// 回收站自动清理 worker：默认每 1 小时扫一次（trashRetentionDays=0 的用户不处理）
const trashWorkerRaw = Number(process.env.ETOE_TRASH_WORKER_MS ?? 60 * 60_000);
if (Number.isFinite(trashWorkerRaw) && trashWorkerRaw > 0) {
  const trashTimer = setInterval(() => {
    try {
      const r = purgeExpiredTrash();
      if (r.users > 0) app.log.info(r, "trash auto purge");
    } catch (err) {
      app.log.error({ err }, "trash worker failed");
    }
  }, Math.max(200, trashWorkerRaw));
  trashTimer.unref();
}
