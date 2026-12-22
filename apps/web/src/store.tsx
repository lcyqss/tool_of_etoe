import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { AppState, DailyPlan, DailyPlanPatch, GoalInput, Instance, Row, SavedView, SavedViewFilters, Settings, SharedList, SharedListInvitation, SharedListsSnapshot, Task } from "./types";
import { addDays, deviceTimezone, todayKey, todayKeyInZone } from "./lib/date";
import { toRows } from "./lib/recurrence";
import {
  ApiError,
  api,
  getBase,
  getToken,
  instanceFromApi,
  setUnauthorizedHandler,
  taskFromApi,
  toRepeat,
  toPayload,
  type TaskPayload,
} from "./lib/api";
import { isNative, nativeLogout, pushToday, startNativeBridge, syncPlan } from "./native";
import {
  clearOutbox,
  clearTempMap,
  enqueueOutbox,
  loadOutbox,
  loadTempMap,
  saveOutbox,
  saveTempMap,
  type NewOutboxOp,
  type OutboxOp,
} from "./lib/outbox";
import { syncLocalInstances } from "./lib/offlineTask";
import {
  clearBlockCache,
  removeCachedBlock,
  replaceCachedBlock,
  resolveTempBlock,
} from "./lib/offlineBlocks";

const EMPTY_STATE: AppState = {
  projects: [],
  tasks: [],
  instances: [],
  inbox: [],
  goals: [],
  savedViews: [],
  dailyPlans: [],
  taskTemplates: [],
  settings: {
    quietHours: { enabled: true, from: "23:00", to: "07:30" },
    digestMorning: { enabled: true, time: "07:30" },
    digestEvening: { enabled: true, time: "21:30" },
    allDayRemindAt: "09:00",
    muteUntil: null,
    snoozeOptions: [10, 30, 60],
    overduePromptDays: 7,
    overdueNudge: { enabled: true, offsets: [30, 90] },
    reminderRouting: "all",
    mobileTabs: ["today", "calendar", "inbox"],
    dailyCapacityMinutes: 480,
    hiddenExternalCalendarIds: [],
    autoTimezone: false,
    trashRetentionDays: 0,
  },
  devices: [],
  planVersion: 0,
  trashCount: 0,
  lastSyncedAt: "",
};

type Status = "loading" | "anon" | "ready" | "error";

interface ToastState {
  msg: string;
  action?: { label: string; run: () => void };
}

interface StoreValue {
  status: Status;
  initialized: boolean;
  error: string;
  state: AppState;
  today: string;
  rows: Row[];
  me: { username: string; role: "admin" | "member"; totpEnabled: boolean; timezone: string } | null;
  /** 服务端建议的同步间隔（分钟） */
  syncMinutes: number;
  /** 当前是否处于离线缓存快照模式（显示上次同步数据） */
  offline: boolean;
  /** 尚未同步到服务器的离线操作数量 */
  pendingOps: number;
  /** 把一个离线操作入队（供专注计时器等组件在断网时复用统一队列） */
  queueOffline: (op: NewOutboxOp) => void;
  /** 设置保存成功的时刻（毫秒），0 表示还没保存过 */
  settingsSavedAt: number;
  /** 协作共享清单（账号对账号共享，不进入导出备份） */
  sharedLists: SharedList[];
  sharedInvitations: SharedListInvitation[];
  setSharedData: (snapshot: SharedListsSnapshot) => void;
  toast: ToastState | null;
  notify: (msg: string, action?: ToastState["action"]) => void;
  dismiss: () => void;
  login: (username: string, password: string, totp?: string) => Promise<void>;
  setup: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  retry: () => void;
  reload: () => Promise<void>;
  toggle: (id: number) => void;
  skip: (id: number) => void;
  snooze: (id: number, minutes: number) => void;
  postpone: (id: number) => void;
  /** 把某条实例改期到指定日期（YYYY-MM-DD）；传 dueAt 则同时改时刻（只改这一次） */
  reschedule: (id: number, dueDate: string, dueAt?: string) => void;
  /** 暂停 / 恢复任务模板（循环任务常用）；暂停时可传 until 到期自动恢复 */
  setTaskPaused: (id: number, paused: boolean, until?: string) => Promise<void>;
  /** 批量：一次处理多条 */
  bulkAction: (ids: number[], action: "done" | "skip" | "postpone") => void;
  /** 批量修改任务的预计时长 / 截止日期（需要联网） */
  bulkUpdateTasks: (
    ids: number[],
    patch: { estimateMinutes?: number | null; dueDate?: string | null },
  ) => Promise<void>;
  /** 实例级「今天不再提醒」 */
  mute: (id: number, muted: boolean) => void;
  abandon: (id: number) => void;
  saveTask: (task: Task, opts?: { effectiveFrom?: "today" | "tomorrow" }) => Promise<void>;
  archiveTask: (id: number) => Promise<void>;
  restoreTask: (id: number) => Promise<void>;
  addProject: (name: string, color: string) => Promise<void>;
  saveProject: (id: number, patch: { name?: string; color?: string }) => Promise<void>;
  removeProject: (id: number) => Promise<void>;
  updateSettings: (patch: Partial<Settings>) => void;
  /** 收集箱：随手记下，稍后整理 */
  addInboxItem: (content: string) => Promise<void>;
  updateInboxItem: (id: number, content: string) => Promise<void>;
  deleteInboxItem: (id: number) => Promise<void>;
  /** 把速记转成任务：先创建任务，成功后再删除速记 */
  convertInboxItem: (id: number, task: Task) => Promise<void>;
  /** 切换用户时区（IANA 名称），服务端会重排未完成实例并刷新 */
  setTimezone: (timezone: string) => Promise<void>;
  /** 目标任务 */
  addGoal: (input: GoalInput) => Promise<void>;
  updateGoal: (id: number, patch: Partial<GoalInput> & { status?: "active" | "done" }) => Promise<void>;
  removeGoal: (id: number) => Promise<void>;
  /** 保存的筛选视图 */
  createSavedView: (payload: { name: string; icon?: string | null; filters: Partial<SavedViewFilters> }) => Promise<SavedView>;
  updateSavedView: (
    id: number,
    patch: { name?: string; icon?: string | null; filters?: Partial<SavedViewFilters> },
  ) => Promise<SavedView>;
  removeSavedView: (id: number) => Promise<void>;
  /** 每日规划 / 日终收尾（PUT 幂等保存并更新本地状态） */
  saveDailyPlan: (date: string, patch: DailyPlanPatch) => Promise<DailyPlan>;
  /** 复制任务（含子任务，勾选状态重置） */
  duplicateTask: (id: number) => Promise<Task>;
  /** 把任务保存为模板 / 从模板创建任务 / 删除模板 */
  saveTaskTemplate: (taskId: number, name?: string) => Promise<void>;
  useTaskTemplate: (id: number) => Promise<Task>;
  updateTaskTemplate: (
    id: number,
    patch: { name?: string; data?: Record<string, unknown> },
  ) => Promise<void>;
  overwriteTaskTemplateFromTask: (id: number, taskId: number) => Promise<void>;
  removeTaskTemplate: (id: number) => Promise<void>;
}

const Ctx = createContext<StoreValue | null>(null);

const SNAPSHOT_KEY = "etoe.snapshot.v1";
type MeInfo = { username: string; role: "admin" | "member"; totpEnabled: boolean; timezone: string };
interface Snapshot {
  state: AppState;
  me: MeInfo;
  syncMinutes: number;
  savedAt: string;
}

function saveSnapshot(snap: Snapshot): void {
  try {
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snap));
  } catch {
    /* 隐私模式/空间不足时忽略 */
  }
}

function loadSnapshot(): Snapshot | null {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return null;
    const o = JSON.parse(raw) as Snapshot;
    if (!o || !o.state || !Array.isArray(o.state.tasks) || !Array.isArray(o.state.instances) || !o.me) return null;
    if (!Array.isArray(o.state.inbox)) o.state.inbox = [];
    if (!Array.isArray(o.state.goals)) o.state.goals = [];
    if (!Array.isArray(o.state.savedViews)) o.state.savedViews = [];
    if (!Array.isArray(o.state.dailyPlans)) o.state.dailyPlans = [];
    if (!Array.isArray(o.state.taskTemplates)) o.state.taskTemplates = [];
    o.state.tasks = o.state.tasks.map((t) => ({
      ...t,
      dueDate: t.dueDate ?? null,
      pauseUntil: t.pauseUntil ?? null,
      subtasks: Array.isArray(t.subtasks) ? t.subtasks : [],
    }));
    if (Array.isArray(o.state.devices)) {
      o.state.devices = o.state.devices.map((d) => ({ ...d, isPrimary: !!d.isPrimary }));
    }
    if (typeof o.state.trashCount !== "number") o.state.trashCount = 0;
    if (o.state.settings && !o.state.settings.reminderRouting) o.state.settings.reminderRouting = "all";
    if (o.state.settings && !Array.isArray(o.state.settings.mobileTabs)) {
      o.state.settings.mobileTabs = ["today", "calendar", "inbox"];
    }
    if (o.state.settings && typeof o.state.settings.dailyCapacityMinutes !== "number") {
      o.state.settings.dailyCapacityMinutes = 480;
    }
    if (o.state.settings && !Array.isArray(o.state.settings.hiddenExternalCalendarIds)) {
      o.state.settings.hiddenExternalCalendarIds = [];
    }
    if (o.state.settings && typeof o.state.settings.autoTimezone !== "boolean") {
      o.state.settings.autoTimezone = false;
    }
    if (o.state.settings && typeof o.state.settings.trashRetentionDays !== "number") {
      o.state.settings.trashRetentionDays = 0;
    }
    if (typeof o.me.timezone !== "string" || !o.me.timezone) o.me.timezone = "Asia/Shanghai";
    return o;
  } catch {
    return null;
  }
}

function clearSnapshot(): void {
  try {
    localStorage.removeItem(SNAPSHOT_KEY);
  } catch {
    /* 忽略 */
  }
}

function isNetworkError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 0;
}

let localTempSeq = 0;
/** 离线新建收集箱条目的本地临时负数 ID（真实 int 范围内且不会与已有负数冲突） */
function newLocalTempId(): number {
  localTempSeq = (localTempSeq + 1) % 1000;
  return -(Date.now() * 1000 + localTempSeq);
}

/** 本地当天结束时刻，用来乐观更新「今天不再提醒」；联网后以服务器时区结果为准 */
function endOfTodayIso(): string {
  const d = new Date();
  d.setHours(23, 59, 59, 999);
  return d.toISOString();
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState>(EMPTY_STATE);
  const [status, setStatus] = useState<Status>("loading");
  const [initialized, setInitialized] = useState(true);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<ToastState | null>(null);
  const [me, setMe] = useState<MeInfo | null>(null);
  const [syncMinutes, setSyncMinutes] = useState(15);
  const [offline, setOffline] = useState(false);
  const [pendingOps, setPendingOps] = useState(() => loadOutbox().length);
  const flushingRef = useRef(false);
  /** 最近一次设置保存成功的时间，用来给用户"已保存"的反馈 */
  const [settingsSavedAt, setSettingsSavedAt] = useState(0);
  const [sharedLists, setSharedLists] = useState<SharedList[]>([]);
  const [sharedInvitations, setSharedInvitations] = useState<SharedListInvitation[]>([]);
  const setSharedData = useCallback((snapshot: SharedListsSnapshot) => {
    setSharedLists(snapshot.lists);
    setSharedInvitations(snapshot.invitations);
  }, []);
  const timer = useRef<number | undefined>(undefined);
  const syncTimer = useRef<number | undefined>(undefined);
  // 实时通道用：当前计划版本 + 最新的 reload 函数
  const versionRef = useRef(0);
  const offlineRef = useRef(false);
  const pendingOpsRef = useRef(0);
  // 事件处理里需要读最新本地状态（例如离线临时实例对应的任务与日期）
  const stateRef = useRef(state);
  stateRef.current = state;
  // saveTask 自引用：冲突时会给用户一个「用我的覆盖」按钮，按钮里再调一次 saveTask
  const saveTaskRef = useRef<(
    task: Task,
    opts?: { effectiveFrom?: "today" | "tomorrow"; force?: boolean },
  ) => Promise<void>>(async () => {});
  const reloadRef = useRef<() => Promise<void>>(async () => {});
  // 页面开着过夜时，"今天"要跟着变；否则第二天醒来还显示昨天的日期
  const [dayKey, setDayKey] = useState(() => todayKey());
  const today = dayKey;

  // “今天”按用户时区计算（默认与服务器一致），跨过用户时区的午夜时自动切换
  useEffect(() => {
    const current = () => (me?.timezone ? todayKeyInZone(me.timezone) : todayKey());
    setDayKey(current());
    const id = window.setInterval(() => {
      const k = current();
      setDayKey((prev) => (prev === k ? prev : k));
    }, 30_000);
    return () => window.clearInterval(id);
  }, [me?.timezone]);

  const notify = useCallback((msg: string, action?: ToastState["action"]) => {
    setToast({ msg, action });
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), 5000);
  }, []);

  const dismiss = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    setToast(null);
  }, []);

  // 任何本地状态变化（包括离线时的乐观更新）都写回快照，断网重开也能看到最新改动
  useEffect(() => {
    if (status !== "ready" || !me) return;
    saveSnapshot({ state, me, syncMinutes, savedAt: state.lastSyncedAt || new Date().toISOString() });
  }, [state, me, syncMinutes, status]);
  useEffect(() => {
    offlineRef.current = offline;
  }, [offline]);
  useEffect(() => {
    pendingOpsRef.current = pendingOps;
  }, [pendingOps]);

  const queueOp = useCallback((op: NewOutboxOp) => {
    enqueueOutbox(op);
    setPendingOps(loadOutbox().length);
    setOffline(true);
  }, []);

  /**
   * 逐条补交离线队列：
   * - 网络错误 / 401：保留剩余操作，停止本轮；
   * - 服务器 4xx 明确拒绝：丢弃该条并计数，继续后面的操作，避免卡住队列。
   */
  const syncOutbox = useCallback(async () => {
    const empty = { success: 0, failed: 0, blocked: false, firstError: "" };
    if (flushingRef.current) return empty;
    if (loadOutbox().length === 0) {
      clearTempMap();
      return empty;
    }
    flushingRef.current = true;
    let success = 0;
    let failed = 0;
    let blocked = false;
    let firstError = "";
    const tempIdMap = loadTempMap();
    // 离线合成实例子同步时，需要按 任务+日期 找到服务端刚生成的真实实例
    let instancesCache: { id: number; taskId: number; dueDate: string }[] | null = null;
    const resolveInstanceId = async (op: {
      instanceId: number;
      taskRef?: number;
      dueDate?: string;
    }): Promise<number | null> => {
      if (op.instanceId >= 0) return op.instanceId;
      if (op.taskRef === undefined || !op.dueDate) return null;
      const mapped = tempIdMap.tasks[String(op.taskRef)];
      // 临时任务还没成功创建（或创建被服务器拒绝）：这条实例操作没有意义
      if (op.taskRef < 0 && mapped === undefined) return null;
      const realTaskId = mapped ?? op.taskRef;
      const key = `${realTaskId}|${op.dueDate}`;
      const known = tempIdMap.instances[key];
      if (known) return known;
      if (!instancesCache) {
        const list = await api.instances();
        instancesCache = list.items;
      }
      let hit = instancesCache.find((i) => i.taskId === realTaskId && i.dueDate === op.dueDate) ?? null;
      if (!hit) {
        const list = await api.instances();
        instancesCache = list.items;
        hit = instancesCache.find((i) => i.taskId === realTaskId && i.dueDate === op.dueDate) ?? null;
      }
      if (!hit) return null;
      tempIdMap.instances[key] = hit.id;
      saveTempMap(tempIdMap);
      return hit.id;
    };
    try {
      for (;;) {
        const ops = loadOutbox();
        if (ops.length === 0) break;
        const op = ops[0];
        let inboxCreated: { tempId: number; realId: number } | null = null;
        let obsolete = false;
        try {
          if (op.type === "instance-action") {
            const iid = await resolveInstanceId(op);
            if (iid === null) obsolete = true;
            else await api.instanceAction(iid, op.action, op.body);
          } else if (op.type === "patch-instance") {
            const iid = await resolveInstanceId(op);
            if (iid === null) obsolete = true;
            else await api.patchInstance(iid, op.body);
          } else if (op.type === "bulk") {
            await api.bulkInstances(op.ids, op.action);
          } else if (op.type === "inbox-create") {
            const created = await api.createInbox(op.content);
            inboxCreated = { tempId: op.tempId, realId: created.id };
          } else if (op.type === "inbox-update") {
            if (op.itemId < 0) obsolete = true;
            else await api.updateInbox(op.itemId, op.content);
          } else if (op.type === "inbox-delete") {
            if (op.itemId < 0) obsolete = true;
            else await api.deleteInbox(op.itemId, op.hard === true);
          } else if (op.type === "focus-create") {
            await api.createFocus(op.payload);
          } else if (op.type === "task-create") {
            const created = await api.createTask(op.payload as unknown as TaskPayload);
            // 记住临时任务 → 真实任务（后续实例操作 / 再次断网后的补交都靠它）
            tempIdMap.tasks[String(op.tempId)] = created.id;
            saveTempMap(tempIdMap);
            instancesCache = null;
          } else if (op.type === "task-update") {
            let taskId = op.taskId;
            if (taskId < 0) {
              const mapped = tempIdMap.tasks[String(taskId)];
              if (mapped === undefined) obsolete = true;
              else taskId = mapped;
            }
            if (!obsolete) {
              await api.updateTask(
                taskId,
                op.payload as unknown as Partial<TaskPayload> & { effectiveFrom?: "today" | "tomorrow" },
                op.version ?? undefined,
              );
            }
          } else if (op.type === "task-delete") {
            let taskId = op.taskId;
            if (taskId < 0) {
              const mapped = tempIdMap.tasks[String(taskId)];
              if (mapped === undefined) obsolete = true;
              else taskId = mapped;
            }
            if (!obsolete) await api.deleteTask(taskId);
          } else if (op.type === "daily-plan") {
            await api.savedDailyPlan(op.date, op.patch);
          } else if (op.type === "task-pause") {
            let taskId = op.taskId;
            if (taskId < 0) {
              const mapped = tempIdMap.tasks[String(taskId)];
              if (mapped === undefined) obsolete = true;
              else taskId = mapped;
            }
            if (!obsolete) {
              if (op.paused) await api.pauseTask(taskId, op.until);
              else await api.resumeTask(taskId);
            }
          } else if (op.type === "block-create") {
            const created = await api.createBlock(op.payload);
            tempIdMap.blocks[String(op.tempId)] = created.id;
            saveTempMap(tempIdMap);
            resolveTempBlock(op.tempId, created);
          } else if (op.type === "block-update") {
            let blockId = op.blockId;
            if (blockId < 0) {
              const mapped = tempIdMap.blocks[String(blockId)];
              if (mapped === undefined) obsolete = true;
              else blockId = mapped;
            }
            if (!obsolete) {
              const updated = await api.updateBlock(blockId, op.payload);
              replaceCachedBlock(blockId, updated);
            }
          } else if (op.type === "block-delete") {
            let blockId = op.blockId;
            if (blockId < 0) {
              const mapped = tempIdMap.blocks[String(blockId)];
              if (mapped === undefined) obsolete = true;
              else blockId = mapped;
            }
            if (!obsolete) {
              await api.deleteBlock(blockId);
              removeCachedBlock(blockId);
            }
          }
          if (!obsolete) success += 1;
        } catch (err) {
          if (err instanceof ApiError && (err.status === 0 || err.status === 401)) {
            blocked = true;
            break;
          }
          failed += 1;
          if (!firstError) firstError = err instanceof Error ? err.message : "服务器拒绝了操作";
        }
        // 成功或明确被拒绝的都出队；离线新建速记成功后把后续引用临时 ID 的更新/删除改写为真实 ID
        let remaining = loadOutbox().filter((x) => x.id !== op.id);
        const createdRef = inboxCreated as { tempId: number; realId: number } | null;
        if (createdRef) {
          remaining = remaining.map((x) => {
            if ((x.type === "inbox-update" || x.type === "inbox-delete") && x.itemId === createdRef.tempId) {
              return { ...x, itemId: createdRef.realId };
            }
            return x;
          });
        }
        saveOutbox(remaining);
        setPendingOps(remaining.length);
      }
    } finally {
      flushingRef.current = false;
    }
    if (loadOutbox().length === 0) clearTempMap();
    setPendingOps(loadOutbox().length);
    return { success, failed, blocked, firstError };
  }, []);

  /**
   * 实时通道：别的设备改了什么，服务端会推一个版本号过来，这里按需重拉。
   * 断线自动重连（2s → 4s → … → 60s 封顶），页面隐藏时断开省电。
   */
  useEffect(() => {
    if (status !== "ready") return;
    let closed = false;
    let ws: WebSocket | null = null;
    let retry = 0;
    let timer: number | undefined;
    let reloadTimer: number | undefined;

    const connect = () => {
      if (closed) return;
      // 浏览器走同源（Cookie 认证），App 里连登录时填的服务器（令牌认证）
      const token = getToken();
      const base = isNative() ? getBase() : window.location.origin;
      if (!base) return;
      const url =
        `${base.replace(/^http/, "ws")}/api/v1/ws` + (isNative() && token ? `?token=${encodeURIComponent(token)}` : "");
      try {
        ws = new WebSocket(url);
      } catch {
        return;
      }
      ws.onopen = () => {
        retry = 0;
        // WebSocket 重连成功说明网络/服务器恢复：补交离线队列并刷新
        // （浏览器可能一直没触发 online 事件，比如只是服务器暂时不可达）
        if (offlineRef.current || pendingOpsRef.current > 0) void reloadRef.current();
      };
      ws.onmessage = (e) => {
        try {
          const msg = JSON.parse(String(e.data)) as { type?: string; version?: number };
          if (msg.type !== "plan" || typeof msg.version !== "number") return;
          // 自己的改动已经本地刷新过，版本不比现在新就不动
          if (msg.version <= versionRef.current) return;
          if (reloadTimer) window.clearTimeout(reloadTimer);
          reloadTimer = window.setTimeout(() => void reloadRef.current(), 300);
        } catch {
          /* 忽略坏报文 */
        }
      };
      ws.onclose = () => {
        ws = null;
        if (closed) return;
        const delay = Math.min(60_000, 2000 * 2 ** Math.min(retry, 5));
        retry += 1;
        timer = window.setTimeout(connect, delay);
      };
      ws.onerror = () => ws?.close();
    };

    const onVisible = () => {
      if (document.hidden) {
        ws?.close();
        ws = null;
      } else if (!ws) {
        connect();
      }
    };

    connect();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", onVisible);
      if (timer) window.clearTimeout(timer);
      if (reloadTimer) window.clearTimeout(reloadTimer);
      ws?.close();
    };
  }, [status]);

  const loadAll = useCallback(async () => {
    // 首屏一次请求拿全（到美西 RTT 大，6 个请求串起来很慢）
    const boot = await api.bootstrap();
    try {
      const shared = await api.sharedLists();
      setSharedLists(shared.lists);
      setSharedInvitations(shared.invitations);
    } catch {
      /* 共享清单加载失败不阻塞主流程 */
    }
    const projects = boot.projects;
    const active = boot.tasks.filter((t) => t.status !== "archived");
    const archived = boot.tasks.filter((t) => t.status === "archived");
    const instances = boot.instances;
    const me = { user: boot.user, settings: boot.settings, client: boot.client };
    const devices = boot.devices;
    const syncedAt = new Date().toISOString();
    const nextState: AppState = {
      projects: projects.map((p) => ({ id: p.id, name: p.name, color: p.color, icon: p.icon ?? undefined })),
      tasks: [...active, ...archived].map(taskFromApi),
      instances: instances.items.map(instanceFromApi),
      inbox: (boot.inbox ?? []).map((item) => ({
        id: item.id,
        content: item.content,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        convertedAt: item.convertedAt ?? null,
      })),
      goals: boot.goals ?? [],
      savedViews: boot.savedViews ?? [],
      dailyPlans: boot.dailyPlans ?? [],
      taskTemplates: boot.taskTemplates ?? [],
      settings: {
        ...me.settings,
        mobileTabs: Array.isArray(me.settings.mobileTabs)
          ? me.settings.mobileTabs
          : ["today", "calendar", "inbox"],
        dailyCapacityMinutes:
          typeof me.settings.dailyCapacityMinutes === "number"
            ? me.settings.dailyCapacityMinutes
            : 480,
        hiddenExternalCalendarIds: Array.isArray(me.settings.hiddenExternalCalendarIds)
          ? me.settings.hiddenExternalCalendarIds
          : [],
      },
      devices: (devices ?? []).map((d) => ({
        id: String(d.id),
        name: d.name,
        platform: d.platform,
        lastSeenAt: d.lastSeenAt ?? "",
        planVersion: instances.planVersion,
        isPrimary: !!d.isPrimary,
      })),
      planVersion: instances.planVersion,
      trashCount: boot.trashCount ?? 0,
      lastSyncedAt: syncedAt,
    };
    const nextMe: MeInfo = {
      username: me.user.username,
      role: me.user.role === "admin" ? "admin" : "member",
      totpEnabled: !!me.user.totpEnabled,
      timezone: me.user.timezone || "Asia/Shanghai",
    };
    const nextSync = me.client?.syncMinutes ?? 15;
    setState(nextState);
    setStatus("ready");
    setMe(nextMe);
    setDayKey(boot.today || todayKeyInZone(nextMe.timezone));
    setSyncMinutes(nextSync);
    setOffline(false);
    saveSnapshot({ state: nextState, me: nextMe, syncMinutes: nextSync, savedAt: syncedAt });
    // 让桌面小部件立刻反映刚拉到的数据
    void pushToday(instances);
    // 任何改动都可能影响闹钟：手机端顺手重排一次，别等下一个 15 分钟。
    // 用 800ms 防抖：连续勾几条任务只会触发一次同步 + 一次闹钟重排
    if (isNative()) {
      if (syncTimer.current) window.clearTimeout(syncTimer.current);
      syncTimer.current = window.setTimeout(() => {
        void syncPlan().catch(() => undefined);
      }, 800);
    }
  }, []);

  /** 先补交离线操作，再拉取服务器最新状态；没有离线操作时等价于 loadAll */
  const syncNow = useCallback(async () => {
    const result = await syncOutbox();
    await loadAll();
    if (result.success > 0 || result.failed > 0) {
      const parts: string[] = [];
      if (result.success > 0) parts.push(`已同步 ${result.success} 个离线操作`);
      if (result.failed > 0) {
        parts.push(`${result.failed} 个未能同步${result.firstError ? `（${result.firstError}）` : ""}`);
      }
      notify(parts.join("，"));
    }
  }, [syncOutbox, loadAll, notify]);

  /** 网络不可用时用本地快照打开界面，联网后自动补交离线操作并刷新 */
  const restoreSnapshot = useCallback((): boolean => {
    const snap = loadSnapshot();
    if (!snap) return false;
    setState(snap.state);
    setMe(snap.me);
    setDayKey(todayKeyInZone(snap.me.timezone || "Asia/Shanghai"));
    setSyncMinutes(snap.syncMinutes ?? 15);
    setOffline(true);
    setInitialized(true);
    setStatus("ready");
    return true;
  }, []);

  const boot = useCallback(async () => {
    setStatus("loading");
    setError("");
    try {
      // App 里没有 Cookie：没令牌就直接进登录页
      if (isNative() && !getToken()) {
        setStatus("anon");
        return;
      }
      const health = await api.health();
      setInitialized(health.initialized);
      if (!health.initialized) {
        setStatus("anon");
        return;
      }
      await syncNow();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setStatus("anon");
        return;
      }
      // 断网/服务器暂时不可达：尝试用上次同步的本地快照打开
      if (err instanceof ApiError && err.status === 0 && restoreSnapshot()) return;
      setError(err instanceof Error ? err.message : "连不上服务器");
      setStatus("error");
    }
  }, [syncNow, restoreSnapshot]);

  useEffect(() => {
    void boot();
  }, [boot]);

  // 会话过期/设备令牌被吊销：任何接口返回 401（登录/初始化除外）都直接回到登录页
  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearSnapshot();
      clearOutbox();
      clearTempMap();
      clearBlockCache();
      setPendingOps(0);
      setState(EMPTY_STATE);
      setMe(null);
      setStatus("anon");
      setOffline(false);
      if (isNative()) void nativeLogout();
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  // 浏览器恢复网络连接 / 回到前台时，自动补交离线操作并刷新最新数据
  useEffect(() => {
    const syncIfNeeded = () => {
      if ((offline || pendingOps > 0) && navigator.onLine !== false) void reloadRef.current();
    };
    const onVisible = () => {
      if (!document.hidden) syncIfNeeded();
    };
    window.addEventListener("online", syncIfNeeded);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", syncIfNeeded);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [offline, pendingOps]);

  // 真机：进入应用后注册通知按钮、排闹钟，回到前台时重新同步
  useEffect(() => {
    if (status !== "ready" || !isNative()) return;
    void startNativeBridge(() => {
      void loadAll().catch(() => undefined);
    });
  }, [status, loadAll]);

  const retry = useCallback(() => {
    void boot();
  }, [boot]);

  const reload = useCallback(async () => {
    try {
      await syncNow();
    } catch (err) {
      notify(err instanceof Error ? err.message : "同步失败");
    }
  }, [syncNow, notify]);

  // 实时通道读的是 ref，避免 effect 因为依赖变化反复重连
  useEffect(() => {
    reloadRef.current = reload;
  }, [reload]);
  useEffect(() => {
    versionRef.current = state.planVersion;
  }, [state.planVersion]);

  const login = useCallback(
    async (username: string, password: string, totp?: string) => {
      await api.login(username, password, totp);
      await loadAll();
    },
    [loadAll],
  );

  const setup = useCallback(
    async (username: string, password: string) => {
      // 首次初始化默认采用当前设备时区，之后可在设置页随时切换
      await api.setup(username, password, deviceTimezone());
      setInitialized(true);
      await loadAll();
    },
    [loadAll],
  );

  const logout = useCallback(async () => {
    try {
      if (isNative()) await nativeLogout();
      else await api.logout();
    } finally {
      clearSnapshot();
      clearOutbox();
      clearTempMap();
      clearBlockCache();
      setPendingOps(0);
      setState(EMPTY_STATE);
      setSharedLists([]);
      setSharedInvitations([]);
      setStatus("anon");
      setOffline(false);
    }
  }, []);

  const patchLocal = useCallback((id: number, patch: Partial<Instance>) => {
    setState((s) => ({ ...s, instances: s.instances.map((i) => (i.id === id ? { ...i, ...patch } : i)) }));
  }, []);

  /** 离线临时实例（负数 ID）：入队时带上它所属的任务与日期，联网补交时解析成真实实例 ID */
  const instanceOpTarget = useCallback((instanceId: number): { taskRef?: number; dueDate?: string } => {
    if (instanceId >= 0) return {};
    const inst = stateRef.current.instances.find((i) => i.id === instanceId);
    return inst ? { taskRef: inst.taskId, dueDate: inst.dueDate } : {};
  }, []);

  /** 断网新建任务：本地塞进临时负数 ID 的任务与合成实例，并入队 task-create */
  const createTempTaskOffline = useCallback(
    (task: Task): Task => {
      let tempId = task.id < 0 ? task.id : -Date.now();
      while (stateRef.current.tasks.some((t) => t.id === tempId)) tempId -= 1;
      const created: Task = {
        ...task,
        id: tempId,
        title: task.title.trim(),
        status: "active",
        version: 1,
        effectiveFrom: task.startDate,
        createdAt: new Date().toISOString(),
        deletedAt: null,
      };
      const payload = toPayload(created) as unknown as Record<string, unknown>;
      setState((s) => ({
        ...s,
        tasks: [created, ...s.tasks],
        instances: syncLocalInstances(created, s.instances, today, s.settings.allDayRemindAt),
      }));
      queueOp({ type: "task-create", tempId, payload });
      return created;
    },
    [queueOp, today],
  );

  const setDone = useCallback(
    (id: number, done: boolean) => {
      patchLocal(id, {
        status: done ? "done" : "pending",
        doneAt: done ? new Date().toISOString() : undefined,
        doneBy: done ? "web" : undefined,
      });
      const queueOffline = () => {
        queueOp({
          type: "instance-action",
          instanceId: id,
          action: done ? "done" : "undone",
          body: { by: "web" },
          ...instanceOpTarget(id),
        });
        notify(done ? "已离线标记完成，联网后自动同步" : "已离线恢复，联网后自动同步");
      };
      if (id < 0) {
        queueOffline();
        return;
      }
      api.instanceAction(id, done ? "done" : "undone", { by: "web" }).catch((err: Error) => {
        if (isNetworkError(err)) {
          queueOffline();
          return;
        }
        notify(err.message);
        void reload();
      });
    },
    [patchLocal, notify, reload, queueOp, instanceOpTarget],
  );

  const toggle = useCallback(
    (id: number) => {
      const inst = state.instances.find((i) => i.id === id);
      if (!inst) return;
      const wasDone = inst.status === "done";
      setDone(id, !wasDone);
      notify(wasDone ? "已恢复" : "已完成", { label: "撤销", run: () => setDone(id, wasDone) });
    },
    [state.instances, setDone, notify],
  );

  const setSkipped = useCallback(
    (id: number, skipped: boolean) => {
      patchLocal(id, { status: skipped ? "skipped" : "pending", skipReason: skipped ? "user" : undefined });
      const queueOffline = () => {
        queueOp({
          type: "instance-action",
          instanceId: id,
          action: skipped ? "skip" : "undone",
          body: {},
          ...instanceOpTarget(id),
        });
        notify(skipped ? "已离线跳过，联网后自动同步" : "已离线恢复，联网后自动同步");
      };
      if (id < 0) {
        queueOffline();
        return;
      }
      api.instanceAction(id, skipped ? "skip" : "undone").catch((err: Error) => {
        if (isNetworkError(err)) {
          queueOffline();
          return;
        }
        notify(err.message);
        void reload();
      });
    },
    [patchLocal, notify, reload, queueOp, instanceOpTarget],
  );

  const skip = useCallback(
    (id: number) => {
      setSkipped(id, true);
      notify("已跳过", { label: "撤销", run: () => setSkipped(id, false) });
    },
    [setSkipped, notify],
  );

  const snooze = useCallback(
    (id: number, minutes: number) => {
      const until = new Date(Date.now() + minutes * 60_000).toISOString();
      patchLocal(id, { snoozeUntil: until, muteUntil: null });
      const queueOffline = () => {
        queueOp({
          type: "instance-action",
          instanceId: id,
          action: "snooze",
          body: { minutes },
          ...instanceOpTarget(id),
        });
        notify(`${minutes} 分钟后再提醒（离线，联网后同步）`);
      };
      if (id < 0) {
        const cur = stateRef.current.instances.find((i) => i.id === id);
        patchLocal(id, { snoozeCount: (cur?.snoozeCount ?? 0) + 1 });
        queueOffline();
        return;
      }
      api
        .instanceAction(id, "snooze", { minutes })
        .then((inst) => {
          patchLocal(id, {
            snoozeUntil: inst.snoozeUntil,
            snoozeCount: inst.snoozeCount,
            muteUntil: inst.muteUntil ?? null,
          });
          notify(`${minutes} 分钟后再提醒`);
        })
        .catch((err: Error) => {
          if (isNetworkError(err)) {
            queueOffline();
            return;
          }
          notify(err.message);
          void reload();
        });
    },
    [patchLocal, notify, reload, queueOp, instanceOpTarget],
  );

  /** 实例级「今天不再提醒」 */
  const mute = useCallback(
    (id: number, muted: boolean) => {
      patchLocal(id, muted ? { muteUntil: endOfTodayIso(), snoozeUntil: null } : { muteUntil: null });
      const queueOffline = () => {
        queueOp({
          type: "instance-action",
          instanceId: id,
          action: muted ? "mute" : "unmute",
          body: {},
          ...instanceOpTarget(id),
        });
        notify(muted ? "今天不再提醒（离线，联网后同步）" : "已恢复提醒（离线，联网后同步）");
      };
      if (id < 0) {
        queueOffline();
        return;
      }
      api
        .instanceAction(id, muted ? "mute" : "unmute")
        .then(() => {
          notify(muted ? "今天不再提醒这条" : "已恢复提醒");
          return reload();
        })
        .catch((err: Error) => {
          if (isNetworkError(err)) {
            queueOffline();
            return;
          }
          notify(err.message);
          void reload();
        });
    },
    [patchLocal, notify, reload, queueOp, instanceOpTarget],
  );

  const bulkAction = useCallback(
    (ids: number[], action: "done" | "skip" | "postpone") => {
      if (!ids.length) return;
      const label = action === "done" ? "完成" : action === "skip" ? "放弃" : "顺延";
      const idSet = new Set(ids);
      const now = new Date().toISOString();
      // 批量里混着离线临时实例时，逐条入队并记下临时实例所属任务/日期
      const targets = ids.map((id) => {
        const inst = stateRef.current.instances.find((i) => i.id === id);
        return { id, taskRef: inst?.taskId, dueDate: inst?.dueDate };
      });
      setState((s) => ({
        ...s,
        instances: s.instances.map((i) => {
          if (!idSet.has(i.id) || i.status !== "pending") return i;
          if (action === "done") return { ...i, status: "done", doneAt: now, doneBy: "web" };
          if (action === "skip") return { ...i, status: "skipped", skipReason: "user" };
          return { ...i, dueDate: today };
        }),
      }));
      if (ids.some((id) => id < 0)) {
        for (const t of targets) {
          const target = t.id < 0 ? { taskRef: t.taskRef, dueDate: t.dueDate } : {};
          if (action === "postpone") {
            queueOp({ type: "patch-instance", instanceId: t.id, body: { dueDate: today }, ...target });
          } else {
            queueOp({
              type: "instance-action",
              instanceId: t.id,
              action,
              body: action === "done" ? { by: "web" } : {},
              ...target,
            });
          }
        }
        notify(`已离线${label} ${ids.length} 条，联网后自动同步`);
        return;
      }
      api
        .bulkInstances(ids, action)
        .then((r) => {
          notify(`已${label} ${r.affected} 条`);
          return reload();
        })
        .catch((err: Error) => {
          if (isNetworkError(err)) {
            queueOp({ type: "bulk", ids, action });
            notify(`已离线${label} ${ids.length} 条，联网后自动同步`);
            return;
          }
          notify(err.message);
          void reload();
        });
    },
    [notify, reload, queueOp, today],
  );

  const postpone = useCallback(
    (id: number) => {
      const target = instanceOpTarget(id);
      patchLocal(id, { dueDate: today });
      const queueOffline = () => {
        queueOp({ type: "patch-instance", instanceId: id, body: { dueDate: today }, ...target });
        notify("已顺延到今天（离线，联网后同步）");
      };
      if (id < 0) {
        queueOffline();
        return;
      }
      api
        .patchInstance(id, { dueDate: today })
        .then(() => {
          notify("已顺延到今天");
          return reload();
        })
        .catch((err: Error) => {
          if (isNetworkError(err)) {
            queueOffline();
            return;
          }
          notify(err.message);
          void reload();
        });
    },
    [today, patchLocal, notify, reload, queueOp, instanceOpTarget],
  );

  const reschedule = useCallback(
    (id: number, dueDate: string, dueAt?: string) => {
      const body = dueAt ? { dueDate, dueAt } : { dueDate };
      const target = instanceOpTarget(id);
      setState((s) => ({
        ...s,
        instances: s.instances.map((i) => {
          if (i.id !== id) return i;
          const moved = dueDate !== i.dueDate;
          const movedFrom =
            moved && !(i.movedFrom ?? []).includes(i.dueDate)
              ? [...(i.movedFrom ?? []), i.dueDate]
              : (i.movedFrom ?? []);
          return {
            ...i,
            dueDate,
            ...(dueAt ? { dueAt } : {}),
            isOverridden: true,
            movedFrom,
            // 和服务器一致：改期会清掉旧的推迟/静音/催促状态
            ...(moved ? { snoozeUntil: null, snoozeCount: 0, muteUntil: null, promptedAt: null } : {}),
          };
        }),
      }));
      const queueOffline = () => {
        queueOp({ type: "patch-instance", instanceId: id, body, ...target });
        notify("已改期（离线，联网后同步）");
      };
      if (id < 0) {
        queueOffline();
        return;
      }
      api
        .patchInstance(id, body)
        .then(() => {
          notify("已改期");
          return reload();
        })
        .catch((err: Error) => {
          if (isNetworkError(err)) {
            queueOffline();
            return;
          }
          notify(err.message);
          void reload();
        });
    },
    [notify, reload, queueOp, instanceOpTarget],
  );

  const bulkUpdateTasks = useCallback(
    async (ids: number[], patch: { estimateMinutes?: number | null; dueDate?: string | null }) => {
      try {
        await api.bulkUpdateTasks(ids, patch);
        await loadAll();
        notify(`已更新 ${ids.length} 个任务`);
      } catch (err) {
        if (isNetworkError(err)) {
          notify("批量设置需要联网，请联网后重试");
          throw new Error("离线时无法批量设置");
        }
        notify(err instanceof Error ? err.message : "批量设置失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const setTaskPaused = useCallback(
    async (id: number, paused: boolean, until?: string) => {
      const queueOffline = () => {
        queueOp({ type: "task-pause", taskId: id, paused, ...(until ? { until } : {}) });
        setState((prev) => ({
          ...prev,
          tasks: prev.tasks.map((t) =>
            t.id === id
              ? { ...t, status: paused ? "paused" : "active", pauseUntil: paused ? (until ?? null) : null }
              : t,
          ),
        }));
        setOffline(true);
        notify(
          paused
            ? until
              ? `已离线暂停到 ${until}，联网后同步`
              : "已离线暂停任务，联网后同步"
            : "已离线恢复任务，联网后同步",
        );
      };
      if (id < 0) {
        queueOffline();
        return;
      }
      try {
        if (paused) await api.pauseTask(id, until);
        else await api.resumeTask(id);
        await loadAll();
        notify(
          paused
            ? until
              ? `已暂停到 ${until}，到期自动恢复`
              : "已暂停任务，期间不再生成与提醒"
            : "已恢复任务",
        );
      } catch (err) {
        if (isNetworkError(err)) {
          queueOffline();
          return;
        }
        notify(err instanceof Error ? err.message : "操作失败");
        throw err;
      }
    },
    [loadAll, notify, queueOp],
  );

  const abandon = useCallback(
    (id: number) => {
      patchLocal(id, { status: "skipped", skipReason: "abandoned", promptedAt: new Date().toISOString() });
      const queueOffline = () => {
        queueOp({
          type: "instance-action",
          instanceId: id,
          action: "skip",
          body: { reason: "abandoned" },
          ...instanceOpTarget(id),
        });
        notify("已离线放弃这条，联网后自动同步");
      };
      if (id < 0) {
        queueOffline();
        return;
      }
      api
        .instanceAction(id, "skip", { reason: "abandoned" })
        .then(() => {
          notify("已放弃这条");
        })
        .catch((err: Error) => {
          if (isNetworkError(err)) {
            queueOffline();
            return;
          }
          notify(err.message);
          void reload();
        });
    },
    [patchLocal, notify, reload, queueOp, instanceOpTarget],
  );

  const saveTask = useCallback(
    async (task: Task, opts?: { effectiveFrom?: "today" | "tomorrow"; force?: boolean }) => {
      const payload = toPayload(task);
      const stateNow = stateRef.current;
      const isExistingTemp = task.id < 0 && stateNow.tasks.some((t) => t.id === task.id);
      const opPayload = { ...payload, effectiveFrom: opts?.effectiveFrom ?? "today" } as unknown as Record<
        string,
        unknown
      >;

      // 还没同步的临时任务继续离线编辑：本地更新并合并进排队的 task-create
      if (isExistingTemp) {
        const existing = stateNow.tasks.find((t) => t.id === task.id);
        const localTask: Task = {
          ...task,
          title: task.title.trim(),
          effectiveFrom: task.startDate,
          version: existing?.version ?? 1,
          status: task.status,
          createdAt: existing?.createdAt ?? task.createdAt,
          deletedAt: null,
        };
        setState((s) => ({
          ...s,
          tasks: s.tasks.map((t) => (t.id === task.id ? localTask : t)),
          instances: syncLocalInstances(localTask, s.instances, today, s.settings.allDayRemindAt),
        }));
        const ops = loadOutbox();
        let merged = false;
        const next = ops.map((o) => {
          if (o.type === "task-create" && o.tempId === task.id) {
            merged = true;
            return { ...o, payload: toPayload(localTask) as unknown as Record<string, unknown> };
          }
          return o;
        });
        if (merged) {
          saveOutbox(next);
          setPendingOps(next.length);
          setOffline(true);
        } else {
          queueOp({
            type: "task-create",
            tempId: task.id,
            payload: toPayload(localTask) as unknown as Record<string, unknown>,
          });
        }
        notify("已保存（离线，联网后自动同步）");
        return;
      }

      try {
        if (task.id < 0) {
          await api.createTask(payload);
        } else {
          await api.updateTask(
            task.id,
            { ...payload, effectiveFrom: opts?.effectiveFrom ?? "today" },
            // force = 用户明确选择"覆盖"，就不带版本号
            opts?.force ? undefined : task.version,
          );
        }
        await loadAll();
        notify("已保存");
      } catch (err) {
        if (isNetworkError(err)) {
          if (task.id < 0) {
            createTempTaskOffline(task);
            notify("已保存（离线，联网后自动同步）");
            return;
          }
          // 离线编辑已有任务：先本地生效并把改动放进队列（按最后一次保存的内容覆盖）
          const existing = stateNow.tasks.find((t) => t.id === task.id);
          const effectiveFrom =
            opts?.effectiveFrom === "tomorrow"
              ? addDays(today, 1)
              : (existing?.effectiveFrom ?? task.effectiveFrom);
          const localTask: Task = { ...task, effectiveFrom };
          setState((s) => ({
            ...s,
            tasks: s.tasks.map((t) => (t.id === task.id ? localTask : t)),
            instances: syncLocalInstances(localTask, s.instances, today, s.settings.allDayRemindAt),
          }));
          const ops = loadOutbox();
          let merged = false;
          const next = ops.map((o) => {
            if (o.type === "task-update" && o.taskId === task.id) {
              merged = true;
              return { ...o, payload: opPayload, version: null };
            }
            return o;
          });
          if (merged) {
            saveOutbox(next);
            setPendingOps(next.length);
            setOffline(true);
          } else {
            queueOp({ type: "task-update", taskId: task.id, payload: opPayload, version: null });
          }
          notify("已保存（离线，联网后自动同步）");
          return;
        }
        // 别的设备改过了：不静默覆盖，让用户选
        if (err instanceof ApiError && err.status === 409) {
          notify("这条任务在别的设备上改过了", {
            label: "用我的覆盖",
            run: () => void saveTaskRef.current(task, { ...opts, force: true }).catch(() => undefined),
          });
          throw err;
        }
        notify(err instanceof Error ? err.message : "保存失败");
        throw err;
      }
    },
    [loadAll, notify, queueOp, today, createTempTaskOffline],
  );

  useEffect(() => {
    saveTaskRef.current = saveTask;
  }, [saveTask]);

  const archiveTask = useCallback(
    async (id: number) => {
      try {
        await api.deleteTask(id);
        await loadAll();
        notify("已移到回收站", {
          label: "撤销",
          run: () => {
            api
              .restoreTask(id)
              .then(loadAll)
              .catch((err: Error) => notify(err.message));
          },
        });
      } catch (err) {
        if (isNetworkError(err)) {
          if (id < 0) {
            // 还没同步过的临时任务：本地移除并撤销它的排队操作
            const mapped = loadTempMap().tasks[String(id)];
            setState((s) => ({
              ...s,
              tasks: s.tasks.filter((t) => t.id !== id),
              instances: s.instances.filter((i) => i.taskId !== id),
            }));
            if (mapped !== undefined) {
              // 其实已经在服务端建好了、只是本地还没刷新：补一条真实删除
              queueOp({ type: "task-delete", taskId: mapped });
            } else {
              const remaining = loadOutbox().filter((op) => {
                if (op.type === "task-create" && op.tempId === id) return false;
                if ((op.type === "task-update" || op.type === "task-delete") && op.taskId === id) return false;
                if ((op.type === "instance-action" || op.type === "patch-instance") && op.taskRef === id) {
                  return false;
                }
                return true;
              });
              saveOutbox(remaining);
              setPendingOps(remaining.length);
            }
            notify("已删除（未同步任务直接撤销）");
            return;
          }
          // 离线删除已有任务：本地标记归档并移出计划，联网后补 DELETE
          const now = new Date().toISOString();
          setState((s) => ({
            ...s,
            tasks: s.tasks.map((t) =>
              t.id === id ? { ...t, status: "archived" as const, deletedAt: now } : t,
            ),
            instances: s.instances.filter((i) => i.taskId !== id),
          }));
          const ops = loadOutbox();
          const nextOps = ops.filter((op) => !(op.type === "task-update" && op.taskId === id));
          if (nextOps.length !== ops.length) {
            saveOutbox(nextOps);
            setPendingOps(nextOps.length);
          }
          queueOp({ type: "task-delete", taskId: id });
          notify("已移到回收站（离线，联网后自动同步）");
          return;
        }
        notify(err instanceof Error ? err.message : "删除失败");
      }
    },
    [loadAll, notify, queueOp],
  );

  const restoreTask = useCallback(
    async (id: number) => {
      try {
        await api.restoreTask(id);
        await loadAll();
        notify("已恢复");
      } catch (err) {
        notify(err instanceof Error ? err.message : "恢复失败");
      }
    },
    [loadAll, notify],
  );

  const addProject = useCallback(
    async (name: string, color: string) => {
      try {
        await api.createProject(name, color);
        await loadAll();
        notify(`已创建项目「${name}」`);
      } catch (err) {
        notify(err instanceof Error ? err.message : "创建失败");
      }
    },
    [loadAll, notify],
  );

  const saveProject = useCallback(
    async (id: number, patch: { name?: string; color?: string }) => {
      try {
        await api.updateProject(id, patch);
        await loadAll();
        notify("已保存");
      } catch (err) {
        notify(err instanceof Error ? err.message : "保存失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const removeProject = useCallback(
    async (id: number) => {
      try {
        await api.deleteProject(id);
        await loadAll();
        notify("项目已删除，里面的任务移到收件箱");
      } catch (err) {
        notify(err instanceof Error ? err.message : "删除失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const updateSettings = useCallback(
    (patch: Partial<Settings>) => {
      setState((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
      api
        .patchSettings(patch)
        .then((next) => {
          // 以服务端归一化后的结果为准（时间格式、去重等）
          setState((s) => ({ ...s, settings: next }));
          setSettingsSavedAt(Date.now());
        })
        .catch((err: Error) => {
          notify(err.message);
          void reload();
        });
    },
    [notify, reload],
  );

  const addInboxItem = useCallback(
    async (content: string) => {
      const text = content.trim();
      if (!text) {
        notify("先写点什么吧");
        throw new Error("EMPTY_CONTENT");
      }
      try {
        await api.createInbox(text);
        await loadAll();
        notify("已记到收集箱");
      } catch (err) {
        if (isNetworkError(err)) {
          const tempId = newLocalTempId();
          const now = new Date().toISOString();
          setState((s) => ({
            ...s,
            inbox: [
              { id: tempId, content: text, createdAt: now, updatedAt: now, convertedAt: null },
              ...s.inbox,
            ],
          }));
          queueOp({ type: "inbox-create", tempId, content: text });
          notify("已记到收集箱（离线，联网后自动同步）");
          return;
        }
        notify(err instanceof Error ? err.message : "保存失败");
        throw err;
      }
    },
    [loadAll, notify, queueOp],
  );

  const updateInboxItem = useCallback(
    async (id: number, content: string) => {
      const text = content.trim();
      if (!text) {
        notify("内容不能为空");
        throw new Error("EMPTY_CONTENT");
      }
      const now = new Date().toISOString();
      if (id < 0) {
        setState((s) => ({
          ...s,
          inbox: s.inbox.map((i) => (i.id === id ? { ...i, content: text, updatedAt: now } : i)),
        }));
        queueOp({ type: "inbox-update", itemId: id, content: text });
        notify("已保存（离线，联网后自动同步）");
        return;
      }
      try {
        await api.updateInbox(id, text);
        await loadAll();
        notify("已保存");
      } catch (err) {
        if (isNetworkError(err)) {
          setState((s) => ({
            ...s,
            inbox: s.inbox.map((i) => (i.id === id ? { ...i, content: text, updatedAt: now } : i)),
          }));
          queueOp({ type: "inbox-update", itemId: id, content: text });
          notify("已保存（离线，联网后自动同步）");
          return;
        }
        notify(err instanceof Error ? err.message : "保存失败");
        throw err;
      }
    },
    [loadAll, notify, queueOp],
  );

  const deleteInboxItem = useCallback(
    async (id: number) => {
      if (id < 0) {
        setState((s) => ({ ...s, inbox: s.inbox.filter((i) => i.id !== id) }));
        // 离线新建、还没同步过的条目：直接撤销它的入队操作，服务端不会留下再删掉的记录
        const remaining = loadOutbox().filter(
          (op) =>
            !(
              (op.type === "inbox-create" && op.tempId === id) ||
              ((op.type === "inbox-update" || op.type === "inbox-delete") && op.itemId === id)
            ),
        );
        saveOutbox(remaining);
        setPendingOps(remaining.length);
        notify("已删除速记");
        return;
      }
      try {
        await api.deleteInbox(id);
        await loadAll();
        notify("已删除速记");
      } catch (err) {
        if (isNetworkError(err)) {
          setState((s) => ({ ...s, inbox: s.inbox.filter((i) => i.id !== id) }));
          queueOp({ type: "inbox-delete", itemId: id });
          notify("已删除速记（离线，联网后自动同步）");
          return;
        }
        notify(err instanceof Error ? err.message : "删除失败");
      }
    },
    [loadAll, notify, queueOp],
  );

  const convertInboxItem = useCallback(
    async (id: number, task: Task) => {
      const removeTempInbox = () => {
        setState((s) => ({ ...s, inbox: s.inbox.filter((i) => i.id !== id) }));
        const remaining = loadOutbox().filter((op) => {
          if (op.type === "inbox-create" && op.tempId === id) return false;
          if ((op.type === "inbox-update" || op.type === "inbox-delete") && op.itemId === id) return false;
          return true;
        });
        saveOutbox(remaining);
        setPendingOps(remaining.length);
      };
      try {
        let createdOffline = false;
        try {
          await api.createTask(toPayload(task));
        } catch (err) {
          if (!isNetworkError(err)) throw err;
          createTempTaskOffline(task);
          createdOffline = true;
        }
        if (id < 0) {
          // 还没同步过的离线速记：直接撤销它的入队操作
          removeTempInbox();
          if (createdOffline) {
            notify(`已转为任务「${task.title}」（离线，联网后自动同步）`);
          } else {
            await loadAll();
            notify(`已转为任务「${task.title}」`);
          }
          return;
        }
        if (createdOffline) {
          setState((s) => ({ ...s, inbox: s.inbox.filter((i) => i.id !== id) }));
          queueOp({ type: "inbox-delete", itemId: id, hard: true });
          notify(`已转为任务「${task.title}」（离线，联网后自动同步）`);
          return;
        }
        try {
          // 转换后的速记直接彻底删除，避免原速记出现在回收站里
          await api.deleteInbox(id, true);
        } catch {
          // 任务已经建好，速记删除失败时保留并交给下次同步处理，不阻断转换结果
        }
        await loadAll();
        notify(`已转为任务「${task.title}」`);
      } catch (err) {
        notify(err instanceof Error ? err.message : "转换失败");
        throw err;
      }
    },
    [loadAll, notify, queueOp, createTempTaskOffline],
  );

  const setTimezone = useCallback(
    async (timezone: string) => {
      try {
        const r = await api.updateTimezone(timezone);
        await loadAll();
        notify(
          r.changed
            ? `时区已切换为 ${r.timezone}${r.updatedInstances > 0 ? `，已按新时区调整 ${r.updatedInstances} 条待办时间` : ""}`
            : `当前时区已经是 ${r.timezone}`,
        );
      } catch (err) {
        notify(err instanceof Error ? err.message : "时区切换失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const addGoal = useCallback(
    async (input: GoalInput) => {
      try {
        await api.createGoal(input);
        await loadAll();
        notify("已创建目标");
      } catch (err) {
        notify(err instanceof Error ? err.message : "创建失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const updateGoal = useCallback(
    async (id: number, patch: Partial<GoalInput> & { status?: "active" | "done" }) => {
      try {
        await api.updateGoal(id, patch);
        await loadAll();
      } catch (err) {
        notify(err instanceof Error ? err.message : "保存失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const removeGoal = useCallback(
    async (id: number) => {
      try {
        await api.deleteGoal(id);
        await loadAll();
        notify("已删除目标");
      } catch (err) {
        notify(err instanceof Error ? err.message : "删除失败");
      }
    },
    [loadAll, notify],
  );

  const createSavedView = useCallback(
    async (payload: { name: string; icon?: string | null; filters: Partial<SavedViewFilters> }) => {
      try {
        const created = await api.createSavedView(payload);
        await loadAll();
        notify("已保存视图");
        return created;
      } catch (err) {
        notify(err instanceof Error ? err.message : "保存视图失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const updateSavedView = useCallback(
    async (
      id: number,
      patch: { name?: string; icon?: string | null; filters?: Partial<SavedViewFilters> },
    ) => {
      try {
        const updated = await api.updateSavedView(id, patch);
        await loadAll();
        notify("已更新视图");
        return updated;
      } catch (err) {
        notify(err instanceof Error ? err.message : "更新视图失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const removeSavedView = useCallback(
    async (id: number) => {
      try {
        await api.deleteSavedView(id);
        await loadAll();
        notify("已删除视图");
      } catch (err) {
        notify(err instanceof Error ? err.message : "删除视图失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const saveDailyPlan = useCallback(
    async (date: string, patch: DailyPlanPatch) => {
      const applyLocal = (saved: DailyPlan) => {
        setState((s) => {
          const exists = s.dailyPlans.some((p) => p.date === saved.date);
          const dailyPlans = exists
            ? s.dailyPlans.map((p) => (p.date === saved.date ? saved : p))
            : [saved, ...s.dailyPlans];
          dailyPlans.sort((a, b) => b.date.localeCompare(a.date));
          return { ...s, dailyPlans };
        });
      };
      try {
        const saved = await api.savedDailyPlan(date, patch);
        applyLocal(saved);
        return saved;
      } catch (err) {
        if (isNetworkError(err)) {
          const now = new Date().toISOString();
          const existing = stateRef.current.dailyPlans.find((p) => p.date === date);
          const next: DailyPlan = {
            date,
            focusTaskIds: patch.focusTaskIds ? [...patch.focusTaskIds] : existing?.focusTaskIds ?? [],
            planNote:
              patch.planNote !== undefined ? patch.planNote.trim() : existing?.planNote ?? "",
            plannedAt: existing?.plannedAt ?? null,
            shutdownAt: existing?.shutdownAt ?? null,
            shutdownNote:
              patch.shutdownNote !== undefined
                ? patch.shutdownNote.trim()
                : existing?.shutdownNote ?? "",
            updatedAt: now,
          };
          if (
            (patch.focusTaskIds !== undefined || patch.planNote !== undefined) &&
            !next.plannedAt
          ) {
            next.plannedAt = now;
          }
          if (patch.closed === true) next.shutdownAt = next.shutdownAt ?? now;
          else if (patch.closed === false) next.shutdownAt = null;
          applyLocal(next);
          queueOp({ type: "daily-plan", date, patch });
          notify("已离线保存规划，联网后自动同步");
          return next;
        }
        notify(err instanceof Error ? err.message : "保存每日规划失败");
        throw err;
      }
    },
    [notify, queueOp],
  );

  const duplicateTask = useCallback(
    async (id: number) => {
      try {
        const created = await api.duplicateTask(id);
        await loadAll();
        notify(`已复制为「${created.title}」`);
        return taskFromApi(created);
      } catch (err) {
        notify(err instanceof Error ? err.message : "复制任务失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const saveTaskTemplate = useCallback(
    async (taskId: number, name?: string) => {
      try {
        const tpl = await api.saveTaskTemplate(taskId, name);
        await loadAll();
        notify(`已保存为模板「${tpl.name}」`);
      } catch (err) {
        notify(err instanceof Error ? err.message : "保存模板失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const useTaskTemplate = useCallback(
    async (id: number) => {
      try {
        const created = await api.useTaskTemplate(id);
        await loadAll();
        notify(`已从模板创建「${created.title}」`);
        return taskFromApi(created);
      } catch (err) {
        if (isNetworkError(err)) {
          const tpl = stateRef.current.taskTemplates.find((t) => t.id === id);
          if (!tpl) {
            notify("模板不存在");
            throw err;
          }
          const d = tpl.data;
          const now = new Date().toISOString();
          const task: Task = {
            id: -Date.now(),
            title: d.title.slice(0, 80),
            projectId:
              d.projectId && stateRef.current.projects.some((p) => p.id === d.projectId)
                ? d.projectId
                : null,
            notes: d.notes,
            priority: d.priority,
            tags: d.tags,
            checklist: d.checklist.map((c) => ({ ...c, done: false })),
            subtasks: d.subtasks.map((title) => ({ title, done: false })),
            repeat: toRepeat(d.rrule),
            startDate: today,
            dueDate: null,
            dueTime: d.dueTime,
            remindAt: d.remindAt ?? "09:00",
            remindOffsets: d.remindOffsets,
            remindMax: d.remindMax,
            estimateMinutes: d.estimateMinutes,
            pauseUntil: null,
            status: "active",
            version: 1,
            effectiveFrom: today,
            createdAt: now,
            deletedAt: null,
          };
          const created = createTempTaskOffline(task);
          notify("已离线从模板创建任务，联网后自动同步");
          return created;
        }
        notify(err instanceof Error ? err.message : "使用模板失败");
        throw err;
      }
    },
    [loadAll, notify, today, createTempTaskOffline],
  );

  const updateTaskTemplate = useCallback(
    async (id: number, patch: { name?: string; data?: Record<string, unknown> }) => {
      try {
        await api.updateTaskTemplate(id, patch);
        await loadAll();
        notify("已更新模板");
      } catch (err) {
        notify(err instanceof Error ? err.message : "更新模板失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const overwriteTaskTemplateFromTask = useCallback(
    async (id: number, taskId: number) => {
      try {
        await api.overwriteTaskTemplateFromTask(id, taskId);
        await loadAll();
        notify("已用所选任务覆盖模板");
      } catch (err) {
        notify(err instanceof Error ? err.message : "覆盖模板失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const removeTaskTemplate = useCallback(
    async (id: number) => {
      try {
        await api.deleteTaskTemplate(id);
        await loadAll();
        notify("已删除模板");
      } catch (err) {
        notify(err instanceof Error ? err.message : "删除模板失败");
        throw err;
      }
    },
    [loadAll, notify],
  );

  const rows = useMemo(() => toRows(state.instances, state.tasks, state.projects), [state]);

  const value: StoreValue = {
    status,
    initialized,
    error,
    state,
    today,
    rows,
    mute,
    bulkAction,
    bulkUpdateTasks,
    me,
    syncMinutes,
    offline,
    pendingOps,
    queueOffline: queueOp,
    settingsSavedAt,
    sharedLists,
    sharedInvitations,
    setSharedData,
    toast,
    notify,
    dismiss,
    login,
    setup,
    logout,
    retry,
    reload,
    toggle,
    skip,
    snooze,
    postpone,
    reschedule,
    setTaskPaused,
    abandon,
    saveTask,
    archiveTask,
    restoreTask,
    addProject,
    saveProject,
    removeProject,
    updateSettings,
    addInboxItem,
    updateInboxItem,
    deleteInboxItem,
    convertInboxItem,
    setTimezone,
    addGoal,
    updateGoal,
    removeGoal,
    createSavedView,
    updateSavedView,
    removeSavedView,
    saveDailyPlan,
    duplicateTask,
    saveTaskTemplate,
    useTaskTemplate,
    updateTaskTemplate,
    overwriteTaskTemplateFromTask,
    removeTaskTemplate,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): StoreValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useStore 必须在 StoreProvider 内使用");
  return v;
}

let seq = 0;
export function emptyTask(allDayRemindAt = "09:00"): Task {
  const today = todayKey();
  return {
    id: -Date.now() - seq++,
    title: "",
    projectId: null,
    notes: "",
    priority: 1,
    tags: [],
    checklist: [],
    subtasks: [],
    repeat: { kind: "once" },
    startDate: today,
    dueDate: null,
    dueTime: null,
    remindAt: allDayRemindAt || "09:00",
    remindOffsets: [0],
    remindMax: 3,
    estimateMinutes: null,
    pauseUntil: null,
    status: "active",
    version: 1,
    effectiveFrom: today,
    createdAt: new Date().toISOString(),
    deletedAt: null,
  };
}
