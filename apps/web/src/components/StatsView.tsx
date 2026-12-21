import { useCallback, useEffect, useState } from "react";
import { api, type ApiStats } from "../lib/api";
import { useStore } from "../store";

const WEEK = ["日", "一", "二", "三", "四", "五", "六"];

export function StatsView() {
  const { notify } = useStore();
  const [stats, setStats] = useState<ApiStats | null>(null);
  const [days, setDays] = useState(14);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setStats(await api.stats(days));
    } catch (e) {
      notify(e instanceof Error ? e.message : "统计加载失败");
    } finally {
      setLoading(false);
    }
  }, [days, notify]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !stats) return <div className="empty">统计中…</div>;
  if (!stats) return <div className="empty">没有数据</div>;

  const max = Math.max(1, ...stats.daily.map((d) => d.total));
  const doneMax = Math.max(1, ...stats.byProject.map((p) => p.done));
  const focusDaily = stats.focusDaily ?? [];
  const focusMax = Math.max(1, ...focusDaily.map((d) => d.seconds));
  const planStats = stats.planStats ?? {
    plannedDays: 0,
    shutdownDays: 0,
    shutdownStreak: 0,
    focusPlanTotal: 0,
    focusPlanDone: 0,
    focusPlanRate: 0,
  };

  // 本周 / 上周对比（按最后 7 天 vs 之前 7 天）
  const last7 = stats.daily.slice(-7).reduce((s, d) => s + d.done, 0);
  const prev7 = stats.daily.slice(-14, -7).reduce((s, d) => s + d.done, 0);
  const diff = last7 - prev7;
  const focusMin = Math.round((stats.focusSeconds ?? 0) / 60);
  const focusValue = focusMin >= 120 ? Math.round((focusMin / 60) * 10) / 10 : focusMin;
  const focusUnit = focusMin >= 120 ? "小时" : "分钟";

  return (
    <div className="stats">
      <section className="admin-board">
        <div className="board-card">
          <div className="board-label">连续完成</div>
          <div className="board-value">
            {stats.streak}
            <span className="board-unit">天</span>
          </div>
          <div className="board-sub">今天有完成就算连着</div>
        </div>
        <div className="board-card">
          <div className="board-label">累计完成</div>
          <div className="board-value">{stats.doneTotal}</div>
          <div className="board-sub">近 {stats.days} 天</div>
        </div>
        <div className="board-card">
          <div className="board-label">按时率</div>
          <div className="board-value">
            {stats.onTimeRate}
            <span className="board-unit">%</span>
          </div>
          <div className="board-sub">
            {stats.onTime}/{stats.doneTotal} 件在到期前完成
          </div>
        </div>
        <div className="board-card">
          <div className="board-label">本周对比上周</div>
          <div className="board-value">
            {diff >= 0 ? "+" : ""}
            {diff}
          </div>
          <div className="board-sub">
            本周 {last7} · 上周 {prev7}
          </div>
        </div>
        <div className="board-card">
          <div className="board-label">专注时长</div>
          <div className="board-value">
            {focusValue}
            <span className="board-unit">{focusUnit}</span>
          </div>
          <div className="board-sub">
            近 {stats.days} 天 · {stats.focusSessions ?? 0} 次专注
          </div>
        </div>
        <div className="board-card">
          <div className="board-label">重点任务完成率</div>
          <div className="board-value">
            {planStats.focusPlanRate}
            <span className="board-unit">%</span>
          </div>
          <div className="board-sub">
            {planStats.focusPlanDone}/{planStats.focusPlanTotal} 件每日重点完成
          </div>
        </div>
        <div className="board-card">
          <div className="board-label">连续日终收尾</div>
          <div className="board-value">
            {planStats.shutdownStreak}
            <span className="board-unit">天</span>
          </div>
          <div className="board-sub">
            近 {stats.days} 天规划 {planStats.plannedDays} 天 · 收尾 {planStats.shutdownDays} 天
          </div>
        </div>
      </section>

      <section className="stats-chart">
        <div className="admin-head">
          <h3>每天完成情况</h3>
          <div className="inline">
            {[14, 30, 90].map((d) => (
              <button
                key={d}
                className={`ghost sm${days === d ? " on" : ""}`}
                onClick={() => setDays(d)}
              >
                {d} 天
              </button>
            ))}
          </div>
        </div>
        <div className="bars">
          {stats.daily.map((d) => {
            // 没任务的日子不画柱子，免得看起来像"做了一点"
            const h = d.done > 0 ? Math.max(3, Math.round((d.done / max) * 100)) : 0;
            const totalH = d.total > 0 ? Math.max(3, Math.round((d.total / max) * 100)) : 0;
            const wd = WEEK[new Date(`${d.date}T00:00:00`).getDay()];
            return (
              <div className="bar-col" key={d.date} title={`${d.date} · 完成 ${d.done} / 共 ${d.total}`}>
                <div className="bar-track">
                  <div className="bar-total" style={{ height: `${totalH}%` }} />
                  <div className="bar-done" style={{ height: `${h}%` }} />
                </div>
                {stats.daily.length <= 31 && <div className="bar-label">{wd}</div>}
              </div>
            );
          })}
        </div>
        <div className="bar-legend">
          <span>
            <i className="dot-done" />
            完成
          </span>
          <span>
            <i className="dot-total" />
            应做
          </span>
        </div>
      </section>

      {focusDaily.some((d) => d.seconds > 0) && (
        <section className="stats-chart stats-focus">
          <div className="admin-head">
            <h3>专注趋势</h3>
            <span className="hint">
              峰值 {Math.round(focusMax / 60)} 分钟/天 · 共 {stats.focusSessions ?? 0} 次
            </span>
          </div>
          <div className="bars">
            {focusDaily.map((d) => {
              const h = d.seconds > 0 ? Math.max(3, Math.round((d.seconds / focusMax) * 100)) : 0;
              const wd = WEEK[new Date(`${d.date}T00:00:00`).getDay()];
              return (
                <div
                  className="bar-col"
                  key={d.date}
                  title={`${d.date} · 专注 ${Math.round(d.seconds / 60)} 分钟 · ${d.sessions} 次`}
                >
                  <div className="bar-track">
                    <div className="bar-focus" style={{ height: `${h}%` }} />
                  </div>
                  {focusDaily.length <= 31 && <div className="bar-label">{wd}</div>}
                </div>
              );
            })}
          </div>
          <div className="bar-legend">
            <span>
              <i className="dot-focus" />
              每日专注时长
            </span>
          </div>
        </section>
      )}

      {stats.byProject.length > 0 && (
        <section className="stats-project">
          <h3>项目分布</h3>
          <div className="proj-bars">
            {stats.byProject.map((p) => (
              <div className="proj-bar" key={p.name}>
                <span className="proj-name">
                  <i className="dot" style={{ background: p.color }} />
                  {p.name}
                </span>
                <span className="proj-track">
                  <span
                    className="proj-fill"
                    style={{ width: `${Math.round((p.done / doneMax) * 100)}%`, background: p.color }}
                  />
                </span>
                <span className="proj-count num">{p.done}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {stats.byHour.length > 0 && (
        <section className="stats-hour">
          <h3>完成时段</h3>
          <div className="hours">
            {Array.from({ length: 24 }, (_, h) => {
              const key = String(h).padStart(2, "0");
              const n = stats.byHour.find((x) => x.hour === key)?.n ?? 0;
              const peak = Math.max(...stats.byHour.map((x) => x.n));
              return (
                <div className="hour-col" key={key} title={`${key}:00 · ${n} 件`}>
                  <div className="hour-fill" style={{ height: `${Math.round((n / peak) * 100)}%` }} />
                </div>
              );
            })}
          </div>
          <div className="hours-labels">
            <span>0</span>
            <span>6</span>
            <span>12</span>
            <span>18</span>
            <span>23</span>
          </div>
        </section>
      )}

      <p className="foot-note">
        统计基于每日实例记录，已归档的任务不计入。共 {stats.activeTasks} 个进行中的任务。
      </p>
    </div>
  );
}
