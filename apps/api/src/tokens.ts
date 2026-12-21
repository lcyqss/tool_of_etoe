/**
 * 个人 API / Webhook 令牌权限（scope）与请求鉴权映射。
 * - webhook 令牌固定只有 inbox 能力（仅能调用 /webhook/capture）
 * - api 令牌默认 read / write / inbox；account（账号设置/令牌/Webhook/导入清空）与 admin（管理员接口，仅管理员可授予）需显式勾选
 * - 旧版本创建的令牌在迁移时已补齐全部权限（admin 账号含 admin），保持升级前行为
 */
import { bad } from "./domain.ts";

export const API_TOKEN_SCOPES = ["read", "write", "inbox", "account", "admin"] as const;
export type ApiTokenScope = (typeof API_TOKEN_SCOPES)[number];

export const DEFAULT_API_TOKEN_SCOPES: ApiTokenScope[] = ["read", "write", "inbox"];

export function tokenScopesList(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw || "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string" && (API_TOKEN_SCOPES as readonly string[]).includes(x));
  } catch {
    return [];
  }
}

export function tokenScopesForCreate(
  kind: "api" | "webhook",
  role: "admin" | "member",
  input: unknown,
): ApiTokenScope[] {
  if (kind === "webhook") return ["inbox"];
  if (input === undefined) return [...DEFAULT_API_TOKEN_SCOPES];
  if (!Array.isArray(input) || input.length === 0) {
    throw bad("至少选择一个令牌权限", "scopes");
  }
  const out: ApiTokenScope[] = [];
  for (const item of input) {
    if (typeof item !== "string" || !(API_TOKEN_SCOPES as readonly string[]).includes(item)) {
      throw bad("包含不支持的令牌权限", "scopes");
    }
    const scope = item as ApiTokenScope;
    if (scope === "admin" && role !== "admin") {
      throw bad("只有管理员账号可以授予 admin 权限", "scopes");
    }
    if (!out.includes(scope)) out.push(scope);
  }
  if (out.length === 0) throw bad("至少选择一个令牌权限", "scopes");
  return out;
}

/**
 * 判断 API 令牌是否可访问该请求：
 * /auth/me 只要有 read 即可；/admin/* 需 admin；账号/设置类（auth 其余、settings、devices、tokens、
 * webhooks、calendar-subscription、import、me/clear）需 account；/inbox 读取需 read 或 inbox、写入需 inbox；
 * 其余任务/计划/日历/目标/时间块/专注/回收站/统计/复盘/导出接口：GET 需 read，写操作需 write。
 */
export function tokenAllowsRequest(scopes: string[], method: string, path: string): boolean {
  const has = (s: string) => scopes.includes(s);
  const upper = method.toUpperCase();
  const isGet = upper === "GET" || upper === "HEAD";
  const p = path || "/";
  if (p === "/api/v1/auth/me") return has("read");
  if (p.startsWith("/api/v1/admin/")) return has("admin");
  if (
    p.startsWith("/api/v1/auth/") ||
    p === "/api/v1/settings" ||
    p.startsWith("/api/v1/settings/") ||
    p === "/api/v1/devices" ||
    p.startsWith("/api/v1/devices/") ||
    p === "/api/v1/tokens" ||
    p.startsWith("/api/v1/tokens/") ||
    p === "/api/v1/webhooks" ||
    p.startsWith("/api/v1/webhooks/") ||
    p === "/api/v1/calendar-subscription" ||
    p.startsWith("/api/v1/calendar-subscription") ||
    p === "/api/v1/import" ||
    p === "/api/v1/me/clear"
  ) {
    return has("account");
  }
  if (p === "/api/v1/inbox" || p.startsWith("/api/v1/inbox/")) {
    return isGet ? has("read") || has("inbox") : has("inbox");
  }
  return isGet ? has("read") : has("write");
}
