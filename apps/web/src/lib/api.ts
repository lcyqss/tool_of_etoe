import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/browser";
import { deviceTimezone } from "./date";
import type { DailyPlan, DailyPlanPatch, ExternalCalendar, ExternalEventSegment, Goal, GoalInput, Instance, Project, Repeat, SavedView, SavedViewFilters, Settings, SharedListsSnapshot, Subtask, Task, TaskTemplate, TaskTemplateData, TimeBlock, TimeBlockInput } from "../types";

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** 会话失效（401）时的统一回调：由 store 注册，用来回到登录页 */
let unauthorizedHandler: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

function parseJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorFrom(res: Response, text: string): ApiError {
  const data = parseJson(text) as { error?: { code?: string; message?: string } } | null | undefined;
  const message = data?.error?.message ?? `请求失败（HTTP ${res.status}）`;
  return new ApiError(res.status, data?.error?.code ?? "ERROR", message);
}

function networkError(err: unknown): ApiError {
  const detail = err instanceof Error ? err.message : String(err);
  return new ApiError(0, "NETWORK", `连不上服务器：${detail}`);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const base = getBase();
  const token = getToken();
  const headers: Record<string, string> = {
    ...((init.headers as Record<string, string> | undefined) ?? {}),
  };
  // 只有带 body 时才声明 JSON，否则 DELETE 这类空体会被 Fastify 拒成 400
  if (init.body !== undefined && init.body !== null) {
    headers["Content-Type"] = "application/json";
  }
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(`${base}/api/v1${path}`, {
      ...init,
      headers,
      // 浏览器里靠同源 Cookie；App 里没有 Cookie，用 Bearer
      credentials: base ? "omit" : "include",
    });
  } catch (err) {
    throw networkError(err);
  }
  const text = await res.text();
  if (!res.ok) {
    const err = errorFrom(res, text);
    // 登录/初始化本身返回 401 是正常的（密码错），不要触发"会话过期"
    if (res.status === 401 && !path.startsWith("/auth/login") && !path.startsWith("/auth/setup")) {
      unauthorizedHandler?.();
    }
    throw err;
  }
  const data = parseJson(text);
  if (text && data === undefined) {
    throw new ApiError(res.status, "BAD_RESPONSE", "服务器返回了无法解析的内容");
  }
  return data as T;
}

/** 取纯文本响应（如 .ics 导出）：同样带 Cookie / Bearer 鉴权 */
async function requestText(path: string): Promise<string> {
  const base = getBase();
  const token = getToken();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`${base}/api/v1${path}`, { headers, credentials: base ? "omit" : "include" });
  } catch (err) {
    throw networkError(err);
  }
  const text = await res.text();
  if (!res.ok) {
    const err = errorFrom(res, text);
    if (res.status === 401) unauthorizedHandler?.();
    throw err;
  }
  return text;
}

/** 原生 App：服务器地址 + 设备令牌都存在 localStorage，浏览器里两个都是空 */
export function getBase(): string {
  return localStorage.getItem("etoe.base") ?? "";
}

export function getToken(): string | null {
  return localStorage.getItem("etoe.token");
}

export function setSession(base: string, token: string | null): void {
  if (base) localStorage.setItem("etoe.base", base);
  else localStorage.removeItem("etoe.base");
  if (token) localStorage.setItem("etoe.token", token);
  else localStorage.removeItem("etoe.token");
}

export interface ApiAiConfig {
  enabled: boolean;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyHint: string;
  configured: boolean;
  updatedAt: string | null;
}

export interface ApiAiQuickParseResult {
  title: string;
  date: string | null;
  time: string | null;
  projectName: string | null;
  tags: string[];
  priority: 0 | 1 | 2;
  estimateMinutes: number | null;
  remindOffsets: number[] | null;
}

export interface ApiPasskey {
  id: number;
  name: string;
  deviceType: string;
  backedUp: boolean;
  transports: string[];
  createdAt: string;
  lastUsedAt: string | null;
}

export interface ApiUser {
  id: number;
  username: string;
  timezone: string;
  role?: "admin" | "member";
  totpEnabled?: boolean;
}

export interface ApiStats {
  days: number;
  from: string;
  to: string;
  daily: { date: string; total: number; done: number; skipped: number }[];
  streak: number;
  doneTotal: number;
  onTime: number;
  onTimeRate: number;
  byProject: { name: string; color: string; done: number }[];
  byHour: { hour: string; n: number }[];
  focusSeconds?: number;
  focusSessions?: number;
  focusDaily?: { date: string; seconds: number; sessions: number }[];
  planStats?: {
    plannedDays: number;
    shutdownDays: number;
    shutdownStreak: number;
    focusPlanTotal: number;
    focusPlanDone: number;
    focusPlanRate: number;
  };
  activeTasks: number;
  archived: number;
}

export interface ApiToken {
  id: number;
  name: string;
  kind: "api" | "webhook";
  scopes: string[];
  expiresAt: string | null;
  expired: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface ApiTaskSnapshot {
  title: string;
  projectId: number | null;
  notes: string;
  priority: number;
  tags: string[];
  checklist: { text: string; done: boolean }[];
  kind: "once" | "recurring";
  startDate: string;
  dueDate: string | null;
  dueTime: string | null;
  remindAt: string | null;
  rrule: ApiRrule | null;
  remindOffsets: number[];
  remindMax: number;
  subtasks?: { title: string; done: boolean }[];
}

export interface ApiTaskRevision {
  id: number;
  taskId: number;
  version: number;
  summary: string;
  createdAt: string;
  snapshot: ApiTaskSnapshot;
}

export interface ApiWebhookFilters {
  projectIds: number[];
  minPriority: 0 | 1 | 2 | null;
  tags: string[];
}

export interface ApiWebhookEndpoint {
  id: number;
  name: string;
  url: string;
  secret: string;
  events: string[];
  headers: Record<string, string>;
  filters: ApiWebhookFilters;
  createdAt: string;
  updatedAt: string;
  lastDeliveryAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
}

export interface ApiWebhookDelivery {
  id: number;
  endpointId: number;
  deliveryId: string;
  event: string;
  status: "pending" | "success" | "failed";
  attempts: number;
  maxAttempts: number;
  lastStatus: number | null;
  lastError: string | null;
  lastResponse: string;
  nextAttemptAt: string;
  finishedAt: string | null;
  createdAt: string;
}

export interface ApiFocusSession {
  id: number;
  taskId: number | null;
  title: string;
  mode: "pomodoro" | "stopwatch";
  targetMinutes: number | null;
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  createdAt: string;
}

export interface ApiFocusTaskBucket {
  taskId: number;
  title: string;
  seconds: number;
  sessions: number;
}

export interface ApiFocusRange {
  from: string;
  to: string;
  today: string;
  totalSeconds: number;
  totalSessions: number;
  sessions: ApiFocusSession[];
  byTask?: ApiFocusTaskBucket[];
}

export interface ApiDevice {
  id: number;
  name: string;
  platform: "android" | "windows";
  appVersion: string | null;
  lastSeenAt: string | null;
  isPrimary?: boolean;
  createdAt: string;
  expiresAt: string;
}

export interface ApiReminderPolicy {
  version: number;
  timezone: string;
  quietHours: { enabled: boolean; from: string; to: string };
  snooze: { defaultMinutes: number; options: number[] };
  digest: {
    morning: { enabled: boolean; time: string };
    evening: { enabled: boolean; time: string };
  };
  allDayRemindAt: string;
  overdueNudge: { enabled: boolean; offsets: number[] };
  overduePromptDays: number;
  globalMuteUntil: string | null;
  routing: {
    mode: "all" | "primary";
    primaryDeviceId: number | null;
    deferMs: number;
    claimWindowSeconds: number;
  };
  localAlarmFirst: boolean;
}

export interface ApiReminderDiagnostics {
  serverTime: string;
  policy: ApiReminderPolicy;
  devices: {
    id: number;
    name: string;
    platform: string;
    isPrimary: boolean;
    lastSeenAt: string | null;
  }[];
  events: {
    id: number;
    instanceId: number | null;
    taskTitle: string | null;
    deviceId: number | null;
    deviceName: string | null;
    event: string;
    detail: string | null;
    createdAt: string;
  }[];
  counts24h: Record<string, number>;
}

export interface ApiAdminUser {
  id: number;
  username: string;
  role: "admin" | "member";
  status: "active" | "disabled";
  createdAt: string;
  lastLoginAt: string | null;
  disabledAt: string | null;
  tasks: number;
  instances: number;
  projects: number;
  devices: number;
}

export interface ApiBackupVerifyResult {
  ok: boolean;
  file: string;
  integrity: string;
  counts: { users: number; tasks: number; instances: number };
  liveCounts: { users: number; tasks: number; instances: number };
  checkedAt: string;
  error: string;
}

export interface ApiAuditEntry {
  id: number;
  actorId: number | null;
  actorName: string | null;
  userId: number | null;
  action: string;
  detail: string;
  ip: string;
  createdAt: string;
}

export interface ApiAdminOverview {
  dbBytes: number;
  backupBytes: number;
  backups: number;
  backupOk?: boolean;
  backupLatestAt?: string | null;
  backupAgeHours?: number | null;
  syncMinutes: number;
  diskFreeBytes: number;
  diskTotalBytes: number;
  users: number;
  maxUsers: number;
  activeUsers: number;
  tasks: number;
  instances: number;
  logins: number;
}

export interface ApiReview {
  from: string;
  to: string;
  days: number;
  generatedAt: string;
  summary: {
    total: number;
    done: number;
    skipped: number;
    pending: number;
    onTime: number;
    onTimeRate: number;
    activeDays: number;
    streak: number;
  };
  daily: { date: string; total: number; done: number; skipped: number; pending: number }[];
  byProject: { name: string; color: string; done: number }[];
  habits: {
    taskId: number;
    title: string;
    total: number;
    done: number;
    skipped: number;
    rate: number;
    bestStreak: number;
    currentStreak: number;
  }[];
  goals: (Goal & { projectName: string | null; projectColor: string | null })[];
  completions: {
    id: number;
    title: string;
    dueDate: string;
    dueAt: string;
    doneAt: string | null;
    projectName: string | null;
    projectColor: string | null;
    repeatLabel: string;
  }[];
  focus: {
    totalSeconds: number;
    sessions: number;
    byDay: { date: string; seconds: number; sessions: number }[];
    byProject: { projectId: number | null; name: string; color: string; seconds: number; sessions: number }[];
    byTask: { taskId: number; title: string; seconds: number; sessions: number }[];
  };
  planning: {
    plannedDays: number;
    shutdownDays: number;
    focusTotal: number;
    focusDone: number;
    focusRate: number;
    items: (DailyPlan & { focusTotal: number; focusDone: number })[];
  };
  markdown: string;
}

export interface ApiBackupInfo {
  ok: boolean;
  stale: boolean;
  count: number;
  totalBytes: number;
  latestFile: string | null;
  latestAt: string | null;
  ageHours: number | null;
}

export interface ApiHealth {
  ok: boolean;
  version: string;
  initialized: boolean;
  planVersion: number;
  lastTickAt: string;
  backup?: ApiBackupInfo;
}

export interface ApiRrule {
  type: "daily" | "weekly" | "monthly";
  interval?: number;
  days?: number[];
  day?: number;
  until?: string;
}

export interface ApiTask {
  id: number;
  projectId: number | null;
  title: string;
  notes: string;
  priority: 0 | 1 | 2;
  tags: string[];
  checklist: { text: string; done: boolean }[];
  subtasks?: Subtask[];
  kind: "once" | "recurring";
  startDate: string;
  dueDate: string | null;
  dueTime: string | null;
  remindAt: string | null;
  rrule: ApiRrule | null;
  remindOffsets: number[];
  remindMax: number;
  estimateMinutes: number | null;
  pauseUntil?: string | null;
  status: "active" | "paused" | "archived";
  version: number;
  effectiveFrom: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApiInstance {
  id: number;
  taskId: number;
  dueDate: string;
  dueAt: string;
  status: "pending" | "done" | "skipped";
  doneAt: string | null;
  doneBy: string | null;
  skipReason: string | null;
  snoozeUntil: string | null;
  snoozeCount: number;
  muteUntil: string | null;
  /** 真正响过几次（含推迟后的提醒和逾期催促） */
  fireCount: number;
  remindCount: number;
  promptedAt: string | null;
  isOverridden: boolean;
  movedFrom?: string[];
  title: string;
  projectId: number | null;
  projectName: string | null;
  projectColor: string | null;
  repeatLabel: string;
}

export interface ApiProject {
  id: number;
  name: string;
  color: string;
  icon: string | null;
  sort: number;
  taskCount: number;
}

export interface ApiInboxItem {
  id: number;
  content: string;
  createdAt: string;
  updatedAt: string;
  convertedAt: string | null;
}

export type TrashKind = "task" | "project" | "goal" | "block" | "inbox";

export interface ApiTrash {
  items: {
    tasks: (ApiTask & { deletedAt: string })[];
    projects: (ApiProject & { deletedAt: string })[];
    goals: (Goal & { deletedAt: string })[];
    blocks: (TimeBlock & { deletedAt: string })[];
    inbox: (ApiInboxItem & { deletedAt: string })[];
  };
  counts: {
    tasks: number;
    projects: number;
    goals: number;
    blocks: number;
    inbox: number;
    total: number;
  };
  limit: number;
}

/* ---------- 适配层：API 的 snake/rrule ↔ 界面的 Repeat ---------- */

export function toRepeat(rrule: ApiRrule | null): Repeat {
  if (!rrule) return { kind: "once" };
  const until = rrule.until ? { until: rrule.until } : {};
  if (rrule.type === "daily") return { kind: "daily", interval: rrule.interval ?? 1, ...until };
  if (rrule.type === "weekly")
    return { kind: "weekly", days: [...(rrule.days ?? [])].sort((a, b) => a - b), ...until };
  return { kind: "monthly", day: rrule.day ?? 1, ...until };
}

export function toRrule(repeat: Repeat): ApiRrule | null {
  const until = repeat.kind !== "once" && repeat.until ? { until: repeat.until } : {};
  switch (repeat.kind) {
    case "once":
      return null;
    case "daily":
      return { type: "daily", interval: repeat.interval, ...until };
    case "weekly":
      return { type: "weekly", days: repeat.days, ...until };
    case "monthly":
      return { type: "monthly", day: repeat.day, ...until };
  }
}

export function taskFromApi(t: ApiTask): Task {
  return {
    id: t.id,
    title: t.title,
    projectId: t.projectId,
    notes: t.notes ?? "",
    priority: t.priority,
    tags: t.tags ?? [],
    checklist: t.checklist ?? [],
    subtasks: (t.subtasks ?? []).map((s) => ({ id: s.id, title: s.title, done: !!s.done })),
    repeat: toRepeat(t.rrule),
    startDate: t.startDate,
    dueDate: t.dueDate ?? null,
    dueTime: t.dueTime,
    remindAt: t.remindAt ?? "09:00",
    remindOffsets: t.remindOffsets ?? [0],
    remindMax: t.remindMax,
    estimateMinutes: t.estimateMinutes ?? null,
    pauseUntil: t.pauseUntil ?? null,
    status: t.status,
    version: t.version,
    effectiveFrom: t.effectiveFrom,
    createdAt: t.createdAt,
    deletedAt: t.status === "archived" ? t.updatedAt : null,
  };
}

export function instanceFromApi(i: ApiInstance): Instance {
  return {
    id: i.id,
    taskId: i.taskId,
    dueDate: i.dueDate,
    dueAt: i.dueAt,
    status: i.status,
    doneAt: i.doneAt ?? undefined,
    doneBy: i.doneBy ?? undefined,
    skipReason: i.skipReason ?? undefined,
    snoozeUntil: i.snoozeUntil,
    snoozeCount: i.snoozeCount,
    muteUntil: i.muteUntil,
    fireCount: i.fireCount ?? 0,
    remindCount: i.remindCount,
    promptedAt: i.promptedAt,
    isOverridden: i.isOverridden,
    movedFrom: i.movedFrom ?? [],
  };
}

export interface TaskPayload {
  title: string;
  projectId: number | null;
  notes: string;
  priority: number;
  tags: string[];
  checklist: { text: string; done: boolean }[];
  subtasks: Subtask[];
  kind: "once" | "recurring";
  startDate: string;
  dueDate: string | null;
  dueTime: string | null;
  remindAt: string;
  rrule: ApiRrule | null;
  remindOffsets: number[];
  remindMax: number;
  estimateMinutes: number | null;
}

export function toPayload(task: Task): TaskPayload {
  return {
    title: task.title,
    projectId: task.projectId,
    notes: task.notes ?? "",
    priority: task.priority,
    tags: task.tags,
    checklist: task.checklist,
    subtasks: (task.subtasks ?? []).map((s) => ({ id: s.id, title: s.title, done: s.done })),
    kind: task.repeat.kind === "once" ? "once" : "recurring",
    startDate: task.startDate,
    dueDate: task.dueDate ?? null,
    dueTime: task.dueTime,
    remindAt: task.remindAt,
    rrule: toRrule(task.repeat),
    remindOffsets: task.remindOffsets,
    remindMax: task.remindMax,
    estimateMinutes: task.estimateMinutes ?? null,
  };
}

/* ---------- 接口 ---------- */

export const api = {
  health: () => request<ApiHealth>("/health"),

  /** 首屏聚合：项目 + 任务 + 实例 + 账号 + 设备，一次拿全 */
  bootstrap: () =>
    request<{
      today: string;
      planVersion: number;
      user: ApiUser;
      client?: { syncMinutes: number };
      settings: Settings;
      projects: ApiProject[];
      tasks: ApiTask[];
      instances: { today: string; planVersion: number; items: ApiInstance[] };
      devices: ApiDevice[];
      inbox?: ApiInboxItem[];
      goals?: Goal[];
      savedViews?: SavedView[];
      dailyPlans?: DailyPlan[];
      taskTemplates?: TaskTemplate[];
      trashCount?: number;
    }>("/bootstrap"),

  taskTemplates: () => request<{ items: TaskTemplate[] }>("/task-templates"),
  saveTaskTemplate: (taskId: number, name?: string) =>
    request<TaskTemplate>(`/tasks/${taskId}/template`, {
      method: "POST",
      body: JSON.stringify(name ? { name } : {}),
    }),
  useTaskTemplate: (id: number, startDate?: string) =>
    request<ApiTask & { generated: number }>(`/task-templates/${id}/use`, {
      method: "POST",
      body: JSON.stringify(startDate ? { startDate } : {}),
    }),
  renameTaskTemplate: (id: number, name: string) =>
    request<TaskTemplate>(`/task-templates/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),
  updateTaskTemplate: (
    id: number,
    patch: { name?: string; data?: Record<string, unknown> },
  ) =>
    request<TaskTemplate>(`/task-templates/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  overwriteTaskTemplateFromTask: (id: number, taskId: number) =>
    request<TaskTemplate>(`/task-templates/${id}/from-task`, {
      method: "PUT",
      body: JSON.stringify({ taskId }),
    }),
  deleteTaskTemplate: (id: number) => request<{ ok: true }>(`/task-templates/${id}`, { method: "DELETE" }),
  duplicateTask: (id: number) =>
    request<ApiTask & { generated: number }>(`/tasks/${id}/duplicate`, { method: "POST", body: "{}" }),

  externalCalendars: () => request<{ items: ExternalCalendar[] }>("/external-calendars"),
  createExternalCalendar: (payload: { name: string; url: string; color?: string }) =>
    request<ExternalCalendar>("/external-calendars", { method: "POST", body: JSON.stringify(payload) }),
  updateExternalCalendar: (
    id: number,
    patch: { name?: string; url?: string; color?: string; enabled?: boolean },
  ) => request<ExternalCalendar>(`/external-calendars/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  refreshExternalCalendar: (id: number) =>
    request<ExternalCalendar>(`/external-calendars/${id}/refresh`, { method: "POST", body: "{}" }),
  refreshAllExternalCalendars: () =>
    request<{ refreshed: number; failed: number; items: ExternalCalendar[] }>("/external-calendars/refresh-all", {
      method: "POST",
      body: "{}",
    }),
  refreshStaleExternalCalendars: (minutes = 30) =>
    request<{ refreshed: number; failed: number; items: ExternalCalendar[] }>("/external-calendars/refresh-stale", {
      method: "POST",
      body: JSON.stringify({ minutes }),
    }),
  deleteExternalCalendar: (id: number) =>
    request<{ ok: true }>(`/external-calendars/${id}`, { method: "DELETE" }),

  dailyPlans: (from: string, to: string) =>
    request<{ from: string; to: string; today: string; items: DailyPlan[] }>(
      `/daily-plans?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    ),
  savedDailyPlan: (date: string, patch: DailyPlanPatch) =>
    request<DailyPlan>(`/daily-plans/${encodeURIComponent(date)}`, {
      method: "PUT",
      body: JSON.stringify(patch),
    }),

  savedViews: () => request<{ items: SavedView[] }>("/saved-views"),
  createSavedView: (payload: { name: string; icon?: string | null; filters: Partial<SavedViewFilters> }) =>
    request<SavedView>("/saved-views", { method: "POST", body: JSON.stringify(payload) }),
  updateSavedView: (
    id: number,
    patch: { name?: string; icon?: string | null; filters?: Partial<SavedViewFilters> },
  ) => request<SavedView>(`/saved-views/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteSavedView: (id: number) => request<{ ok: true }>(`/saved-views/${id}`, { method: "DELETE" }),

  inbox: () => request<{ items: ApiInboxItem[] }>("/inbox"),
  createInbox: (content: string) =>
    request<ApiInboxItem>("/inbox", { method: "POST", body: JSON.stringify({ content }) }),
  updateInbox: (id: number, content: string) =>
    request<ApiInboxItem>(`/inbox/${id}`, { method: "PATCH", body: JSON.stringify({ content }) }),
  /** hard=true 用于「转为任务」后的清理：直接删除，不进入回收站 */
  deleteInbox: (id: number, hard = false) =>
    request<{ ok: true }>(`/inbox/${id}${hard ? "?hard=1" : ""}`, { method: "DELETE" }),

  goals: () => request<{ items: Goal[] }>("/goals"),
  createGoal: (payload: GoalInput) =>
    request<Goal>("/goals", { method: "POST", body: JSON.stringify(payload) }),
  updateGoal: (id: number, patch: Partial<GoalInput> & { status?: "active" | "done" }) =>
    request<Goal>(`/goals/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteGoal: (id: number) => request<{ ok: true }>(`/goals/${id}`, { method: "DELETE" }),

  trash: () => request<ApiTrash>("/trash"),
  restoreTrash: (kind: TrashKind, id: number) =>
    request<{ ok: true }>(`/trash/${kind}/${id}/restore`, { method: "POST", body: "{}" }),
  deleteTrash: (kind: TrashKind, id: number) =>
    request<{ ok: true }>(`/trash/${kind}/${id}`, { method: "DELETE" }),
  emptyTrash: () =>
    request<{
      ok: true;
      removed: { tasks: number; instances: number; projects: number; goals: number; blocks: number; inbox: number };
    }>("/trash/empty", { method: "POST", body: JSON.stringify({ confirm: "清空回收站" }) }),

  blocks: (from: string, to: string) =>
    request<{ from: string; to: string; blocks: TimeBlock[] }>(
      `/blocks?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    ),
  createBlock: (payload: TimeBlockInput) =>
    request<TimeBlock>("/blocks", { method: "POST", body: JSON.stringify(payload) }),
  updateBlock: (id: number, patch: Partial<TimeBlockInput>) =>
    request<TimeBlock>(`/blocks/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteBlock: (id: number) => request<{ ok: true }>(`/blocks/${id}`, { method: "DELETE" }),

  tokens: () => request<{ items: ApiToken[] }>("/tokens"),
  createToken: (payload: {
    name: string;
    kind: "api" | "webhook";
    scopes?: string[];
    expiresInDays?: number | null;
  }) =>
    request<ApiToken & { token: string }>("/tokens", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  revokeToken: (id: number) => request<{ ok: true }>(`/tokens/${id}`, { method: "DELETE" }),

  webhooks: () => request<{ items: ApiWebhookEndpoint[] }>("/webhooks"),
  createWebhook: (payload: {
    name: string;
    url: string;
    events: string[];
    headers?: Record<string, string>;
    filters?: ApiWebhookFilters;
  }) =>
    request<ApiWebhookEndpoint>("/webhooks", { method: "POST", body: JSON.stringify(payload) }),
  updateWebhook: (
    id: number,
    patch: {
      name?: string;
      url?: string;
      events?: string[];
      headers?: Record<string, string>;
      filters?: ApiWebhookFilters;
    },
  ) => request<ApiWebhookEndpoint>(`/webhooks/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteWebhook: (id: number) => request<{ ok: true }>(`/webhooks/${id}`, { method: "DELETE" }),
  testWebhook: (id: number) =>
    request<{
      endpointId: number;
      ok: boolean;
      status: number | null;
      error: string;
      deliveryId?: string;
      attempts?: number;
    }>(`/webhooks/${id}/test`, {
      method: "POST",
      body: "{}",
    }),
  webhookDeliveries: (id: number, limit = 20) =>
    request<{ endpointId: number; items: ApiWebhookDelivery[] }>(`/webhooks/${id}/deliveries?limit=${limit}`),
  retryWebhookDelivery: (id: number) =>
    request<ApiWebhookDelivery>(`/webhooks/deliveries/${id}/retry`, { method: "POST", body: "{}" }),

  calendarSubscription: () =>
    request<{ url: string | null; createdAt: string | null; lastAccessedAt: string | null }>(
      "/calendar-subscription",
    ),
  rotateCalendarSubscription: () =>
    request<{ url: string; createdAt: string; lastAccessedAt: string | null }>("/calendar-subscription", {
      method: "POST",
      body: "{}",
    }),
  disableCalendarSubscription: () =>
    request<{ ok: true }>("/calendar-subscription", { method: "DELETE" }),

  review: (from: string, to: string) =>
    request<ApiReview>(`/review?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),

  focusSessions: (from: string, to: string) =>
    request<ApiFocusRange>(
      `/focus/sessions?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    ),
  createFocus: (payload: {
    taskId: number | null;
    title?: string;
    mode: "pomodoro" | "stopwatch";
    targetMinutes: number | null;
    startedAt: string;
    endedAt: string;
    durationSeconds: number;
  }) => request<ApiFocusSession>("/focus/sessions", { method: "POST", body: JSON.stringify(payload) }),

  me: () =>
    request<{
      user: ApiUser;
      client?: { syncMinutes: number };
      settings: Settings;
      planVersion: number;
      serverTime: string;
    }>("/auth/me"),
  login: (username: string, password: string, totp?: string) =>
    request<{ user: ApiUser }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password, ...(totp ? { totp } : {}), timezone: deviceTimezone() }),
    }),
  aiConfig: () => request<ApiAiConfig>("/ai/config"),
  updateAiConfig: (patch: Partial<{ enabled: boolean; baseUrl: string; model: string; apiKey: string; clearApiKey: boolean }>) =>
    request<ApiAiConfig>("/ai/config", { method: "PUT", body: JSON.stringify(patch) }),
  aiTest: () => request<{ ok: boolean; reply: string; model: string }>("/ai/test", { method: "POST", body: "{}" }),
  aiQuickParse: (text: string) =>
    request<{ result: ApiAiQuickParseResult; model: string }>("/ai/quick-parse", {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  aiTaskBreakdown: (payload: { title: string; notes?: string; count?: number }) =>
    request<{ steps: string[]; model: string }>("/ai/task-breakdown", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  aiReviewDraft: (markdown: string) =>
    request<{ draft: string; model: string }>("/ai/review-draft", {
      method: "POST",
      body: JSON.stringify({ markdown }),
    }),
  sharedLists: () => request<SharedListsSnapshot>("/shared-lists"),
  createSharedList: (payload: { name: string; color?: string }) =>
    request<SharedListsSnapshot>("/shared-lists", { method: "POST", body: JSON.stringify(payload) }),
  updateSharedList: (id: number, patch: { name?: string; color?: string }) =>
    request<SharedListsSnapshot>(`/shared-lists/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteSharedList: (id: number) =>
    request<SharedListsSnapshot>(`/shared-lists/${id}`, { method: "DELETE" }),
  inviteSharedList: (id: number, username: string, role: "editor" | "viewer") =>
    request<SharedListsSnapshot>(`/shared-lists/${id}/invite`, {
      method: "POST",
      body: JSON.stringify({ username, role }),
    }),
  updateSharedMember: (id: number, userId: number, role: "editor" | "viewer") =>
    request<SharedListsSnapshot>(`/shared-lists/${id}/members/${userId}`, {
      method: "PATCH",
      body: JSON.stringify({ role }),
    }),
  removeSharedMember: (id: number, userId: number) =>
    request<SharedListsSnapshot>(`/shared-lists/${id}/members/${userId}`, { method: "DELETE" }),
  respondSharedInvite: (id: number, accept: boolean) =>
    request<SharedListsSnapshot>(`/shared-lists/${id}/respond`, {
      method: "POST",
      body: JSON.stringify({ accept }),
    }),
  leaveSharedList: (id: number) =>
    request<SharedListsSnapshot>(`/shared-lists/${id}/leave`, { method: "POST", body: "{}" }),
  createSharedItem: (id: number, text: string) =>
    request<SharedListsSnapshot>(`/shared-lists/${id}/items`, { method: "POST", body: JSON.stringify({ text }) }),
  updateSharedItem: (id: number, itemId: number, patch: { text?: string; done?: boolean }) =>
    request<SharedListsSnapshot>(`/shared-lists/${id}/items/${itemId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteSharedItem: (id: number, itemId: number) =>
    request<SharedListsSnapshot>(`/shared-lists/${id}/items/${itemId}`, { method: "DELETE" }),
  passkeys: () => request<{ items: ApiPasskey[] }>("/auth/passkeys"),
  passkeyRegisterOptions: (name?: string) =>
    request<{ challengeId: string; options: PublicKeyCredentialCreationOptionsJSON }>(
      "/auth/passkeys/register/options",
      { method: "POST", body: JSON.stringify(name ? { name } : {}) },
    ),
  passkeyRegisterVerify: (payload: { challengeId: string; response: RegistrationResponseJSON; name?: string }) =>
    request<ApiPasskey>("/auth/passkeys/register/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  passkeyRename: (id: number, name: string) =>
    request<ApiPasskey>(`/auth/passkeys/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
  passkeyDelete: (id: number) => request<{ ok: true }>(`/auth/passkeys/${id}`, { method: "DELETE" }),
  passkeyLoginOptions: (payload: { username?: string; redirect?: string }) =>
    request<{ challengeId: string; options: PublicKeyCredentialRequestOptionsJSON }>(
      "/auth/passkeys/login/options",
      { method: "POST", body: JSON.stringify(payload) },
    ),
  passkeyLoginVerify: (payload: { challengeId: string; response: AuthenticationResponseJSON }) =>
    request<{ ok: boolean; redirect?: string; user?: ApiUser }>("/auth/passkeys/login/verify", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  totpSetup: () =>
    request<{ secret: string; uri: string }>("/auth/totp/setup", { method: "POST", body: "{}" }),
  totpEnable: (secret: string, code: string) =>
    request<{ ok: true; totpEnabled: boolean; recoveryCodes: string[] }>("/auth/totp/enable", {
      method: "POST",
      body: JSON.stringify({ secret, code }),
    }),
  totpDisable: (password: string, code: string) =>
    request<{ ok: true; totpEnabled: boolean }>("/auth/totp/disable", {
      method: "POST",
      body: JSON.stringify({ password, code }),
    }),
  setup: (username: string, password: string, timezone?: string) =>
    request<{ user: ApiUser }>("/auth/setup", {
      method: "POST",
      body: JSON.stringify({ username, password, ...(timezone ? { timezone } : {}) }),
    }),
  logout: () => request<{ ok: true }>("/auth/logout", { method: "POST", body: "{}" }),
  changePassword: (current: string, next: string) =>
    request<{ ok: true }>("/auth/password", { method: "POST", body: JSON.stringify({ current, next }) }),
  changeUsername: (username: string, password: string) =>
    request<{ ok: true; username: string }>("/auth/username", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  updateTimezone: (timezone: string) =>
    request<{ timezone: string; today: string; changed: boolean; updatedInstances: number }>("/auth/timezone", {
      method: "PATCH",
      body: JSON.stringify({ timezone }),
    }),
  devices: () => request<ApiDevice[]>("/devices"),
  removeDevice: (id: number) => request<{ ok: true }>(`/devices/${id}`, { method: "DELETE" }),
  setDevicePrimary: (id: number) =>
    request<{ ok: true; primaryDeviceId: number }>(`/devices/${id}/primary`, { method: "POST", body: "{}" }),
  reminderDiagnostics: (limit = 80) =>
    request<ApiReminderDiagnostics>(`/reminders/diagnostics?limit=${limit}`),
  clearData: (scope: "tasks" | "archived", confirm: string) =>
    request<{ ok: true; removed: { tasks: number; instances: number; projects: number } }>("/me/clear", {
      method: "POST",
      body: JSON.stringify({ scope, confirm }),
    }),

  adminUsers: () => request<{ items: ApiAdminUser[]; maxUsers: number }>("/admin/users"),
  adminCreateUser: (body: { username: string; password: string; role: "admin" | "member" }) =>
    request<ApiAdminUser>("/admin/users", { method: "POST", body: JSON.stringify(body) }),
  adminDisableUser: (id: number) => request<{ ok: true }>(`/admin/users/${id}/disable`, { method: "POST", body: "{}" }),
  adminEnableUser: (id: number) => request<{ ok: true }>(`/admin/users/${id}/enable`, { method: "POST", body: "{}" }),
  adminResetPassword: (id: number, password: string) =>
    request<{ ok: true }>(`/admin/users/${id}/password`, { method: "POST", body: JSON.stringify({ password }) }),
  adminDeleteUser: (id: number) => request<{ ok: true }>(`/admin/users/${id}`, { method: "DELETE" }),
  adminSetMaxUsers: (maxUsers: number) =>
    request<{ maxUsers: number }>("/admin/settings", { method: "PATCH", body: JSON.stringify({ maxUsers }) }),
  adminSetSyncMinutes: (syncMinutes: number) =>
    request<{ maxUsers: number; syncMinutes: number }>("/admin/settings", {
      method: "PATCH",
      body: JSON.stringify({ syncMinutes }),
    }),
  adminAudit: (limit = 100) => request<{ items: ApiAuditEntry[] }>(`/admin/audit?limit=${limit}`),
  adminVerifyBackup: () => request<ApiBackupVerifyResult>("/admin/backup/verify", { method: "POST", body: "{}" }),
  adminOverview: () => request<ApiAdminOverview>("/admin/overview"),
  stats: (days = 30) => request<ApiStats>(`/stats?days=${days}`),
  task: (id: number) => request<ApiTask>(`/tasks/${id}`),
  search: (q: string) =>
    request<{
      q: string;
      tasks: (ApiTask & { projectName?: string | null })[];
      instances: {
        id: number;
        taskId: number;
        dueDate: string;
        status: string;
        title: string;
        projectName: string | null;
      }[];
    }>(`/search?q=${encodeURIComponent(q)}`),
  instancesRange: (from: string, to: string) =>
    request<{ today: string; planVersion: number; items: ApiInstance[] }>(
      `/instances?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    ),
  calendarRange: (from: string, to: string) =>
    request<{
      from: string;
      to: string;
      today: string;
      planVersion: number;
      items: ApiInstance[];
      blocks?: TimeBlock[];
      externalEvents?: ExternalEventSegment[];
      externalCalendars?: { id: number; name: string; color: string }[];
    }>(`/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  /** 服务端全量 JSON 导出（含窗口外的历史记录），带鉴权 */
  exportJson: () => request<unknown>("/export.json"),
  /** 导入：replace 覆盖当前账号全部数据（需输入用户名确认）；merge 合并追加（同名项目归并，不覆盖设置） */
  importData: (mode: "replace" | "merge", confirm: string, data: unknown) =>
    request<{
      ok: true;
      mode: "replace" | "merge";
      imported: {
        projects: number;
        tasks: number;
        instances: number;
        inbox: number;
        goals: number;
        focusSessions: number;
        timeBlocks: number;
        savedViews?: number;
        dailyPlans?: number;
        taskTemplates?: number;
      };
    }>("/import", {
      method: "POST",
      body: JSON.stringify({ mode, confirm, data }),
    }),
  /** 日历订阅文本，带鉴权（App 内没有 Cookie 必须走 Bearer） */
  exportIcs: () => requestText("/export.ics"),

  projects: () => request<ApiProject[]>("/projects"),
  createProject: (name: string, color: string) =>
    request<ApiProject>("/projects", { method: "POST", body: JSON.stringify({ name, color }) }),
  updateProject: (id: number, patch: { name?: string; color?: string }) =>
    request<{ ok: true }>(`/projects/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
  deleteProject: (id: number) => request<{ ok: true }>(`/projects/${id}`, { method: "DELETE" }),

  tasks: (status = "active") => request<ApiTask[]>(`/tasks?status=${status}`),
  createTask: (payload: TaskPayload) =>
    request<ApiTask & { generated: number }>("/tasks", { method: "POST", body: JSON.stringify(payload) }),
  updateTask: (
    id: number,
    payload: Partial<TaskPayload> & { effectiveFrom?: "today" | "tomorrow" },
    ifMatch?: number,
  ) =>
    request<ApiTask>(`/tasks/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
      // 带上版本号：别的设备在这期间改过就会 409，而不是静默覆盖
      headers: ifMatch === undefined ? undefined : { "If-Match": String(ifMatch) },
    }),
  deleteTask: (id: number) => request<{ ok: true }>(`/tasks/${id}`, { method: "DELETE" }),
  restoreTask: (id: number) => request<{ ok: true }>(`/tasks/${id}/restore`, { method: "POST", body: "{}" }),
  taskRevisions: (id: number, limit = 30) =>
    request<{ taskId: number; currentVersion: number; items: ApiTaskRevision[] }>(
      `/tasks/${id}/revisions?limit=${limit}`,
    ),
  restoreTaskRevision: (taskId: number, revisionId: number) =>
    request<ApiTask>(`/tasks/${taskId}/revisions/${revisionId}/restore`, { method: "POST", body: "{}" }),
  pauseTask: (id: number, until?: string) =>
    request<{ ok: true }>(`/tasks/${id}/pause`, {
      method: "POST",
      body: JSON.stringify(until ? { until } : {}),
    }),
  bulkUpdateTasks: (
    ids: number[],
    patch: { estimateMinutes?: number | null; dueDate?: string | null },
  ) =>
    request<{ ok: true; affected: number }>("/tasks/bulk-update", {
      method: "POST",
      body: JSON.stringify({ ids, ...patch }),
    }),
  resumeTask: (id: number) => request<{ ok: true }>(`/tasks/${id}/resume`, { method: "POST", body: "{}" }),

  instances: () => request<{ today: string; planVersion: number; items: ApiInstance[] }>("/instances"),

  /** 批量处理：一次请求处理多条，避免几十个来回 */
  bulkInstances: (ids: number[], action: "done" | "skip" | "postpone") =>
    request<{ ok: true; affected: number }>("/instances/bulk", {
      method: "POST",
      body: JSON.stringify({ ids, action, by: "web" }),
    }),

  instanceAction: (
    id: number,
    action: "done" | "undone" | "skip" | "snooze" | "mute" | "unmute",
    body: Record<string, unknown> = {},
  ) => request<ApiInstance>(`/instances/${id}/${action}`, { method: "POST", body: JSON.stringify(body) }),
  patchInstance: (id: number, body: { dueDate?: string; dueAt?: string }) =>
    request<ApiInstance>(`/instances/${id}`, { method: "PATCH", body: JSON.stringify(body) }),

  settings: () => request<Settings>("/settings"),
  patchSettings: (patch: Partial<Settings>) =>
    request<Settings>("/settings", { method: "PATCH", body: JSON.stringify(patch) }),
};

export type { Project, Settings };
