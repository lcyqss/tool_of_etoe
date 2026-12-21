import { useEffect, useMemo, useState, type DragEvent } from "react";
import type { Instance, Row, Task, TimeBlock, TimeBlockInput } from "../types";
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

interface BlockSegment {
  date: string;
  start: string;
  end: string;
  continuesPrev: boolean;
  continuesNext: boolean;
}

/** 把时间块拆成按天显示的段：结束早于开始视为跨到次日 */
function blockSegments(block: TimeBlock): BlockSegment[] {
  if (block.endTime > block.startTime) {
    return [
      {
        date: block.date,
        start: block.startTime,
        end: block.endTime,
        continuesPrev: false,
        continuesNext: false,
      },
    ];
  }
  if (block.endTime === block.startTime) return [];
  return [
    {
      date: block.date,
      start: block.startTime,
      end: "24:00",
      continuesPrev: false,
      continuesNext: true,
    },
    {
      date: addDays(block.date, 1),
      start: "00:00",
      end: block.endTime,
      continuesPrev: true,
      continuesNext: false,
    },
  ];
}

type CalEntry =
  | { kind: "block"; block: TimeBlock; segment: BlockSegment; sort: string }
  | { kind: "task"; row: Row; virtual: boolean; sort: string };

type DragState =
  | { kind: "instance"; id: number; from: string }
  | { kind: "block"; id: number; from: string };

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

function clockMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

/** 时间块时长文案：结束早于开始表示跨到次日 */
function blockDurationLabel(start: string, end: string): string {
  const s = clockMinutes(start);
  const e = clockMinutes(end);
  if (!Number.isFinite(s) || !Number.isFinite(e) || s === e) return "";
  const mins = e > s ? e - s : 1440 - s + e;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return [h ? `${h} 小时` : "", m ? `${m} 分钟` : ""].filter(Boolean).join(" ");
}

function addMinutesToClock(start: string, minutes: number): string {
  const [h, m] = start.split(":").map(Number);
  const total = (((h * 60 + m + minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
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
  const { state, today, offline, reschedule, notify } = useStore();
  const [mode, setMode] = useState<Mode>("month");
  const [anchor, setAnchor] = useState(today);
  const range = useMemo(() => buildRange(mode, anchor), [mode, anchor]);

  const [fetched, setFetched] = useState<Instance[]>([]);
  const [blocks, setBlocks] = useState<TimeBlock[]>([]);
  const [blocksVersion, setBlocksVersion] = useState(0);
  const [blockDialog, setBlockDialog] = useState<TimeBlock | "new" | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState<DragState | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    api
      .calendarRange(range.from, range.to)
      .then((r) => {
        if (!cancelled) {
          setFetched(r.items.map(instanceFromApi));
          setBlocks(r.blocks ?? []);
        }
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
  }, [range.from, range.to, state.planVersion, blocksVersion]);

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
    const payload: DragState = { kind: "instance", id: row.inst.id, from: row.inst.dueDate };
    setDragging(payload);
    setDragOver(null);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", JSON.stringify(payload));
  }

  function startBlockDrag(e: DragEvent<HTMLDivElement>, block: TimeBlock, fromDate: string) {
    const payload: DragState = { kind: "block", id: block.id, from: fromDate };
    setDragging(payload);
    setDragOver(null);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", JSON.stringify(payload));
  }

  function endDrag() {
    setDragging(null);
    setDragOver(null);
  }

  async function moveBlockToDate(id: number, date: string, fromDate: string) {
    if (date === fromDate) return;
    const previous = blocks;
    setBlocks((cur) => cur.map((b) => (b.id === id ? { ...b, date } : b)));
    try {
      await api.updateBlock(id, { date });
      notify("已移动时间块");
      setBlocksVersion((v) => v + 1);
    } catch (e) {
      setBlocks(previous);
      const msg = e instanceof Error ? e.message : "移动时间块失败";
      setError(msg);
      notify(msg);
    }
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
    let kind: DragState["kind"] = dragging.kind;
    let id = dragging.id;
    let from = dragging.from;
    try {
      const raw = e.dataTransfer.getData("text/plain");
      if (raw) {
        const parsed = JSON.parse(raw) as { kind?: unknown; id?: unknown; from?: unknown };
        if (parsed.kind === "instance" || parsed.kind === "block") kind = parsed.kind;
        if (typeof parsed.id === "number") id = parsed.id;
        if (typeof parsed.from === "string") from = parsed.from;
      }
    } catch {
      /* 用 state 里的拖拽信息兜底 */
    }
    if (kind === "instance") {
      if (id > 0 && date !== from) reschedule(id, date);
    } else if (date !== from) {
      void moveBlockToDate(id, date, from);
    }
    endDrag();
  }

  const title = rangeTitle(mode, anchor, range);
  const segmentsByDay = useMemo(() => {
    const map = new Map<string, { block: TimeBlock; segment: BlockSegment }[]>();
    for (const block of blocks) {
      for (const segment of blockSegments(block)) {
        if (segment.date < range.from || segment.date > range.to) continue;
        const list = map.get(segment.date) ?? [];
        list.push({ block, segment });
        map.set(segment.date, list);
      }
    }
    for (const list of map.values()) list.sort((a, b) => a.segment.start.localeCompare(b.segment.start));
    return map;
  }, [blocks, range.from, range.to]);
  const visibleBlockIds = new Set<string>();
  for (const list of segmentsByDay.values()) for (const { block } of list) visibleBlockIds.add(`${block.id}`);
  const blockCount = visibleBlockIds.size;
  const totalCount = range.days.reduce((n, d) => n + (byDay.get(d)?.length ?? 0), 0) + blockCount;

  return (
    <div className="calendar">
      <div className="cal-head">
        <div>
          <div className="cal-title">{title}</div>
          <div className="hint">
            {loading ? "加载中…" : mode === "month" ? "月视图" : "周视图"} · 共 {totalCount} 条安排
          </div>
        </div>
        <div className="cal-controls">
          <button className="ghost sm" onClick={() => setBlockDialog("new")}>
            新建时间块
          </button>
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

      <div className="cal-legend">
        <span>
          <i className="cal-legend-swatch block" />
          时间块（可整体拖到另一天）
        </span>
        <span>
          <i className="cal-legend-swatch task" />
          任务（拖到另一天只改这一次）
        </span>
        <span className="hint">顶部「新建 / 快记」加任务，右上角「新建时间块」排日程</span>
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
            const dayBlocks = segmentsByDay.get(date) ?? [];
            const entries: CalEntry[] = [
              ...dayBlocks.map(({ block, segment }) => ({
                kind: "block" as const,
                block,
                segment,
                sort: segment.start,
              })),
              ...dayItems.map(({ row, virtual }) => ({
                kind: "task" as const,
                row,
                virtual,
                sort: row.task.dueTime ?? (clockOf(row.inst.dueAt) || row.task.remindAt || "99:99"),
              })),
            ].sort((a, b) => a.sort.localeCompare(b.sort) || (a.kind === "block" ? -1 : 1));
            const inMonth = mode === "week" || date.slice(0, 7) === anchor.slice(0, 7);
            const shownEntries = mode === "month" ? entries.slice(0, MAX_MONTH_ITEMS) : entries;
            const hidden = entries.length - shownEntries.length;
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
                  {entries.length > 0 && <span className="cal-daycount">{entries.length}</span>}
                </div>
                <div className="cal-items">
                  {shownEntries.map((entry) => {
                    if (entry.kind === "block") {
                      const { block, segment } = entry;
                      const project = block.projectId
                        ? state.projects.find((p) => p.id === block.projectId) ?? null
                        : null;
                      const cross = block.endTime < block.startTime;
                      const blockDrag = dragging?.kind === "block" && dragging.id === block.id;
                      const timeText = cross
                        ? segment.continuesPrev
                          ? `00:00–${segment.end}`
                          : `${segment.start}–24:00`
                        : `${block.startTime}–${block.endTime}`;
                      return (
                        <div
                          key={`block-${block.id}-${segment.date}`}
                          className={`cal-item cal-block${cross ? " cal-block-cross" : ""}${
                            segment.continuesPrev ? " is-cont" : ""
                          }${blockDrag ? " is-dragging" : ""}`}
                          draggable
                          onDragStart={(e) => startBlockDrag(e, block, segment.date)}
                          onDragEnd={endDrag}
                          title={`${block.startTime}–${cross ? "次日 " : ""}${block.endTime} ${block.title}${
                            project ? ` · ${project.name}` : ""
                          }${block.notes ? ` · ${block.notes}` : ""} · 拖到另一天移动时间块`}
                        >
                          <button className="cal-item-main" onClick={() => setBlockDialog(block)}>
                            {project && <i className="cal-dot" style={{ background: project.color }} />}
                            <span className="cal-time">
                              {segment.continuesPrev ? "↳ " : ""}
                              {timeText}
                            </span>
                            <span className="cal-item-title">{block.title}</span>
                          </button>
                        </div>
                      );
                    }
                    const { row, virtual } = entry;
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
        提示：拖拽待办色块到另一天可只改这一次，拖拽时间块到另一天可整体移动；点待办打开任务，点「⋯」精确改期或跳过这次；点时间块可编辑或删除。超出服务器生成窗口的未来安排按循环规则推算显示。
      </div>

      {blockDialog && (
        <BlockDialog
          block={blockDialog === "new" ? null : blockDialog}
          defaultDate={anchor}
          onClose={() => setBlockDialog(null)}
          onSaved={() => setBlocksVersion((v) => v + 1)}
        />
      )}
    </div>
  );
}

function BlockDialog({
  block,
  defaultDate,
  onClose,
  onSaved,
}: {
  block: TimeBlock | null;
  defaultDate: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { state, notify } = useStore();
  const [title, setTitle] = useState(block?.title ?? "");
  const [notes, setNotes] = useState(block?.notes ?? "");
  const [date, setDate] = useState(block?.date ?? defaultDate);
  const [startTime, setStartTime] = useState(block?.startTime ?? "09:00");
  const [endTime, setEndTime] = useState(block?.endTime ?? "10:00");
  const [projectId, setProjectId] = useState(block?.projectId ? String(block.projectId) : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);

  async function save() {
    const t = title.trim();
    if (!t) {
      setError("给这个时间块起个名字");
      return;
    }
    if (!date) {
      setError("请选择日期");
      return;
    }
    if (!/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) {
      setError("请选择开始和结束时间");
      return;
    }
    if (endTime === startTime) {
      setError("开始和结束时间不能相同（跨午夜请让结束时间早于开始时间）");
      return;
    }
    const payload: TimeBlockInput = {
      title: t,
      notes: notes.trim(),
      date,
      startTime,
      endTime,
      projectId: projectId ? Number(projectId) : null,
    };
    setBusy(true);
    setError("");
    try {
      if (block) await api.updateBlock(block.id, payload);
      else await api.createBlock(payload);
      notify(block ? "已保存时间块" : "已创建时间块");
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!block) return;
    if (!armed) {
      setArmed(true);
      window.setTimeout(() => setArmed(false), 3000);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.deleteBlock(block.id);
      notify("已删除时间块");
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败");
      setBusy(false);
    }
  }

  const duration = blockDurationLabel(startTime, endTime);

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div className="proj-card block-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h3>{block ? "编辑时间块" : "新建时间块"}</h3>

        <label className="auth-label">标题</label>
        <input
          className="control"
          autoFocus
          maxLength={60}
          value={title}
          placeholder="比如：周会、写方案、健身"
          onChange={(e) => {
            setTitle(e.target.value);
            setError("");
          }}
        />

        <div className="block-grid">
          <div>
            <label className="auth-label">日期</label>
            <input
              className="control"
              type="date"
              value={date}
              onChange={(e) => {
                setDate(e.target.value || defaultDate);
                setError("");
              }}
            />
          </div>
          <div>
            <label className="auth-label">关联项目（可选）</label>
            <select className="control" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">不关联项目</option>
              {state.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <label className="auth-label">时间</label>
        <div className="block-time-row">
          <input
            className="control time"
            type="time"
            value={startTime}
            aria-label="开始时间"
            onChange={(e) => {
              setStartTime(e.target.value || "09:00");
              setError("");
            }}
          />
          <span className="hint">至</span>
          <input
            className="control time"
            type="time"
            value={endTime}
            aria-label="结束时间"
            onChange={(e) => {
              setEndTime(e.target.value || "10:00");
              setError("");
            }}
          />
        </div>
        <div className="block-duration-row">
          <span className="hint block-duration">
            时长 {duration || "—"}
            {duration && endTime < startTime ? "（跨到次日）" : ""}
          </span>
          <div className="chips block-duration-presets">
            {[30, 60, 120].map((mins) => (
              <button
                key={mins}
                type="button"
                className="chip sm"
                onClick={() => {
                  setEndTime(addMinutesToClock(startTime, mins));
                  setError("");
                }}
              >
                {mins < 60 ? `${mins} 分钟` : `${mins / 60} 小时`}
              </button>
            ))}
          </div>
        </div>
        {endTime < startTime && (
          <div className="hint mt6">
            结束时间早于开始时间：按跨到次日 {endTime} 结束处理（例如 23:00–01:00 表示到次日 01:00）。
          </div>
        )}

        <label className="auth-label">备注（可选）</label>
        <textarea
          className="control"
          rows={2}
          maxLength={1000}
          value={notes}
          placeholder="地点、议程、要准备的材料……"
          onChange={(e) => setNotes(e.target.value)}
        />

        {error && <div className="field-error">{error}</div>}
        <div className="proj-foot">
          {block ? (
            <button
              className={`ghost sm danger${armed ? " armed" : ""}`}
              disabled={busy}
              onClick={() => void remove()}
            >
              {armed ? "确认删除" : "删除时间块"}
            </button>
          ) : (
            <span />
          )}
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              取消
            </button>
            <button className="primary sm" disabled={busy} onClick={() => void save()}>
              {block ? "保存" : "创建时间块"}
            </button>
          </div>
        </div>
        <p className="hint mt8">时间块只做日程规划，不额外发送提醒；允许跨午夜（结束时间早于开始时间表示次日结束），不同时间块之间不能重叠。</p>
      </div>
    </div>
  );
}
