import { useEffect, useMemo, useState } from "react";
import type { Priority, Repeat, Subtask, Task } from "../types";
import { useStore } from "../store";
import { nextOccurrence, remindLabel, repeatLabel } from "../lib/recurrence";
import { WEEK_CN, addDays, clockOf, dateLabel, nowTimeLabel, relativeDay, todayKey } from "../lib/date";
import { durationLabel } from "../lib/duration";
import { openFocusTimer } from "../lib/focusBus";
import { api, toRepeat, type ApiTaskRevision } from "../lib/api";
import { Clock as ClockIcon, Plus, Trash, X } from "./Icons";
import { Inbox } from "./Icons";
import { isNative } from "../native";
type RepeatType = "once" | "daily" | "interval" | "weekly" | "monthly";

const REMIND_OPTIONS = [
  { value: 0, label: "到点" },
  { value: -5, label: "提前 5 分" },
  { value: -10, label: "提前 10 分" },
  { value: -30, label: "提前 30 分" },
  { value: -60, label: "提前 1 小时" },
  { value: -120, label: "提前 2 小时" },
];

function initRepeat(r: Repeat): { type: RepeatType; interval: number; days: number[]; day: number } {
  if (r.kind === "daily") {
    return { type: r.interval === 1 ? "daily" : "interval", interval: r.interval, days: [1, 3, 5], day: 1 };
  }
  if (r.kind === "weekly") return { type: "weekly", interval: 2, days: r.days, day: 1 };
  if (r.kind === "monthly") return { type: "monthly", interval: 2, days: [1, 3, 5], day: r.day };
  return { type: "once", interval: 2, days: [1, 3, 5], day: 1 };
}

export function TaskDrawer({ task, onClose }: { task: Task; onClose: () => void }) {
  const { state, saveTask, archiveTask, today, syncMinutes, setTaskPaused, reload, notify, duplicateTask, saveTaskTemplate, skip } = useStore();
  const isEdit = state.tasks.some((t) => t.id === task.id);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [customMin, setCustomMin] = useState("");

  const init = initRepeat(task.repeat);
  const [title, setTitle] = useState(task.title);
  const [projectId, setProjectId] = useState<number | null>(task.projectId);
  const [date, setDate] = useState(task.startDate);
  const [dueDate, setDueDate] = useState(task.dueDate ?? "");
  const [estimate, setEstimate] = useState(task.estimateMinutes ? String(task.estimateMinutes) : "");
  const [allDay, setAllDay] = useState(task.dueTime === null);
  const [time, setTime] = useState(task.dueTime ?? task.remindAt ?? "09:00");
  const [rType, setRType] = useState<RepeatType>(init.type);
  const [interval, setInterval] = useState(init.interval);
  const [days, setDays] = useState<number[]>(init.days);
  const [monthDay, setMonthDay] = useState(init.day);
  const [repeatUntil, setRepeatUntil] = useState(
    task.repeat.kind !== "once" && task.repeat.until ? task.repeat.until : "",
  );
  const [pauseUntilDate, setPauseUntilDate] = useState(task.pauseUntil ?? "");
  const [offsets, setOffsets] = useState<number[]>(task.remindOffsets);
  const [remindMax, setRemindMax] = useState(task.remindMax);
  const [priority, setPriority] = useState<Priority>(task.priority);
  const [tags, setTags] = useState<string[]>(task.tags);
  const [tagText, setTagText] = useState("");
  const [checklist, setChecklist] = useState(task.checklist ?? []);
  const [checkText, setCheckText] = useState("");
  const [subtasks, setSubtasks] = useState<Subtask[]>(task.subtasks ?? []);
  const [subTaskText, setSubTaskText] = useState("");
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiSteps, setAiSteps] = useState<string[] | null>(null);
  const [aiPicked, setAiPicked] = useState<number[]>([]);
  const [aiError, setAiError] = useState("");

  useEffect(() => {
    api
      .aiConfig()
      .then((cfg) => setAiEnabled(!!cfg.configured))
      .catch(() => setAiEnabled(false));
  }, []);

  async function aiBreakdown() {
    const text = title.trim() || task.title;
    if (!text || aiBusy) return;
    setAiBusy(true);
    setAiError("");
    try {
      const r = await api.aiTaskBreakdown({ title: text, notes, count: 5 });
      setAiSteps(r.steps);
      setAiPicked(r.steps.map((_, i) => i));
      notify("AI 已生成子任务建议，请确认后应用");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "AI 拆解失败";
      setAiError(msg);
      notify(msg);
    } finally {
      setAiBusy(false);
    }
  }

  function applyAiSteps() {
    if (!aiSteps) return;
    const existing = new Set(subtasks.map((s) => s.title.trim()));
    const next = [...subtasks];
    for (const idx of aiPicked) {
      const step = aiSteps[idx];
      if (!step || existing.has(step) || next.length >= 30) continue;
      existing.add(step);
      next.push({ title: step, done: false });
    }
    setSubtasks(next);
    setAiSteps(null);
    setAiPicked([]);
    notify("已应用 AI 子任务建议");
  }
  const [notes, setNotes] = useState(task.notes ?? "");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [fromToday, setFromToday] = useState(true);
  const [error, setError] = useState("");
  const [confirmDel, setConfirmDel] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<ApiTaskRevision[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [restoringId, setRestoringId] = useState<number | null>(null);
  const [confirmRestoreId, setConfirmRestoreId] = useState<number | null>(null);

  // 常用标签：从所有任务里统计出现次数，排除已经选上的
  const frequentTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of state.tasks) {
      if (t.status !== "active") continue;
      for (const tag of t.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts.entries()]
      .filter(([tag]) => !tags.includes(tag))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([tag]) => tag);
  }, [state.tasks, tags]);

  // 非手机端创建的"马上到期"任务，手机来不及同步过去，提前说清楚
  const soonWarning = useMemo(() => {
    if (isNative()) return "";
    const due = new Date(`${date}T${time}:00`).getTime();
    const leadMinutes = (due - Date.now()) / 60000;
    if (leadMinutes <= 0 || leadMinutes > syncMinutes + 5) return "";
    return `手机最多要等 ${syncMinutes} 分钟才能同步到。这条距离到期只剩 ${Math.max(1, Math.round(leadMinutes))} 分钟，提醒可能来不及。`;
  }, [date, time, syncMinutes]);

  // 这条任务被顺延过的实例：只认真正被 override 且记录了来源日期的，
  // 否则循环任务会被别的日期实例误伤（误显示"已顺延"并把预览带偏）
  const movedInst = useMemo(() => {
    if (!task.id || task.id < 0) return undefined;
    return state.instances.find((i) => {
      if (i.taskId !== task.id || i.status !== "pending" || !i.isOverridden) return false;
      const from = i.movedFrom ?? [];
      if (!from.length) return false;
      return from.includes(date) || from.includes(today);
    });
  }, [state.instances, task.id, date, today]);

  const movedHint = movedInst
    ? `这条待办已经顺延到 ${dateLabel(movedInst.dueDate)}（原定 ${dateLabel((movedInst.movedFrom ?? [])[0] ?? date)}），提醒按顺延后的时间走。`
    : "";

  // 循环任务：可跳过最近一次待办，后续循环不受影响
  const skipTarget = useMemo(() => {
    if (task.repeat.kind === "once") return null;
    return (
      state.instances
        .filter((i) => i.taskId === task.id && i.status === "pending")
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id - b.id)[0] ?? null
    );
  }, [state.instances, task.id, task.repeat.kind]);

  const repeat: Repeat = useMemo(() => {
    const until = repeatUntil || undefined;
    switch (rType) {
      case "daily":
        return { kind: "daily", interval: 1, ...(until ? { until } : {}) };
      case "interval":
        return { kind: "daily", interval: Math.max(1, interval), ...(until ? { until } : {}) };
      case "weekly":
        return { kind: "weekly", days: days.length ? days : [1], ...(until ? { until } : {}) };
      case "monthly":
        return {
          kind: "monthly",
          day: Math.min(31, Math.max(1, monthDay)),
          ...(until ? { until } : {}),
        };
      default:
        return { kind: "once" };
    }
  }, [rType, interval, days, monthDay, repeatUntil]);

  const preview = useMemo(() => {
    const probe: Task = {
      ...task,
      repeat,
      startDate: date,
      dueTime: allDay ? null : time,
      effectiveFrom: fromToday ? today : addDays(today, 1),
    };
    // 实例被顺延过：以实例的实际日期为准，别再用模板日期算
    if (movedInst) {
      const clockText = clockOf(movedInst.dueAt);
      const late = movedInst.dueDate === today && clockText < nowTimeLabel();
      return `${relativeDay(movedInst.dueDate, today)} ${clockText}${late ? "（已过）" : ""}`;
    }
    if (repeat.kind === "once" && date < today) return "日期已过";
    const next = nextOccurrence(probe, today);
    if (!next) return "不会再出现";
    const clock = probe.dueTime ?? probe.remindAt;
    const passed = next === today && clock < nowTimeLabel();
    return `${relativeDay(next, today)} ${clock}${passed ? "（已过）" : ""}`;
  }, [task, repeat, date, allDay, time, fromToday, today, movedInst]);

  function addTagValue(v: string) {
    const tag = v.trim().replace(/^#/, "");
    if (!tag || tags.includes(tag) || tags.length >= 5) return;
    setTags([...tags, tag]);
  }

  function addTag() {
    if (!tagText.trim()) return;
    addTagValue(tagText);
    setTagText("");
  }

  function toggleOffset(value: number) {
    setOffsets((cur) => {
      if (cur.includes(value)) return cur.filter((x) => x !== value);
      if (cur.length >= 5) return cur;
      return [...cur, value].sort((a, b) => a - b);
    });
  }

  function addCustomOffset() {
    const n = Number(customMin);
    if (!Number.isInteger(n) || n < 1 || n > 1440) return;
    const value = -n;
    setOffsets((cur) => {
      if (cur.includes(value) || cur.length >= 5) return cur;
      return [...cur, value].sort((a, b) => a - b);
    });
    setCustomMin("");
  }

  async function togglePause() {
    if (pauseBusy) return;
    setPauseBusy(true);
    try {
      await setTaskPaused(task.id, task.status !== "paused");
      onClose();
    } catch {
      /* 错误已 toast */
    } finally {
      setPauseBusy(false);
    }
  }

  async function pauseToDate() {
    if (pauseBusy) return;
    if (!pauseUntilDate || pauseUntilDate <= today) {
      setError("暂停结束日期要晚于今天");
      return;
    }
    setPauseBusy(true);
    try {
      await setTaskPaused(task.id, true, pauseUntilDate);
      onClose();
    } catch {
      /* 错误已 toast */
    } finally {
      setPauseBusy(false);
    }
  }

  function addCheckItem() {
    const text = checkText.trim();
    if (!text || checklist.length >= 20) return;
    setChecklist([...checklist, { text: text.slice(0, 60), done: false }]);
    setCheckText("");
  }

  function addSubtask() {
    const text = subTaskText.trim();
    if (!text || subtasks.length >= 30) return;
    setSubtasks([...subtasks, { title: text.slice(0, 80), done: false }]);
    setSubTaskText("");
  }

  async function save() {
    if (!title.trim()) {
      setError("先写点什么吧");
      return;
    }
    const estimateRaw = estimate.trim();
    if (estimateRaw) {
      const n = Number(estimateRaw);
      if (!Number.isInteger(n) || n < 1 || n > 1440) {
        setError("预计时长要在 1–1440 分钟之间");
        return;
      }
    }
    if (dueDate && dueDate < date) {
      setError("截止日期不能早于计划日期");
      return;
    }
    if (repeat.kind !== "once" && repeat.until && repeat.until < date) {
      setError("循环结束日期不能早于计划日期");
      return;
    }
    const next: Task = {
      ...task,
      title: title.trim(),
      projectId,
      notes,
      priority,
      estimateMinutes: estimateRaw ? Number(estimateRaw) : null,
      tags,
      checklist: checklist
        .map((c) => ({ text: c.text.trim().slice(0, 60), done: c.done === true }))
        .filter((c) => c.text.length > 0)
        .slice(0, 20),
      subtasks: subtasks
        .map((s) => ({ title: s.title.trim().slice(0, 80), done: s.done === true }))
        .filter((s) => s.title.length > 0)
        .slice(0, 30),
      repeat,
      startDate: date,
      dueDate: dueDate || null,
      effectiveFrom: fromToday || !isEdit ? date : addDays(today, 1),
      dueTime: allDay ? null : time,
      remindAt: allDay ? time : task.remindAt,
      remindOffsets: offsets,
      remindMax,
      // 版本号由服务端递增；这里保留当前版本供保存时作为 If-Match 乐观锁
      version: task.version,
      // 归档的任务从抽屉里保存时不要偷偷复活
      status: task.status,
    };
    try {
      await saveTask(next, { effectiveFrom: fromToday || !isEdit ? "today" : "tomorrow" });
      onClose();
    } catch {
      /* 错误已经 toast 过，抽屉保持打开 */
    }
  }

  function remove() {
    if (!confirmDel) {
      setConfirmDel(true);
      window.setTimeout(() => setConfirmDel(false), 3000);
      return;
    }
    void archiveTask(task.id).then(onClose);
  }

  async function toggleHistory() {
    if (historyOpen) {
      setHistoryOpen(false);
      return;
    }
    setHistoryOpen(true);
    setHistoryError("");
    setHistoryLoading(true);
    try {
      const r = await api.taskRevisions(task.id, 30);
      setRevisions(r.items);
    } catch (e) {
      setHistoryError(e instanceof Error ? e.message : "读取历史版本失败");
    } finally {
      setHistoryLoading(false);
    }
  }

  async function restoreRevision(rev: ApiTaskRevision) {
    if (restoringId !== null) return;
    if (confirmRestoreId !== rev.id) {
      setConfirmRestoreId(rev.id);
      window.setTimeout(() => setConfirmRestoreId((prev) => (prev === rev.id ? null : prev)), 3000);
      return;
    }
    setConfirmRestoreId(null);
    setRestoringId(rev.id);
    setHistoryError("");
    try {
      const updated = await api.restoreTaskRevision(task.id, rev.id);
      await reload();
      notify(`已恢复到版本 v${rev.version}（当前 v${updated.version}）`);
      onClose();
    } catch (e) {
      const msg = e instanceof Error ? e.message : "恢复失败";
      setHistoryError(msg);
      notify(msg);
    } finally {
      setRestoringId(null);
    }
  }

  function revisionMeta(s: ApiTaskRevision["snapshot"]): string {
    const project = s.projectId ? state.projects.find((p) => p.id === s.projectId)?.name : null;
    const repeat = s.kind === "recurring" ? repeatLabel(toRepeat(s.rrule)) : "不循环";
    const clock = s.dueTime ? ` ${s.dueTime}` : s.remindAt ? `（全天 ${s.remindAt} 提醒）` : "";
    const deadline = s.dueDate ? ` · 截止 ${dateLabel(s.dueDate)}` : "";
    const subtasks = s.subtasks?.length ? ` · 子任务 ${s.subtasks.length}` : "";
    return `${dateLabel(s.startDate)}${clock}${deadline} · ${repeat}${subtasks}${project ? ` · ${project}` : ""}`;
  }

  return (
    <div className="drawer-wrap">
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label="任务编辑">
        <header className="drawer-head">
          <span>{isEdit ? "编辑任务" : "新建任务"}</span>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </header>

        <div className={`drawer-body${advancedOpen ? " show-advanced" : ""}`}>
          <input
            className={`title-input${error ? " has-error" : ""}`}
            value={title}
            autoFocus
            placeholder="要做什么？"
            maxLength={80}
            onChange={(e) => {
              setTitle(e.target.value);
              setError("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) save();
            }}
          />
          {error && <div className="field-error">{error}</div>}

          <div className="field field-project">
            <label>项目</label>
            <div className="chips">
              <button
                className={`chip inbox-chip${projectId === null ? " on" : ""}`}
                onClick={() => setProjectId(null)}
                title="收件箱不是项目：没有归属的任务都放这里，不能删除"
              >
                <Inbox size={13} />
                收件箱
              </button>
              <span className="chip-divider" />
              {state.projects.map((p) => (
                <button
                  key={p.id}
                  className={`chip${projectId === p.id ? " on" : ""}`}
                  onClick={() => setProjectId(p.id)}
                >
                  <i className="dot" style={{ background: p.color }} />
                  {p.name}
                </button>
              ))}
            </div>
            {projectId === null && (
              <div className="hint mt6">收件箱是「没有项目」的任务，不是项目，不能删除。</div>
            )}
          </div>

          <div className="field field-schedule">
            <label>计划日期与时间</label>
            <div className="inline">
              <button className="chip" onClick={() => setDate(today)}>
                今天
              </button>
              <button className="chip" onClick={() => setDate(addDays(today, 1))}>
                明天
              </button>
              <input
                className="control date"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value || today)}
              />
            </div>
            <div className="inline mt8">
              <label className="switch">
                <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
                <span>全天</span>
              </label>
              <input
                className="control time"
                type="time"
                value={time}
                disabled={false}
                onChange={(e) => setTime(e.target.value || "09:00")}
              />
              <span className="hint">{allDay ? "全天任务在这个时刻提醒" : "到点提醒"}</span>
            </div>
            {movedHint && <div className="hint mt6">{movedHint}</div>}
            {soonWarning && <div className="field-warn">{soonWarning}</div>}
          </div>

          <div className="field field-due">
            <label>截止日期（可选）</label>
            <div className="inline">
              <button
                type="button"
                className={`chip${dueDate === "" ? " on" : ""}`}
                onClick={() => setDueDate("")}
              >
                不设置
              </button>
              <button
                type="button"
                className={`chip${dueDate === today ? " on" : ""}`}
                onClick={() => setDueDate(dueDate === today ? "" : today)}
              >
                今天
              </button>
              <button
                type="button"
                className={`chip${dueDate === addDays(today, 1) ? " on" : ""}`}
                onClick={() => setDueDate(dueDate === addDays(today, 1) ? "" : addDays(today, 1))}
              >
                明天
              </button>
              <button
                type="button"
                className={`chip${dueDate === addDays(today, 7) ? " on" : ""}`}
                onClick={() => setDueDate(dueDate === addDays(today, 7) ? "" : addDays(today, 7))}
              >
                一周后
              </button>
              <input
                className="control date due-input"
                type="date"
                aria-label="截止日期"
                value={dueDate}
                onChange={(e) => {
                  setDueDate(e.target.value);
                  setError("");
                }}
              />
            </div>
            <div className="hint mt6">
              截止日期只用于提醒进度与筛选，不会改变任务出现日期；计划日期决定何时出现在今日与提醒。
            </div>
          </div>

          <div className="field advanced-field field-repeat">
            <label>循环</label>
            <div className="seg">
              {(
                [
                  ["once", "不循环"],
                  ["daily", "每天"],
                  ["interval", "每 N 天"],
                  ["weekly", "每周"],
                  ["monthly", "每月"],
                ] as [RepeatType, string][]
              ).map(([k, label]) => (
                <button key={k} className={rType === k ? "on" : ""} onClick={() => setRType(k)}>
                  {label}
                </button>
              ))}
            </div>

            {rType === "interval" && (
              <div className="inline mt8">
                <span className="hint">每</span>
                <div className="stepper">
                  <button onClick={() => setInterval(Math.max(2, interval - 1))}>−</button>
                  <span>{interval}</span>
                  <button onClick={() => setInterval(Math.min(30, interval + 1))}>+</button>
                </div>
                <span className="hint">天（从 {date} 起算）</span>
              </div>
            )}

            {rType === "weekly" && (
              <div className="inline mt8">
                {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                  <button
                    key={d}
                    className={`day${days.includes(d) ? " on" : ""}`}
                    onClick={() =>
                      setDays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d]))
                    }
                  >
                    {WEEK_CN[d % 7]}
                  </button>
                ))}
              </div>
            )}

            {rType === "monthly" && (
              <div className="inline mt8">
                <span className="hint">每月</span>
                <div className="stepper">
                  <button onClick={() => setMonthDay(Math.max(1, monthDay - 1))}>−</button>
                  <span>{monthDay}</span>
                  <button onClick={() => setMonthDay(Math.min(31, monthDay + 1))}>+</button>
                </div>
                <span className="hint">号（31 号在小月自动落到月末）</span>
              </div>
            )}
            {rType !== "once" && (
              <div className="inline mt8 repeat-until-row">
                <span className="hint">结束日期</span>
                <input
                  className="control date"
                  type="date"
                  aria-label="循环结束日期"
                  min={date}
                  value={repeatUntil}
                  onChange={(e) => {
                    setRepeatUntil(e.target.value);
                    setError("");
                  }}
                />
                {repeatUntil && (
                  <button
                    type="button"
                    className="chip sm"
                    onClick={() => setRepeatUntil("")}
                  >
                    不设结束
                  </button>
                )}
                <span className="hint">留空表示一直循环</span>
              </div>
            )}
          </div>

          <div className="field advanced-field field-remind">
            <label>提醒</label>
            <div className="chips">
              <button
                className={`chip${offsets.length === 0 ? " on" : ""}`}
                onClick={() => setOffsets([])}
              >
                不提醒
              </button>
              {REMIND_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  className={`chip${offsets.includes(o.value) ? " on" : ""}`}
                  disabled={!offsets.includes(o.value) && offsets.length >= 5}
                  onClick={() => toggleOffset(o.value)}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <div className="inline mt8">
              <input
                className="control"
                style={{ width: 120 }}
                type="number"
                min={1}
                max={1440}
                placeholder="自定义提前分钟"
                value={customMin}
                onChange={(e) => setCustomMin(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addCustomOffset();
                  }
                }}
              />
              <button
                type="button"
                className="ghost sm"
                disabled={!customMin || offsets.length >= 5}
                onClick={addCustomOffset}
              >
                添加提前量
              </button>
              <span className="hint">最多 5 档</span>
            </div>
            {offsets.length > 0 && (
              <div className="inline mt8">
                <span className="hint">每天最多响</span>
                <div className="stepper">
                  <button onClick={() => setRemindMax(Math.max(1, remindMax - 1))}>−</button>
                  <span>{remindMax}</span>
                  <button onClick={() => setRemindMax(Math.min(5, remindMax + 1))}>+</button>
                </div>
                <span className="hint">次（推迟和逾期催促不占次数）</span>
              </div>
            )}
          </div>

          <div className="field field-estimate">
            <label>预计时长</label>
            <div className="chips">
              <button
                type="button"
                className={`chip${estimate === "" ? " on" : ""}`}
                onClick={() => setEstimate("")}
              >
                不设置
              </button>
              {[15, 30, 60, 90, 120].map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`chip${estimate === String(m) ? " on" : ""}`}
                  onClick={() => setEstimate(String(m))}
                >
                  {durationLabel(m)}
                </button>
              ))}
            </div>
            <div className="inline mt8">
              <input
                className="control estimate-input"
                type="number"
                min={1}
                max={1440}
                placeholder="自定义分钟"
                value={estimate}
                aria-label="预计时长（分钟）"
                onChange={(e) => {
                  setEstimate(e.target.value);
                  setError("");
                }}
              />
              <span className="hint">用于日历排期；不影响提醒时间</span>
            </div>
          </div>

          <div className="field field-priority">
            <label>优先级</label>
            <div className="seg">
              {(
                [
                  [0, "低"],
                  [1, "普通"],
                  [2, "高"],
                ] as [Priority, string][]
              ).map(([v, label]) => (
                <button key={v} className={priority === v ? "on" : ""} onClick={() => setPriority(v)}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="field field-tags">
            <label>标签</label>
            <div className="chips">
              {tags.map((t) => (
                <span key={t} className="chip on">
                  #{t}
                  <button className="chip-x" onClick={() => setTags(tags.filter((x) => x !== t))}>
                    <X size={11} />
                  </button>
                </span>
              ))}
              {tags.length < 5 && (
                <span className="tag-add">
                  <input
                    className="tag-input"
                    placeholder="标签"
                    value={tagText}
                    maxLength={12}
                    enterKeyHint="done"
                    onChange={(e) => setTagText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addTag();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="tag-add-btn"
                    onClick={addTag}
                    disabled={!tagText.trim()}
                    aria-label="添加标签"
                  >
                    ＋
                  </button>
                </span>
              )}
            </div>
            {frequentTags.length > 0 && tags.length < 5 && (
              <div className="tag-suggest">
                <span className="hint">常用</span>
                {frequentTags.map((t) => (
                  <button key={t} type="button" className="chip sm" onClick={() => addTagValue(t)}>
                    #{t}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="field field-subtasks">
            <label>子任务</label>
            <div className="subtasks">
              {subtasks.map((item, idx) => (
                <div key={idx} className="check-item subtask-item">
                  <label className="check-box">
                    <input
                      type="checkbox"
                      checked={item.done}
                      onChange={(e) =>
                        setSubtasks((cur) =>
                          cur.map((s, i) => (i === idx ? { ...s, done: e.target.checked } : s)),
                        )
                      }
                    />
                    <span />
                  </label>
                  <input
                    className={`control check-input${item.done ? " done" : ""}`}
                    value={item.title}
                    maxLength={80}
                    placeholder="子任务"
                    aria-label="子任务内容"
                    onChange={(e) => {
                      const v = e.target.value;
                      setSubtasks((cur) => cur.map((s, i) => (i === idx ? { ...s, title: v } : s)));
                    }}
                  />
                  <button
                    type="button"
                    className="icon-btn tiny"
                    aria-label="删除子任务"
                    onClick={() => setSubtasks((cur) => cur.filter((_, i) => i !== idx))}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
              {subtasks.length < 30 && (
                <div className="check-add">
                  <input
                    className="control"
                    value={subTaskText}
                    maxLength={80}
                    placeholder="添加子任务…"
                    aria-label="新子任务"
                    onChange={(e) => setSubTaskText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        addSubtask();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="ghost sm"
                    onClick={addSubtask}
                    disabled={!subTaskText.trim()}
                  >
                    添加子任务
                  </button>
                </div>
              )}
            </div>
            <div className="hint mt6 inline ai-lines">
              <span>最多 30 项，每项 80 字；可与任务一起勾选并保存</span>
              {aiEnabled && (
                <button
                  type="button"
                  className="ghost sm"
                  disabled={aiBusy || !(title.trim() || task.title).trim()}
                  title="把任务标题和备注发给已配置的 AI 服务，先预览再决定是否加入子任务"
                  onClick={() => void aiBreakdown()}
                >
                  {aiBusy ? "AI 拆解中…" : "AI 拆解子任务"}
                </button>
              )}
            </div>
            {aiError && <div className="field-error">{aiError}</div>}
            {aiSteps && (
              <div className="ai-draft">
                <div className="inline">
                  <strong>AI 建议的子任务</strong>
                  <span className="hint">勾选要加入的条目</span>
                </div>
                {aiSteps.map((step, idx) => (
                  <label className="check-item" key={idx}>
                    <span className="check-box">
                      <input
                        type="checkbox"
                        checked={aiPicked.includes(idx)}
                        onChange={(e) =>
                          setAiPicked((cur) =>
                            e.target.checked ? [...cur, idx] : cur.filter((i) => i !== idx),
                          )
                        }
                      />
                      <span />
                    </span>
                    <span className="ai-step-text">{step}</span>
                  </label>
                ))}
                <div className="inline ai-actions">
                  <button type="button" className="ghost sm" onClick={() => setAiSteps(null)}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="primary sm"
                    disabled={aiPicked.length === 0}
                    onClick={applyAiSteps}
                  >
                    应用所选（{aiPicked.length}）
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="field advanced-field field-checklist">
            <label>检查清单</label>
            <div className="checklist">
              {checklist.map((item, idx) => (
                <div key={idx} className="check-item">
                  <label className="check-box">
                    <input
                      type="checkbox"
                      checked={item.done}
                      onChange={(e) =>
                        setChecklist((cur) =>
                          cur.map((c, i) => (i === idx ? { ...c, done: e.target.checked } : c)),
                        )
                      }
                    />
                    <span />
                  </label>
                  <input
                    className={`control check-input${item.done ? " done" : ""}`}
                    value={item.text}
                    maxLength={60}
                    placeholder="清单项"
                    onChange={(e) => {
                      const v = e.target.value;
                      setChecklist((cur) => cur.map((c, i) => (i === idx ? { ...c, text: v } : c)));
                    }}
                  />
                  <button
                    type="button"
                    className="icon-btn tiny"
                    aria-label="删除清单项"
                    onClick={() => setChecklist((cur) => cur.filter((_, i) => i !== idx))}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
              {checklist.length < 20 && (
                <div className="check-add">
                  <input
                    className="control"
                    value={checkText}
                    maxLength={60}
                    placeholder="添加一项…"
                    onChange={(e) => setCheckText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        addCheckItem();
                      }
                    }}
                  />
                  <button type="button" className="ghost sm" onClick={addCheckItem} disabled={!checkText.trim()}>
                    添加
                  </button>
                </div>
              )}
            </div>
            <div className="hint mt6">最多 20 项，每项 60 字；勾选状态随任务保存</div>
          </div>

          <div className="field field-notes">
            <label>备注</label>
            <textarea
              className="control"
              rows={3}
              value={notes}
              maxLength={2000}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="可选"
            />
          </div>

          <div className="field advanced-toggle">
            <button
              type="button"
              className="ghost sm"
              onClick={() => setAdvancedOpen((v) => !v)}
              aria-expanded={advancedOpen}
            >
              {advancedOpen ? "收起更多选项" : "更多选项：循环 / 提醒 / 清单 / 历史"}
            </button>
            <span className="hint">
              {repeatLabel(repeat)} · {offsets.length ? remindLabel(offsets) : "不提醒"} · 清单 {checklist.length}
            </span>
          </div>

          {isEdit && task.status !== "archived" && (
            <div className="field advanced-field field-pause">
              <label>暂停到指定日期</label>
              <div className="inline">
                <input
                  className="control date"
                  type="date"
                  aria-label="暂停结束日期"
                  min={addDays(today, 1)}
                  value={pauseUntilDate}
                  onChange={(e) => {
                    setPauseUntilDate(e.target.value);
                    setError("");
                  }}
                />
                <button
                  type="button"
                  className="ghost sm"
                  disabled={pauseBusy || !pauseUntilDate || pauseUntilDate <= today}
                  onClick={() => void pauseToDate()}
                >
                  {pauseBusy ? "处理中…" : "暂停到该日"}
                </button>
              </div>
              <div className="hint mt6">
                {task.status === "paused" && task.pauseUntil
                  ? `当前已暂停至 ${dateLabel(task.pauseUntil)}，到期会自动恢复并重新生成待办；点底部「恢复任务」可提前恢复。`
                  : "到该日自动恢复并重新生成待办；底部「暂停」仍是无限期暂停。"}
              </div>
              {task.repeat.kind !== "once" && (
                <div className="inline mt8 skip-next-row">
                  <button
                    type="button"
                    className="ghost sm"
                    disabled={!skipTarget}
                    onClick={() => {
                      if (!skipTarget) return;
                      skip(skipTarget.id);
                      onClose();
                    }}
                  >
                    跳过下一次{skipTarget ? `（${dateLabel(skipTarget.dueDate)}）` : ""}
                  </button>
                  <span className="hint">
                    {skipTarget ? "只跳过这一次，后续循环照常生成" : "暂无待办可跳过"}
                  </span>
                </div>
              )}
            </div>
          )}

          {isEdit && (
            <div className="field advanced-field field-effect">
              <label>改动生效</label>
              <div className="seg">
                <button className={fromToday ? "on" : ""} onClick={() => setFromToday(true)}>
                  从今天
                </button>
                <button className={!fromToday ? "on" : ""} onClick={() => setFromToday(false)}>
                  从明天
                </button>
              </div>
              <div className="hint mt6">改时间或循环规则时，决定今天这条按不按新规则走。</div>
            </div>
          )}

          {isEdit && task.status !== "archived" && (
            <div className="field task-history advanced-field field-history">
              <div className="task-history-head">
                <label>历史版本</label>
                <button className="ghost sm" onClick={() => void toggleHistory()}>
                  {historyOpen ? "收起" : "查看历史版本"}
                </button>
              </div>
              {historyOpen && (
                <div className="task-history-list">
                  {historyLoading && revisions.length === 0 ? (
                    <div className="hint">读取中…</div>
                  ) : (
                    <>
                      {historyError && <div className="field-error">{historyError}</div>}
                      {!historyLoading && revisions.length === 0 && !historyError && (
                        <div className="hint">还没有历史版本。</div>
                      )}
                      {revisions.map((rev, idx) => (
                        <div className="task-revision" key={rev.id}>
                          <div className="task-revision-main">
                            <div className="line-title">
                              <em className="badge">v{rev.version}</em>
                              <span>{rev.summary}</span>
                              {idx === 0 && <em className="badge ok">当前</em>}
                              <span className="hint">
                                {new Date(rev.createdAt).toLocaleString("zh-CN", { hour12: false })}
                              </span>
                            </div>
                            <div className="task-revision-snapshot">
                              {rev.snapshot.title} · {revisionMeta(rev.snapshot)}
                            </div>
                            {rev.snapshot.tags.length > 0 && (
                              <div className="hint">{rev.snapshot.tags.map((t) => `#${t}`).join(" ")}</div>
                            )}
                            {rev.snapshot.notes && <div className="line-notes">{rev.snapshot.notes}</div>}
                          </div>
                          {idx > 0 && (
                            <button
                              className={`ghost sm${confirmRestoreId === rev.id ? " armed" : ""}`}
                              disabled={restoringId !== null}
                              onClick={() => void restoreRevision(rev)}
                            >
                              {restoringId === rev.id
                                ? "恢复中…"
                                : confirmRestoreId === rev.id
                                  ? "确认恢复？"
                                  : "恢复"}
                            </button>
                          )}
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <footer className="drawer-foot">
          <div className="next-preview">
            下次
            <strong>{preview}</strong>
            {task.status === "paused" && (
              <span className="badge">
                已暂停{task.pauseUntil ? `至 ${dateLabel(task.pauseUntil)}` : ""}
              </span>
            )}
          </div>
          <div className="foot-actions">
            {isEdit && task.id > 0 && task.status !== "archived" && (
              <button
                className="ghost"
                title="开始专注这条任务（25 分钟番茄钟）"
                onClick={() => {
                  openFocusTimer({ taskId: task.id, autoStart: true });
                  onClose();
                }}
              >
                <ClockIcon size={14} />
                专注
              </button>
            )}
            {isEdit && task.id > 0 && task.status !== "archived" && (
              <button
                className="ghost template-save-btn"
                title="把已保存的任务属性存为模板"
                onClick={() => void saveTaskTemplate(task.id).catch(() => undefined)}
              >
                存为模板
              </button>
            )}
            {isEdit && task.id > 0 && task.status !== "archived" && (
              <button
                className="ghost"
                title="复制任务（含子任务，勾选重置）"
                onClick={() => {
                  void duplicateTask(task.id)
                    .then(onClose)
                    .catch(() => undefined);
                }}
              >
                复制
              </button>
            )}
            {isEdit && task.status !== "archived" && (
              <button className="ghost" disabled={pauseBusy} onClick={() => void togglePause()}>
                {task.status === "paused" ? "恢复任务" : "暂停"}
              </button>
            )}
            {isEdit && (
              <button className={`ghost danger${confirmDel ? " armed" : ""}`} onClick={remove}>
                <Trash size={14} />
                {confirmDel ? "确认删除？" : "删除"}
              </button>
            )}
            <button className="primary" onClick={() => void save()}>
              保存
            </button>
          </div>
        </footer>
      </aside>
    </div>
  );
}
