/**
 * 领域校验、每用户设置归一化与对外序列化工具。
 * 从 routes.ts 抽出，避免路由文件继续膨胀；行为保持不变。
 */
import { db, type InstanceRow, type TaskRow } from "./db.ts";
import type { Rrule } from "./recurrence.ts";

export class ApiError extends Error {
  status: number;
  code: string;
  field?: string;
  constructor(status: number, code: string, message: string, field?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

export const bad = (message: string, field?: string) =>
  new ApiError(400, "VALIDATION_FAILED", message, field);

/** iCal 文本转义：反斜杠、分号、逗号、换行 */
export function icsEscape(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

export function str(v: unknown, field: string, min: number, max: number): string {
  if (typeof v !== "string") throw bad("不能为空", field);
  const s = v.trim();
  if (s.length < min) throw bad(min > 1 ? `至少 ${min} 个字` : "不能为空", field);
  if (s.length > max) throw bad(`最多 ${max} 个字`, field);
  return s;
}

export function intIn(v: unknown, field: string, min: number, max: number, fallback: number): number {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
    throw bad(`取值要在 ${min}–${max}`, field);
  }
  return v;
}

export function dateStr(v: unknown, field: string): string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad("日期格式要是 YYYY-MM-DD", field);
  return v;
}

export function timeStr(v: unknown, field: string): string {
  if (typeof v !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw bad("时间格式要是 HH:mm", field);
  return v;
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function boolField(v: unknown, field: string): boolean {
  if (typeof v !== "boolean") throw bad("必须是 true 或 false", field);
  return v;
}

export function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/** 标签：最多 5 个、每个最多 12 字、去重（去掉开头的 #） */
export function tagsField(v: unknown, field: string): string[] {
  if (!Array.isArray(v)) throw bad("标签格式不对", field);
  if (v.length > 5) throw bad("最多 5 个标签", field);
  const out: string[] = [];
  for (const raw of v) {
    if (typeof raw !== "string") throw bad("标签必须是文字", field);
    const tag = raw.trim().replace(/^#/, "");
    if (!tag) continue;
    if (tag.length > 12) throw bad("每个标签最多 12 个字", field);
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

/** 检查清单：最多 20 项、每项最多 60 字 */
export function checklistField(v: unknown, field: string): { text: string; done: boolean }[] {
  if (!Array.isArray(v)) throw bad("检查清单格式不对", field);
  if (v.length > 20) throw bad("检查清单最多 20 项", field);
  const out: { text: string; done: boolean }[] = [];
  for (const item of v) {
    if (!isPlainObject(item)) throw bad("检查清单项格式不对", field);
    if (typeof item.text !== "string") throw bad("检查清单内容必须是文字", field);
    const text = item.text.trim();
    if (text.length > 60) throw bad("检查清单每项最多 60 个字", field);
    if (!text) continue;
    out.push({ text, done: item.done === true });
  }
  return out;
}

/** 提醒偏移：最多 5 档，整数分钟，范围 -1440..1440，去重 */
export function offsetsField(v: unknown, field: string): number[] {
  if (!Array.isArray(v)) throw bad("提醒偏移格式不对", field);
  if (v.length > 5) throw bad("最多 5 档提醒", field);
  const out: number[] = [];
  for (const o of v) {
    if (typeof o !== "number" || !Number.isInteger(o) || o < -1440 || o > 1440) {
      throw bad("提醒偏移不合法", field);
    }
    if (!out.includes(o)) out.push(o);
  }
  return out;
}

export function positiveIntArrayField(v: unknown, field: string, maxLen: number, minLen: number): number[] {
  if (!Array.isArray(v)) throw bad("格式不对", field);
  if (v.length < minLen || v.length > maxLen) {
    throw bad(minLen === maxLen ? `需要 ${maxLen} 项` : `项目数要在 ${minLen}–${maxLen}`, field);
  }
  const out: number[] = [];
  for (const m of v) {
    if (typeof m !== "number" || !Number.isInteger(m) || m < 1 || m > 1440) {
      throw bad("取值要在 1–1440 分钟", field);
    }
    if (!out.includes(m)) out.push(m);
  }
  return out;
}

export const DEFAULT_SETTINGS = {
  quietHours: { enabled: true, from: "23:00", to: "07:30" },
  digestMorning: { enabled: true, time: "07:30" },
  digestEvening: { enabled: true, time: "21:30" },
  allDayRemindAt: "09:00",
  muteUntil: null as string | null,
  snoozeOptions: [10, 30, 60],
  overduePromptDays: 7,
  // 逾期催促：过点没做就再追两次（+30 / +90 分钟），
  // 不占用"每天最多响几次"的额度，23:00 之后不再催
  overdueNudge: { enabled: true, offsets: [30, 90] },
  // 多端提醒路由：all 全部设备都响；primary 主设备优先（主设备离线时其它设备延迟补位）
  reminderRouting: "all" as "all" | "primary",
  // 移动端底部导航顺序（最多 4 个，末尾固定「更多」）：内置页或 view:<savedViewId>
  mobileTabs: ["today", "calendar", "inbox"] as string[],
  // 每日规划容量参考：60–1440 分钟，默认 8 小时
  dailyCapacityMinutes: 480,
  // 日历视图中隐藏的外部日历 id（不影响订阅抓取与其它设备设置）
  hiddenExternalCalendarIds: [] as number[],
  // 登录时若设备上报的 IANA 时区与账号不同，自动切换并重排未完成实例
  autoTimezone: false,
  // 回收站自动清理天数：0 表示关闭（默认关闭，避免误删旧回收站内容）
  trashRetentionDays: 0,
};

export type Settings = typeof DEFAULT_SETTINGS;

export function projectOut(p: Record<string, unknown> & { task_count?: number }) {
  return {
    id: p.id as number,
    name: p.name as string,
    color: p.color as string,
    icon: (p.icon as string) ?? null,
    sort: p.sort as number,
    taskCount: p.task_count ?? 0,
  };
}

export function blockOut(b: Record<string, unknown>) {
  return {
    id: b.id as number,
    title: b.title as string,
    notes: (b.notes as string) ?? "",
    date: b.date as string,
    startTime: b.start_time as string,
    endTime: b.end_time as string,
    projectId: (b.project_id as number) ?? null,
    taskId: (b.task_id as number) ?? null,
    createdAt: b.created_at as string,
    updatedAt: b.updated_at as string,
  };
}

/** 任务预计时长（分钟）：null 表示未设置；1–1440 分钟 */
export function estimateMinutesField(v: unknown, field = "estimateMinutes"): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 1440) {
    throw bad("预计时长要在 1–1440 分钟之间", field);
  }
  return n;
}

/** 子任务：最多 30 项，每项 1–80 字；空标题忽略 */
export function subtasksField(v: unknown, field = "subtasks"): { title: string; done: boolean }[] {
  if (!Array.isArray(v)) throw bad("子任务格式不对", field);
  if (v.length > 30) throw bad("子任务最多 30 项", field);
  const out: { title: string; done: boolean }[] = [];
  for (const item of v) {
    if (!isPlainObject(item)) throw bad("子任务格式不对", field);
    if (typeof item.title !== "string") throw bad("子任务内容必须是文字", field);
    const title = item.title.trim();
    if (!title) continue;
    if (title.length > 80) throw bad("每个子任务最多 80 个字", field);
    out.push({ title, done: item.done === true });
  }
  return out;
}

export function subtasksForTask(taskId: number): { id: number; title: string; done: boolean }[] {
  const rows = db
    .prepare("SELECT id, title, done FROM task_subtask WHERE task_id = ? ORDER BY sort, id")
    .all(taskId) as unknown as { id: number; title: string; done: number }[];
  return rows.map((r) => ({ id: r.id, title: r.title, done: r.done === 1 }));
}

export function taskTemplateOut(t: Record<string, unknown>) {
  let data: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(t.data ?? "{}"));
    if (isPlainObject(parsed)) data = parsed;
  } catch {
    data = {};
  }
  return {
    id: t.id as number,
    name: t.name as string,
    data,
    createdAt: t.created_at as string,
    updatedAt: t.updated_at as string,
  };
}

export function externalCalendarOut(c: Record<string, unknown>) {
  let eventCount = 0;
  try {
    const parsed = JSON.parse(String(c.events ?? "[]"));
    if (Array.isArray(parsed)) eventCount = parsed.length;
  } catch {
    eventCount = 0;
  }
  return {
    id: c.id as number,
    name: c.name as string,
    url: c.url as string,
    color: c.color as string,
    enabled: c.enabled === 1 || c.enabled === true,
    eventCount,
    lastFetchedAt: (c.last_fetched_at as string | null) ?? null,
    lastStatus: (c.last_status as number | null) ?? null,
    lastError: (c.last_error as string | null) ?? null,
    createdAt: c.created_at as string,
    updatedAt: c.updated_at as string,
  };
}

/** 截止日期：可选 YYYY-MM-DD；null / 空字符串表示不设置 */
export function optionalDateField(v: unknown, field: string): string | null {
  if (v === undefined || v === null || v === "") return null;
  return dateStr(v, field);
}

export interface SavedViewFilters {
  q: string;
  projectId: number | "none" | null;
  tag: string;
  minPriority: 0 | 1 | 2 | null;
  status: "active" | "paused" | "all";
  due: "any" | "overdue" | "today" | "week" | "none" | "has";
  sort: "planned" | "due" | "priority" | "created";
  desc: boolean;
}

export const DEFAULT_SAVED_VIEW_FILTERS: SavedViewFilters = {
  q: "",
  projectId: null,
  tag: "",
  minPriority: null,
  status: "active",
  due: "any",
  sort: "planned",
  desc: false,
};

/** 保存视图的筛选条件：合并 base 后按字段白名单校验，未知字段忽略 */
export function normalizeSavedViewFilters(
  input: unknown,
  base: SavedViewFilters = DEFAULT_SAVED_VIEW_FILTERS,
): SavedViewFilters {
  if (!isPlainObject(input)) throw bad("筛选条件格式不对", "filters");
  const out: SavedViewFilters = { ...base };
  if (input.q !== undefined) {
    if (input.q === null) out.q = "";
    else if (typeof input.q !== "string") throw bad("关键词必须是文字", "filters.q");
    else out.q = input.q.trim().slice(0, 60);
  }
  if (input.projectId !== undefined) {
    if (input.projectId === null || input.projectId === "any") out.projectId = null;
    else if (input.projectId === "none") out.projectId = "none";
    else if (
      typeof input.projectId === "number" &&
      Number.isInteger(input.projectId) &&
      input.projectId > 0
    ) {
      out.projectId = input.projectId;
    } else throw bad("项目筛选不合法", "filters.projectId");
  }
  if (input.tag !== undefined) {
    if (input.tag === null) out.tag = "";
    else if (typeof input.tag !== "string") throw bad("标签必须是文字", "filters.tag");
    else {
      const tag = input.tag.trim().replace(/^#/, "");
      if (tag.length > 12) throw bad("标签最多 12 个字", "filters.tag");
      out.tag = tag;
    }
  }
  if (input.minPriority !== undefined) {
    if (input.minPriority === null || input.minPriority === "") out.minPriority = null;
    else if (input.minPriority === 0 || input.minPriority === 1 || input.minPriority === 2) {
      out.minPriority = input.minPriority;
    } else throw bad("优先级筛选不合法", "filters.minPriority");
  }
  if (input.status !== undefined) {
    if (input.status !== "active" && input.status !== "paused" && input.status !== "all") {
      throw bad("状态筛选不合法", "filters.status");
    }
    out.status = input.status;
  }
  if (input.due !== undefined) {
    const allowed = ["any", "overdue", "today", "week", "none", "has"];
    if (typeof input.due !== "string" || !allowed.includes(input.due)) {
      throw bad("截止日期筛选不合法", "filters.due");
    }
    out.due = input.due as SavedViewFilters["due"];
  }
  if (input.sort !== undefined) {
    if (input.sort !== "planned" && input.sort !== "due" && input.sort !== "priority" && input.sort !== "created") {
      throw bad("排序方式不合法", "filters.sort");
    }
    out.sort = input.sort;
  }
  if (input.desc !== undefined) out.desc = boolField(input.desc, "filters.desc");
  return out;
}

export function savedViewOut(v: Record<string, unknown>) {
  let raw: unknown = {};
  try {
    raw = JSON.parse(String(v.filters ?? "{}"));
  } catch {
    raw = {};
  }
  let filters: SavedViewFilters;
  try {
    filters = normalizeSavedViewFilters(raw);
  } catch {
    filters = { ...DEFAULT_SAVED_VIEW_FILTERS };
  }
  return {
    id: v.id as number,
    name: v.name as string,
    icon: (v.icon as string | null) ?? null,
    filters,
    createdAt: v.created_at as string,
    updatedAt: v.updated_at as string,
  };
}

export function dailyPlanOut(p: Record<string, unknown>) {
  let ids: number[] = [];
  try {
    const parsed = JSON.parse(String(p.focus_task_ids ?? "[]"));
    if (Array.isArray(parsed)) {
      ids = parsed
        .filter((x): x is number => typeof x === "number" && Number.isInteger(x) && x > 0)
        .slice(0, 3);
    }
  } catch {
    ids = [];
  }
  return {
    date: p.date as string,
    focusTaskIds: ids,
    planNote: String(p.plan_note ?? ""),
    plannedAt: (p.planned_at as string | null) ?? null,
    shutdownAt: (p.shutdown_at as string | null) ?? null,
    shutdownNote: String(p.shutdown_note ?? ""),
    updatedAt: p.updated_at as string,
  };
}

export function focusSessionOut(f: Record<string, unknown>) {
  return {
    id: f.id as number,
    taskId: (f.task_id as number) ?? null,
    title: f.title as string,
    mode: f.mode as "pomodoro" | "stopwatch",
    targetMinutes: (f.target_minutes as number) ?? null,
    startedAt: f.started_at as string,
    endedAt: f.ended_at as string,
    durationSeconds: Number(f.duration_seconds),
    createdAt: f.created_at as string,
  };
}

export function goalOut(g: Record<string, unknown>) {
  return {
    id: g.id as number,
    title: g.title as string,
    notes: (g.notes as string) ?? "",
    targetValue: Number(g.target_value),
    currentValue: Number(g.current_value),
    unit: (g.unit as string) ?? "",
    dueDate: (g.due_date as string) ?? null,
    projectId: (g.project_id as number) ?? null,
    status: g.status as "active" | "done",
    sort: Number(g.sort ?? 0),
    createdAt: g.created_at as string,
    updatedAt: g.updated_at as string,
    completedAt: (g.completed_at as string) ?? null,
  };
}

export function deviceOut(d: Record<string, unknown>) {
  return {
    id: d.id,
    name: d.name,
    platform: d.platform,
    appVersion: d.app_version,
    lastSeenAt: d.last_seen_at,
    muteUntil: d.mute_until,
    isPrimary: d.is_primary === 1 || d.is_primary === true,
    createdAt: d.created_at,
    expiresAt: d.expires_at,
  };
}

/** 通知上「N 分钟后」用哪一档：取用户设置 snoozeOptions 的第一个（默认 10） */
export function snoozeMinutesFor(userId: number): number {
  const list = getSettings(userId).snoozeOptions;
  const first = Array.isArray(list) ? Number(list[0]) : NaN;
  return Number.isFinite(first) && first >= 1 && first <= 1440 ? first : 10;
}

export function getSettings(userId: number): Settings {
  const rows = db.prepare("SELECT key, value FROM setting WHERE user_id = ?").all(userId) as unknown as {
    key: string;
    value: string;
  }[];
  const out: Settings = { ...DEFAULT_SETTINGS };
  for (const r of rows) {
    try {
      (out as Record<string, unknown>)[r.key] = JSON.parse(r.value);
    } catch {
      /* 坏值忽略 */
    }
  }
  return out;
}

export function putSettings(userId: number, patch: Record<string, unknown>) {
  const stmt = db.prepare(
    "INSERT INTO setting(user_id, key, value) VALUES(?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value",
  );
  for (const [k, v] of Object.entries(patch)) stmt.run(userId, k, JSON.stringify(v));
}

const SETTING_KEYS = [
  "quietHours",
  "digestMorning",
  "digestEvening",
  "allDayRemindAt",
  "muteUntil",
  "snoozeOptions",
  "overduePromptDays",
  "overdueNudge",
  "reminderRouting",
  "mobileTabs",
  "dailyCapacityMinutes",
  "hiddenExternalCalendarIds",
  "autoTimezone",
  "trashRetentionDays",
] as const;

const MOBILE_TAB_BUILTINS = ["today", "calendar", "inbox", "goals", "history", "trash"] as const;

/** 白名单校验并归一化设置补丁：拒绝未知字段，嵌套结构按当前值合并后校验 */
export function normalizeSettingsPatch(input: unknown, current: Settings): Partial<Settings> {
  if (!isPlainObject(input)) throw bad("设置格式不对");
  for (const key of Object.keys(input)) {
    if (!(SETTING_KEYS as readonly string[]).includes(key)) {
      throw new ApiError(400, "VALIDATION_FAILED", `不支持的设置项：${key}`, key);
    }
  }
  const out: Partial<Settings> = {};

  if (input.quietHours !== undefined) {
    const v = input.quietHours;
    if (!isPlainObject(v)) throw bad("免打扰设置格式不对", "quietHours");
    const next = { ...current.quietHours };
    if (v.enabled !== undefined) next.enabled = boolField(v.enabled, "quietHours.enabled");
    if (v.from !== undefined) next.from = timeStr(v.from, "quietHours.from");
    if (v.to !== undefined) next.to = timeStr(v.to, "quietHours.to");
    out.quietHours = next;
  }

  for (const key of ["digestMorning", "digestEvening"] as const) {
    const raw = input[key];
    if (raw === undefined) continue;
    if (!isPlainObject(raw)) throw bad("汇总设置格式不对", key);
    const next = { ...current[key] };
    if (raw.enabled !== undefined) next.enabled = boolField(raw.enabled, `${key}.enabled`);
    if (raw.time !== undefined) next.time = timeStr(raw.time, `${key}.time`);
    out[key] = next;
  }

  if (input.allDayRemindAt !== undefined) {
    out.allDayRemindAt = timeStr(input.allDayRemindAt, "allDayRemindAt");
  }

  if (input.muteUntil !== undefined) {
    if (input.muteUntil === null) out.muteUntil = null;
    else {
      if (typeof input.muteUntil !== "string" || Number.isNaN(Date.parse(input.muteUntil))) {
        throw bad("静默截止时间格式不对", "muteUntil");
      }
      out.muteUntil = new Date(input.muteUntil).toISOString();
    }
  }

  if (input.snoozeOptions !== undefined) {
    out.snoozeOptions = positiveIntArrayField(input.snoozeOptions, "snoozeOptions", 3, 1);
  }

  if (input.overduePromptDays !== undefined) {
    const n = input.overduePromptDays;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 30) {
      throw bad("取值要在 1–30 天", "overduePromptDays");
    }
    out.overduePromptDays = n;
  }

  if (input.overdueNudge !== undefined) {
    const v = input.overdueNudge;
    if (!isPlainObject(v)) throw bad("逾期催促设置格式不对", "overdueNudge");
    const next = { ...current.overdueNudge };
    if (v.enabled !== undefined) next.enabled = boolField(v.enabled, "overdueNudge.enabled");
    if (v.offsets !== undefined) {
      next.offsets = positiveIntArrayField(v.offsets, "overdueNudge.offsets", 3, 0).sort((a, b) => a - b);
    }
    out.overdueNudge = next;
  }

  if (input.reminderRouting !== undefined) {
    if (input.reminderRouting !== "all" && input.reminderRouting !== "primary") {
      throw bad("多端提醒路由只能是 all 或 primary", "reminderRouting");
    }
    out.reminderRouting = input.reminderRouting;
  }

  if (input.dailyCapacityMinutes !== undefined) {
    const n = input.dailyCapacityMinutes;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 60 || n > 1440) {
      throw bad("每日可用时长要在 60–1440 分钟之间", "dailyCapacityMinutes");
    }
    out.dailyCapacityMinutes = n;
  }

  if (input.hiddenExternalCalendarIds !== undefined) {
    if (!Array.isArray(input.hiddenExternalCalendarIds)) {
      throw bad("隐藏的外部日历格式不对", "hiddenExternalCalendarIds");
    }
    if (input.hiddenExternalCalendarIds.length > 100) {
      throw bad("隐藏的外部日历最多 100 个", "hiddenExternalCalendarIds");
    }
    const ids: number[] = [];
    for (const raw of input.hiddenExternalCalendarIds) {
      if (typeof raw !== "number" || !Number.isInteger(raw) || raw <= 0) {
        throw bad("外部日历 id 不合法", "hiddenExternalCalendarIds");
      }
      if (!ids.includes(raw)) ids.push(raw);
    }
    out.hiddenExternalCalendarIds = ids;
  }

  if (input.autoTimezone !== undefined) {
    out.autoTimezone = boolField(input.autoTimezone, "autoTimezone");
  }

  if (input.trashRetentionDays !== undefined) {
    const n = input.trashRetentionDays;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 365) {
      throw bad("回收站保留天数要在 0–365 天之间（0 表示关闭）", "trashRetentionDays");
    }
    out.trashRetentionDays = n;
  }

  if (input.mobileTabs !== undefined) {
    if (!Array.isArray(input.mobileTabs)) throw bad("移动端底部标签格式不对", "mobileTabs");
    if (input.mobileTabs.length < 1 || input.mobileTabs.length > 4) {
      throw bad("移动端底部标签要选 1–4 个", "mobileTabs");
    }
    const tabs: string[] = [];
    for (const raw of input.mobileTabs) {
      if (typeof raw !== "string") throw bad("底部标签必须是文字", "mobileTabs");
      const key = raw.trim();
      if (!(MOBILE_TAB_BUILTINS as readonly string[]).includes(key) && !/^view:[1-9]\d*$/.test(key)) {
        throw bad(`不支持的底部标签：${key}`, "mobileTabs");
      }
      if (!tabs.includes(key)) tabs.push(key);
    }
    if (tabs.length === 0) throw bad("至少选 1 个底部标签", "mobileTabs");
    out.mobileTabs = tabs;
  }

  return out;
}

export function repeatLabel(kind: string, rrule: string | null): string {
  if (kind === "once") return "不循环";
  let r: Rrule | null = null;
  try {
    r = rrule ? (JSON.parse(rrule) as Rrule) : null;
  } catch {
    return "";
  }
  if (!r) return "";
  if (r.type === "daily") return (r.interval ?? 1) === 1 ? "每天" : `每 ${r.interval} 天`;
  if (r.type === "weekly") {
    const days = [...(r.days ?? [])].sort((a, b) => a - b);
    if (days.length === 7) return "每天";
    if (days.length === 5 && days.every((d) => d <= 5)) return "工作日";
    return `每周${days.map((d) => "日一二三四五六"[d % 7]).join("、")}`;
  }
  return `每月 ${r.day} 号`;
}

export function taskOut(t: TaskRow) {
  return {
    id: t.id,
    projectId: t.project_id,
    title: t.title,
    notes: t.notes ?? "",
    priority: t.priority,
    tags: JSON.parse(t.tags) as string[],
    checklist: JSON.parse(t.checklist) as { text: string; done: boolean }[],
    kind: t.kind,
    startDate: t.start_date,
    dueDate: t.due_date ?? null,
    dueTime: t.due_time,
    remindAt: t.remind_at,
    rrule: t.rrule ? (JSON.parse(t.rrule) as Rrule) : null,
    remindOffsets: JSON.parse(t.remind_offsets) as number[],
    remindMax: t.remind_max,
    estimateMinutes: t.estimate_minutes ?? null,
    pauseUntil: t.pause_until ?? null,
    subtasks: subtasksForTask(t.id),
    status: t.status,
    version: t.version,
    effectiveFrom: t.effective_from,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
  };
}

export type JoinedInstance = InstanceRow & {
  task_title: string;
  kind: string;
  rrule: string | null;
  remind_max: number;
  project_id: number | null;
  project_name: string | null;
  project_color: string | null;
};

export function instanceOut(i: JoinedInstance) {
  return {
    id: i.id,
    taskId: i.task_id,
    dueDate: i.due_date,
    dueAt: i.due_at,
    status: i.status,
    doneAt: i.done_at,
    doneBy: i.done_by,
    skipReason: i.skip_reason,
    snoozeUntil: i.snooze_until,
    snoozeCount: i.snooze_count,
    muteUntil: i.mute_until,
    fireCount: i.fire_count,
    remindCount: i.remind_count,
    remindMax: i.remind_max,
    promptedAt: i.prompted_at,
    isOverridden: i.is_overridden === 1,
    movedFrom: i.moved_from ? i.moved_from.split(",").filter(Boolean) : [],
    title: i.title_snapshot || i.task_title,
    projectId: i.project_id,
    projectName: i.project_name,
    projectColor: i.project_color,
    repeatLabel: repeatLabel(i.kind, i.rrule),
  };
}

export function instanceById(id: number, userId: number): JoinedInstance | undefined {
  return db
    .prepare(
      `SELECT i.*, t.title AS task_title, t.kind AS kind, t.rrule AS rrule, t.remind_max AS remind_max,
              p.id AS project_id, p.name AS project_name, p.color AS project_color
         FROM task_instance i
         JOIN task t ON t.id = i.task_id
         LEFT JOIN project p ON p.id = t.project_id
        WHERE i.id = ? AND i.user_id = ?`,
    )
    .get(id, userId) as unknown as JoinedInstance | undefined;
}
