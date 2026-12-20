import { useEffect, useState } from "react";
import { api, getBase } from "../lib/api";
import { useStore } from "../store";

/** 设置页：ICS 日历订阅地址（含令牌，日历客户端可免请求头自动刷新） */
export function CalendarSubscriptionPanel() {
  const { notify } = useStore();
  const [url, setUrl] = useState<string | null>(null);
  const [createdAt, setCreatedAt] = useState<string | null>(null);
  const [lastAccessedAt, setLastAccessedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [armed, setArmed] = useState(false);

  const base = (getBase() || window.location.origin).replace(/\/+$/, "");
  const fullUrl = url ? `${base}${url}` : "";

  useEffect(() => {
    let cancelled = false;
    api
      .calendarSubscription()
      .then((r) => {
        if (cancelled) return;
        setUrl(r.url);
        setCreatedAt(r.createdAt);
        setLastAccessedAt(r.lastAccessedAt);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "读取失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function rotate() {
    const had = !!url;
    setBusy(true);
    setError("");
    try {
      const r = await api.rotateCalendarSubscription();
      setUrl(r.url);
      setCreatedAt(r.createdAt);
      setLastAccessedAt(r.lastAccessedAt);
      setArmed(false);
      notify(had ? "已重新生成订阅地址，旧地址已失效" : "已生成订阅地址");
    } catch (e) {
      setError(e instanceof Error ? e.message : "生成失败");
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    if (!armed) {
      setArmed(true);
      window.setTimeout(() => setArmed(false), 3000);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.disableCalendarSubscription();
      setUrl(null);
      setCreatedAt(null);
      setLastAccessedAt(null);
      setArmed(false);
      notify("已停用日历订阅");
    } catch (e) {
      setError(e instanceof Error ? e.message : "停用失败");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!fullUrl) return;
    try {
      await navigator.clipboard.writeText(fullUrl);
      notify("已复制订阅地址");
    } catch {
      notify("复制失败，请手动选择文本复制");
    }
  }

  return (
    <section>
      <h3>日历订阅</h3>
      <div className="setting-row">
        <div>
          <div className="setting-title">ICS 订阅地址</div>
          <div className="hint">
            把地址添加到 Apple 日历 / Google 日历等支持订阅的客户端，会自动定期刷新任务与时间块。地址含访问令牌，请勿公开；重新生成后旧地址立即失效。时间块导出为忙碌日程，任务不占用时间。
          </div>
        </div>
        {loading ? (
          <span className="hint">读取中…</span>
        ) : url ? (
          <div className="inline">
            <button className="ghost sm" onClick={() => void copy()}>
              复制订阅地址
            </button>
            <button className="ghost sm" disabled={busy} onClick={() => void rotate()}>
              重新生成
            </button>
            <button
              className={`ghost sm danger${armed ? " armed" : ""}`}
              disabled={busy}
              onClick={() => void disable()}
            >
              {armed ? "确认停用" : "停用"}
            </button>
          </div>
        ) : (
          <button className="primary sm" disabled={busy} onClick={() => void rotate()}>
            生成订阅地址
          </button>
        )}
      </div>

      {url && (
        <div className="calendar-sub-box">
          <code className="token-secret calendar-sub-url">{fullUrl}</code>
          <div className="hint">
            {createdAt ? `生成于 ${new Date(createdAt).toLocaleString("zh-CN", { hour12: false })}` : ""}
            {lastAccessedAt
              ? ` · 最近被日历客户端访问 ${new Date(lastAccessedAt).toLocaleString("zh-CN", { hour12: false })}`
              : " · 尚未被日历客户端访问"}
          </div>
        </div>
      )}
      {error && <div className="field-error">{error}</div>}
    </section>
  );
}
