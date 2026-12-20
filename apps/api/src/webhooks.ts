/**
 * 出站 Webhook：用户配置 HTTP(S) 地址，eToe 在任务/收件箱事件发生时 POST JSON。
 * 尽力投递（5 秒超时，不重试），结果写回 endpoint 的 last_* 字段供设置页排查。
 * 请求头 X-eToe-Signature 为 HMAC-SHA256(secret, rawBody)，格式 "sha256=<hex>"。
 */
import { createHmac, randomBytes } from "node:crypto";
import { db } from "./db.ts";
import { nowIso } from "./time.ts";

export const WEBHOOK_EVENTS = ["task.created", "task.completed", "task.skipped", "inbox.captured"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export interface WebhookEndpointRow {
  id: number;
  user_id: number;
  name: string;
  url: string;
  secret: string;
  events: string;
  created_at: string;
  updated_at: string;
  last_delivery_at: string | null;
  last_status: number | null;
  last_error: string | null;
  deleted_at: string | null;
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

export function webhookEndpointOut(e: Record<string, unknown>) {
  return {
    id: e.id as number,
    name: e.name as string,
    url: e.url as string,
    secret: e.secret as string,
    events: webhookEventList(String(e.events ?? "[]")),
    createdAt: e.created_at as string,
    updatedAt: e.updated_at as string,
    lastDeliveryAt: (e.last_delivery_at as string) ?? null,
    lastStatus: (e.last_status as number) ?? null,
    lastError: (e.last_error as string) ?? null,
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

async function deliver(
  endpoint: WebhookEndpointRow,
  event: string,
  data: unknown,
): Promise<{ ok: boolean; status: number | null; error: string }> {
  const payload = JSON.stringify({ event, deliveredAt: nowIso(), data });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  let status: number | null = null;
  let error = "";
  let ok = false;
  try {
    const res = await fetch(endpoint.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "eToe-Webhook/1",
        "X-eToe-Event": event,
        "X-eToe-Delivery": randomBytes(8).toString("hex"),
        "X-eToe-Signature": signature(endpoint.secret, payload),
      },
      body: payload,
      signal: controller.signal,
      redirect: "manual",
    });
    status = res.status;
    ok = res.status >= 200 && res.status < 300;
    if (!ok) error = `HTTP ${res.status}`;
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
  try {
    db.prepare(
      "UPDATE webhook_endpoint SET last_delivery_at = ?, last_status = ?, last_error = ? WHERE id = ?",
    ).run(nowIso(), status, error ? error.slice(0, 300) : null, endpoint.id);
  } catch {
    /* 记录投递状态失败不影响主流程 */
  }
  return { ok, status, error };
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
  for (const endpoint of rows) {
    if (!webhookEventList(endpoint.events).includes(event)) continue;
    // 不阻塞业务响应；失败只记录 last_error
    void deliver(endpoint, event, data).catch(() => undefined);
  }
}

export async function deliverTestWebhook(
  endpoint: WebhookEndpointRow,
): Promise<{ ok: boolean; status: number | null; error: string }> {
  return deliver(endpoint, "ping", {
    message: "eToe Webhook 测试",
    endpoint: { id: endpoint.id, name: endpoint.name },
  });
}
