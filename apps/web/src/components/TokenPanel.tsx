import { useEffect, useState } from "react";
import { api, getBase, type ApiToken } from "../lib/api";
import { useStore } from "../store";

const SCOPES = [
  { id: "read", label: "只读", hint: "任务 / 计划 / 日历 / 统计 / 复盘 / 导出" },
  { id: "write", label: "写入", hint: "任务 / 项目 / 目标 / 时间块 / 专注等增删改" },
  { id: "inbox", label: "速记", hint: "收集箱速记读写" },
  { id: "account", label: "账号与设置", hint: "设置、令牌、Webhook、日历订阅、导入与清空" },
  { id: "admin", label: "管理后台", hint: "管理员用户管理接口", adminOnly: true },
] as const;

const EXPIRY_OPTIONS = [
  { value: "7", label: "7 天" },
  { value: "30", label: "30 天" },
  { value: "90", label: "90 天" },
  { value: "365", label: "1 年" },
  { value: "never", label: "永不过期" },
] as const;

const scopeLabel = (id: string) => SCOPES.find((s) => s.id === id)?.label ?? id;

function tokenScopeText(t: ApiToken): string {
  if (t.kind === "webhook") return "仅 Webhook 收集";
  const labels = SCOPES.filter((s) => t.scopes.includes(s.id)).map((s) => s.label);
  return labels.length ? labels.join(" / ") : "无权限";
}

function tokenExpiryText(t: ApiToken): string {
  if (!t.expiresAt) return "永不过期";
  const at = new Date(t.expiresAt).toLocaleString("zh-CN", { hour12: false });
  return t.expired ? `已过期（${at}）` : `有效至 ${at}`;
}

/** 设置页：个人 API 令牌与 Webhook 收集令牌（生成时只显示一次明文，库里只存哈希） */
export function TokenPanel() {
  const { notify, me } = useStore();
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"api" | "webhook">("api");
  const [scopes, setScopes] = useState<string[]>(["read", "write", "inbox"]);
  const [expiry, setExpiry] = useState<string>("90");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<(ApiToken & { token: string }) | null>(null);
  const [armedId, setArmedId] = useState<number | null>(null);

  const base = (getBase() || window.location.origin).replace(/\/+$/, "");
  const availableScopes = SCOPES.filter((s) => !("adminOnly" in s && s.adminOnly) || me?.role === "admin");

  useEffect(() => {
    let cancelled = false;
    api
      .tokens()
      .then((r) => {
        if (!cancelled) setTokens(r.items);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify("已复制");
    } catch {
      notify("复制失败，请手动选择文本复制");
    }
  }

  function toggleScope(id: string) {
    setScopes((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setError("");
  }

  async function create() {
    const n = name.trim();
    if (!n) {
      setError("给令牌起个名字");
      return;
    }
    if (kind === "api" && scopes.length === 0) {
      setError("至少选择一个令牌权限");
      return;
    }
    setCreating(true);
    setError("");
    try {
      const r = await api.createToken({
        name: n,
        kind,
        ...(kind === "api" ? { scopes } : {}),
        expiresInDays: expiry === "never" ? null : Number(expiry),
      });
      setCreated(r);
      setName("");
      setTokens((await api.tokens()).items);
      notify(kind === "webhook" ? "已生成 Webhook 令牌" : "已生成 API 令牌");
    } catch (e) {
      setError(e instanceof Error ? e.message : "生成失败");
    } finally {
      setCreating(false);
    }
  }

  async function revoke(id: number) {
    try {
      await api.revokeToken(id);
      setTokens((prev) => prev.filter((t) => t.id !== id));
      if (created?.id === id) setCreated(null);
      notify("已撤销令牌");
    } catch (e) {
      notify(e instanceof Error ? e.message : "撤销失败");
    }
  }

  function handleRevoke(t: ApiToken) {
    if (armedId !== t.id) {
      setArmedId(t.id);
      window.setTimeout(() => setArmedId((prev) => (prev === t.id ? null : prev)), 3000);
      return;
    }
    setArmedId(null);
    void revoke(t.id);
  }

  const webhookUrl = (t: ApiToken & { token: string }) =>
    `${base}/api/v1/webhook/capture?token=${encodeURIComponent(t.token)}`;

  function apiExample(t: ApiToken & { token: string }): string {
    const auth = `-H "Authorization: Bearer ${t.token}"`;
    if (t.scopes.includes("read")) return `curl "${base}/api/v1/tasks" ${auth}`;
    if (t.scopes.includes("inbox")) {
      return `curl -X POST "${base}/api/v1/inbox" ${auth} -H "Content-Type: application/json" -d '{"content":"明天 9点 交周报 @工作"}'`;
    }
    if (t.scopes.includes("write")) {
      return `curl -X POST "${base}/api/v1/projects" ${auth} -H "Content-Type: application/json" -d '{"name":"新项目"}'`;
    }
    if (t.scopes.includes("account")) return `curl "${base}/api/v1/settings" ${auth}`;
    return `curl "${base}/api/v1/admin/overview" ${auth}`;
  }

  return (
    <section>
      <h3>自动化与令牌</h3>
      <div className="setting-row">
        <div>
          <div className="setting-title">个人 API / Webhook 令牌</div>
          <div className="hint">
            API 令牌可通过 <code>Authorization: Bearer</code> 调用接口，按所选权限最小化授权；Webhook 令牌只能向收件箱写入速记，适合快捷指令 / 浏览器扩展。可设置有效期，令牌过期后自动失效并在列表标记；令牌只在生成时显示一次，数据库只存哈希，修改密码会全部吊销。
          </div>
        </div>
      </div>

      <div className="token-create">
        <input
          className="control token-name-input"
          value={name}
          maxLength={40}
          placeholder="令牌名称，比如：快捷指令 / 浏览器扩展"
          onChange={(e) => {
            setName(e.target.value);
            setError("");
          }}
        />
        <div className="chips">
          <button className={`chip${kind === "api" ? " on" : ""}`} onClick={() => setKind("api")}>
            API 令牌
          </button>
          <button className={`chip${kind === "webhook" ? " on" : ""}`} onClick={() => setKind("webhook")}>
            Webhook 收集
          </button>
        </div>
        <button className="primary sm" disabled={creating || !name.trim()} onClick={() => void create()}>
          {creating ? "生成中…" : "生成令牌"}
        </button>
      </div>

      <div className="token-options">
        {kind === "api" && (
          <div className="token-option-row">
            <span className="hint token-option-label">令牌权限</span>
            <div className="chips token-scope-chips">
              {availableScopes.map((s) => (
                <button
                  key={s.id}
                  className={`chip${scopes.includes(s.id) ? " on" : ""}`}
                  title={s.hint}
                  onClick={() => toggleScope(s.id)}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="token-option-row">
          <span className="hint token-option-label">有效期</span>
          <div className="chips token-expiry-chips">
            {EXPIRY_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                className={`chip${expiry === opt.value ? " on" : ""}`}
                onClick={() => setExpiry(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        <div className="hint">
          {kind === "webhook"
            ? "Webhook 令牌固定只能向收件箱写入速记，不能读取数据。"
            : `权限说明：${availableScopes
                .filter((s) => scopes.includes(s.id))
                .map((s) => `${s.label}（${s.hint}）`)
                .join("；") || "尚未选择权限"}`}
        </div>
      </div>
      {error && <div className="field-error">{error}</div>}

      {created && (
        <div className="token-created">
          <div className="token-created-head">
            <strong>{created.kind === "webhook" ? "Webhook 令牌已生成" : "API 令牌已生成"}</strong>
            <button
              className="ghost sm"
              onClick={() => void copy(created.kind === "webhook" ? webhookUrl(created) : created.token)}
            >
              复制
            </button>
          </div>
          <div className="hint">
            只显示这一次，请立即保存。权限：{tokenScopeText(created)} · 有效期：{tokenExpiryText(created)}
          </div>
          {created.kind === "webhook" ? (
            <>
              <code className="token-secret">{webhookUrl(created)}</code>
              <div className="hint">
                向该地址 POST JSON：<code>{'{"content":"明天 9点 交周报 @工作"}'}</code>；也支持把令牌放在{" "}
                <code>Authorization: Bearer</code> 请求头。
              </div>
              <pre className="token-example">{`curl -X POST "${webhookUrl(created)}" -H "Content-Type: application/json" -d '{"content":"明天 9点 交周报 @工作"}'`}</pre>
            </>
          ) : (
            <>
              <code className="token-secret">{created.token}</code>
              <div className="hint">
                请求头带上 <code>Authorization: Bearer 令牌</code>，仅能访问所选权限允许的接口；例如：
              </div>
              <pre className="token-example">{apiExample(created)}</pre>
            </>
          )}
        </div>
      )}

      <div className="token-list">
        {loading ? (
          <div className="empty sm">加载中…</div>
        ) : tokens.length === 0 ? (
          <div className="hint token-empty">还没有令牌。</div>
        ) : (
          tokens.map((t) => (
            <div className="token-row" key={t.id}>
              <div className="token-row-main">
                <div className="setting-title">
                  {t.name}
                  <em className={`badge${t.kind === "webhook" ? " ok" : " high"}`}>
                    {t.kind === "webhook" ? "Webhook" : "API"}
                  </em>
                  {t.expired && <em className="badge wh-failed">已过期</em>}
                </div>
                <div className={`hint${t.expired ? " field-warn" : ""}`}>
                  权限：{tokenScopeText(t)} · {tokenExpiryText(t)}
                </div>
                <div className="hint">
                  创建于 {new Date(t.createdAt).toLocaleString("zh-CN", { hour12: false })} ·{" "}
                  {t.lastUsedAt
                    ? `最近使用 ${new Date(t.lastUsedAt).toLocaleString("zh-CN", { hour12: false })}`
                    : "从未使用"}
                </div>
              </div>
              <button
                className={`ghost sm danger${armedId === t.id ? " armed" : ""}`}
                onClick={() => handleRevoke(t)}
              >
                {armedId === t.id ? "确认撤销" : "撤销"}
              </button>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
