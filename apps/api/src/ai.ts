/**
 * BYOK AI（用户自带 OpenAI 兼容服务）：
 * - API Key 使用 AES-256-GCM 加密存储（密钥取 ETOE_AI_ENC_KEY，否则在 server_state 生成持久随机密钥）；
 *   配置接口只返回掩码提示，不返回明文；默认关闭，所有调用必须用户显式触发；
 * - 服务端代理调用：仅允许公开 http/https 地址（复用 SSRF 校验，可用 ETOE_AI_ALLOW_PRIVATE=1 供测试），
 *   不记录请求/响应日志与 API Key；超时 20 秒；
 * - 能力：快速记自然语言解析（返回结构化字段供预览后应用）、任务拆解为子任务、复盘草稿润色。
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { db, getState, setState, type UserRow } from "./db.ts";
import { currentUser } from "./session.ts";
import { ApiError, str, boolField } from "./domain.ts";
import { nowIso, localDate } from "./time.ts";
import { assertPublicFeedUrl } from "./externalCalendar.ts";

interface AiConfigRow {
  user_id: number;
  enabled: number;
  base_url: string;
  model: string;
  api_key_cipher: string;
  updated_at: string;
}

function requireUser(req: FastifyRequest): UserRow {
  const user = currentUser(req);
  if (!user) throw new ApiError(401, "UNAUTHENTICATED", "请先登录");
  return user;
}

function encryptionKey(): Buffer {
  const env = process.env.ETOE_AI_ENC_KEY?.trim();
  if (env) {
    if (/^[0-9a-fA-F]{64}$/.test(env)) return Buffer.from(env, "hex");
    try {
      const buf = Buffer.from(env, "base64");
      if (buf.length === 32) return buf;
    } catch {
      /* 回落到数据库持久密钥 */
    }
  }
  let stored = getState("ai_enc_key", "");
  if (!stored) {
    stored = randomBytes(32).toString("base64");
    setState("ai_enc_key", stored);
  }
  return Buffer.from(stored, "base64");
}

function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), enc.toString("base64url")].join(":");
}

function decryptSecret(value: string): string {
  const parts = value.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("密钥格式损坏");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(parts[1], "base64url"));
  decipher.setAuthTag(Buffer.from(parts[2], "base64url"));
  const plain = Buffer.concat([decipher.update(Buffer.from(parts[3], "base64url")), decipher.final()]);
  return plain.toString("utf8");
}

function configRow(userId: number): AiConfigRow | undefined {
  return db.prepare("SELECT * FROM ai_config WHERE user_id = ?").get(userId) as unknown as AiConfigRow | undefined;
}

function configOut(row: AiConfigRow | undefined) {
  let keyHint = "";
  let hasApiKey = false;
  if (row?.api_key_cipher) {
    try {
      const plain = decryptSecret(row.api_key_cipher);
      hasApiKey = plain.length > 0;
      keyHint = hasApiKey ? "••••" + plain.slice(-4) : "";
    } catch {
      hasApiKey = false;
    }
  }
  const enabled = row?.enabled === 1;
  const baseUrl = row?.base_url ?? "";
  const model = row?.model ?? "";
  return {
    enabled,
    baseUrl,
    model,
    hasApiKey,
    apiKeyHint: keyHint,
    configured: enabled && !!baseUrl && !!model && hasApiKey,
    updatedAt: row?.updated_at ?? null,
  };
}

function normalizeBaseUrl(raw: unknown): string {
  if (typeof raw !== "string") throw new ApiError(400, "VALIDATION_FAILED", "接口地址格式不对", "baseUrl");
  const url = raw.trim().replace(/\/+$/, "");
  if (!url || url.length > 300) throw new ApiError(400, "VALIDATION_FAILED", "接口地址长度要在 1–300 之间", "baseUrl");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ApiError(400, "VALIDATION_FAILED", "接口地址格式不对（例如 https://api.openai.com/v1）", "baseUrl");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ApiError(400, "VALIDATION_FAILED", "接口地址只支持 http/https", "baseUrl");
  }
  if (parsed.username || parsed.password) {
    throw new ApiError(400, "VALIDATION_FAILED", "接口地址不要内嵌用户名密码", "baseUrl");
  }
  return url;
}

async function callProvider(
  config: { baseUrl: string; model: string; apiKey: string },
  messages: { role: "system" | "user"; content: string }[],
  maxTokens = 500,
): Promise<string> {
  const target = `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    throw new ApiError(400, "AI_CONFIG_INVALID", "AI 接口地址不合法");
  }
  try {
    await assertPublicFeedUrl(url, process.env.ETOE_AI_ALLOW_PRIVATE === "1");
  } catch (err) {
    const msg = err instanceof Error ? err.message.replace("日历地址", "AI 接口地址") : "AI 接口地址不合法";
    throw new ApiError(400, "AI_CONFIG_INVALID", msg, "baseUrl");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    let res: Response;
    try {
      res = await fetch(target, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.apiKey}`,
          Accept: "application/json",
        },
        body: JSON.stringify({
          model: config.model,
          messages,
          temperature: 0.2,
          max_tokens: maxTokens,
          stream: false,
        }),
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted) throw new ApiError(504, "AI_TIMEOUT", "AI 服务请求超时（20 秒）");
      throw new ApiError(502, "AI_PROVIDER_ERROR", `无法连接 AI 服务：${err instanceof Error ? err.message : String(err)}`);
    }
    const text = await res.text();
    if (!res.ok) {
      throw new ApiError(502, "AI_PROVIDER_ERROR", `AI 服务返回 HTTP ${res.status}：${text.slice(0, 200)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new ApiError(502, "AI_PROVIDER_ERROR", "AI 服务返回的不是 JSON");
    }
    const content = (parsed as { choices?: { message?: { content?: unknown } }[] })?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new ApiError(502, "AI_PROVIDER_ERROR", "AI 服务没有返回内容");
    }
    return content.trim();
  } finally {
    clearTimeout(timer);
  }
}

function effectiveConfig(userId: number): { baseUrl: string; model: string; apiKey: string } {
  const row = configRow(userId);
  if (!row || row.enabled !== 1 || !row.base_url || !row.model || !row.api_key_cipher) {
    throw new ApiError(409, "AI_NOT_CONFIGURED", "还没有启用 AI 助手，请到 设置 → 自动化与集成 → AI 助手 配置");
  }
  try {
    return { baseUrl: row.base_url, model: row.model, apiKey: decryptSecret(row.api_key_cipher) };
  } catch {
    throw new ApiError(409, "AI_NOT_CONFIGURED", "AI 密钥无法解密，请重新保存 API Key");
  }
}

function extractJsonObject(content: string): Record<string, unknown> {
  let text = content.trim();
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first < 0 || last <= first) throw new ApiError(502, "AI_INVALID_JSON", "AI 返回内容不是 JSON");
  try {
    const parsed = JSON.parse(text.slice(first, last + 1)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ApiError(502, "AI_INVALID_JSON", "AI 返回内容不是 JSON 对象");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(502, "AI_INVALID_JSON", "AI 返回的 JSON 无法解析");
  }
}

function validDateKey(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const d = v.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const [y, m, day] = d.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== day) return null;
  return d;
}

function validTime(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) return null;
  return t;
}

export function registerAiRoutes(
  app: FastifyInstance,
  recordAudit: (actorId: number | null, userId: number | null, action: string, detail: string, req?: FastifyRequest) => void,
): void {
  app.get("/api/v1/ai/config", async (req) => {
    const user = requireUser(req);
    return configOut(configRow(user.id));
  });

  app.put("/api/v1/ai/config", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const current = configRow(user.id);
    let baseUrl = current?.base_url ?? "";
    let model = current?.model ?? "";
    let cipher = current?.api_key_cipher ?? "";
    let enabled = current?.enabled === 1;
    if (body.baseUrl !== undefined) baseUrl = normalizeBaseUrl(body.baseUrl);
    if (body.model !== undefined) {
      if (typeof body.model !== "string") throw new ApiError(400, "VALIDATION_FAILED", "模型名必须是文字", "model");
      model = body.model.trim().slice(0, 80);
    }
    if (body.apiKey !== undefined) {
      if (typeof body.apiKey !== "string") throw new ApiError(400, "VALIDATION_FAILED", "API Key 格式不对", "apiKey");
      const key = body.apiKey.trim();
      if (key.length > 500) throw new ApiError(400, "VALIDATION_FAILED", "API Key 过长", "apiKey");
      if (key) cipher = encryptSecret(key);
    }
    if (body.clearApiKey === true) cipher = "";
    if (body.enabled !== undefined) enabled = boolField(body.enabled, "enabled");
    if (enabled && (!baseUrl || !model || !cipher)) {
      throw new ApiError(400, "AI_CONFIG_INCOMPLETE", "启用 AI 前请填写接口地址、模型和 API Key", "enabled");
    }
    const ts = nowIso();
    db.prepare(
      `INSERT INTO ai_config(user_id, enabled, base_url, model, api_key_cipher, updated_at)
       VALUES(?,?,?,?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, base_url = excluded.base_url,
         model = excluded.model, api_key_cipher = excluded.api_key_cipher, updated_at = excluded.updated_at`,
    ).run(user.id, enabled ? 1 : 0, baseUrl, model, cipher, ts);
    recordAudit(user.id, user.id, "ai.config.update", `更新 AI 配置：${enabled ? "启用" : "停用"} / ${model || "未填模型"}`, req);
    return configOut(configRow(user.id));
  });

  app.post("/api/v1/ai/test", async (req) => {
    const user = requireUser(req);
    const cfg = effectiveConfig(user.id);
    const reply = await callProvider(
      cfg,
      [
        { role: "system", content: "你是连通性测试助手，请只回复 OK。" },
        { role: "user", content: "ping" },
      ],
      16,
    );
    return { ok: true, reply: reply.slice(0, 120), model: cfg.model };
  });

  app.post("/api/v1/ai/quick-parse", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const text = str(body.text, "text", 1, 500).trim();
    const cfg = effectiveConfig(user.id);
    const projects = (
      db
        .prepare("SELECT name FROM project WHERE user_id = ? AND deleted_at IS NULL ORDER BY sort, id")
        .all(user.id) as unknown as { name: string }[]
    ).map((p) => p.name);
    const today = localDate(user.timezone);
    const weekday = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][new Date(`${today}T12:00:00Z`).getUTCDay()];
    const content = await callProvider(
      cfg,
      [
        {
          role: "system",
          content:
            "你是个人任务快速记解析助手。只输出一个 JSON 对象，不要 Markdown、不要解释。字段：title（字符串，必填：任务核心内容，去掉日期/时间/项目/标签/提醒/优先级修饰），" +
            "date（YYYY-MM-DD 或 null，相对给定今天计算），time（HH:mm 24小时制 或 null），projectName（必须是给定项目之一，否则 null），" +
            "tags（字符串数组，最多 5 个，每个不超过 12 字，不带 #），priority（0 低 / 1 普通 / 2 高），estimateMinutes（整数 1–1440 或 null），" +
            "remindOffsets（整数分钟数组，最多 5 个，非正数表示提前或到点 0，如 提前1小时 → [-60]；没有提到则 null）。不要编造未提到的字段。",
        },
        {
          role: "user",
          content: JSON.stringify({ today, weekday, timezone: user.timezone, projects: projects.slice(0, 100), text }),
        },
      ],
      400,
    );
    const obj = extractJsonObject(content);
    const rawTags = Array.isArray(obj.tags) ? obj.tags : [];
    const tags: string[] = [];
    for (const raw of rawTags) {
      if (typeof raw !== "string") continue;
      const tag = raw.trim().replace(/^#/, "").slice(0, 12);
      if (tag && !tags.includes(tag)) tags.push(tag);
      if (tags.length >= 5) break;
    }
    let projectName: string | null = null;
    if (typeof obj.projectName === "string" && obj.projectName.trim()) {
      const wanted = obj.projectName.trim().toLowerCase();
      const match = projects.find((p) => p.toLowerCase() === wanted);
      if (match) projectName = match;
    }
    const prio = obj.priority === 0 || obj.priority === 2 ? obj.priority : 1;
    const estimateRaw = Number(obj.estimateMinutes);
    const estimateMinutes =
      Number.isFinite(estimateRaw) && Number.isInteger(estimateRaw) && estimateRaw >= 1 && estimateRaw <= 1440
        ? estimateRaw
        : null;
    let remindOffsets: number[] | null = null;
    if (Array.isArray(obj.remindOffsets)) {
      const offs: number[] = [];
      for (const raw of obj.remindOffsets) {
        if (typeof raw !== "number" || !Number.isInteger(raw) || raw > 0 || raw < -1440) continue;
        if (!offs.includes(raw)) offs.push(raw);
        if (offs.length >= 5) break;
      }
      remindOffsets = offs;
    }
    const result = {
      title:
        typeof obj.title === "string" && obj.title.trim()
          ? obj.title.trim().slice(0, 80)
          : text.slice(0, 80),
      date: validDateKey(obj.date),
      time: validTime(obj.time),
      projectName,
      tags,
      priority: prio,
      estimateMinutes,
      remindOffsets,
    };
    return { result, model: cfg.model };
  });

  app.post("/api/v1/ai/task-breakdown", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const title = str(body.title, "title", 1, 80).trim();
    const notes = typeof body.notes === "string" ? body.notes.trim().slice(0, 800) : "";
    const count = Math.min(10, Math.max(2, Number(body.count ?? 5) || 5));
    const cfg = effectiveConfig(user.id);
    const content = await callProvider(
      cfg,
      [
        {
          role: "system",
          content:
            '你是任务拆解助手。把任务拆成可执行的具体子任务（中文，每条不超过 80 字，不要编号、不要标点开头）。只输出 JSON：{"steps":["..."]}，按先后顺序，最多 ' +
            count +
            " 条。",
        },
        { role: "user", content: JSON.stringify({ title, notes, count }) },
      ],
      600,
    );
    const obj = extractJsonObject(content);
    const raw = Array.isArray(obj.steps) ? obj.steps : [];
    const steps: string[] = [];
    for (const rawStep of raw) {
      if (typeof rawStep !== "string") continue;
      const step = rawStep.replace(/^[\s\d.、()（）-]+/, "").trim().slice(0, 80);
      if (step && !steps.includes(step)) steps.push(step);
      if (steps.length >= count) break;
    }
    if (steps.length === 0) throw new ApiError(502, "AI_INVALID_JSON", "AI 没有返回可用的子任务");
    return { steps, model: cfg.model };
  });

  app.post("/api/v1/ai/review-draft", async (req) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const markdown = str(body.markdown, "markdown", 1, 12000).trim();
    const cfg = effectiveConfig(user.id);
    const content = await callProvider(
      cfg,
      [
        {
          role: "system",
          content:
            "你是个人复盘写作助手。根据给定的周期复盘 Markdown 报告，输出一版更易读的复盘草稿（中文）：保留全部事实与数字，不要编造数据；包含「本周期亮点 / 卡点 / 下周期三个重点」结构。只输出 Markdown 草稿正文。",
        },
        { role: "user", content: markdown },
      ],
      1200,
    );
    return { draft: content.slice(0, 8000), model: cfg.model };
  });
}
