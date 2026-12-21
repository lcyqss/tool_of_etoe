import { useCallback, useEffect, useMemo, useState } from "react";
import type { Instance, Project, Row, Task, TimeBlock } from "../types";
import { useStore } from "../store";
import { api, type ApiFocusRange } from "../lib/api";
import { addDays, dateLabel, relativeDay } from "../lib/date";
import { durationLabel, durationSecondsLabel } from "../lib/duration";
import { bucketToday, isOverdue } from "../lib/recurrence";
import { FOCUS_RECORDED_EVENT, openFocusTimer } from "../lib/focusBus";
import { Check, Clock as ClockIcon, Target, X } from "./Icons";

function timeOf(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" });
}

interface RitualCandidate {
  task: Task;
  project: Project | null;
  inst?: Instance;
  overdue?: boolean;
  completed?: boolean;
}

/** 今日页顶部的每日规划状态条：显示今日重点与收尾状态 */
export function RitualBanner({ onOpen }: { onOpen: (tab: "plan" | "shutdown") => void }) {
  const { state, today, rows } = useStore();
  const plan = state.dailyPlans.find((p) => p.date === today) ?? null;
  const focusTasks = (plan?.focusTaskIds ?? [])
    .map((id) => state.tasks.find((t) => t.id === id && t.status !== "archived"))
    .filter((t): t is Task => !!t);
  const pendingToday = rows.filter(
    (r) => r.inst.status === "pending" && r.inst.dueDate <= today,
  ).length;
  const closed = !!plan?.shutdownAt;
  const planned = !!plan?.plannedAt || !!plan?.planNote || focusTasks.length > 0;

  return (
    <section className={`ritual-banner${closed ? " is-closed" : ""}${planned ? " is-planned" : ""}`}>
      <div className="ritual-banner-main">
        <div className="ritual-banner-title">
          {closed ? (
            <>
              <Check size={15} />
              今日已收尾
            </>
          ) : planned ? (
            <>
              <Target size={15} />
              今日已规划
            </>
          ) : (
            <>
              <Target size={15} />
              今天还没规划
            </>
          )}
          {closed && plan?.shutdownAt && <span className="hint"> · {timeOf(plan.shutdownAt)}</span>}
        </div>
        <div className="ritual-banner-meta">
          {focusTasks.length > 0 ? (
            <>今日重点：{focusTasks.map((t, i) => `${i + 1}. ${t.title}`).join(" · ")}</>
          ) : (
            <>还有 {pendingToday} 件待办 · 选出 1–3 件今天最重要的事</>
          )}
        </div>
      </div>
      <div className="inline ritual-banner-actions">
        <button className="ghost sm" onClick={() => onOpen("plan")}>
          {planned ? "查看规划" : "早间规划"}
        </button>
        <button className={`ghost sm${closed ? "" : " ritual-shutdown-btn"}`} onClick={() => onOpen("shutdown")}>
          {closed ? "已收尾" : "日终收尾"}
        </button>
      </div>
    </section>
  );
}

/** 每日规划（早间选重点 / 日终收尾）弹窗 */
export function DailyRitual({
  initialTab,
  onClose,
}: {
  initialTab: "plan" | "shutdown";
  onClose: () => void;
}) {
  const { state, today, rows, saveDailyPlan, reschedule, skip, notify, pendingOps } = useStore();
  const plan = state.dailyPlans.find((p) => p.date === today) ?? null;
  const [tab, setTab] = useState<"plan" | "shutdown">(initialTab);
  const [focusIds, setFocusIds] = useState<number[]>(() =>
    (plan?.focusTaskIds ?? [])
      .filter((id) => state.tasks.some((t) => t.id === id && t.status !== "archived"))
      .slice(0, 3),
  );
  const [planNote, setPlanNote] = useState(plan?.planNote ?? "");
  const [shutdownNote, setShutdownNote] = useState(plan?.shutdownNote ?? "");
  const [closed, setClosed] = useState(!!plan?.shutdownAt);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [focusRange, setFocusRange] = useState<ApiFocusRange | null>(null);
  const [focusOffline, setFocusOffline] = useState(false);
  const [todayBlocks, setTodayBlocks] = useState<TimeBlock[]>([]);

  const promptDays = state.settings.overduePromptDays ?? 7;
  const buckets = useMemo(
    () => bucketToday(rows, today, undefined, promptDays),
    [rows, today, promptDays],
  );
  const pendingInstances = useMemo(
    () => [...buckets.overdue, ...buckets.today],
    [buckets.overdue, buckets.today],
  );
  const doneCount = buckets.done.length;
  const estimatedMinutes = pendingInstances.reduce(
    (sum, r) => sum + (r.task.estimateMinutes ?? 0),
    0,
  );
  const estimateCount = pendingInstances.filter((r) => r.task.estimateMinutes).length;

  const refreshFocus = useCallback(async () => {
    try {
      setFocusRange(await api.focusSessions(today, today));
      setFocusOffline(false);
    } catch {
      setFocusOffline(true);
    }
  }, [today]);

  useEffect(() => {
    void refreshFocus();
  }, [refreshFocus, pendingOps]);

  const refreshBlocks = useCallback(async () => {
    try {
      const r = await api.blocks(today, today);
      setTodayBlocks(r.blocks.filter((b) => b.date === today));
    } catch {
      /* 离线时保留旧值；容量提示仍可用 */
    }
  }, [today]);

  useEffect(() => {
    void refreshBlocks();
  }, [refreshBlocks, pendingOps]);

  useEffect(() => {
    const onRecorded = () => void refreshFocus();
    window.addEventListener(FOCUS_RECORDED_EVENT, onRecorded);
    return () => window.removeEventListener(FOCUS_RECORDED_EVENT, onRecorded);
  }, [refreshFocus]);

  const focusByTask = useMemo(
    () => new Map((focusRange?.byTask ?? []).map((b) => [b.taskId, b])),
    [focusRange],
  );

  const candidates = useMemo<RitualCandidate[]>(() => {
    const list: RitualCandidate[] = [];
    const seen = new Set<number>();
    for (const r of pendingInstances) {
      if (seen.has(r.task.id)) continue;
      seen.add(r.task.id);
      list.push({
        task: r.task,
        project: r.project,
        inst: r.inst,
        overdue: isOverdue(r),
      });
    }
    for (const id of focusIds) {
      if (seen.has(id)) continue;
      const task = state.tasks.find((t) => t.id === id && t.status !== "archived");
      if (!task) continue;
      const inst = state.instances.find(
        (i) => i.taskId === id && (i.status === "done" || i.status === "skipped"),
      );
      list.push({
        task,
        project: task.projectId
          ? state.projects.find((p) => p.id === task.projectId) ?? null
          : null,
        inst,
        completed: inst?.status === "done",
      });
      seen.add(id);
    }
    return list;
  }, [pendingInstances, focusIds, state.tasks, state.instances, state.projects]);

  const recentPlans = useMemo(
    () =>
      [...state.dailyPlans]
        .sort((a, b) => b.date.localeCompare(a.date))
        .filter((p) => p.date < today && (p.shutdownAt || p.shutdownNote || p.planNote))
        .slice(0, 5),
    [state.dailyPlans, today],
  );

  function toggleFocus(id: number) {
    setError("");
    if (focusIds.includes(id)) {
      setFocusIds(focusIds.filter((x) => x !== id));
      return;
    }
    if (focusIds.length >= 3) {
      setError("今日重点最多选 3 件");
      return;
    }
    setFocusIds([...focusIds, id]);
  }

  function startFocus(taskId: number) {
    openFocusTimer({ taskId, autoStart: true, mode: "pomodoro", targetMinutes: 25 });
    onClose();
  }

  async function savePlan() {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const validIds = focusIds.filter((id) =>
        state.tasks.some((t) => t.id === id && t.status !== "archived"),
      );
      const saved = await saveDailyPlan(today, { focusTaskIds: validIds, planNote });
      setFocusIds(saved.focusTaskIds);
      setPlanNote(saved.planNote);
      notify("已保存今日规划");
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function saveShutdown(close?: boolean) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const saved = await saveDailyPlan(
        today,
        close === undefined ? { shutdownNote } : { shutdownNote, closed: close },
      );
      setShutdownNote(saved.shutdownNote);
      setClosed(!!saved.shutdownAt);
      notify(close ? "已完成今日收尾" : "已保存收尾备注");
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function carryoverFocus() {
    if (saving || unfinishedFocus.length === 0) return;
    setSaving(true);
    setError("");
    try {
      const existing = tomorrowPlan?.focusTaskIds ?? [];
      const merged = [...existing, ...unfinishedFocus.map((t) => t.id)]
        .filter((id, idx, arr) => arr.indexOf(id) === idx)
        .slice(0, 3);
      const derived = `明天先完成：${unfinishedFocus.map((t) => t.title).join("、")}`;
      const nextNote = (tomorrowPlan?.planNote || derived).slice(0, 500);
      await saveDailyPlan(tomorrow, { focusTaskIds: merged, planNote: nextNote });
      notify(`已把 ${unfinishedFocus.length} 件未完成重点延续到明天`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "延续失败");
    } finally {
      setSaving(false);
    }
  }

  async function reopenToday() {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const saved = await saveDailyPlan(today, { closed: false, shutdownNote });
      setShutdownNote(saved.shutdownNote);
      setClosed(false);
      notify("已重新打开今日");
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setSaving(false);
    }
  }

  function moveToTomorrow(instId: number) {
    reschedule(instId, addDays(today, 1));
  }

  function moveAllToTomorrow() {
    if (pendingInstances.length === 0) return;
    const target = addDays(today, 1);
    for (const r of pendingInstances) reschedule(r.inst.id, target);
    notify(`已把 ${pendingInstances.length} 件待办移到明天`);
  }

  const focusTotalSeconds = focusRange?.totalSeconds ?? 0;
  const focusSessionCount = focusRange?.totalSessions ?? 0;
  const activeFocusTasks = focusIds
    .map((id) => state.tasks.find((t) => t.id === id && t.status !== "archived"))
    .filter((t): t is Task => !!t);
  const tomorrow = addDays(today, 1);
  const tomorrowPlan = state.dailyPlans.find((p) => p.date === tomorrow) ?? null;
  const pendingAnywhere = new Set(
    state.instances.filter((i) => i.status === "pending").map((i) => i.taskId),
  );
  const unfinishedFocus = activeFocusTasks.filter((t) => pendingAnywhere.has(t.id));
  const fmtMinutes = (mins: number) => (mins > 0 ? durationLabel(mins) : "0 分钟");
  const blockMinutes = todayBlocks.reduce((sum, b) => {
    const [sh, sm] = b.startTime.split(":").map(Number);
    const [eh, em] = b.endTime.split(":").map(Number);
    const s = sh * 60 + sm;
    const e = eh * 60 + em;
    return sum + (e > s ? e - s : 1440 - s + e);
  }, 0);
  const linkedBlockTasks = new Set(
    todayBlocks.map((b) => b.taskId).filter((x): x is number => typeof x === "number"),
  );
  const unlinkedPendingEstimate = pendingInstances.reduce(
    (sum, r) =>
      linkedBlockTasks.has(r.task.id) ? sum : sum + (r.task.estimateMinutes ?? 0),
    0,
  );
  const capacityMinutes = state.settings.dailyCapacityMinutes || 480;
  const capacityLoad = blockMinutes + unlinkedPendingEstimate;
  const capacityPct = Math.min(100, Math.round((capacityLoad / capacityMinutes) * 100));
  const capacityOver = capacityLoad > capacityMinutes;
  const focusEstimateTotal = activeFocusTasks.reduce(
    (sum, t) => sum + (t.estimateMinutes ?? 0),
    0,
  );

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div
        className="ritual-modal"
        role="dialog"
        aria-label="每日规划与日终收尾"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="ritual-head">
          <div>
            <h3>
              <Target size={17} />
              每日规划与日终收尾
            </h3>
            <p className="hint">
              {dateLabel(today)} ·{" "}
              {closed ? "今日已收尾" : plan?.plannedAt ? "今日已规划" : "还没开始规划"}
            </p>
          </div>
          <button className="icon-btn" aria-label="关闭规划" onClick={onClose}>
            <X size={16} />
          </button>
        </header>

        <div className="page-tabs ritual-tabs" role="tablist" aria-label="规划步骤">
          <button
            role="tab"
            aria-selected={tab === "plan"}
            className={tab === "plan" ? "on" : ""}
            onClick={() => {
              setTab("plan");
              setError("");
            }}
          >
            早间规划
          </button>
          <button
            role="tab"
            aria-selected={tab === "shutdown"}
            className={tab === "shutdown" ? "on" : ""}
            onClick={() => {
              setTab("shutdown");
              setError("");
            }}
          >
            日终收尾{closed ? " ✓" : ""}
          </button>
        </div>

        <div className="ritual-stats">
          <div className="ritual-stat">
            <strong>{pendingInstances.length}</strong>
            <span>待办（含逾期）</span>
          </div>
          <div className="ritual-stat">
            <strong>{activeFocusTasks.length}/3</strong>
            <span>今日重点</span>
          </div>
          <div className="ritual-stat">
            <strong>{doneCount}</strong>
            <span>今日已完成</span>
          </div>
          <div className="ritual-stat">
            <strong>{durationSecondsLabel(focusTotalSeconds)}</strong>
            <span>今日专注 {focusSessionCount} 次</span>
          </div>
        </div>

        <div className="ritual-body">
          {tab === "plan" && (
            <>
              <section className={`ritual-card ritual-capacity${capacityOver ? " is-over" : ""}`}>
                <div className="ritual-card-head">
                  <span className="setting-title">今日容量</span>
                  <span className="hint">可用 {fmtMinutes(capacityMinutes)}</span>
                </div>
                <div className="ritual-capacity-row">
                  <span>时间块已排 {fmtMinutes(blockMinutes)}</span>
                  <span>待办预计 {fmtMinutes(unlinkedPendingEstimate)}</span>
                  <span>
                    其中重点 {activeFocusTasks.length ? fmtMinutes(focusEstimateTotal) : "未选择"}
                  </span>
                </div>
                <div className="ritual-capacity-bar" aria-label="今日容量占用">
                  <span style={{ width: `${capacityPct}%` }} />
                </div>
                <div className="hint ritual-capacity-hint">
                  {capacityOver
                    ? `预计占用 ${fmtMinutes(capacityLoad)}，已超过可用时长约 ${fmtMinutes(
                        capacityLoad - capacityMinutes,
                      )}；可以考虑顺延、精简重点或调整时间块。`
                    : `预计占用 ${fmtMinutes(capacityLoad)}，还剩 ${fmtMinutes(
                        capacityMinutes - capacityLoad,
                      )} 弹性时间。`}
                </div>
              </section>

              <section className="ritual-card">
                <div className="ritual-card-head">
                  <span className="setting-title">今日重点</span>
                  <span className="hint">
                    最多 3 件{activeFocusTasks.length > 0 ? ` · 已选 ${activeFocusTasks.length}` : ""}
                  </span>
                </div>
                {activeFocusTasks.length === 0 ? (
                  <div className="hint ritual-empty">
                    从下面的今日待办里挑 1–3 件最重要的事；专注计时可以直接从重点开始。
                  </div>
                ) : (
                  <div className="ritual-focus-list">
                    {activeFocusTasks.map((task, idx) => {
                      const focused = focusByTask.get(task.id);
                      return (
                        <div className="ritual-focus-item" key={task.id}>
                          <span className="ritual-rank on">{idx + 1}</span>
                          <span className="ritual-focus-main">
                            <span className="ritual-focus-title">{task.title}</span>
                            <span className="hint">
                              {task.estimateMinutes
                                ? `预计 ${durationLabel(task.estimateMinutes)}`
                                : "未设预计时长"}
                              {focused && focused.seconds > 0
                                ? ` · 已专注 ${durationSecondsLabel(focused.seconds)}（${focused.sessions} 次）`
                                : ""}
                            </span>
                          </span>
                          <button
                            type="button"
                            className="ghost sm"
                            disabled={task.id < 0}
                            onClick={() => startFocus(task.id)}
                          >
                            <ClockIcon size={13} />
                            专注
                          </button>
                          <button
                            type="button"
                            className="icon-btn tiny"
                            aria-label="移除今日重点"
                            onClick={() => toggleFocus(task.id)}
                          >
                            <X size={13} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="ritual-card">
                <div className="ritual-card-head">
                  <span className="setting-title">选择重点</span>
                  <span className="hint">来自今天待办与逾期任务</span>
                </div>
                {candidates.length === 0 ? (
                  <div className="hint ritual-empty">
                    今天没有待办，可以先享受空白或去「快记」加一条。
                  </div>
                ) : (
                  <div className="ritual-candidates">
                    {candidates.map((c) => {
                      const rank = activeFocusTasks.findIndex((t) => t.id === c.task.id) + 1;
                      return (
                        <button
                          key={c.task.id}
                          type="button"
                          className={`ritual-candidate${rank > 0 ? " on" : ""}`}
                          onClick={() => toggleFocus(c.task.id)}
                          title={rank > 0 ? "点击取消重点" : "设为今日重点"}
                        >
                          <span className="ritual-rank">{rank > 0 ? rank : "+"}</span>
                          <span className="ritual-cand-main">
                            <span className="ritual-cand-title">
                              {c.project && (
                                <i className="dot" style={{ background: c.project.color }} />
                              )}
                              {c.task.title}
                              {c.completed ? "（已完成）" : ""}
                            </span>
                            <span className="ritual-cand-meta">
                              {c.overdue ? (
                                <span className="warn">已逾期</span>
                              ) : c.inst && c.inst.dueDate > today ? (
                                `计划 ${relativeDay(c.inst.dueDate, today)}`
                              ) : (
                                "今天"
                              )}
                              {c.task.dueTime ? ` ${c.task.dueTime}` : ""}
                              {c.task.estimateMinutes
                                ? ` · 预计 ${durationLabel(c.task.estimateMinutes)}`
                                : ""}
                              {c.task.priority === 2 ? " · 高优先级" : ""}
                              {c.task.tags.length
                                ? ` · ${c.task.tags.slice(0, 2).map((t) => `#${t}`).join(" ")}`
                                : ""}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="ritual-card">
                <div className="ritual-card-head">
                  <span className="setting-title">今日意图</span>
                  <span className="hint">{planNote.length}/500</span>
                </div>
                <textarea
                  className="control"
                  rows={3}
                  maxLength={500}
                  value={planNote}
                  aria-label="今日规划备注"
                  placeholder="今天最重要的是… / 有什么需要提前注意的？"
                  onChange={(e) => {
                    setPlanNote(e.target.value);
                    setError("");
                  }}
                />
              </section>
            </>
          )}

          {tab === "shutdown" && (
            <>
              {closed && (
                <div className="ritual-closed-banner">
                  <Check size={16} />
                  <div>
                    <strong>今天的收尾已完成</strong>
                    <div className="hint">
                      {plan?.shutdownAt ? `完成于 ${timeOf(plan.shutdownAt)}` : ""}
                      {" · "}明天可以从重点开始
                    </div>
                  </div>
                </div>
              )}

              {unfinishedFocus.length > 0 && (
                <section className="ritual-card ritual-carryover">
                  <div className="ritual-card-head">
                    <span className="setting-title">明日规划草稿</span>
                    <span className="hint">{unfinishedFocus.length} 件未完成重点</span>
                  </div>
                  <div className="ritual-carryover-list">
                    {unfinishedFocus.map((t) => (
                      <span className="chip sm" key={t.id}>
                        {t.title}
                      </span>
                    ))}
                  </div>
                  <div className="inline mt8">
                    <button
                      type="button"
                      className="ghost sm"
                      disabled={saving}
                      onClick={() => void carryoverFocus()}
                    >
                      延续到明日重点
                    </button>
                    <span className="hint">保留明日已选重点，最多 3 件；没有备注时生成明日草稿</span>
                  </div>
                </section>
              )}

              <section className="ritual-card">
                <div className="ritual-card-head">
                  <span className="setting-title">未完成待办</span>
                  {pendingInstances.length > 0 && (
                    <button className="ghost sm" onClick={moveAllToTomorrow}>
                      全部移到明天
                    </button>
                  )}
                </div>
                {pendingInstances.length === 0 ? (
                  <div className="hint ritual-empty">
                    今天的待办都处理完了，收个漂亮的尾吧。
                  </div>
                ) : (
                  <div className="ritual-unfinished">
                    {pendingInstances.map(({ inst, task, project }) => (
                      <div className="ritual-unfinished-row" key={inst.id}>
                        <div className="ritual-unfinished-main">
                          <span className="ritual-unfinished-title">{task.title}</span>
                          <span className="hint">
                            {inst.dueDate < today
                              ? `逾期自 ${dateLabel(inst.dueDate)}`
                              : "今天"}
                            {task.dueTime ? ` ${task.dueTime}` : ""}
                            {task.estimateMinutes
                              ? ` · 预计 ${durationLabel(task.estimateMinutes)}`
                              : ""}
                            {project ? ` · ${project.name}` : ""}
                          </span>
                        </div>
                        <div className="inline ritual-row-actions">
                          <button className="ghost sm" onClick={() => moveToTomorrow(inst.id)}>
                            移到明天
                          </button>
                          <button className="ghost sm" onClick={() => skip(inst.id)}>
                            跳过这次
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="ritual-card">
                <div className="ritual-card-head">
                  <span className="setting-title">收尾记录</span>
                  <span className="hint">{shutdownNote.length}/1000</span>
                </div>
                <textarea
                  className="control"
                  rows={4}
                  maxLength={1000}
                  value={shutdownNote}
                  aria-label="日终收尾备注"
                  placeholder="今天完成了什么？有什么收获？明天第一件要做什么？"
                  onChange={(e) => {
                    setShutdownNote(e.target.value);
                    setError("");
                  }}
                />
              </section>

              {recentPlans.length > 0 && (
                <details className="ritual-history">
                  <summary>最近收尾记录 {recentPlans.length}</summary>
                  {recentPlans.map((p) => (
                    <div className="ritual-history-item" key={p.date}>
                      <span className="ritual-history-date">
                        {dateLabel(p.date).split(" ")[0]}
                      </span>
                      <span className="ritual-history-note">
                        {p.shutdownNote || p.planNote || "（无备注）"}
                      </span>
                    </div>
                  ))}
                </details>
              )}
            </>
          )}

          {focusOffline && tab === "shutdown" && (
            <div className="hint ritual-empty">当前离线，今日专注统计可能不是最新。</div>
          )}
          {error && <div className="field-error ritual-error">{error}</div>}
        </div>

        <footer className="ritual-foot">
          {tab === "plan" ? (
            <>
              <span className="hint">
                {estimateCount > 0
                  ? `待办已设预计合计 ${durationLabel(estimatedMinutes)}`
                  : "给任务设预计时长可估算工作量"}
              </span>
              <div className="inline">
                <button className="ghost sm" onClick={onClose}>
                  关闭
                </button>
                <button className="primary sm" disabled={saving} onClick={() => void savePlan()}>
                  {saving ? "保存中…" : "保存规划"}
                </button>
              </div>
            </>
          ) : (
            <>
              <span className="hint">
                {closed && plan?.shutdownAt
                  ? `已于 ${timeOf(plan.shutdownAt)} 完成收尾`
                  : "把没做完的安排好，再结束今天"}
              </span>
              <div className="inline">
                {closed ? (
                  <>
                    <button
                      className="ghost sm"
                      disabled={saving}
                      onClick={() => void saveShutdown()}
                    >
                      保存备注
                    </button>
                    <button
                      className="primary sm"
                      disabled={saving}
                      onClick={() => void reopenToday()}
                    >
                      重新打开今日
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="ghost sm"
                      disabled={saving}
                      onClick={() => void saveShutdown()}
                    >
                      仅保存备注
                    </button>
                    <button
                      className="primary sm"
                      disabled={saving}
                      onClick={() => void saveShutdown(true)}
                    >
                      {saving ? "保存中…" : "完成今日收尾"}
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </footer>
      </div>
    </div>
  );
}
