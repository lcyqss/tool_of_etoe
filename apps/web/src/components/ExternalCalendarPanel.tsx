import { useEffect, useState } from "react";
import type { ExternalCalendar } from "../types";
import { api } from "../lib/api";
import { useStore } from "../store";

const PALETTE = ["#7c5cd6", "#3b6fd4", "#1f8a6d", "#d97706", "#c2410c", "#0e7490"];

/** 设置页：外部 ICS 日历订阅（只读聚合到日历视图） */
export function ExternalCalendarPanel() {
  const { notify } = useStore();
  const [items, setItems] = useState<ExternalCalendar[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [color, setColor] = useState(PALETTE[0]);
  const [busy, setBusy] = useState(false);
  const [allBusy, setAllBusy] = useState(false);
  const [error, setError] = useState("");
  const [rowBusy, setRowBusy] = useState<number | null>(null);
  const [confirmId, setConfirmId] = useState<number | null>(null);

  async function load() {
    try {
      const r = await api.externalCalendars();
      setItems(r.items);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取外部日历失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function add() {
    const n = name.trim();
    const u = url.trim();
    if (!n || !u) {
      setError("请填写名称和 ICS 日历地址");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const created = await api.createExternalCalendar({ name: n, url: u, color });
      setItems((cur) => [...cur, created]);
      setName("");
      setUrl("");
      notify(`已添加外部日历「${created.name}」，共 ${created.eventCount} 个日程`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "添加失败");
    } finally {
      setBusy(false);
    }
  }

  async function toggle(cal: ExternalCalendar) {
    if (rowBusy !== null) return;
    setRowBusy(cal.id);
    try {
      const updated = await api.updateExternalCalendar(cal.id, { enabled: !cal.enabled });
      setItems((cur) => cur.map((c) => (c.id === cal.id ? updated : c)));
      notify(updated.enabled ? "已启用外部日历" : "已停用外部日历");
    } catch (e) {
      notify(e instanceof Error ? e.message : "操作失败");
    } finally {
      setRowBusy(null);
    }
  }

  async function refreshOne(cal: ExternalCalendar) {
    if (rowBusy !== null) return;
    setRowBusy(cal.id);
    try {
      const updated = await api.refreshExternalCalendar(cal.id);
      setItems((cur) => cur.map((c) => (c.id === cal.id ? updated : c)));
      if (updated.lastError) notify(`刷新失败：${updated.lastError}`);
      else notify(`已刷新「${updated.name}」，共 ${updated.eventCount} 个日程`);
    } catch (e) {
      notify(e instanceof Error ? e.message : "刷新失败");
    } finally {
      setRowBusy(null);
    }
  }

  async function refreshAll() {
    if (allBusy || items.length === 0) return;
    setAllBusy(true);
    try {
      const result = await api.refreshAllExternalCalendars();
      setItems(result.items);
      if (result.failed > 0) notify(`已刷新 ${result.refreshed} 个，${result.failed} 个失败`);
      else notify(`已刷新全部 ${result.refreshed} 个外部日历`);
    } catch (e) {
      notify(e instanceof Error ? e.message : "刷新失败");
    } finally {
      setAllBusy(false);
    }
  }

  async function remove(cal: ExternalCalendar) {
    if (rowBusy !== null) return;
    if (confirmId !== cal.id) {
      setConfirmId(cal.id);
      window.setTimeout(() => setConfirmId((prev) => (prev === cal.id ? null : prev)), 3000);
      return;
    }
    setRowBusy(cal.id);
    try {
      await api.deleteExternalCalendar(cal.id);
      setItems((cur) => cur.filter((c) => c.id !== cal.id));
      setConfirmId(null);
      notify("已删除外部日历");
    } catch (e) {
      notify(e instanceof Error ? e.message : "删除失败");
    } finally {
      setRowBusy(null);
    }
  }

  return (
    <section>
      <h3>外部日历</h3>
      <div className="setting-row">
        <div>
          <div className="setting-title">订阅外部 ICS 日历（只读聚合）</div>
          <div className="hint">
            添加 Google / Apple / Outlook 等公开或带令牌的 ICS 订阅地址，事件会按颜色合并显示在日历视图；不会写回外部日历。出于安全考虑会拦截本机/内网地址，单文件上限 2MB、超时 8 秒；地址可能含私密令牌，不进入 JSON 导出备份。
          </div>
        </div>
        <div className="inline external-cal-head-actions">
          <button
            className="ghost sm"
            disabled={allBusy || items.length === 0}
            onClick={() => void refreshAll()}
          >
            {allBusy ? "刷新中…" : "全部刷新"}
          </button>
          <span className="hint">{items.length}/10</span>
        </div>
      </div>

      <div className="external-cal-form">
        <input
          className="control external-name-input"
          value={name}
          maxLength={40}
          placeholder="名称（如：工作日历）"
          onChange={(e) => {
            setName(e.target.value);
            setError("");
          }}
        />
        <input
          className="control external-url-input"
          value={url}
          maxLength={1000}
          placeholder="https://…/calendar.ics"
          onChange={(e) => {
            setUrl(e.target.value);
            setError("");
          }}
        />
        <div className="palette external-cal-colors">
          {PALETTE.map((c) => (
            <button
              key={c}
              type="button"
              className={`swatch${color === c ? " on" : ""}`}
              style={{ background: c }}
              aria-label={`颜色 ${c}`}
              onClick={() => setColor(c)}
            />
          ))}
        </div>
        <button className="primary sm" disabled={busy || !name.trim() || !url.trim()} onClick={() => void add()}>
          {busy ? "抓取中…" : "添加外部日历"}
        </button>
      </div>
      {error && <div className="field-error">{error}</div>}
      {loading && <div className="hint mt8">读取中…</div>}
      {!loading && items.length === 0 && (
        <div className="hint mt8">还没有外部日历。添加上方 ICS 地址后，在「日历」里即可看到只读事件。</div>
      )}
      <div className="external-cal-list">
        {items.map((cal) => (
          <div className={`external-cal-row${cal.enabled ? "" : " is-off"}`} key={cal.id}>
            <div className="external-cal-main">
              <div className="setting-title">
                <i className="dot" style={{ background: cal.color }} />
                {cal.name}
                <em className={`badge${cal.enabled ? " ok" : ""}`}>{cal.enabled ? "启用" : "停用"}</em>
                {cal.lastError && <em className="badge high">刷新失败</em>}
              </div>
              <code className="external-cal-url" title={cal.url}>
                {cal.url}
              </code>
              <div className="hint">
                {cal.eventCount} 个事件
                {cal.lastFetchedAt
                  ? ` · 上次抓取 ${new Date(cal.lastFetchedAt).toLocaleString("zh-CN", { hour12: false })}`
                  : ""}
                {cal.lastError ? ` · ${cal.lastError}` : ""}
              </div>
            </div>
            <div className="inline external-cal-actions">
              <button
                className="ghost sm"
                disabled={rowBusy !== null}
                onClick={() => void refreshOne(cal)}
              >
                {rowBusy === cal.id ? "处理中…" : "刷新"}
              </button>
              <button className="ghost sm" disabled={rowBusy !== null} onClick={() => void toggle(cal)}>
                {cal.enabled ? "停用" : "启用"}
              </button>
              <button
                className={`ghost sm danger${confirmId === cal.id ? " armed" : ""}`}
                disabled={rowBusy !== null}
                onClick={() => void remove(cal)}
              >
                {confirmId === cal.id ? "确认删除？" : "删除"}
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
