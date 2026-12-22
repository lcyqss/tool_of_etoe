export interface SharedListItem {
  id: number;
  text: string;
  done: boolean;
  createdBy: number | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SharedListMember {
  userId: number;
  username: string;
  role: "editor" | "viewer";
  status: "invited" | "accepted";
  createdAt: string;
}

export interface SharedList {
  id: number;
  name: string;
  color: string;
  ownerId: number;
  ownerName: string | null;
  role: "owner" | "editor" | "viewer";
  createdAt: string;
  updatedAt: string;
  items: SharedListItem[];
  members: SharedListMember[] | null;
}

export interface SharedListInvitation {
  listId: number;
  listName: string;
  color: string;
  ownerName: string;
  role: "editor" | "viewer";
  createdAt: string;
}

export interface SharedListsSnapshot {
  lists: SharedList[];
  invitations: SharedListInvitation[];
}

export type Priority = 0 | 1 | 2;

/** 循环规则：与 docs/spec/02 §1.1 一致，只做 4 类 */
export type Repeat =
  | { kind: "once" }
  | { kind: "daily"; interval: number; until?: string }
  | { kind: "weekly"; days: number[]; until?: string }
  | { kind: "monthly"; day: number; until?: string };

export interface Project {
  id: number;
  name: string;
  color: string;
  icon?: string;
  archived?: boolean;
}

export type TaskStatus = "active" | "paused" | "archived";

export interface Subtask {
  id?: number;
  title: string;
  done: boolean;
}

export interface Task {
  id: number;
  title: string;
  projectId: number | null; // null = 收件箱
  notes?: string;
  priority: Priority;
  tags: string[];
  checklist: { text: string; done: boolean }[];
  subtasks: Subtask[];
  repeat: Repeat;
  startDate: string; // 计划日期 YYYY-MM-DD（决定何时出现与提醒）
  dueDate: string | null; // 截止日期 YYYY-MM-DD，null = 不设截止
  dueTime: string | null; // HH:mm，null = 全天
  remindAt: string; // 全天任务的提醒时刻
  remindOffsets: number[];
  remindMax: number;
  /** 预计时长（分钟），用于日历排期；null 表示未设置 */
  estimateMinutes: number | null;
  /** 暂停到指定日期（YYYY-MM-DD）；到期自动恢复，null = 未设置/无限期暂停 */
  pauseUntil: string | null;
  status: TaskStatus;
  version: number;
  effectiveFrom: string;
  createdAt: string;
  deletedAt?: string | null;
}

export type InstanceStatus = "pending" | "done" | "skipped";

export interface Instance {
  id: number; // 服务端实例 id
  taskId: number;
  dueDate: string;
  dueAt: string; // ISO
  status: InstanceStatus;
  doneAt?: string;
  doneBy?: string;
  skipReason?: string;
  snoozeUntil?: string | null;
  snoozeCount?: number;
  muteUntil?: string | null;
  /** 真正响过几次（含推迟后的提醒和逾期催促） */
  fireCount?: number;
  remindCount: number;
  promptedAt?: string | null;
  isOverridden?: boolean;
  /** 顺延来源日期（可多次顺延，按先后顺序） */
  movedFrom?: string[];
}

export interface Settings {
  quietHours: { enabled: boolean; from: string; to: string };
  digestMorning: { enabled: boolean; time: string };
  digestEvening: { enabled: boolean; time: string };
  allDayRemindAt: string;
  muteUntil: string | null;
  /** 通知上「N 分钟后」可选的档位，第一个是默认 */
  snoozeOptions: number[];
  overduePromptDays: number;
  /** 逾期催促：过点没做再追两次（默认 +30 / +90 分钟，23:00 后不催） */
  overdueNudge: { enabled: boolean; offsets: number[] };
  /** 多端提醒路由：all 全部设备都响；primary 主设备优先（离线时其它设备延迟补位） */
  reminderRouting: "all" | "primary";
  /** 移动端底部导航（1–4 个）：内置页或 view:<savedViewId>，末尾固定「更多」 */
  mobileTabs: string[];
  /** 每日规划容量参考（分钟，60–1440，默认 480） */
  dailyCapacityMinutes: number;
  /** 日历视图中隐藏的外部日历 id */
  hiddenExternalCalendarIds: number[];
  /** 登录时自动跟随设备时区 */
  autoTimezone: boolean;
  /** 回收站保留天数：0 关闭，超过天数自动清理 */
  trashRetentionDays: number;
}

export interface SavedViewFilters {
  q: string;
  projectId: number | "none" | null;
  tag: string;
  minPriority: Priority | null;
  status: "active" | "paused" | "all";
  due: "any" | "overdue" | "today" | "week" | "none" | "has";
  sort: "planned" | "due" | "priority" | "created";
  desc: boolean;
}

export interface SavedView {
  id: number;
  name: string;
  icon: string | null;
  filters: SavedViewFilters;
  createdAt: string;
  updatedAt: string;
}

export interface DailyPlan {
  date: string;
  focusTaskIds: number[];
  planNote: string;
  plannedAt: string | null;
  shutdownAt: string | null;
  shutdownNote: string;
  updatedAt: string;
}

export interface DailyPlanPatch {
  focusTaskIds?: number[];
  planNote?: string;
  shutdownNote?: string;
  closed?: boolean;
}

export interface TaskTemplateData {
  title: string;
  projectId: number | null;
  notes: string;
  priority: Priority;
  tags: string[];
  checklist: { text: string; done: boolean }[];
  subtasks: string[];
  kind: "once" | "recurring";
  rrule: { type: "daily" | "weekly" | "monthly"; interval?: number; days?: number[]; day?: number; until?: string } | null;
  dueTime: string | null;
  remindAt: string | null;
  remindOffsets: number[];
  remindMax: number;
  estimateMinutes: number | null;
}

export interface TaskTemplate {
  id: number;
  name: string;
  data: TaskTemplateData;
  createdAt: string;
  updatedAt: string;
}

export interface ExternalCalendar {
  id: number;
  name: string;
  url: string;
  color: string;
  enabled: boolean;
  eventCount: number;
  lastFetchedAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExternalEventSegment {
  key: string;
  calendarId: number;
  calendarName: string;
  color: string;
  uid: string;
  title: string;
  location: string;
  description: string;
  allDay: boolean;
  date: string;
  startTime: string | null;
  endTime: string | null;
}

export interface Device {
  id: string;
  name: string;
  platform: "android" | "windows";
  lastSeenAt: string;
  planVersion: number;
  isPrimary: boolean;
}

/** 目标任务：数值型进度（读完 N 本书、跑 N 公里等） */
export interface Goal {
  id: number;
  title: string;
  notes: string;
  targetValue: number;
  currentValue: number;
  unit: string;
  dueDate: string | null;
  projectId: number | null;
  status: "active" | "done";
  sort: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface GoalInput {
  title: string;
  notes: string;
  targetValue: number;
  currentValue: number;
  unit: string;
  dueDate: string | null;
  projectId: number | null;
}

/** 时间块：日历上的日程规划（同一天内开始/结束，按用户本地墙钟时间） */
export interface TimeBlock {
  id: number;
  title: string;
  notes: string;
  date: string;
  startTime: string;
  endTime: string;
  projectId: number | null;
  /** 关联任务（从任务安排到日历时写入） */
  taskId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface TimeBlockInput {
  title: string;
  notes: string;
  date: string;
  startTime: string;
  endTime: string;
  projectId: number | null;
  taskId?: number | null;
}

/** 收集箱速记：还没决定时间/项目，稍后再整理成任务 */
export interface InboxItem {
  id: number;
  content: string;
  createdAt: string;
  updatedAt: string;
  convertedAt?: string | null;
}

export interface AppState {
  projects: Project[];
  tasks: Task[];
  instances: Instance[];
  inbox: InboxItem[];
  goals: Goal[];
  savedViews: SavedView[];
  dailyPlans: DailyPlan[];
  taskTemplates: TaskTemplate[];
  settings: Settings;
  devices: Device[];
  planVersion: number;
  trashCount: number;
  lastSyncedAt: string;
}

/** 界面上的一行：实例 + 它对应的任务和项目 */
export interface Row {
  inst: Instance;
  task: Task;
  project: Project | null;
}
