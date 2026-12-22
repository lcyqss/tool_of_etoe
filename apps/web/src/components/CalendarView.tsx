import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import type { ExternalEventSegment, Instance, Row, Task, TimeBlock, TimeBlockInput } from "../types";
import { useStore } from "../store";
import { ApiError, api, instanceFromApi } from "../lib/api";
import {
  applyPendingBlockOps,
  createOfflineBlock,
  deleteOfflineBlock,
  loadCachedBlocks,
  saveServerBlocks,
  updateOfflineBlock,
} from "../lib/offlineBlocks";
import { addDays, clockOf, dateKey, isoWeekday, parseKey } from "../lib/date";
import { dueAtFor, occursOn } from "../lib/recurrence";
import { durationLabel } from "../lib/duration";

const WEEK_HEADERS = ["一", "二", "三", "四", "五", "六", "日"];
const MAX_MONTH_ITEMS = 4;

type Mode = "day" | "week" | "month";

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
  | { kind: "external"; event: ExternalEventSegment; sort: string }
  | { kind: "task"; row: Row; virtual: boolean; sort: string };

const ENTRY_ORDER: Record<CalEntry["kind"], number> = { external: 0, block: 1, task: 2 };

type DragState =
  | { kind: "instance"; id: number; from: string }
  | { kind: "block"; id: number; from: string }
  | { kind: "task"; id: number };

function buildRange(mode: Mode, anchor: string): CalRange {
  if (mode === "day") {
    return { from: anchor, to: anchor, days: [anchor] };
  }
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
  if (mode === "day") return addDays(anchor, delta);
  if (mode === "week") return addDays(anchor, delta * 7);
  const d = parseKey(anchor);
  const target = new Date(d.getFullYear(), d.getMonth() + delta, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(d.getDate(), last));
  return dateKey(target);
}

function rangeTitle(mode: Mode, anchor: string, range: CalRange): string {
  if (mode === "day") {
    const d = parseKey(anchor);
    return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 · ${["周日", "周一", "周二", "周三", "周四", "周五", "周六"][d.getDay()]}`;
  }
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
  onCreateTask,
}: {
  onOpen: (t: Task) => void;
  onOpenInstance?: (r: Row) => void;
  onCreateTask?: (seed: { title: string; notes: string; startDate: string; dueTime: string | null }) => void;
}) {
  const { state, today, offline, reschedule, notify, updateSettings, queueOffline } = useStore();
  const [mode, setMode] = useState<Mode>("month");
  const [anchor, setAnchor] = useState(today);
  const range = useMemo(() => buildRange(mode, anchor), [mode, anchor]);

  const [fetched, setFetched] = useState<Instance[]>([]);
  const [blocks, setBlocks] = useState<TimeBlock[]>([]);
  const [externalEvents, setExternalEvents] = useState<ExternalEventSegment[]>([]);
  const [externalCalendars, setExternalCalendars] = useState<
    { id: number; name: string; color: string }[]
  >([]);
  const [externalDetail, setExternalDetail] = useState<ExternalEventSegment | null>(null);
  const [scheduleTask, setScheduleTask] = useState<Task | null>(null);
  const [blockSeed, setBlockSeed] = useState<{
    title?: string;
    date?: string;
    startTime?: string;
    endTime?: string;
  }>({});
  const [externalNote, setExternalNote] = useState("");
  const [planPriority, setPlanPriority] = useState<"all" | "high">("all");
  const [planProject, setPlanProject] = useState("all");
  const [blocksVersion, setBlocksVersion] = useState(0);
  const [blockDialog, setBlockDialog] = useState<TimeBlock | "new" | null>(null);
  const staleCheckedRef = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState<DragState | null>(null);
  const draggingRef = useRef<DragState | null>(null);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [timelineOver, setTimelineOver] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    api
      .calendarRange(range.from, range.to)
      .then((r) => {
        if (!cancelled) {
          setFetched(r.items.map(instanceFromApi));
          const merged = saveServerBlocks(range.from, range.to, r.blocks ?? []);
          setBlocks(applyPendingBlockOps(merged));
          setExternalEvents(r.externalEvents ?? []);
          setExternalCalendars(r.externalCalendars ?? []);
        }
      })
      .catch((e) => {
        if (cancelled) return;
        const cached = applyPendingBlockOps(loadCachedBlocks(range.from, range.to));
        setBlocks(cached);
        if (!offline && cached.length === 0) setError(e instanceof Error ? e.message : "加载失败");
        else setError("");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [range.from, range.to, state.planVersion, blocksVersion]);

  // 打开日历时自动刷新超过 30 分钟未更新的外部日历（失败时后端会退避 10 分钟，不阻塞页面）
  useEffect(() => {
    if (offline || staleCheckedRef.current) return;
    staleCheckedRef.current = true;
    let cancelled = false;
    api
      .refreshStaleExternalCalendars(30)
      .then((r) => {
        if (cancelled) return;
        if (r.refreshed > 0) {
          setExternalNote("");
          setBlocksVersion((v) => v + 1);
        }
        if (r.failed > 0) {
          setExternalNote(`部分外部日历自动刷新失败（${r.failed} 个），可在设置中手动刷新`);
        }
      })
      .catch(() => {
        /* 自动刷新失败不影响日历展示 */
      });
    return () => {
      cancelled = true;
    };
  }, [offline]);

  const hiddenExternalIds = state.settings.hiddenExternalCalendarIds ?? [];
  const visibleExternalEvents = useMemo(
    () => externalEvents.filter((e) => !hiddenExternalIds.includes(e.calendarId)),
    [externalEvents, hiddenExternalIds],
  );

  function toggleExternalCalendar(id: number) {
    const cur = state.settings.hiddenExternalCalendarIds ?? [];
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    updateSettings({ hiddenExternalCalendarIds: next });
  }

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
    draggingRef.current = payload;
    setDragging(payload);
    setDragOver(null);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", JSON.stringify(payload));
  }

  function startBlockDrag(e: DragEvent<HTMLDivElement>, block: TimeBlock, fromDate: string) {
    const payload: DragState = { kind: "block", id: block.id, from: fromDate };
    draggingRef.current = payload;
    setDragging(payload);
    setDragOver(null);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", JSON.stringify(payload));
  }

  function startTaskDrag(e: DragEvent<HTMLDivElement>, task: Task) {
    const payload: DragState = { kind: "task", id: task.id };
    draggingRef.current = payload;
    setDragging(payload);
    setDragOver(null);
    setTimelineOver(null);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", JSON.stringify(payload));
  }

  function endDrag() {
    draggingRef.current = null;
    setDragging(null);
    setDragOver(null);
    setTimelineOver(null);
  }

  /** 把任务安排成时间块：预计时长优先，默认 1 小时，自动避开 24 小时等长边界 */
  async function scheduleTaskToSlot(taskId: number, date: string, startTime?: string) {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task || task.status === "archived") {
      notify("任务不存在或已归档");
      return;
    }
    const start = startTime ?? task.dueTime ?? "09:00";
    const dur = Math.min(1439, Math.max(5, task.estimateMinutes ?? 60));
    const end = addMinutesToClock(start, dur);
    const payload: TimeBlockInput = {
      title: task.title.slice(0, 60),
      notes: (task.notes ?? "").slice(0, 1000),
      date,
      startTime: start,
      endTime: end,
      projectId: task.projectId,
      taskId: task.id,
    };
    try {
      await api.createBlock(payload);
      notify(`已安排「${task.title}」到 ${date} ${start}–${end}`);
      setBlocksVersion((v) => v + 1);
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) {
        createOfflineBlock(payload, queueOffline);
        notify(`已离线安排「${task.title}」到 ${date} ${start}–${end}，联网后同步`);
        setBlocksVersion((v) => v + 1);
        return;
      }
      const msg = e instanceof Error ? e.message : "安排失败";
      setError(msg);
      notify(msg);
    }
  }

  async function moveBlockToSlot(blockId: number, date: string, hour: number) {
    const block = blocks.find((b) => b.id === blockId);
    if (!block) return;
    const s = clockMinutes(block.startTime);
    const e = clockMinutes(block.endTime);
    const duration = e > s ? e - s : 1440 - s + e;
    const start = `${String(hour).padStart(2, "0")}:00`;
    const end = addMinutesToClock(start, duration);
    const previous = blocks;
    setBlocks((cur) =>
      cur.map((b) => (b.id === blockId ? { ...b, date, startTime: start, endTime: end } : b)),
    );
    try {
      await api.updateBlock(blockId, { date, startTime: start, endTime: end });
      notify("已移动时间块");
      setBlocksVersion((v) => v + 1);
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        updateOfflineBlock(blockId, { date, startTime: start, endTime: end }, queueOffline);
        notify("已离线移动时间块，联网后同步");
        setBlocksVersion((v) => v + 1);
        return;
      }
      setBlocks(previous);
      const msg = err instanceof Error ? err.message : "移动时间块失败";
      setError(msg);
      notify(msg);
    }
  }

  function dropOnTimeline(e: DragEvent<HTMLDivElement>, hour: number) {
    e.preventDefault();
    const current = draggingRef.current ?? dragging;
    let kind: DragState["kind"] | null = current?.kind ?? null;
    let id = current?.id ?? 0;
    let from = current && current.kind !== "task" ? current.from : "";
    try {
      const raw = e.dataTransfer.getData("text/plain");
      if (raw) {
        const parsed = JSON.parse(raw) as { kind?: unknown; id?: unknown; from?: unknown };
        if (parsed.kind === "instance" || parsed.kind === "block" || parsed.kind === "task") kind = parsed.kind;
        if (typeof parsed.id === "number") id = parsed.id;
        if (typeof parsed.from === "string") from = parsed.from;
      }
    } catch {
      /* 用 state 里的拖拽信息兜底 */
    }
    if (kind === null || !id) {
      endDrag();
      return;
    }
    const start = `${String(hour).padStart(2, "0")}:00`;
    if (kind === "task") {
      void scheduleTaskToSlot(id, anchor, start);
    } else if (kind === "block") {
      void moveBlockToSlot(id, anchor, hour);
    } else if (kind === "instance" && id > 0 && anchor !== from) {
      reschedule(id, anchor);
    }
    endDrag();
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
      if (e instanceof ApiError && e.status === 0) {
        updateOfflineBlock(id, { date }, queueOffline);
        notify("已离线移动时间块，联网后同步");
        setBlocksVersion((v) => v + 1);
        return;
      }
      setBlocks(previous);
      const msg = e instanceof Error ? e.message : "移动时间块失败";
      setError(msg);
      notify(msg);
    }
  }

  function overCell(e: DragEvent<HTMLDivElement>, date: string) {
    if (!draggingRef.current && !dragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOver !== date) setDragOver(date);
  }

  function dropCell(e: DragEvent<HTMLDivElement>, date: string) {
    const current = draggingRef.current ?? dragging;
    if (!current) return;
    e.preventDefault();
    let kind: DragState["kind"] = current.kind;
    let id = current.id;
    let from = current.kind === "task" ? "" : current.from;
    try {
      const raw = e.dataTransfer.getData("text/plain");
      if (raw) {
        const parsed = JSON.parse(raw) as { kind?: unknown; id?: unknown; from?: unknown };
        if (parsed.kind === "instance" || parsed.kind === "block" || parsed.kind === "task") kind = parsed.kind;
        if (typeof parsed.id === "number") id = parsed.id;
        if (typeof parsed.from === "string") from = parsed.from;
      }
    } catch {
      /* 用 state 里的拖拽信息兜底 */
    }
    if (kind === "task") {
      void scheduleTaskToSlot(id, date);
    } else if (kind === "instance") {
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
  const externalByDay = useMemo(() => {
    const map = new Map<string, ExternalEventSegment[]>();
    for (const ev of visibleExternalEvents) {
      if (ev.date < range.from || ev.date > range.to) continue;
      const list = map.get(ev.date) ?? [];
      list.push(ev);
      map.set(ev.date, list);
    }
    for (const list of map.values()) {
      list.sort(
        (a, b) =>
          Number(b.allDay) - Number(a.allDay) ||
          (a.startTime ?? "00:00").localeCompare(b.startTime ?? "00:00") ||
          a.title.localeCompare(b.title),
      );
    }
    return map;
  }, [visibleExternalEvents, range.from, range.to]);
  const visibleBlockIds = new Set<string>();
  for (const list of segmentsByDay.values()) for (const { block } of list) visibleBlockIds.add(`${block.id}`);
  const blockCount = visibleBlockIds.size;
  const externalCount = range.days.reduce((n, d) => n + (externalByDay.get(d)?.length ?? 0), 0);
  const totalCount =
    range.days.reduce((n, d) => n + (byDay.get(d)?.length ?? 0), 0) + blockCount + externalCount;
  const unplannedTasks = useMemo(() => {
    const linked = new Set<number>();
    for (const b of blocks) if (b.taskId) linked.add(b.taskId);
    return state.tasks
      .filter((t) => t.status === "active" && !linked.has(t.id))
      .sort((a, b) => {
        if (a.priority !== b.priority) return b.priority - a.priority;
        return `${a.startDate} ${a.dueTime ?? ""}`.localeCompare(`${b.startDate} ${b.dueTime ?? ""}`);
      })
      .slice(0, 80);
  }, [state.tasks, blocks]);
  const filteredUnplanned = useMemo(
    () =>
      unplannedTasks.filter((task) => {
        if (planPriority === "high" && task.priority !== 2) return false;
        if (planProject === "all") return true;
        if (planProject === "none") return task.projectId === null;
        return task.projectId === Number(planProject);
      }),
    [unplannedTasks, planPriority, planProject],
  );

  return (
    <div className="calendar">
      <div className="cal-head">
        <div>
          <div className="cal-title">{title}</div>
          <div className="hint">
            {loading ? "加载中…" : mode === "day" ? "日视图 · 时间轴" : mode === "month" ? "月视图" : "周视图"} · 共{" "}
            {totalCount} 条安排
          </div>
        </div>
        <div className="cal-controls">
          <button
            className="ghost sm"
            onClick={() => {
              setBlockSeed({});
              setBlockDialog("new");
            }}
          >
            新建时间块
          </button>
          <div className="seg small cal-mode">
            <button className={mode === "day" ? "on" : ""} onClick={() => setMode("day")}>
              日
            </button>
            <button className={mode === "week" ? "on" : ""} onClick={() => setMode("week")}>
              周
            </button>
            <button className={mode === "month" ? "on" : ""} onClick={() => setMode("month")}>
              月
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
          时间块（可拖到另一天或时间轴）
        </span>
        <span>
          <i className="cal-legend-swatch task" />
          任务（拖到另一天只改这一次）
        </span>
        <span>
          <i className="cal-legend-swatch external" />
          外部日历（只读，在 设置 → 自动化与集成 添加）
        </span>
        <span className="hint">从左侧「待安排任务」拖到日历、点「安排」或点日视图空白小时格即可排期</span>
      </div>
      {externalCalendars.length > 0 && (
        <div className="cal-external-filters">
          <span className="hint">外部日历显隐：</span>
          {externalCalendars.map((cal) => {
            const hidden = hiddenExternalIds.includes(cal.id);
            return (
              <button
                key={cal.id}
                type="button"
                className={`chip sm external-filter-chip${hidden ? "" : " on"}`}
                onClick={() => toggleExternalCalendar(cal.id)}
                title={hidden ? "点击在日历中显示" : "点击在日历中隐藏"}
              >
                <i className="dot" style={{ background: cal.color }} />
                {cal.name}
                <span className="hint">{hidden ? "已隐藏" : "显示"}</span>
              </button>
            );
          })}
        </div>
      )}

      {(error || offline) && (
        <div className="hint cal-note">
          {offline
            ? "离线模式：显示已缓存与按循环规则推算的安排，联网后可拖拽改期"
            : `区间刷新失败，显示已缓存与按循环规则推算的安排（${error}）`}
        </div>
      )}
      {externalNote && <div className="hint cal-note">{externalNote}</div>}

      <div className="cal-workspace">
        <aside className="cal-plan">
          <div className="cal-plan-head">
            <span className="setting-title">待安排任务</span>
            <span className="count">
              {filteredUnplanned.length}
              {filteredUnplanned.length !== unplannedTasks.length ? `/${unplannedTasks.length}` : ""}
            </span>
          </div>
          <div className="hint cal-plan-hint">
            {mode === "day" ? "拖到右侧时间轴小时格，或点「安排」选时间" : "拖到日历某一天，或点「安排」选日期和时间"}
          </div>
          <div className="cal-plan-filters">
            <select
              className="control"
              aria-label="优先级筛选"
              value={planPriority}
              onChange={(e) => setPlanPriority(e.target.value as "all" | "high")}
            >
              <option value="all">全部优先级</option>
              <option value="high">仅高优先级</option>
            </select>
            <select
              className="control"
              aria-label="项目筛选"
              value={planProject}
              onChange={(e) => setPlanProject(e.target.value)}
            >
              <option value="all">全部项目</option>
              <option value="none">收件箱</option>
              {state.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="cal-plan-list">
            {filteredUnplanned.length === 0 ? (
              <div className="hint">
                {unplannedTasks.length === 0
                  ? "任务都已排进日历，或暂无进行中的任务。"
                  : "没有符合筛选条件的待安排任务。"}
              </div>
            ) : (
              filteredUnplanned.map((task) => {
                const project = task.projectId
                  ? state.projects.find((p) => p.id === task.projectId) ?? null
                  : null;
                return (
                  <div
                    key={task.id}
                    className="cal-plan-item"
                    draggable
                    onDragStart={(e) => startTaskDrag(e, task)}
                    onDragEnd={endDrag}
                    title={`${task.title} · ${
                      task.estimateMinutes ? `预计 ${durationLabel(task.estimateMinutes)}` : "默认 1 小时"
                    } · 拖到日历安排时间`}
                  >
                    <button type="button" className="cal-plan-main" onClick={() => onOpen(task)}>
                      {project && <i className="cal-dot" style={{ background: project.color }} />}
                      <span className="cal-plan-title">{task.title}</span>
                    </button>
                    <span className="hint cal-plan-est">
                      {task.estimateMinutes ? durationLabel(task.estimateMinutes) : "1 小时"}
                    </span>
                    <button
                      type="button"
                      className="ghost sm cal-plan-schedule"
                      title="选择日期和开始时间安排到日历"
                      onClick={(e) => {
                        e.stopPropagation();
                        setScheduleTask(task);
                      }}
                    >
                      安排
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>
        <div className="cal-main">
          {mode === "day" ? (
            <DayTimeline
              date={anchor}
              rows={byDay.get(anchor) ?? []}
              blocks={blocks}
              externalEvents={externalByDay.get(anchor) ?? []}
              today={today}
              activeDrag={!!dragging}
              timelineOver={timelineOver}
              onOpen={onOpen}
              onOpenBlock={(b) => setBlockDialog(b)}
              onOpenExternal={(ev) => setExternalDetail(ev)}
              onPickHour={(hour) => {
                const start = `${String(hour).padStart(2, "0")}:00`;
                setBlockSeed({
                  date: anchor,
                  startTime: start,
                  endTime: addMinutesToClock(start, 60),
                });
                setBlockDialog("new");
              }}
              onBlockDragStart={(e, b) => startBlockDrag(e, b, anchor)}
              onBlockDragEnd={endDrag}
              onDragOverHour={(hour) => setTimelineOver(hour)}
              onDropHour={(e, hour) => dropOnTimeline(e, hour)}
            />
          ) : (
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
            const dayExternal = externalByDay.get(date) ?? [];
            const entries: CalEntry[] = [
              ...dayExternal.map((event) => ({
                kind: "external" as const,
                event,
                sort: event.allDay ? "00:00" : event.startTime ?? "00:00",
              })),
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
            ].sort(
              (a, b) =>
                a.sort.localeCompare(b.sort) || ENTRY_ORDER[a.kind] - ENTRY_ORDER[b.kind],
            );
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
                    if (entry.kind === "external") {
                      const { event } = entry;
                      const time =
                        event.allDay || !event.startTime
                          ? "全天"
                          : `${event.startTime}–${event.endTime ?? ""}`;
                      return (
                        <button
                          type="button"
                          key={event.key}
                          className="cal-item cal-external"
                          style={{
                            borderLeftColor: event.color,
                            background: `${event.color}1a`,
                          }}
                          onClick={() => setExternalDetail(event)}
                          title={`${time} ${event.title} · ${event.calendarName}${
                            event.location ? ` · ${event.location}` : ""
                          } · 外部日历（只读，点击查看详情）`}
                        >
                          <span className="cal-item-main cal-external-main">
                            <i className="cal-dot" style={{ background: event.color }} />
                            <span className="cal-time">{time}</span>
                            <span className="cal-item-title">{event.title}</span>
                          </span>
                        </button>
                      );
                    }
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
          )}
        </div>
      </div>

      <div className="hint cal-foot">
        提示：把左侧任务拖到日历某天或点「安排」选择日期/时间即可排入日程；点日视图空白小时格可快速新建时间块；拖拽时间块可改日期或时间轴开始时间；点外部事件查看只读详情并可转为时间块或任务。
      </div>

      {blockDialog && (
        <BlockDialog
          key={blockDialog === "new" ? "new" : `block-${blockDialog.id}`}
          block={blockDialog === "new" ? null : blockDialog}
          defaultDate={blockSeed.date ?? anchor}
          defaultTitle={blockSeed.title}
          defaultStartTime={blockSeed.startTime}
          defaultEndTime={blockSeed.endTime}
          onClose={() => {
            setBlockDialog(null);
            setBlockSeed({});
          }}
          onSaved={() => setBlocksVersion((v) => v + 1)}
        />
      )}
      {scheduleTask && (
        <ScheduleTaskDialog
          task={scheduleTask}
          defaultDate={anchor}
          onClose={() => setScheduleTask(null)}
          onSaved={() => setBlocksVersion((v) => v + 1)}
        />
      )}
      {externalDetail && (
        <ExternalEventDialog
          event={externalDetail}
          onClose={() => setExternalDetail(null)}
          onCreateBlock={() => {
            const ev = externalDetail;
            const startTime = ev.allDay ? "09:00" : ev.startTime ?? "09:00";
            const endTime = ev.allDay
              ? "10:00"
              : ev.endTime === "24:00"
                ? "23:59"
                : ev.endTime ?? addMinutesToClock(startTime, 60);
            setBlockSeed({
              title: ev.title.slice(0, 60),
              date: ev.date,
              startTime,
              endTime,
            });
            setExternalDetail(null);
            setBlockDialog("new");
          }}
          onCreateTask={
            onCreateTask
              ? () => {
                  const ev = externalDetail;
                  const notes = [
                    `来自外部日历「${ev.calendarName}」`,
                    ev.location ? `地点：${ev.location}` : "",
                    ev.description,
                  ]
                    .filter(Boolean)
                    .join("\n")
                    .slice(0, 2000);
                  onCreateTask({
                    title: ev.title.slice(0, 80),
                    notes,
                    startDate: ev.date,
                    dueTime: ev.allDay ? null : ev.startTime,
                  });
                  setExternalDetail(null);
                }
              : undefined
          }
        />
      )}
    </div>
  );
}

/** 日视图时间轴：24 小时网格 + 时间块 + 定时任务，可把任务/时间块拖到小时格 */
function DayTimeline({
  date,
  rows,
  blocks,
  externalEvents,
  today,
  activeDrag,
  timelineOver,
  onOpen,
  onOpenBlock,
  onOpenExternal,
  onPickHour,
  onBlockDragStart,
  onBlockDragEnd,
  onDragOverHour,
  onDropHour,
}: {
  date: string;
  rows: DayItem[];
  blocks: TimeBlock[];
  externalEvents: ExternalEventSegment[];
  today: string;
  activeDrag: boolean;
  timelineOver: number | null;
  onOpen: (t: Task) => void;
  onOpenBlock: (b: TimeBlock) => void;
  onOpenExternal: (ev: ExternalEventSegment) => void;
  onPickHour: (hour: number) => void;
  onBlockDragStart: (e: DragEvent<HTMLDivElement>, block: TimeBlock) => void;
  onBlockDragEnd: () => void;
  onDragOverHour: (hour: number | null) => void;
  onDropHour: (e: DragEvent<HTMLDivElement>, hour: number) => void;
}) {
  const { state } = useStore();
  const HOUR_H = 44;
  const dayBlocks = blocks.flatMap((block) =>
    blockSegments(block)
      .filter((seg) => seg.date === date)
      .map((seg) => ({ block, seg })),
  );
  const allDayRows = rows.filter(({ row }) => !row.task.dueTime);
  const externalAllDay = externalEvents.filter((ev) => ev.allDay);
  const externalTimed = externalEvents
    .filter((ev) => !ev.allDay && ev.startTime && ev.endTime)
    .map((ev) => {
      const startMin = clockMinutes(ev.startTime!);
      const endMin = ev.endTime === "24:00" ? 1440 : clockMinutes(ev.endTime!);
      return { ev, startMin, endMin };
    });
  const timedRows = rows
    .map(({ row, virtual }) => {
      const clock = row.task.dueTime ?? (clockOf(row.inst.dueAt) || row.task.remindAt || "");
      const [h, m] = clock.split(":").map(Number);
      if (!Number.isFinite(h)) return null;
      return { row, virtual, clock, minutes: h * 60 + (Number.isFinite(m) ? m : 0) };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  return (
    <div className="day-view">
      <div className="day-timeline-head">
        <div>
          <span className="setting-title">{date === today ? "今天" : date}</span>
          <span className="hint"> · 24 小时时间轴</span>
        </div>
        <span className="hint">拖任务到小时格排期，拖时间块调整开始时间</span>
      </div>

      {(allDayRows.length > 0 || externalAllDay.length > 0) && (
        <div className="tl-allday">
          <span className="hint">全天</span>
          {externalAllDay.map((ev) => (
            <button
              type="button"
              key={ev.key}
              className="tl-allday-chip tl-external-chip"
              style={{ borderLeftColor: ev.color, background: `${ev.color}1a` }}
              onClick={() => onOpenExternal(ev)}
              title={`${ev.title} · ${ev.calendarName} · 外部日历（只读，点击查看详情）`}
            >
              <i className="cal-dot" style={{ background: ev.color }} />
              <span>{ev.title}</span>
            </button>
          ))}
          {allDayRows.map(({ row, virtual }) => {
            const { task, project, inst } = row;
            return (
              <button
                key={`${task.id}-${inst.id}`}
                type="button"
                className={`tl-allday-chip${inst.status === "done" ? " is-done" : ""}`}
                onClick={() => onOpen(task)}
                title={virtual ? "按循环规则推算，点击打开任务" : "点击打开任务"}
              >
                {project && <i className="cal-dot" style={{ background: project.color }} />}
                <span>{task.title}</span>
                {task.estimateMinutes ? (
                  <em className="tl-task-est">{durationLabel(task.estimateMinutes)}</em>
                ) : null}
              </button>
            );
          })}
        </div>
      )}

      <div
        className="day-timeline"
        style={{ height: HOUR_H * 24 }}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          const rect = e.currentTarget.getBoundingClientRect();
          const hour = Math.max(0, Math.min(23, Math.floor((e.clientY - rect.top) / HOUR_H)));
          onDragOverHour(hour);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onDragOverHour(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          const hour = Math.max(0, Math.min(23, Math.floor((e.clientY - rect.top) / HOUR_H)));
          onDropHour(e, hour);
        }}
      >
        {Array.from({ length: 24 }, (_, hour) => (
          <div
            key={hour}
            data-hour={hour}
            className={`tl-hour clickable${timelineOver === hour ? " drag-over" : ""}`}
            style={{ height: HOUR_H }}
            onClick={() => onPickHour(hour)}
            title="点击在此小时新建时间块"
          >
            <span className="tl-hour-label">{String(hour).padStart(2, "0")}:00</span>
          </div>
        ))}
        <div className="tl-layer">
          {dayBlocks.map(({ block, seg }) => {
            const startMin = seg.start === "24:00" ? 1440 : clockMinutes(seg.start);
            const endMin = seg.end === "24:00" ? 1440 : clockMinutes(seg.end);
            const height = Math.max(24, ((Math.max(startMin, endMin) - startMin) / 60) * HOUR_H);
            const project = block.projectId
              ? state.projects.find((p) => p.id === block.projectId) ?? null
              : null;
            const linked = block.taskId ? state.tasks.find((t) => t.id === block.taskId) : null;
            return (
              <div
                key={`${block.id}-${seg.date}`}
                className="tl-block"
                draggable
                onDragStart={(e) => onBlockDragStart(e, block)}
                onDragEnd={onBlockDragEnd}
                style={{ top: (startMin / 60) * HOUR_H, height }}
              >
                <button
                  type="button"
                  className="tl-block-main"
                  onClick={() => onOpenBlock(block)}
                  title={`${block.title} · ${block.startTime}–${block.endTime} · 点击编辑时间块`}
                >
                  <span className="tl-block-time">
                    {seg.start}–{seg.continuesNext ? "24:00" : seg.end}
                  </span>
                  {project && <i className="cal-dot" style={{ background: project.color }} />}
                  <span className="tl-block-title">{block.title}</span>
                  {linked && <span className="tl-block-link">任务</span>}
                </button>
              </div>
            );
          })}
          {externalTimed.map(({ ev, startMin, endMin }) => {
            const height = Math.max(24, ((Math.max(startMin, endMin) - startMin) / 60) * HOUR_H);
            return (
              <div
                key={ev.key}
                className="tl-block tl-external"
                style={{ top: (startMin / 60) * HOUR_H, height }}
                title={`${ev.startTime}–${ev.endTime} ${ev.title} · ${ev.calendarName} · 外部日历（只读）`}
              >
                <button
                  type="button"
                  className="tl-block-main tl-external-main"
                  style={{ borderLeftColor: ev.color, background: `${ev.color}1a` }}
                  onClick={() => onOpenExternal(ev)}
                  title={`${ev.title} · ${ev.calendarName} · 外部日历（只读，点击查看详情）`}
                >
                  <span className="tl-block-time">
                    {ev.startTime}–{ev.endTime}
                  </span>
                  <i className="cal-dot" style={{ background: ev.color }} />
                  <span className="tl-block-title">{ev.title}</span>
                </button>
              </div>
            );
          })}
          {timedRows.map(({ row, virtual, clock, minutes }) => {
            const { inst, task, project } = row;
            const done = inst.status === "done";
            const skipped = inst.status === "skipped";
            return (
              <button
                key={`${task.id}-${inst.id}`}
                type="button"
                className={`tl-task${done ? " is-done" : ""}${skipped ? " is-skipped" : ""}${
                  virtual ? " is-virtual" : ""
                }`}
                style={{ top: (minutes / 60) * HOUR_H }}
                onClick={() => onOpen(task)}
                title={`${clock} ${task.title}${virtual ? "（按循环规则推算）" : ""}`}
              >
                {project && <i className="cal-dot" style={{ background: project.color }} />}
                <span className="tl-task-time">{clock}</span>
                <span className="tl-task-title">{task.title}</span>
                {task.estimateMinutes ? <span className="tl-task-est">{durationLabel(task.estimateMinutes)}</span> : null}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function BlockDialog({
  block,
  defaultDate,
  defaultTitle,
  defaultStartTime,
  defaultEndTime,
  onClose,
  onSaved,
}: {
  block: TimeBlock | null;
  defaultDate: string;
  defaultTitle?: string;
  defaultStartTime?: string;
  defaultEndTime?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { state, notify, queueOffline } = useStore();
  const [title, setTitle] = useState(block?.title ?? defaultTitle ?? "");
  const [notes, setNotes] = useState(block?.notes ?? "");
  const [date, setDate] = useState(block?.date ?? defaultDate);
  const [startTime, setStartTime] = useState(block?.startTime ?? defaultStartTime ?? "09:00");
  const [endTime, setEndTime] = useState(block?.endTime ?? defaultEndTime ?? "10:00");
  const [projectId, setProjectId] = useState(block?.projectId ? String(block.projectId) : "");
  const [taskId, setTaskId] = useState(block?.taskId ? String(block.taskId) : "");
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
    const selectedTask = taskId ? state.tasks.find((task) => task.id === Number(taskId)) ?? null : null;
    const payload: TimeBlockInput = {
      title: t,
      notes: notes.trim(),
      date,
      startTime,
      endTime,
      projectId: projectId ? Number(projectId) : selectedTask?.projectId ?? null,
      taskId: taskId ? Number(taskId) : null,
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
      if (e instanceof ApiError && e.status === 0) {
        if (block) updateOfflineBlock(block.id, payload, queueOffline);
        else createOfflineBlock(payload, queueOffline);
        notify(block ? "已离线保存时间块，联网后同步" : "已离线创建时间块，联网后同步");
        onSaved();
        onClose();
        return;
      }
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
      if (e instanceof ApiError && e.status === 0) {
        deleteOfflineBlock(block.id, queueOffline);
        notify("已离线删除时间块，联网后同步");
        onSaved();
        onClose();
        return;
      }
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

        <label className="auth-label">关联任务（可选）</label>
        <select
          className="control"
          value={taskId}
          onChange={(e) => {
            setTaskId(e.target.value);
            setError("");
          }}
        >
          <option value="">不关联任务</option>
          {state.tasks.map((task) => (
            <option key={task.id} value={task.id}>
              {task.title}
              {task.status === "archived" ? "（已归档）" : ""}
            </option>
          ))}
        </select>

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
        <div className="chips block-adjust-row">
          <button
            type="button"
            className="chip sm"
            onClick={() => {
              setEndTime(addMinutesToClock(endTime, 30));
              setError("");
            }}
          >
            延长 30 分钟
          </button>
          <button
            type="button"
            className="chip sm"
            onClick={() => {
              setEndTime(addMinutesToClock(endTime, -30));
              setError("");
            }}
          >
            缩短 30 分钟
          </button>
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

/** 触控友好的排期弹窗：选择日期、开始时间与时长，创建关联任务的时间块 */
function ScheduleTaskDialog({
  task,
  defaultDate,
  onClose,
  onSaved,
}: {
  task: Task;
  defaultDate: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { notify } = useStore();
  const [date, setDate] = useState(defaultDate);
  const [startTime, setStartTime] = useState(task.dueTime ?? "09:00");
  const [duration, setDuration] = useState(String(task.estimateMinutes ?? 60));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { queueOffline } = useStore();
  const mins = Number(duration);
  const validMins = Number.isInteger(mins) && mins >= 5 && mins <= 1439;
  const endTime = validMins ? addMinutesToClock(startTime, mins) : "";

  async function save() {
    if (!date) {
      setError("请选择日期");
      return;
    }
    if (!/^\d{2}:\d{2}$/.test(startTime)) {
      setError("请选择开始时间");
      return;
    }
    if (!validMins) {
      setError("安排时长要在 5–1439 分钟之间");
      return;
    }
    setBusy(true);
    setError("");
    const payload: TimeBlockInput = {
      title: task.title.slice(0, 60),
      notes: (task.notes ?? "").slice(0, 1000),
      date,
      startTime,
      endTime: addMinutesToClock(startTime, mins),
      projectId: task.projectId,
      taskId: task.id,
    };
    try {
      await api.createBlock(payload);
      notify(`已安排「${task.title}」到 ${date} ${startTime}–${addMinutesToClock(startTime, mins)}`);
      onSaved();
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.status === 0) {
        createOfflineBlock(payload, queueOffline);
        notify(`已离线安排「${task.title}」到 ${date} ${startTime}–${addMinutesToClock(startTime, mins)}，联网后同步`);
        onSaved();
        onClose();
        return;
      }
      setError(e instanceof Error ? e.message : "安排失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div
        className="proj-card schedule-task-dialog"
        role="dialog"
        aria-label="安排任务到日历"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h3>安排任务</h3>
        <p className="hint schedule-task-title">
          {task.title}
          {task.estimateMinutes ? ` · 预计 ${durationLabel(task.estimateMinutes)}` : ""}
        </p>
        <div className="block-grid">
          <div>
            <label className="auth-label">日期</label>
            <input
              className="control"
              type="date"
              aria-label="安排日期"
              value={date}
              onChange={(e) => {
                setDate(e.target.value || defaultDate);
                setError("");
              }}
            />
          </div>
          <div>
            <label className="auth-label">开始时间</label>
            <input
              className="control time"
              type="time"
              aria-label="安排开始时间"
              value={startTime}
              onChange={(e) => {
                setStartTime(e.target.value || "09:00");
                setError("");
              }}
            />
          </div>
        </div>
        <label className="auth-label">时长</label>
        <div className="chips block-duration-presets">
          {[15, 30, 60, 90, 120].map((m) => (
            <button
              key={m}
              type="button"
              className={`chip sm${duration === String(m) ? " on" : ""}`}
              onClick={() => {
                setDuration(String(m));
                setError("");
              }}
            >
              {durationLabel(m)}
            </button>
          ))}
          <input
            className="control"
            style={{ width: 96 }}
            type="number"
            min={5}
            max={1439}
            aria-label="安排时长（分钟）"
            value={duration}
            onChange={(e) => {
              setDuration(e.target.value);
              setError("");
            }}
          />
          <span className="hint">分钟</span>
        </div>
        <div className="hint mt8">
          {validMins ? `${startTime}–${endTime}（${durationLabel(mins)}）` : "请输入有效时长"}
          ；会创建关联该任务的时间块。
        </div>
        {error && <div className="field-error">{error}</div>}
        <div className="proj-foot">
          <span />
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              取消
            </button>
            <button className="primary sm" disabled={busy} onClick={() => void save()}>
              {busy ? "安排中…" : "安排到日历"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 外部日历事件只读详情：可一键转为时间块或任务 */
function ExternalEventDialog({
  event,
  onClose,
  onCreateBlock,
  onCreateTask,
}: {
  event: ExternalEventSegment;
  onClose: () => void;
  onCreateBlock: () => void;
  onCreateTask?: () => void;
}) {
  const timeText = event.allDay
    ? `${event.date} 全天`
    : `${event.date} ${event.startTime ?? ""}–${event.endTime ?? ""}`;
  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div
        className="proj-card external-event-dialog"
        role="dialog"
        aria-label="外部日历事件详情"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="external-event-head">
          <div className="external-event-title">
            <i className="dot" style={{ background: event.color }} />
            <h3>{event.title}</h3>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭事件详情">
            ×
          </button>
        </div>
        <div className="external-event-meta">
          <div>
            <span>日历</span>
            <strong>{event.calendarName}</strong>
          </div>
          <div>
            <span>时间</span>
            <strong>{timeText}</strong>
          </div>
          {event.location && (
            <div>
              <span>地点</span>
              <strong>{event.location}</strong>
            </div>
          )}
        </div>
        {event.description && <div className="external-event-desc">{event.description}</div>}
        <p className="hint mt8">外部日历事件为只读同步，不会写回原日历；可以基于它创建时间块或任务。</p>
        <div className="proj-foot">
          <span />
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              关闭
            </button>
            {onCreateTask && (
              <button className="ghost sm" onClick={onCreateTask}>
                新建任务
              </button>
            )}
            <button className="primary sm" onClick={onCreateBlock}>
              新建时间块
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
