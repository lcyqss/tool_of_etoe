/** 会话与鉴权：Bearer 设备令牌 / Cookie 会话、管理员守卫、Cookie 安全标记、会话吊销与创建 */
import type { FastifyReply, FastifyRequest } from "fastify";
import { db, type UserRow } from "./db.ts";
import { hashToken, newToken } from "./auth.ts";
import { nowIso } from "./time.ts";
import { ApiError } from "./domain.ts";
import { tokenAllowsRequest, tokenScopesList } from "./tokens.ts";

// 线上是「宿主机 Caddy(https) → web 容器 Caddy(http) → api」两跳反代，
// 内层 Caddy 可能把 X-Forwarded-Proto 覆盖成 http，所以生产 compose 里显式设
// ETOE_COOKIE_SECURE=1，保证会话 Cookie 一定带 Secure 标记。
const forceSecureCookie = ["1", "true", "on", "yes"].includes(
  (process.env.ETOE_COOKIE_SECURE ?? "").toLowerCase(),
);
export const cookieIsSecure = (req: FastifyRequest): boolean => forceSecureCookie || req.protocol === "https";

export function currentUser(req: FastifyRequest): UserRow | null {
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
    const now = Date.now();
    if (row) {
      // 每个请求都写一次 last_seen_at 会造成无谓的 WAL 写放大：60 秒内只写一次
      if (!row.device_last_seen_at || now - Date.parse(row.device_last_seen_at) > 60_000) {
        db.prepare("UPDATE device SET last_seen_at = ? WHERE id = ?").run(new Date(now).toISOString(), row.device_id);
      }
      assertEnabled(row);
      return row;
    }
    // 个人 API 令牌（只接受 kind=api；webhook 令牌仅能调用收集接口）
    const apiRow = db
      .prepare(
        `SELECT u.*, t.id AS api_token_id, t.last_used_at AS api_token_last_used_at,
                t.scopes AS api_token_scopes, t.expires_at AS api_token_expires_at
           FROM api_token t JOIN user u ON u.id = t.user_id
          WHERE t.token_hash = ? AND t.kind = 'api' AND t.revoked_at IS NULL
            AND (t.expires_at IS NULL OR t.expires_at > ?)`,
      )
      .get(hashToken(token), nowIso()) as unknown as
      | (UserRow & {
          api_token_id: number;
          api_token_last_used_at: string | null;
          api_token_scopes: string | null;
          api_token_expires_at: string | null;
        })
      | undefined;
    if (!apiRow) return null;
    assertEnabled(apiRow);
    const scopes = tokenScopesList(apiRow.api_token_scopes);
    const path = String(req.url ?? "").split("?")[0];
    if (!tokenAllowsRequest(scopes, req.method, path)) {
      throw new ApiError(403, "INSUFFICIENT_SCOPE", "当前令牌权限不足，无法访问该接口");
    }
    if (!apiRow.api_token_last_used_at || now - Date.parse(apiRow.api_token_last_used_at) > 60_000) {
      db.prepare("UPDATE api_token SET last_used_at = ? WHERE id = ?").run(
        new Date(now).toISOString(),
        apiRow.api_token_id,
      );
    }
    return apiRow;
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

/** 当前请求是否来自设备令牌；是则返回 device id，否则 null（Web Cookie / API 令牌） */
export function deviceIdOf(user: UserRow): number | null {
  const v = (user as unknown as { device_id?: unknown }).device_id;
  return typeof v === "number" ? v : null;
}

/** 被停用的账号即使还拿着有效令牌也不能用 */
export function assertEnabled(user: UserRow): void {
  if (user.status === "disabled") {
    throw new ApiError(403, "ACCOUNT_DISABLED", "账号已停用，请联系管理员");
  }
}

export function requireUser(req: FastifyRequest): UserRow {
  const user = currentUser(req);
  if (!user) throw new ApiError(401, "UNAUTHENTICATED", "请先登录");
  return user;
}

export function requireAdmin(req: FastifyRequest): UserRow {
  const user = requireUser(req);
  if (user.role !== "admin") throw new ApiError(403, "FORBIDDEN", "需要管理员权限");
  return user;
}

/** 吊销某个用户的全部登录态（停用、重置密码时用） */
export function revokeAll(userId: number): void {
  const ts = nowIso();
  db.prepare("UPDATE session SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(ts, userId);
  db.prepare("UPDATE device SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(ts, userId);
  db.prepare("UPDATE api_token SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(ts, userId);
}

export function startSession(userId: number, req: FastifyRequest, reply: FastifyReply): void {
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
