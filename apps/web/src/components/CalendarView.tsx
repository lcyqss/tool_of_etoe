import { useEffect, useMemo, useState, type DragEvent } from "react";
import type { Instance, Row, Task } from "../types";
import { useStore } from "../store";
import { api, instanceFromApi } from "../lib/api";
import { addDays, clockOf, dateKey, isoWeekday, parseKey } from "../lib/date";
import { dueAtFor, occursOn } from "../lib/recurrence";

const WEEK_HEADERS = ["一", "二", "三", "四", "五", "六", "日"];
const MAX_MONTH_ITEMS = 4;

type Mode = "month" | "week";

interface CalRange {
  from: string;
  to: string;
  days: string[];
}

interface DayItem {
  row: Row;
  virtual: boolean;
}

function buildRange(mode: Mode, anchor: string): CalRange {
  if (mode === "week") {
    const start = addDays(anchor, -(isoWeekday(parseKey(anchor)) - 1));
    return {
      from: start,
      to: addDays(start, 6),
      days: Array.from({ length: 7 }, (_, i) => addDays(start, i)),
    };
  }
  const d = parseKey(anchor);
  const first = dateKey(new Date(d.getFullYear(), d.getMonth(), 1));
  const last = dateKey(new Date(d.getFullYear(), d.getMonth() + 1, 0));
  const start = addDays(first, -(isoWeekday(parseKey(first)) - 1));
  const end = addDays(last, 7 - isoWeekday(parseKey(last)));
  const days: string[] = [];
  for (let cur = start; cur <= end; cur = addDays(cur, 1)) days.push(cur);
  return { from: start, to: end, days };
}

function shiftAnchor(mode: Mode, anchor: string, delta: number): string {
  if (mode === "week") return addDays(anchor, delta * 7);
  const d = parseKey(anchor);
  const target = new Date(d.getFullYear(), d.getMonth() + delta, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d.getDate(), last));
  return dateKey(target);
}

function rangeTitle(mode: Mode, anchor: string, range: CalRange): string {
  if (mode === "month") {
    const d = parseKey(anchor);
    return `${d.getFullYear()}年${d.getMonth() + 1}月`;
  }
  const a = parseKey(range.from);
  const b = parseKey(range.to);
  if (a.getFullYear() === b.getFullYear()) {
    if (a.getMonth() === b.getMonth()) {
      return `${a.getFullYear()}年${a.getMonth() + 1}月${a.getDate()}日 – ${b.getDate()}日`;
    }
    return `${a.getFullYear()}年${a.getMonth() + 1}月${a.getDate()}日 – ${b.getMonth() + 1}月${b.getDate()}日`;
  }
  return `${a.getFullYear()}年${a.getMonth() + 1}月${a.getDate()}日 – ${b.getFullYear()}年${b.getMonth() + 1}月${b.getDate()}日`;
}

/**
 * 周 / 月日历：合并服务器区间实例、当前本地状态和按循环规则推算的未来安排。
 * 桌面可拖拽待办到另一天（仅改这一次）；触屏可点「⋯」打开精确改期 / 跳过弹窗。
 */
export function CalendarView({
  onOpen,
  onOpenInstance,
}: {
  onOpen: (t: Task) => void;
  onOpenInstance?: (r: Row) => void;
}) {
  const { state, today, offline, reschedule } = useStore();
  const [mode, setMode] = useState<Mode>("month");
  const [anchor, setAnchor] = useState(today);
  const range = useMemo(() => buildRange(mode, anchor), [mode, anchor]);

  const [fetched, setFetched] = useState<Instance[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState<{ id: number; from: string } | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    api
      .calendarRange(range.from, range.to)
      .then((r) => {
        if (!cancelled) setFetched(r.items.map(instanceFromApi));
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
  }, [range.from, range.to, state.planVersion]);

  const byDay = useMemo(() => {
    const instanceMap = new Map<number, Instance>();
    for (const i of fetched) instanceMap.set(i.id, i);
    // 本地状态（含刚乐观改期/勾选的结果）覆盖服务器拉到的旧快照
    for (const i of state.instances) instanceMap.set(i.id, i);
    const taskMap = new Map(state.tasks.map((t) => [t.id, t]));
    const projectMap = new Map(state.projects.map((p) => [p.id, p]));

    const instances = [...instanceMap.values()];
    const existing = new Set<string>();
    const consumed = new Set<string>();
    const taskHasInstance = new Set<number>();
    for (const inst of instances) {
      taskHasInstance.add(inst.taskId);
      existing.add(`${inst.taskId}@${inst.dueDate}`);
      for (const d of inst.movedFrom ?? []) consumed.add(`${inst.taskId}@${d}`);
    }

    const result = new Map<string, DayItem[]>();
    for (const d of range.days) result.set(d, []);
    const makeRow = (inst: Instance, task: Task): Row => ({
      inst,
      task,
      project: task.projectId ? projectMap.get(task.projectId) ?? null : null,
    });

    for (const inst of instances) {
      const list = result.get(inst.dueDate);
      if (!list) continue;
      const task = taskMap.get(inst.taskId);
      if (!task) continue;
      list.push({ row: makeRow(inst, task), virtual: false });
    }

    // 服务器只为今天 +14 天生成实例；超出窗口的未来安排按循环规则临时推算（不改数据库）
    for (const task of state.tasks) {
      if (task.status !== "active") continue;
      // 一次性任务一旦已经有实例（含被挪走的那条），就不要再按 startDate 推算一条
      if (task.repeat.kind === "once" && taskHasInstance.has(task.id)) continue;
      for (const date of range.days) {
        if (date < today) continue;
        const key = `${task.id}@${date}`;
        if (existing.has(key) || consumed.has(key)) continue;
        if (!occursOn(task, date)) continue;
        const inst: Instance = {
          id: -1,
          taskId: task.id,
          dueDate: date,
          dueAt: dueAtFor(task, date),
          status: "pending",
          snoozeUntil: null,
          snoozeCount: 0,
          muteUntil: null,
          fireCount: 0,
          remindCount: 0,
          promptedAt: null,
          isOverridden: false,
          movedFrom: [],
        };
        result.get(date)!.push({ row: makeRow(inst, task), virtual: true });
      }
    }

    for (const list of result.values()) {
      list.sort((a, b) => a.row.inst.dueAt.localeCompare(b.row.inst.dueAt));
    }
    return result;
  }, [fetched, state.instances, state.tasks, state.projects, range.days, today]);

  const canDrag = (row: Row, virtual: boolean) =>
    !virtual && row.inst.id > 0 && row.inst.status === "pending";

  function startDrag(e: DragEvent<HTMLDivElement>, row: Row) {
    const payload = { id: row.inst.id, from: row.inst.dueDate };
    setDragging(payload);
    setDragOver(null);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", JSON.stringify(payload));
  }

  function endDrag() {
    setDragging(null);
    setDragOver(null);
  }

  function overCell(e: DragEvent<HTMLDivElement>, date: string) {
    if (!dragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOver !== date) setDragOver(date);
  }

  function dropCell(e: DragEvent<HTMLDivElement>, date: string) {
    if (!dragging) return;
    e.preventDefault();
    let id = dragging.id;
    let from = dragging.from;
    try {
      const raw = e.dataTransfer.getData("text/plain");
      if (raw) {
        const parsed = JSON.parse(raw) as { id?: unknown; from?: unknown };
        if (typeof parsed.id === "number") id = parsed.id;
        if (typeof parsed.from === "string") from = parsed.from;
      }
    } catch {
      /* 用 state 里的拖拽信息兜底 */
    }
    if (id > 0 && date !== from) reschedule(id, date);
    endDrag();
  }

  const title = rangeTitle(mode, anchor, range);

  return (
    <div className="calendar">
      <div className="cal-head">
        <div>
          <div className="cal-title">{title}</div>
          <div className="hint">
            {loading ? "加载中…" : mode === "month" ? "月视图" : "周视图"} · 共{" "}
            {range.days.reduce((n, d) => n + (byDay.get(d)?.length ?? 0), 0)} 条安排
          </div>
        </div>
        <div className="cal-controls">
          <div className="seg small cal-mode">
            <button className={mode === "month" ? "on" : ""} onClick={() => setMode("month")}>
              月
            </button>
            <button className={mode === "week" ? "on" : ""} onClick={() => setMode("week")}>
              周
            </button>
          </div>
          <button className="ghost sm" onClick={() => setAnchor(today)}>
            今天
          </button>
          <button
            className="ghost sm cal-nav"
            aria-label="上一页"
            onClick={() => setAnchor(shiftAnchor(mode, anchor, -1))}
          >
            ‹
          </button>
          <button
            className="ghost sm cal-nav"
            aria-label="下一页"
            onClick={() => setAnchor(shiftAnchor(mode, anchor, 1))}
          >
            ›
          </button>
        </div>
      </div>

      {(error || offline) && (
        <div className="hint cal-note">
          {offline
            ? "离线模式：显示已缓存与按循环规则推算的安排，联网后可拖拽改期"
            : `区间刷新失败，显示已缓存与按循环规则推算的安排（${error}）`}
        </div>
      )}

      <div className="cal-grid-wrap">
        <div className={`cal-grid${mode === "week" ? " cal-grid-week" : ""}`}>
          {WEEK_HEADERS.map((w) => (
            <div key={w} className="cal-weekday">
              {w}
            </div>
          ))}
          {range.days.map((date) => {
            const dayItems = byDay.get(date) ?? [];
            const inMonth = mode === "week" || date.slice(0, 7) === anchor.slice(0, 7);
            const shown = mode === "month" ? dayItems.slice(0, MAX_MONTH_ITEMS) : dayItems;
            const hidden = dayItems.length - shown.length;
            return (
              <div
                key={date}
                data-date={date}
                className={`cal-cell${date === today ? " is-today" : ""}${!inMonth ? " is-out" : ""}${
                  dragOver === date ? " drag-over" : ""
                }`}
                onDragOver={(e) => overCell(e, date)}
                onDragEnter={() => {
                  if (dragging) setDragOver(date);
                }}
                onDrop={(e) => dropCell(e, date)}
              >
                <div className="cal-cell-head">
                  <span className="cal-daynum">{Number(date.slice(8, 10))}</span>
                  {date === today && <span className="cal-today-tag">今天</span>}
                  {dayItems.length > 0 && <span className="cal-daycount">{dayItems.length}</span>}
                </div>
                <div className="cal-items">
                  {shown.map(({ row, virtual }) => {
                    const { inst, task, project } = row;
                    const done = inst.status === "done";
                    const skipped = inst.status === "skipped";
                    const drag = canDrag(row, virtual);
                    const clock = task.dueTime ?? (clockOf(inst.dueAt) || task.remindAt || "");
                    const overdue = inst.status === "pending" && inst.dueDate < today;
                    const tag = virtual ? "（按循环规则推算）" : "";
                    return (
                      <div
                        key={`${task.id}-${date}`}
                        className={`cal-item${done ? " is-done" : ""}${skipped ? " is-skipped" : ""}${
                          overdue ? " is-overdue" : ""
                        }${!virtual && dragging?.id === inst.id ? " is-dragging" : ""}`}
                        draggable={drag}
                        onDragStart={(e) => startDrag(e, row)}
                        onDragEnd={endDrag}
                        title={`${clock ? clock + " " : ""}${task.title}${
                          project ? ` · ${project.name}` : ""
                        }${tag}${drag ? " · 拖到另一天只改这一次" : ""}`}
                      >
                        <button className="cal-item-main" onClick={() => onOpen(task)}>
                          {project && <i className="cal-dot" style={{ background: project.color }} />}
                          {clock && <span className="cal-time">{clock}</span>}
                          <span className="cal-item-title">{task.title}</span>
                          {done && <span className="cal-mark">✓</span>}
                          {skipped && <span className="cal-mark skip">跳过</span>}
                        </button>
                        {!virtual && onOpenInstance && inst.status !== "skipped" && (
                          <button
                            className="cal-more"
                            aria-label="仅改这一次"
                            title="精确改期 / 跳过这次"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenInstance(row);
                            }}
                          >
                            ⋯
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {hidden > 0 && (
                    <button
                      className="cal-more-btn"
                      onClick={() => {
                        setAnchor(date);
                        setMode("week");
                      }}
                    >
                      还有 {hidden} 条
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="hint cal-foot">
        提示：拖拽待办色块到另一天可只改这一次；点色块打开任务，点「⋯」精确改期或跳过这次。超出服务器生成窗口的未来安排按循环规则推算显示。
      </div>
    </div>
  );
}
