/**
 * 出站 Webhook：用户配置 HTTP(S) 地址，eToe 在任务/收件箱事件发生时 POST JSON。
 * 事件先持久化到 webhook_delivery 队列（重试 5 次、指数退避、崩溃重启后可继续），
 * 结果写回 delivery 历史与 endpoint 的 last_* 字段供设置页排查。
 * 请求头 X-eToe-Signature 为 HMAC-SHA256(secret, rawBody)，格式 "sha256=<hex>"；
 * X-eToe-Delivery 同一条投递的各次重试保持不变，便于接收端幂等去重。
 */
import { createHmac, randomBytes } from "node:crypto";
import { db } from "./db.ts";
import { nowIso } from "./time.ts";
import { ApiError } from "./domain.ts";

export const WEBHOOK_EVENTS = ["task.created", "task.completed", "task.skipped", "inbox.captured"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export interface WebhookEndpointRow {
  id: number;
  user_id: number;
  name: string;
  url: string;
  secret: string;
  events: string;
  headers: string | null;
  filters?: string | null;
  created_at: string;
  updated_at: string;
  last_delivery_at: string | null;
  last_status: number | null;
  last_error: string | null;
  deleted_at: string | null;
}

export interface WebhookDeliveryRow {
  id: number;
  user_id: number;
  endpoint_id: number;
  delivery_id: string;
  event: string;
  payload: string;
  status: "pending" | "success" | "failed";
  attempts: number;
  max_attempts: number;
  last_status: number | null;
  last_error: string | null;
  last_response?: string | null;
  next_attempt_at: string;
  finished_at: string | null;
  created_at: string;
}

const MAX_DELIVERY_ATTEMPTS = 5;
const DELIVERY_HISTORY_LIMIT = 200;
const inFlight = new Set<number>();
let workerRunning = false;
let retryBaseOverride: number | null = null;

function retryBaseMs(): number {
  if (retryBaseOverride !== null) return retryBaseOverride;
  const raw = Number(process.env.ETOE_WEBHOOK_RETRY_BASE_MS ?? 30_000);
  return Number.isFinite(raw) && raw > 0 ? Math.max(20, raw) : 30_000;
}

/** 测试用：在同进程内临时缩短重试退避（API 测试是独立进程，直接读环境变量即可） */
export function setWebhookRetryBaseMsForTest(ms: number | null): void {
  retryBaseOverride = ms;
}

export function webhookSecret(): string {
  return "whsec_" + randomBytes(24).toString("base64url");
}

export function webhookEventList(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string");
  } catch {
    return [];
  }
}

export const WEBHOOK_MAX_HEADERS = 10;
const WEBHOOK_HEADER_NAME = /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/;
// 这些请求头由投递器自己管理（或属于逐跳头），不允许用户覆盖，避免破坏签名与 HTTP 语义
const WEBHOOK_RESERVED_HEADER =
  /^(?:host|content-length|transfer-encoding|connection|upgrade|expect|trailer|te|content-type|user-agent|x-etoe-.+)$/i;

/** 校验并归一化自定义请求头（对象：名称 → 值）；最多 10 个，禁止覆盖保留头 */
export function webhookHeadersField(input: unknown): Record<string, string> {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError(400, "VALIDATION_FAILED", "自定义请求头格式不对", "headers");
  }
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > WEBHOOK_MAX_HEADERS) {
    throw new ApiError(400, "VALIDATION_FAILED", `自定义请求头最多 ${WEBHOOK_MAX_HEADERS} 个`, "headers");
  }
  const out: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [rawName, rawValue] of entries) {
    const name = rawName.trim();
    if (!name || name.length > 64 || !WEBHOOK_HEADER_NAME.test(name)) {
      throw new ApiError(400, "VALIDATION_FAILED", `请求头名称不合法：${rawName.slice(0, 40)}`, "headers");
    }
    if (WEBHOOK_RESERVED_HEADER.test(name)) {
      throw new ApiError(400, "VALIDATION_FAILED", `请求头 ${name} 由 eToe 保留，不能自定义`, "headers");
    }
    const lower = name.toLowerCase();
    if (seen.has(lower)) {
      throw new ApiError(400, "VALIDATION_FAILED", `请求头 ${name} 重复`, "headers");
    }
    seen.add(lower);
    if (typeof rawValue !== "string") {
      throw new ApiError(400, "VALIDATION_FAILED", `请求头 ${name} 的值必须是字符串`, "headers");
    }
    const value = rawValue.trim();
    if (value.length > 512 || /[\r\n\0]/.test(value)) {
      throw new ApiError(400, "VALIDATION_FAILED", `请求头 ${name} 的值过长或包含换行`, "headers");
    }
    out[name] = value;
  }
  return out;
}

/** 读取数据库中保存的自定义请求头；损坏时按空对象处理，投递不应因此失败 */
export function webhookHeadersList(raw: unknown): Record<string, string> {
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== "string") continue;
      if (!WEBHOOK_HEADER_NAME.test(name) || WEBHOOK_RESERVED_HEADER.test(name)) continue;
      if (/[\r\n\0]/.test(value)) continue;
      out[name] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export interface WebhookFilters {
  projectIds: number[];
  minPriority: number | null;
  tags: string[];
}

const EMPTY_WEBHOOK_FILTERS: WebhookFilters = { projectIds: [], minPriority: null, tags: [] };

/** 校验并归一化出站 Webhook 的事件过滤条件（仅作用于任务事件：项目 / 最低优先级 / 标签任一命中） */
export function webhookFiltersField(input: unknown): WebhookFilters {
  if (input === undefined || input === null) return { projectIds: [], minPriority: null, tags: [] };
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError(400, "VALIDATION_FAILED", "过滤条件格式不对", "filters");
  }
  const obj = input as Record<string, unknown>;
  const out: WebhookFilters = { projectIds: [], minPriority: null, tags: [] };
  if (obj.projectIds !== undefined && obj.projectIds !== null) {
    if (!Array.isArray(obj.projectIds) || obj.projectIds.length > 100) {
      throw new ApiError(400, "VALIDATION_FAILED", "项目过滤最多 100 个", "filters.projectIds");
    }
    for (const raw of obj.projectIds) {
      if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
        throw new ApiError(400, "VALIDATION_FAILED", "项目过滤 ID 不合法", "filters.projectIds");
      }
      if (!out.projectIds.includes(raw)) out.projectIds.push(raw);
    }
  }
  if (obj.minPriority !== undefined && obj.minPriority !== null && obj.minPriority !== "") {
    if (obj.minPriority !== 0 && obj.minPriority !== 1 && obj.minPriority !== 2) {
      throw new ApiError(400, "VALIDATION_FAILED", "最低优先级只能是 0 / 1 / 2", "filters.minPriority");
    }
    out.minPriority = obj.minPriority;
  }
  if (obj.tags !== undefined && obj.tags !== null) {
    if (!Array.isArray(obj.tags) || obj.tags.length > 20) {
      throw new ApiError(400, "VALIDATION_FAILED", "标签过滤最多 20 个", "filters.tags");
    }
    for (const raw of obj.tags) {
      if (typeof raw !== "string") {
        throw new ApiError(400, "VALIDATION_FAILED", "标签过滤必须是文字", "filters.tags");
      }
      const tag = raw.trim().replace(/^#/, "");
      if (!tag) continue;
      if (tag.length > 12) {
        throw new ApiError(400, "VALIDATION_FAILED", "每个过滤标签最多 12 个字", "filters.tags");
      }
      if (!out.tags.includes(tag)) out.tags.push(tag);
    }
  }
  return out;
}

export function webhookFiltersList(raw: unknown): WebhookFilters {
  if (typeof raw !== "string" || !raw.trim()) return { ...EMPTY_WEBHOOK_FILTERS };
  try {
    const parsed: unknown = JSON.parse(raw);
    return webhookFiltersField(parsed);
  } catch {
    return { ...EMPTY_WEBHOOK_FILTERS };
  }
}

export function webhookEndpointOut(e: Record<string, unknown>) {
  return {
    id: e.id as number,
    name: e.name as string,
    url: e.url as string,
    secret: e.secret as string,
    events: webhookEventList(String(e.events ?? "[]")),
    headers: webhookHeadersList(e.headers),
    filters: webhookFiltersList(e.filters),
    createdAt: e.created_at as string,
    updatedAt: e.updated_at as string,
    lastDeliveryAt: (e.last_delivery_at as string) ?? null,
    lastStatus: (e.last_status as number) ?? null,
    lastError: (e.last_error as string) ?? null,
  };
}

export function webhookDeliveryOut(d: WebhookDeliveryRow) {
  return {
    id: d.id,
    endpointId: d.endpoint_id,
    deliveryId: d.delivery_id,
    event: d.event,
    status: d.status,
    attempts: d.attempts,
    maxAttempts: d.max_attempts,
    lastStatus: d.last_status,
    lastError: d.last_error,
    lastResponse: d.last_response ?? "",
    nextAttemptAt: d.next_attempt_at,
    finishedAt: d.finished_at,
    createdAt: d.created_at,
  };
}

function signature(secret: string, body: string): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

export function webhookEndpointById(userId: number, id: number): WebhookEndpointRow | undefined {
  return db
    .prepare("SELECT * FROM webhook_endpoint WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
    .get(id, userId) as unknown as WebhookEndpointRow | undefined;
}

function pruneDeliveries(userId: number): void {
  try {
    db.prepare(
      `DELETE FROM webhook_delivery
        WHERE user_id = ? AND id NOT IN (
          SELECT id FROM webhook_delivery WHERE user_id = ? ORDER BY id DESC LIMIT ?
        )`,
    ).run(userId, userId, DELIVERY_HISTORY_LIMIT);
  } catch {
    /* 清理失败不影响投递 */
  }
}

function enqueueDelivery(
  userId: number,
  endpointId: number,
  event: string,
  payload: string,
  maxAttempts: number,
): number {
  const ts = nowIso();
  const deliveryId = randomBytes(8).toString("hex");
  const info = db
    .prepare(
      `INSERT INTO webhook_delivery(user_id, endpoint_id, delivery_id, event, payload, status, attempts,
                                    max_attempts, next_attempt_at, created_at)
       VALUES(?,?,?,?,?, 'pending', 0, ?, ?, ?)`,
    )
    .run(userId, endpointId, deliveryId, event, payload, Math.max(1, maxAttempts), ts, ts);
  pruneDeliveries(userId);
  return Number(info.lastInsertRowid);
}

function retryDelayMs(attempts: number): number {
  // 第一次失败等 base，之后 4x 递增：默认 30 秒 / 2 分钟 / 8 分钟 / 32 分钟
  const multiplier = Math.pow(4, Math.max(0, attempts - 1));
  return Math.min(6 * 3600_000, retryBaseMs() * multiplier);
}

async function processDelivery(id: number): Promise<void> {
  if (inFlight.has(id)) return;
  inFlight.add(id);
  try {
    const row = db.prepare("SELECT * FROM webhook_delivery WHERE id = ?").get(id) as unknown as
      | WebhookDeliveryRow
      | undefined;
    if (!row || row.status !== "pending") return;
    const endpoint = db
      .prepare("SELECT * FROM webhook_endpoint WHERE id = ? AND user_id = ?")
      .get(row.endpoint_id, row.user_id) as unknown as WebhookEndpointRow | undefined;
    const ts = nowIso();
    if (!endpoint || endpoint.deleted_at) {
      db.prepare(
        `UPDATE webhook_delivery
            SET status = 'failed', attempts = attempts + 1, last_error = ?, finished_at = ?, next_attempt_at = ?
          WHERE id = ?`,
      ).run("Webhook 已删除", ts, ts, id);
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let status: number | null = null;
    let error = "";
    let ok = false;
    let responseText = "";
    try {
      const res = await fetch(endpoint.url, {
        method: "POST",
        headers: {
          ...webhookHeadersList(endpoint.headers),
          "Content-Type": "application/json",
          "User-Agent": "eToe-Webhook/1",
          "X-eToe-Event": row.event,
          "X-eToe-Delivery": row.delivery_id,
          "X-eToe-Signature": signature(endpoint.secret, row.payload),
        },
        body: row.payload,
        signal: controller.signal,
        redirect: "manual",
      });
      status = res.status;
      ok = res.status >= 200 && res.status < 300;
      if (!ok) error = `HTTP ${res.status}`;
      try {
        responseText = await readResponseSnippet(res, 1024);
      } catch {
        responseText = "";
      }
    } catch (e) {
      error =
        e instanceof Error
          ? e.name === "AbortError"
            ? "请求超时（5 秒）"
            : e.message
          : String(e);
    } finally {
      clearTimeout(timer);
    }

    const attempts = row.attempts + 1;
    const finished = ok || attempts >= row.max_attempts;
    const nextStatus = ok ? "success" : finished ? "failed" : "pending";
    const nextAttempt = finished ? ts : new Date(Date.now() + retryDelayMs(attempts)).toISOString();
    try {
      db.prepare(
        `UPDATE webhook_delivery
            SET status = ?, attempts = ?, last_status = ?, last_error = ?, last_response = ?, next_attempt_at = ?, finished_at = ?
          WHERE id = ?`,
      ).run(nextStatus, attempts, status, error ? error.slice(0, 300) : null, responseText || null, nextAttempt, finished ? ts : null, id);
      db.prepare(
        "UPDATE webhook_endpoint SET last_delivery_at = ?, last_status = ?, last_error = ? WHERE id = ?",
      ).run(ts, status, error ? error.slice(0, 300) : null, endpoint.id);
    } catch {
      /* 记录投递状态失败不影响主流程 */
    }
  } finally {
    inFlight.delete(id);
  }
}

/** 读取响应体前 max 字节（不让大响应体拖慢队列，也避免把整段 HTML 写进数据库） */
async function readResponseSnippet(res: Response, max: number): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    return text.slice(0, max);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || value.length === 0) continue;
    const remain = max - total;
    if (value.length >= remain) {
      chunks.push(value.subarray(0, remain));
      total += remain;
      try {
        await reader.cancel();
      } catch {
        /* 忽略取消错误 */
      }
      break;
    }
    chunks.push(value);
    total += value.length;
  }
  return Buffer.concat(chunks as unknown as Uint8Array[]).toString("utf8").slice(0, max);
}

interface TaskFilterContext {
  projectId: number | null;
  priority: number;
  tags: string[];
}

function webhookTaskContext(userId: number, data: unknown): TaskFilterContext | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const obj = data as Record<string, unknown>;
  const taskId = typeof obj.taskId === "number" ? obj.taskId : Number(obj.taskId);
  if (!Number.isInteger(taskId) || taskId <= 0) return null;
  const ctx: TaskFilterContext = {
    projectId: typeof obj.projectId === "number" && obj.projectId > 0 ? obj.projectId : null,
    priority: typeof obj.priority === "number" ? obj.priority : 1,
    tags: Array.isArray(obj.tags) ? obj.tags.filter((x): x is string => typeof x === "string") : [],
  };
  try {
    const row = db
      .prepare("SELECT project_id, priority, tags FROM task WHERE id = ? AND user_id = ?")
      .get(taskId, userId) as { project_id: number | null; priority: number; tags: string } | undefined;
    if (row) {
      ctx.projectId = row.project_id ?? null;
      ctx.priority = row.priority ?? 1;
      if (!ctx.tags.length) {
        const parsed: unknown = JSON.parse(row.tags || "[]");
        if (Array.isArray(parsed)) ctx.tags = parsed.filter((x): x is string => typeof x === "string");
      }
    }
  } catch {
    /* 上下文读取失败时用 payload 已有字段 */
  }
  return ctx;
}

function webhookMatchesFilters(filters: WebhookFilters, event: string, ctx: TaskFilterContext | null): boolean {
  // 过滤条件只作用于任务事件；收件箱速记没有项目/优先级/标签，直接放行
  if (event === "inbox.captured" || event === "ping") return true;
  const hasFilters =
    filters.projectIds.length > 0 || filters.minPriority !== null || filters.tags.length > 0;
  if (!hasFilters) return true;
  if (!ctx) return false;
  if (filters.projectIds.length > 0 && (ctx.projectId === null || !filters.projectIds.includes(ctx.projectId))) {
    return false;
  }
  if (filters.minPriority !== null && ctx.priority < filters.minPriority) return false;
  if (filters.tags.length > 0) {
    const lower = new Set(ctx.tags.map((t) => t.toLowerCase()));
    if (!filters.tags.some((t) => lower.has(t.toLowerCase()))) return false;
  }
  return true;
}

export function dispatchWebhookEvent(userId: number, event: WebhookEvent, data: unknown): void {
  let rows: WebhookEndpointRow[] = [];
  try {
    rows = db
      .prepare("SELECT * FROM webhook_endpoint WHERE user_id = ? AND deleted_at IS NULL")
      .all(userId) as unknown as WebhookEndpointRow[];
  } catch {
    return;
  }
  const ctx = webhookTaskContext(userId, data);
  let enriched = data;
  if (ctx && data && typeof data === "object" && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    enriched = {
      ...obj,
      projectId: ctx.projectId,
      priority: ctx.priority,
      tags: ctx.tags,
    };
  }
  for (const endpoint of rows) {
    if (!webhookEventList(endpoint.events).includes(event)) continue;
    if (!webhookMatchesFilters(webhookFiltersList(endpoint.filters), event, ctx)) continue;
    try {
      const payload = JSON.stringify({ event, deliveredAt: nowIso(), data: enriched });
      const deliveryId = enqueueDelivery(userId, endpoint.id, event, payload, MAX_DELIVERY_ATTEMPTS);
      // 首次投递立刻尝试；失败由 worker 按 next_attempt_at 退避重试
      void processDelivery(deliveryId).catch(() => undefined);
    } catch {
      /* 入队失败不影响业务响应 */
    }
  }
}

export async function deliverTestWebhook(endpoint: WebhookEndpointRow): Promise<{
  ok: boolean;
  status: number | null;
  error: string;
  deliveryId: string;
  attempts: number;
}> {
  const payload = JSON.stringify({
    event: "ping",
    deliveredAt: nowIso(),
    data: { message: "eToe Webhook 测试", endpoint: { id: endpoint.id, name: endpoint.name } },
  });
  const id = enqueueDelivery(endpoint.user_id, endpoint.id, "ping", payload, 1);
  await processDelivery(id);
  const row = db.prepare("SELECT * FROM webhook_delivery WHERE id = ?").get(id) as unknown as WebhookDeliveryRow;
  return {
    ok: row.status === "success",
    status: row.last_status,
    error: row.last_error ?? "",
    deliveryId: row.delivery_id,
    attempts: row.attempts,
  };
}

export function listWebhookDeliveries(userId: number, endpointId: number, limit = 20): WebhookDeliveryRow[] {
  const n = Math.min(200, Math.max(1, Math.floor(limit) || 20));
  return db
    .prepare("SELECT * FROM webhook_delivery WHERE user_id = ? AND endpoint_id = ? ORDER BY id DESC LIMIT ?")
    .all(userId, endpointId, n) as unknown as WebhookDeliveryRow[];
}

/** 手动重试：只允许重试已结束的投递（pending 正在队列里重试中，返回 409） */
export async function retryWebhookDelivery(
  userId: number,
  id: number,
): Promise<{ kind: "not_found" } | { kind: "pending" } | { kind: "ok"; delivery: WebhookDeliveryRow }> {
  const row = db
    .prepare("SELECT * FROM webhook_delivery WHERE id = ? AND user_id = ?")
    .get(id, userId) as unknown as WebhookDeliveryRow | undefined;
  if (!row) return { kind: "not_found" };
  const endpoint = webhookEndpointById(userId, row.endpoint_id);
  if (!endpoint) return { kind: "not_found" };
  if (row.status === "pending") return { kind: "pending" };
  const ts = nowIso();
  db.prepare(
    `UPDATE webhook_delivery
        SET status = 'pending', attempts = 0, last_status = NULL, last_error = NULL, last_response = NULL,
            next_attempt_at = ?, finished_at = NULL
      WHERE id = ? AND user_id = ?`,
  ).run(ts, id, userId);
  await processDelivery(id);
  const next = db.prepare("SELECT * FROM webhook_delivery WHERE id = ?").get(id) as unknown as WebhookDeliveryRow;
  return { kind: "ok", delivery: next };
}

/** 扫到期重试的投递；由 index.ts 定时调用（间隔可通过 ETOE_WEBHOOK_WORKER_MS 调整） */
export async function runDueWebhookDeliveries(): Promise<number> {
  if (workerRunning) return 0;
  workerRunning = true;
  try {
    const rows = db
      .prepare(
        `SELECT id FROM webhook_delivery
          WHERE status = 'pending' AND next_attempt_at <= ?
          ORDER BY id LIMIT 20`,
      )
      .all(nowIso()) as unknown as { id: number }[];
    await Promise.all(rows.map((r) => processDelivery(r.id).catch(() => undefined)));
    return rows.length;
  } catch {
    return 0;
  } finally {
    workerRunning = false;
  }
}
