import { useEffect, useState } from "react";
import { api, type ApiReminderDiagnostics } from "../lib/api";

function eventLabel(e: string): string {
  return e === "fired" ? "响铃" : e === "suppressed" ? "已抑制" : e === "action" ? "通知操作" : e;
}

function detailLabel(ev: ApiReminderDiagnostics["events"][number]): string {
  const d = ev.detail ?? "";
  if (ev.event === "fired") {
    if (d === "auto") return "自动提醒";
    if (d === "snooze") return "推迟后提醒";
    if (d === "nudge") return "逾期催促";
    return d;
  }
  if (ev.event === "action") {
    if (d === "done") return "通知里点了完成";
    if (d === "skip") return "通知里点了跳过";
    if (d === "mute") return "通知里点了今天不再提醒";
    if (d === "tomorrow") return "通知里点了改到明天";
    if (d.startsWith("snooze")) return `通知里推迟（${d.replace(/^snooze\s*/, "") || "默认时长"}）`;
    return d;
  }
  return d;
}

/** 设置页：统一提醒策略、多端路由与通知事件排障 */
export function ReminderDiagnosticsPanel({ refreshKey }: { refreshKey?: number | string }) {
  const [data, setData] = useState<ApiReminderDiagnostics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function load() {
    setLoading(true);
    setError("");
    try {
      setData(await api.reminderDiagnostics(80));
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // 设置保存后自动刷新策略面板，避免切换路由后还显示旧值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  const policy = data?.policy;
  const routing = policy?.routing;

  return (
    <section>
      <h3>提醒排障</h3>
      {error && <div className="field-error">{error}</div>}
      {loading && !data && <div className="empty sm">读取中…</div>}
      {data && policy && routing && (
        <>
          <div className="setting-row">
            <div>
              <div className="setting-title">当前策略</div>
              <div className="hint diag-policy">
                时区 {policy.timezone} · 免打扰{" "}
                {policy.quietHours.enabled ? `${policy.quietHours.from}–${policy.quietHours.to}` : "关闭"} · 推迟默认{" "}
                {policy.snooze.defaultMinutes} 分钟（{policy.snooze.options.join(" / ")}） · 全天提醒{" "}
                {policy.allDayRemindAt} · 逾期催促{" "}
                {policy.overdueNudge.enabled ? `${policy.overdueNudge.offsets.join(" / ")} 分钟` : "关闭"} · 静默{" "}
                {policy.globalMuteUntil
                  ? `至 ${new Date(policy.globalMuteUntil).toLocaleString("zh-CN", { hour12: false })}`
                  : "未开启"}{" "}
                · 逾期提示 {policy.overduePromptDays} 天
              </div>
            </div>
          </div>

          <div className="setting-row">
            <div>
              <div className="setting-title">多端路由</div>
              <div className="hint diag-routing">
                {routing.mode === "primary"
                  ? routing.primaryDeviceId
                    ? `主设备优先：主设备 #${routing.primaryDeviceId} 响铃；主设备离线时其它设备约 ${(
                        routing.deferMs / 1000
                      ).toFixed(1)} 秒后补位`
                    : "主设备优先（尚未指定主设备，等同全部设备）"
                  : "全部设备都会提醒"}
                {data.devices.length > 0
                  ? ` · 已绑定设备：${data.devices
                      .map((d) => `${d.name}${d.isPrimary ? "（主设备）" : ""}`)
                      .join("、")}`
                  : " · 还没有绑定 Android / Windows 设备"}
              </div>
            </div>
          </div>

          <div className="setting-row">
            <div>
              <div className="setting-title">
                最近通知事件
                <span className="hint" style={{ marginLeft: 8, fontWeight: 400 }}>
                  24 小时：响铃 {data.counts24h.fired ?? 0} · 抑制 {data.counts24h.suppressed ?? 0} · 操作{" "}
                  {data.counts24h.action ?? 0}
                </span>
              </div>
              <div className="hint">
                Android / Windows 上实际响铃、被主设备优先抑制或点通知按钮后记录在这里；排障时先看这里和设备最后活跃时间。
              </div>
            </div>
            <button className="ghost sm" disabled={loading} onClick={() => void load()}>
              {loading ? "刷新中…" : "刷新"}
            </button>
          </div>

          {data.events.length === 0 ? (
            <div className="hint token-empty">暂无通知事件。</div>
          ) : (
            <div className="diag-events">
              {data.events.slice(0, 30).map((ev) => (
                <div className="diag-event" key={ev.id}>
                  <div className="diag-event-main">
                    <span className={`badge diag-${ev.event}`}>{eventLabel(ev.event)}</span>
                    <span className="diag-event-title">{ev.taskTitle || "（无标题）"}</span>
                    {detailLabel(ev) && <span className="hint">{detailLabel(ev)}</span>}
                  </div>
                  <div className="hint diag-event-meta">
                    {ev.deviceName || "网页 / API"} ·{" "}
                    {new Date(ev.createdAt).toLocaleString("zh-CN", { hour12: false })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
