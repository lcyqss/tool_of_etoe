import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../store";
import { ApiError, api, type ApiFocusRange, type ApiFocusSession } from "../lib/api";
import { FOCUS_OPEN_EVENT, notifyFocusRecorded, type FocusOpenDetail } from "../lib/focusBus";
import { Check, Clock as ClockIcon, X } from "./Icons";

const RUN_KEY = "etoe.focus.run.v1";

interface FocusRun {
  /** 首次开始时间（毫秒） */
  startedAt: number;
  /** 之前运行片段累计时长（不含当前片段；暂停时即总时长） */
  accumulatedMs: number;
  /** 当前运行片段起点；null = 已暂停 */
  activeSince: number | null;
  mode: "pomodoro" | "stopwatch";
  targetMinutes: number;
  taskId: number | null;
  taskTitle: string;
}

function loadRun(): FocusRun | null {
  try {
    const raw = localStorage.getItem(RUN_KEY);
    if (!raw) return null;
    const o = JSON.parse(raw) as Partial<FocusRun>;
    if (!o || (o.mode !== "pomodoro" && o.mode !== "stopwatch")) return null;
    const startedAt = Number(o.startedAt);
    if (!Number.isFinite(startedAt)) return null;
    const accumulated = Number(o.accumulatedMs ?? 0);
    const activeSince =
      typeof o.activeSince === "number" && Number.isFinite(o.activeSince) ? o.activeSince : null;
    const target = Number(o.targetMinutes ?? 25);
    return {
      startedAt,
      accumulatedMs: Number.isFinite(accumulated) ? Math.max(0, accumulated) : 0,
      activeSince,
      mode: o.mode,
      targetMinutes: Number.isFinite(target) ? Math.min(180, Math.max(1, Math.floor(target))) : 25,
      taskId: typeof o.taskId === "number" ? o.taskId : null,
      taskTitle: typeof o.taskTitle === "string" && o.taskTitle ? o.taskTitle : "自由专注",
    };
  } catch {
    return null;
  }
}

function writeRun(run: FocusRun | null): void {
  try {
    if (run) localStorage.setItem(RUN_KEY, JSON.stringify(run));
    else localStorage.removeItem(RUN_KEY);
  } catch {
    /* 隐私模式/空间不足时忽略 */
  }
}

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

function formatMinutes(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))} 秒`;
  const min = Math.round(seconds / 60);
  if (min >= 120) {
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  }
  return `${min} 分钟`;
}

/** 顶栏专注计时器：番茄钟倒计时 / 正计时，刷新或关掉弹窗都不中断，完成自动记录耗时 */
export function FocusTimer() {
  const { state, today, notify, queueOffline, pendingOps, rows, toggle } = useStore();
  const [run, setRun] = useState<FocusRun | null>(() => loadRun());
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"pomodoro" | "stopwatch">("pomodoro");
  const [minutes, setMinutes] = useState("25");
  const [taskId, setTaskId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [todayFocus, setTodayFocus] = useState<ApiFocusRange | null>(null);
  const completingRef = useRef(false);

  const tasks = state.tasks.filter((t) => t.status !== "archived");

  const refreshToday = useCallback(async () => {
    try {
      setTodayFocus(await api.focusSessions(today, today));
    } catch {
      /* 离线或失败时保留旧汇总 */
    }
  }, [today]);

  useEffect(() => {
    if (open) void refreshToday();
  }, [open, refreshToday, pendingOps]);

  // 任务行 / 任务抽屉 / 每日规划通过事件打开专注计时器，可立即开始 25 分钟番茄钟
  useEffect(() => {
    const onOpenFocus = (e: Event) => {
      const detail = ((e as CustomEvent<FocusOpenDetail>).detail ?? {}) as FocusOpenDetail;
      const wanted = typeof detail.taskId === "number" ? detail.taskId : null;
      if (wanted !== null) setTaskId(String(wanted));
      if (detail.mode === "pomodoro" || detail.mode === "stopwatch") setMode(detail.mode);
      setError("");
      setOpen(true);
      if (!detail.autoStart || run) return;
      const task =
        wanted !== null
          ? state.tasks.find((t) => t.id === wanted && t.status !== "archived") ?? null
          : null;
      if (wanted !== null && !task) return;
      const focusMode = detail.mode === "stopwatch" ? "stopwatch" : "pomodoro";
      const targetMinutes =
        focusMode === "pomodoro"
          ? Math.min(180, Math.max(1, Math.floor(detail.targetMinutes ?? 25)))
          : 0;
      const startedAt = Date.now();
      const next: FocusRun = {
        startedAt,
        accumulatedMs: 0,
        activeSince: startedAt,
        mode: focusMode,
        targetMinutes,
        taskId: task ? task.id : null,
        taskTitle: task ? task.title : "自由专注",
      };
      completingRef.current = false;
      writeRun(next);
      setRun(next);
      setNow(startedAt);
      if (task) notify(`开始专注「${task.title}」`);
    };
    window.addEventListener(FOCUS_OPEN_EVENT, onOpenFocus);
    return () => window.removeEventListener(FOCUS_OPEN_EVENT, onOpenFocus);
  }, [run, state.tasks, notify]);

  useEffect(() => {
    if (!run || run.activeSince === null) return;
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [run]);

  const elapsedMs = run
    ? run.accumulatedMs + (run.activeSince !== null ? Math.max(0, now - run.activeSince) : 0)
    : 0;
  const targetMs = run ? run.targetMinutes * 60_000 : 0;
  const completed = !!run && run.mode === "pomodoro" && elapsedMs >= targetMs;

  const completeRun = useCallback(
    async (r: FocusRun, ms: number, auto: boolean) => {
      setSaving(true);
      setError("");
      const durationSeconds = Math.min(86400, Math.max(1, Math.round(ms / 1000)));
      const endedAt = new Date().toISOString();
      const payload = {
        taskId: r.taskId,
        mode: r.mode,
        targetMinutes: r.mode === "pomodoro" ? r.targetMinutes : null,
        startedAt: new Date(r.startedAt).toISOString(),
        endedAt,
        durationSeconds,
      };
      try {
        await api.createFocus(payload);
        writeRun(null);
        setRun(null);
        completingRef.current = false;
        notifyFocusRecorded();
        notify(
          auto
            ? `专注完成，已记录 ${formatMinutes(durationSeconds)}`
            : `已记录 ${formatMinutes(durationSeconds)} 专注`,
        );
        void refreshToday();
      } catch (e) {
        if (e instanceof ApiError && e.status === 0) {
          // 离线：进入统一离线队列，本地先计入今日汇总，联网后自动补交
          queueOffline({ type: "focus-create", payload });
          writeRun(null);
          setRun(null);
          completingRef.current = false;
          const session: ApiFocusSession = {
            id: -Date.now(),
            taskId: r.taskId,
            title: r.taskTitle,
            mode: payload.mode,
            targetMinutes: payload.targetMinutes,
            startedAt: payload.startedAt,
            endedAt: payload.endedAt,
            durationSeconds: payload.durationSeconds,
            createdAt: new Date().toISOString(),
          };
          setTodayFocus((prev) => {
            const base: ApiFocusRange = prev ?? {
              from: today,
              to: today,
              today,
              totalSeconds: 0,
              totalSessions: 0,
              sessions: [],
            };
            return {
              ...base,
              sessions: [session, ...base.sessions],
              totalSeconds: base.totalSeconds + durationSeconds,
              totalSessions: base.totalSessions + 1,
            };
          });
          notifyFocusRecorded();
          notify(
            auto
              ? `专注完成，已离线记录 ${formatMinutes(durationSeconds)}，联网后自动同步`
              : `已离线记录 ${formatMinutes(durationSeconds)} 专注，联网后自动同步`,
          );
          return;
        }
        completingRef.current = false;
        setError(e instanceof Error ? e.message : "保存失败");
        // 保留暂停后的状态，界面提供「重试保存」
      } finally {
        setSaving(false);
      }
    },
    [notify, refreshToday, queueOffline, today],
  );

  // 番茄钟到点：自动停在目标时长并保存；保存失败时保留界面让用户重试
  useEffect(() => {
    if (!run || run.mode !== "pomodoro" || run.activeSince === null) return;
    const target = run.targetMinutes * 60_000;
    if (elapsedMs < target || completingRef.current) return;
    completingRef.current = true;
    const paused: FocusRun = { ...run, accumulatedMs: target, activeSince: null };
    writeRun(paused);
    setRun(paused);
    setNow(Date.now());
    void completeRun(paused, target, true);
  }, [elapsedMs, run, completeRun]);

  function start() {
    const mins = mode === "pomodoro" ? Math.floor(Number(minutes)) : 0;
    if (mode === "pomodoro" && (!Number.isFinite(mins) || mins < 1 || mins > 180)) {
      setError("番茄钟时长要在 1–180 分钟之间");
      return;
    }
    const selected = taskId ? tasks.find((t) => String(t.id) === taskId) : null;
    const started = Date.now();
    const next: FocusRun = {
      startedAt: started,
      accumulatedMs: 0,
      activeSince: started,
      mode,
      targetMinutes: mode === "pomodoro" ? mins : 0,
      taskId: selected ? selected.id : null,
      taskTitle: selected ? selected.title : "自由专注",
    };
    completingRef.current = false;
    writeRun(next);
    setRun(next);
    setNow(started);
    setError("");
  }

  function pause() {
    if (!run || run.activeSince === null) return;
    const t = Date.now();
    const next: FocusRun = {
      ...run,
      accumulatedMs: run.accumulatedMs + Math.max(0, t - run.activeSince),
      activeSince: null,
    };
    writeRun(next);
    setRun(next);
    setNow(t);
  }

  function resume() {
    if (!run || run.activeSince !== null) return;
    const t = Date.now();
    const next: FocusRun = { ...run, activeSince: t };
    writeRun(next);
    setRun(next);
    setNow(t);
    setError("");
  }

  function finishNow() {
    if (!run || saving) return;
    const t = Date.now();
    const total = run.accumulatedMs + (run.activeSince !== null ? Math.max(0, t - run.activeSince) : 0);
    const paused: FocusRun = { ...run, accumulatedMs: total, activeSince: null };
    writeRun(paused);
    setRun(paused);
    setNow(t);
    void completeRun(paused, total, false);
  }

  function discard() {
    completingRef.current = false;
    writeRun(null);
    setRun(null);
    setError("");
    setSaving(false);
  }

  const linkedPending = run?.taskId
    ? rows.find((r) => r.inst.taskId === run.taskId && r.inst.status === "pending")
    : undefined;
  const linkedFocus = run?.taskId
    ? todayFocus?.byTask?.find((b) => b.taskId === run.taskId)
    : undefined;

  const remainingSeconds = run
    ? run.mode === "pomodoro"
      ? Math.max(0, Math.ceil((targetMs - elapsedMs) / 1000))
      : Math.floor(elapsedMs / 1000)
    : 0;
  const btnText = run
    ? `${run.mode === "pomodoro" && completed ? "完成" : formatClock(remainingSeconds)}${
        run.activeSince === null && !completed ? " 暂停" : ""
      }`
    : "专注";

  return (
    <>
      <button
        className={`ghost focus-btn${run ? " is-on" : ""}`}
        onClick={() => setOpen(true)}
        title={run ? `专注计时进行中：${run.taskTitle}` : "开始专注（番茄钟 / 正计时）"}
      >
        <ClockIcon size={15} />
        {btnText}
      </button>

      {open &&
        createPortal(
        <div className="modal-wrap" onMouseDown={() => setOpen(false)}>
          <div className="focus-modal" onMouseDown={(e) => e.stopPropagation()}>
            <div className="focus-head">
              <h3>专注计时</h3>
              <button
                className="icon-btn"
                aria-label="关闭专注"
                title="关闭（计时不会中断）"
                onClick={() => setOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            {run ? (
              <div className="focus-stage">
                <div className="hint focus-run-meta">
                  {run.mode === "pomodoro" ? `番茄钟 · ${run.targetMinutes} 分钟` : "正计时"} · {run.taskTitle}
                </div>
                <div className={`focus-time${completed ? " done" : ""}`}>
                  {completed
                    ? "00:00"
                    : formatClock(
                        run.mode === "pomodoro"
                          ? Math.max(0, Math.ceil((targetMs - elapsedMs) / 1000))
                          : Math.floor(elapsedMs / 1000),
                      )}
                </div>
                <div className="hint focus-status">
                  {completed
                    ? saving
                      ? "专注完成，正在保存…"
                      : "专注完成！"
                    : run.activeSince !== null
                      ? "专注中…"
                      : "已暂停"}
                </div>
                {linkedFocus && linkedFocus.seconds > 0 && (
                  <div className="hint focus-linked-time">
                    本任务今日已专注 {formatMinutes(linkedFocus.seconds)}（{linkedFocus.sessions} 次）
                  </div>
                )}
                {linkedPending && (
                  <button
                    type="button"
                    className="ghost sm focus-complete-task"
                    onClick={() => {
                      toggle(linkedPending.inst.id);
                      notify(`已完成「${run.taskTitle}」`);
                    }}
                  >
                    <Check size={13} />
                    完成任务
                  </button>
                )}
                {error && <div className="field-error">{error}</div>}
                <div className="focus-actions">
                  {completed ? (
                    <>
                      <button className="ghost sm danger" disabled={saving} onClick={discard}>
                        放弃
                      </button>
                      <button
                        className="primary sm"
                        disabled={saving}
                        onClick={() => void completeRun(run, targetMs, true)}
                      >
                        {saving ? "保存中…" : "重试保存"}
                      </button>
                    </>
                  ) : (
                    <>
                      <button className="ghost sm danger" disabled={saving} onClick={discard}>
                        放弃
                      </button>
                      {run.activeSince !== null ? (
                        <button className="ghost sm" onClick={pause}>
                          暂停
                        </button>
                      ) : (
                        <button className="ghost sm" onClick={resume}>
                          继续
                        </button>
                      )}
                      <button className="primary sm" disabled={saving} onClick={finishNow}>
                        {saving ? "保存中…" : "结束并记录"}
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="focus-config">
                <div className="seg small focus-mode">
                  <button
                    className={mode === "pomodoro" ? "on" : ""}
                    onClick={() => {
                      setMode("pomodoro");
                      setError("");
                    }}
                  >
                    番茄钟
                  </button>
                  <button
                    className={mode === "stopwatch" ? "on" : ""}
                    onClick={() => {
                      setMode("stopwatch");
                      setError("");
                    }}
                  >
                    正计时
                  </button>
                </div>

                <label className="auth-label">关联任务（可选）</label>
                <select className="control" value={taskId} onChange={(e) => setTaskId(e.target.value)}>
                  <option value="">不关联任务（自由专注）</option>
                  {tasks.map((t) => {
                    const p = state.projects.find((x) => x.id === t.projectId);
                    return (
                      <option key={t.id} value={t.id}>
                        {t.title}
                        {p ? ` · ${p.name}` : ""}
                      </option>
                    );
                  })}
                </select>

                {mode === "pomodoro" && (
                  <>
                    <label className="auth-label">时长</label>
                    <div className="chips focus-minutes">
                      {[25, 45, 60].map((m) => (
                        <button
                          key={m}
                          className={`chip${minutes === String(m) ? " on" : ""}`}
                          onClick={() => setMinutes(String(m))}
                        >
                          {m} 分钟
                        </button>
                      ))}
                      <input
                        className="control time"
                        type="number"
                        min={1}
                        max={180}
                        value={minutes}
                        aria-label="番茄钟分钟数"
                        onChange={(e) => setMinutes(e.target.value)}
                      />
                      <span className="hint">分钟</span>
                    </div>
                  </>
                )}

                {error && <div className="field-error">{error}</div>}
                <button className="primary focus-start" onClick={start}>
                  <ClockIcon size={15} />
                  开始专注
                </button>
              </div>
            )}

            <div className="focus-today">
              <div className="focus-today-head">
                <span>今日专注</span>
                <strong>
                  {todayFocus ? `${formatMinutes(todayFocus.totalSeconds)} · ${todayFocus.totalSessions} 次` : "读取中…"}
                </strong>
              </div>
              {todayFocus && todayFocus.sessions.length > 0 && (
                <div className="focus-sessions">
                  {todayFocus.sessions.slice(0, 3).map((s) => (
                    <div className="focus-session" key={s.id}>
                      <span className="focus-session-title">{s.title}</span>
                      <span className="hint">
                        {formatMinutes(s.durationSeconds)} ·{" "}
                        {new Date(s.startedAt).toLocaleTimeString("zh-CN", {
                          hour12: false,
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
