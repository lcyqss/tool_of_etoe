/**
 * Passkeys（WebAuthn）：
 * - 已登录用户可注册 / 列出 / 重命名 / 删除自己的通行密钥；
 * - 登录支持可发现凭据（无需用户名）或按用户名限制 allowCredentials；
 * - 浏览器内验证成功可直接建立网页会话；带 redirect=etoe://auth/callback 时签发一次性 code，
 *   Android 原生端通过 /auth/passkey/exchange 换取 90 天设备令牌（回调 scheme 仅允许白名单）。
 * - 只保存公钥、计数器与凭据元数据，不保存生物特征；密码与 TOTP 仍作为兜底登录方式。
 */
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { db, type UserRow } from "./db.ts";
import { hashToken, newToken } from "./auth.ts";
import { ApiError } from "./domain.ts";
import { currentUser, startSession } from "./session.ts";
import { nowIso } from "./time.ts";

interface PasskeyRow {
  id: number;
  user_id: number;
  credential_id: string;
  public_key: string;
  counter: number;
  device_type: string;
  backed_up: number;
  transports: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

interface ChallengeRow {
  id: string;
  user_id: number | null;
  challenge: string;
  purpose: string;
  redirect: string;
  expires_at: string;
  created_at: string;
}

const ANDROID_CALLBACK = "etoe://auth/callback";
const CHALLENGE_TTL_MS = 5 * 60_000;
const EXCHANGE_TTL_MS = 2 * 60_000;

function passkeyOut(p: PasskeyRow) {
  let transports: string[] = [];
  try {
    const parsed = JSON.parse(p.transports || "[]") as unknown;
    if (Array.isArray(parsed)) transports = parsed.filter((x): x is string => typeof x === "string");
  } catch {
    transports = [];
  }
  return {
    id: p.id,
    name: p.name,
    deviceType: p.device_type,
    backedUp: p.backed_up === 1,
    transports,
    createdAt: p.created_at,
    lastUsedAt: p.last_used_at,
  };
}

function webauthnContext(req: FastifyRequest): { origin: string; rpID: string; rpName: string } {
  const envOrigin = process.env.ETOE_WEBAUTHN_ORIGIN?.trim();
  const envRpID = process.env.ETOE_WEBAUTHN_RP_ID?.trim();
  const hostHeader = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost");
  const host = hostHeader.split(",")[0].trim() || "localhost";
  const forwardedProto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim();
  const local = host.startsWith("localhost") || host.startsWith("127.0.0.1");
  // 线上在反向代理后：非本机地址统一按 https 计算 origin，避免内层代理把协议改写成 http
  const proto = local ? forwardedProto || req.protocol || "http" : "https";
  const origin = envOrigin || `${proto}://${host}`;
  let hostname = "localhost";
  try {
    hostname = new URL(origin).hostname;
  } catch {
    hostname = host.split(":")[0];
  }
  return { origin, rpID: envRpID || hostname, rpName: "eToe" };
}

function parseTransports(raw: unknown): string[] | undefined {
  try {
    const parsed = JSON.parse(String(raw ?? "[]")) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const list = parsed.filter((x): x is string => typeof x === "string");
    return list.length ? list : undefined;
  } catch {
    return undefined;
  }
}

function sanitizeRedirect(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") return "";
  if (typeof raw === "string" && /^etoe:\/\/auth\/callback(?:\?state=[A-Za-z0-9_-]{8,64})?$/.test(raw)) return raw;
  throw new ApiError(400, "INVALID_REDIRECT", "不支持的回调地址", "redirect");
}

function passkeyNameField(raw: unknown, fallback: string): string {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw !== "string") throw new ApiError(400, "VALIDATION_FAILED", "名称格式不对", "name");
  const name = raw.trim().slice(0, 40);
  if (!name) return fallback;
  return name;
}

export function registerPasskeyRoutes(
  app: FastifyInstance,
  recordAudit: (
    actorId: number | null,
    userId: number | null,
    action: string,
    detail: string,
    req?: FastifyRequest,
  ) => void,
): void {
  /** 与其它路由一致的鉴权（Cookie 会话 / 设备 Bearer / API 令牌与 scope 校验） */
  function requireUser(req: FastifyRequest): UserRow {
    const user = currentUser(req);
    if (!user) throw new ApiError(401, "UNAUTHENTICATED", "请先登录");
    return user;
  }

  function storeChallenge(userId: number | null, challenge: string, purpose: string, redirect: string): string {
    const id = randomUUID();
    const ts = nowIso();
    const expires = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();
    try {
      db.prepare("DELETE FROM passkey_challenge WHERE expires_at < ?").run(ts);
    } catch {
      /* 清理失败不影响 */
    }
    db.prepare(
      "INSERT INTO passkey_challenge(id, user_id, challenge, purpose, redirect, expires_at, created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(id, userId, challenge, purpose, redirect, expires, ts);
    return id;
  }

  function consumeChallenge(id: unknown, purpose: string): ChallengeRow {
    if (typeof id !== "string" || !id) {
      throw new ApiError(400, "CHALLENGE_INVALID", "缺少验证会话，请重试", "challengeId");
    }
    const row = db.prepare("SELECT * FROM passkey_challenge WHERE id = ?").get(id) as unknown as
      | ChallengeRow
      | undefined;
    db.prepare("DELETE FROM passkey_challenge WHERE id = ?").run(id);
    if (!row || row.purpose !== purpose || row.expires_at <= nowIso()) {
      throw new ApiError(400, "CHALLENGE_EXPIRED", "验证已过期或无效，请重试", "challengeId");
    }
    return row;
  }

  function passkeyByIdForUser(userId: number, id: number): PasskeyRow | undefined {
    return db.prepare("SELECT * FROM passkey WHERE id = ? AND user_id = ?").get(id, userId) as unknown as
      | PasskeyRow
      | undefined;
  }

  app.get("/api/v1/auth/passkeys", async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare("SELECT * FROM passkey WHERE user_id = ? ORDER BY id")
      .all(user.id) as unknown as PasskeyRow[];
    return { items: rows.map(passkeyOut) };
  });

  app.post("/api/v1/auth/passkeys/register/options", async (req) => {
    const user = requireUser(req);
    const ctx = webauthnContext(req);
    const existing = db
      .prepare("SELECT credential_id, transports FROM passkey WHERE user_id = ?")
      .all(user.id) as unknown as { credential_id: string; transports: string }[];
    const options = await generateRegistrationOptions({
      rpName: ctx.rpName,
      rpID: ctx.rpID,
      userName: user.username,
      userDisplayName: user.username,
      userID: new TextEncoder().encode(`etoe-user-${user.id}`),
      attestationType: "none",
      excludeCredentials: existing.map((p) => ({
        id: p.credential_id,
        transports: parseTransports(p.transports),
      })),
      authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" },
    });
    const challengeId = storeChallenge(user.id, options.challenge, "register", "");
    return { challengeId, options };
  });

  app.post("/api/v1/auth/passkeys/register/verify", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const challenge = consumeChallenge(body.challengeId, "register");
    if (challenge.user_id !== user.id) throw new ApiError(400, "CHALLENGE_INVALID", "验证会话不匹配");
    const ctx = webauthnContext(req);
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: body.response as RegistrationResponseJSON,
        expectedChallenge: challenge.challenge,
        expectedOrigin: ctx.origin,
        expectedRPID: ctx.rpID,
        requireUserVerification: false,
      });
    } catch (err) {
      throw new ApiError(400, "PASSKEY_VERIFY_FAILED", err instanceof Error ? err.message : "通行密钥验证失败");
    }
    if (!verification.verified || !verification.registrationInfo) {
      throw new ApiError(400, "PASSKEY_VERIFY_FAILED", "通行密钥验证失败");
    }
    const info = verification.registrationInfo;
    const credential = info.credential;
    const dup = db.prepare("SELECT id FROM passkey WHERE credential_id = ?").get(credential.id);
    if (dup) throw new ApiError(409, "PASSKEY_EXISTS", "这个通行密钥已经注册过了");
    const count = (
      db.prepare("SELECT COUNT(*) AS n FROM passkey WHERE user_id = ?").get(user.id) as { n: number }
    ).n;
    if (count >= 20) throw new ApiError(400, "PASSKEY_LIMIT", "最多注册 20 个通行密钥");
    const name = passkeyNameField(body.name, `通行密钥 ${count + 1}`);
    const ts = nowIso();
    const infoRow = db
      .prepare(
        `INSERT INTO passkey(user_id, credential_id, public_key, counter, device_type, backed_up, transports, name, created_at, last_used_at)
         VALUES(?,?,?,?,?,?,?,?,?,NULL)`,
      )
      .run(
        user.id,
        credential.id,
        Buffer.from(credential.publicKey).toString("base64url"),
        credential.counter ?? 0,
        info.credentialDeviceType,
        info.credentialBackedUp ? 1 : 0,
        JSON.stringify(credential.transports ?? []),
        name,
        ts,
      );
    recordAudit(user.id, user.id, "auth.passkey.add", `添加通行密钥「${name}」`, req);
    const row = db.prepare("SELECT * FROM passkey WHERE id = ?").get(Number(infoRow.lastInsertRowid)) as unknown as PasskeyRow;
    return passkeyOut(row);
  });

  app.patch("/api/v1/auth/passkeys/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const row = passkeyByIdForUser(user.id, id);
    if (!row) throw new ApiError(404, "NOT_FOUND", "通行密钥不存在");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = passkeyNameField(body.name, row.name);
    db.prepare("UPDATE passkey SET name = ? WHERE id = ? AND user_id = ?").run(name, id, user.id);
    recordAudit(user.id, user.id, "auth.passkey.rename", `重命名通行密钥「${row.name}」为「${name}」`, req);
    return passkeyOut({ ...row, name });
  });

  app.delete("/api/v1/auth/passkeys/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const row = passkeyByIdForUser(user.id, id);
    if (!row) throw new ApiError(404, "NOT_FOUND", "通行密钥不存在");
    db.prepare("DELETE FROM passkey WHERE id = ? AND user_id = ?").run(id, user.id);
    recordAudit(user.id, user.id, "auth.passkey.remove", `删除通行密钥「${row.name}」`, req);
    return { ok: true };
  });

  app.post("/api/v1/auth/passkeys/login/options", async (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const redirect = sanitizeRedirect(body.redirect);
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const ctx = webauthnContext(req);
    let userId: number | null = null;
    let allowCredentials: { id: string; transports?: string[] }[] | undefined;
    if (username) {
      const user = db.prepare("SELECT id FROM user WHERE username = ?").get(username) as
        | { id: number }
        | undefined;
      if (user) {
        userId = user.id;
        const pks = db
          .prepare("SELECT credential_id, transports FROM passkey WHERE user_id = ?")
          .all(user.id) as unknown as { credential_id: string; transports: string }[];
        allowCredentials = pks.map((p) => ({
          id: p.credential_id,
          transports: parseTransports(p.transports),
        }));
      } else {
        // 不暴露用户名是否存在：给一个空的 allowCredentials，浏览器会提示没有可用通行密钥
        allowCredentials = [];
      }
    }
    const options = await generateAuthenticationOptions({
      rpID: ctx.rpID,
      allowCredentials: allowCredentials && allowCredentials.length > 0 ? allowCredentials : undefined,
      userVerification: "preferred",
    });
    // 显式不存在用户名时仍存 challenge 但不允许 discoverable 到其它账号：allowCredentials=[] 时浏览器无法弹凭据
    const challengeId = storeChallenge(userId, options.challenge, "login", redirect);
    if (username && !userId) return { challengeId, options: { ...options, allowCredentials: [] } };
    return { challengeId, options };
  });

  app.post("/api/v1/auth/passkeys/login/verify", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const challenge = consumeChallenge(body.challengeId, "login");
    const response = body.response as AuthenticationResponseJSON | undefined;
    const credId = response && typeof response.id === "string" ? response.id : "";
    if (!credId) throw new ApiError(400, "PASSKEY_VERIFY_FAILED", "缺少通行密钥响应");
    const pk = db.prepare("SELECT * FROM passkey WHERE credential_id = ?").get(credId) as unknown as
      | PasskeyRow
      | undefined;
    if (!pk) throw new ApiError(401, "PASSKEY_NOT_FOUND", "该通行密钥未注册或已被删除");
    if (challenge.user_id !== null && challenge.user_id !== pk.user_id) {
      throw new ApiError(401, "PASSKEY_MISMATCH", "通行密钥与登录账号不匹配");
    }
    const user = db.prepare("SELECT * FROM user WHERE id = ?").get(pk.user_id) as unknown as UserRow | undefined;
    if (!user) throw new ApiError(401, "PASSKEY_NOT_FOUND", "账号不存在");
    if (user.status !== "active") throw new ApiError(403, "ACCOUNT_DISABLED", "账号已停用，请联系管理员");
    const ctx = webauthnContext(req);
    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: response!,
        expectedChallenge: challenge.challenge,
        expectedOrigin: ctx.origin,
        expectedRPID: ctx.rpID,
        credential: {
          id: pk.credential_id,
          publicKey: new Uint8Array(Buffer.from(pk.public_key, "base64url")),
          counter: pk.counter,
          transports: parseTransports(pk.transports),
        },
        requireUserVerification: false,
      });
    } catch (err) {
      throw new ApiError(401, "PASSKEY_VERIFY_FAILED", err instanceof Error ? err.message : "通行密钥验证失败");
    }
    if (!verification.verified) throw new ApiError(401, "PASSKEY_VERIFY_FAILED", "通行密钥验证失败");
    const ts = nowIso();
    db.prepare(
      "UPDATE passkey SET counter = ?, last_used_at = ?, device_type = ?, backed_up = ? WHERE id = ?",
    ).run(
      verification.authenticationInfo.newCounter,
      ts,
      verification.authenticationInfo.credentialDeviceType,
      verification.authenticationInfo.credentialBackedUp ? 1 : 0,
      pk.id,
    );
    db.prepare("UPDATE user SET last_login_at = ? WHERE id = ?").run(ts, user.id);
    recordAudit(user.id, user.id, "auth.passkey.login", `使用通行密钥「${pk.name}」登录`, req);

    if (challenge.redirect) {
      const code = newToken();
      const expires = new Date(Date.now() + EXCHANGE_TTL_MS).toISOString();
      db.prepare(
        "INSERT INTO passkey_login_code(code_hash, user_id, expires_at, used_at, created_at) VALUES(?,?,?,NULL,?)",
      ).run(hashToken(code), user.id, expires, ts);
      const sep = challenge.redirect.includes("?") ? "&" : "?";
      return { ok: true, redirect: `${challenge.redirect}${sep}code=${encodeURIComponent(code)}` };
    }
    startSession(user.id, req, reply);
    return {
      ok: true,
      user: {
        id: user.id,
        username: user.username,
        timezone: user.timezone,
        role: user.role,
        totpEnabled: !!user.totp_secret,
      },
    };
  });

  app.post("/api/v1/auth/passkey/exchange", async (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!code || code.length > 200) throw new ApiError(400, "VALIDATION_FAILED", "缺少登录凭据", "code");
    const device = body.device as { name?: string; platform?: string } | undefined;
    if (!device || (device.platform !== "android" && device.platform !== "windows")) {
      throw new ApiError(400, "VALIDATION_FAILED", "缺少设备信息", "device");
    }
    const row = db
      .prepare("SELECT * FROM passkey_login_code WHERE code_hash = ?")
      .get(hashToken(code)) as unknown as
      | { code_hash: string; user_id: number; expires_at: string; used_at: string | null }
      | undefined;
    const ts = nowIso();
    if (!row || row.used_at || row.expires_at <= ts) {
      throw new ApiError(401, "CODE_INVALID", "登录凭据无效或已过期，请重新使用通行密钥登录");
    }
    db.prepare("UPDATE passkey_login_code SET used_at = ? WHERE code_hash = ?").run(ts, row.code_hash);
    const user = db.prepare("SELECT * FROM user WHERE id = ?").get(row.user_id) as unknown as UserRow | undefined;
    if (!user) throw new ApiError(401, "CODE_INVALID", "账号不存在");
    if (user.status !== "active") throw new ApiError(403, "ACCOUNT_DISABLED", "账号已停用，请联系管理员");
    const token = newToken();
    const expires = new Date(Date.now() + 90 * 24 * 3600_000).toISOString();
    const info = db
      .prepare("INSERT INTO device(user_id, name, platform, token_hash, created_at, expires_at) VALUES(?,?,?,?,?,?)")
      .run(user.id, String(device.name ?? "Android 手机").slice(0, 40), device.platform, hashToken(token), ts, expires);
    db.prepare("UPDATE user SET last_login_at = ? WHERE id = ?").run(ts, user.id);
    try {
      db.prepare("DELETE FROM passkey_login_code WHERE expires_at < ?").run(new Date(Date.now() - 3600_000).toISOString());
    } catch {
      /* 忽略 */
    }
    return {
      user: { id: user.id, username: user.username, timezone: user.timezone, totpEnabled: !!user.totp_secret },
      device: {
        id: Number(info.lastInsertRowid),
        name: String(device.name ?? "Android 手机"),
        platform: device.platform,
        token,
        expiresAt: expires,
      },
    };
  });
}
