import type { DailyPlanPatch, TimeBlockInput } from "../types";

/**
 * Web 离线写操作队列（Outbox）。
 * 断网时把实例级操作持久化到 localStorage，界面先乐观更新；
 * 恢复网络后按入队顺序逐条补交，网络错误保留剩余操作，服务器明确拒绝（4xx）则丢弃并提示。
 */
export type OutboxOp =
  | {
      id: string;
      at: string;
      type: "instance-action";
      instanceId: number;
      action: "done" | "undone" | "skip" | "snooze" | "mute" | "unmute";
      body: Record<string, unknown>;
      /** 离线合成的临时实例：记下所属任务（可能是临时任务 ID）与日期，同步时解析成真实实例 */
      taskRef?: number;
      dueDate?: string;
    }
  | {
      id: string;
      at: string;
      type: "patch-instance";
      instanceId: number;
      body: { dueDate?: string; dueAt?: string };
      taskRef?: number;
      dueDate?: string;
    }
  | {
      id: string;
      at: string;
      type: "bulk";
      ids: number[];
      action: "done" | "skip" | "postpone";
    }
  | {
      id: string;
      at: string;
      type: "inbox-create";
      tempId: number;
      content: string;
    }
  | {
      id: string;
      at: string;
      type: "inbox-update";
      itemId: number;
      content: string;
    }
  | {
      id: string;
      at: string;
      type: "inbox-delete";
      itemId: number;
      hard?: boolean;
    }
  | {
      id: string;
      at: string;
      type: "focus-create";
      payload: {
        taskId: number | null;
        title?: string;
        mode: "pomodoro" | "stopwatch";
        targetMinutes: number | null;
        startedAt: string;
        endedAt: string;
        durationSeconds: number;
      };
    }
  | {
      id: string;
      at: string;
      type: "task-create";
      tempId: number;
      payload: Record<string, unknown>;
    }
  | {
      id: string;
      at: string;
      type: "task-update";
      taskId: number;
      payload: Record<string, unknown>;
      version: number | null;
    }
  | {
      id: string;
      at: string;
      type: "task-delete";
      taskId: number;
    }
  | {
      id: string;
      at: string;
      type: "daily-plan";
      date: string;
      patch: DailyPlanPatch;
    }
  | {
      id: string;
      at: string;
      type: "task-pause";
      taskId: number;
      paused: boolean;
      until?: string;
    }
  | {
      id: string;
      at: string;
      type: "block-create";
      tempId: number;
      payload: TimeBlockInput;
    }
  | {
      id: string;
      at: string;
      type: "block-update";
      blockId: number;
      payload: Partial<TimeBlockInput>;
    }
  | {
      id: string;
      at: string;
      type: "block-delete";
      blockId: number;
    };

export type NewOutboxOp =
  | Omit<Extract<OutboxOp, { type: "instance-action" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "patch-instance" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "bulk" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "inbox-create" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "inbox-update" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "inbox-delete" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "focus-create" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "task-create" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "task-update" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "task-delete" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "daily-plan" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "task-pause" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "block-create" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "block-update" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "block-delete" }>, "id" | "at">;

const KEY = "etoe.outbox.v1";

function isOp(x: unknown): x is OutboxOp {
  if (!x || typeof x !== "object") return false;
  const o = x as Record<string, unknown>;
  if (typeof o.id !== "string" || typeof o.at !== "string") return false;
  if (o.type === "instance-action") {
    return (
      typeof o.instanceId === "number" &&
      ["done", "undone", "skip", "snooze", "mute", "unmute"].includes(String(o.action)) &&
      !!o.body &&
      typeof o.body === "object" &&
      (o.taskRef === undefined || typeof o.taskRef === "number") &&
      (o.dueDate === undefined || typeof o.dueDate === "string")
    );
  }
  if (o.type === "patch-instance") {
    return (
      typeof o.instanceId === "number" &&
      !!o.body &&
      typeof o.body === "object" &&
      (o.taskRef === undefined || typeof o.taskRef === "number") &&
      (o.dueDate === undefined || typeof o.dueDate === "string")
    );
  }
  if (o.type === "bulk") {
    return (
      Array.isArray(o.ids) &&
      o.ids.every((n) => typeof n === "number") &&
      ["done", "skip", "postpone"].includes(String(o.action))
    );
  }
  if (o.type === "inbox-create") {
    return typeof o.tempId === "number" && typeof o.content === "string";
  }
  if (o.type === "inbox-update") {
    return typeof o.itemId === "number" && typeof o.content === "string";
  }
  if (o.type === "inbox-delete") {
    return typeof o.itemId === "number" && (o.hard === undefined || typeof o.hard === "boolean");
  }
  if (o.type === "focus-create") {
    return !!o.payload && typeof o.payload === "object";
  }
  if (o.type === "task-create") {
    return typeof o.tempId === "number" && !!o.payload && typeof o.payload === "object";
  }
  if (o.type === "task-update") {
    return (
      typeof o.taskId === "number" &&
      !!o.payload &&
      typeof o.payload === "object" &&
      (o.version === null || typeof o.version === "number")
    );
  }
  if (o.type === "task-delete") {
    return typeof o.taskId === "number";
  }
  if (o.type === "daily-plan") {
    return typeof o.date === "string" && !!o.patch && typeof o.patch === "object";
  }
  if (o.type === "task-pause") {
    return (
      typeof o.taskId === "number" &&
      typeof o.paused === "boolean" &&
      (o.until === undefined || typeof o.until === "string")
    );
  }
  if (o.type === "block-create") {
    return typeof o.tempId === "number" && !!o.payload && typeof o.payload === "object";
  }
  if (o.type === "block-update") {
    return typeof o.blockId === "number" && !!o.payload && typeof o.payload === "object";
  }
  if (o.type === "block-delete") {
    return typeof o.blockId === "number";
  }
  return false;
}

export function loadOutbox(): OutboxOp[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isOp);
  } catch {
    return [];
  }
}

export function saveOutbox(ops: OutboxOp[]): void {
  try {
    if (ops.length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(ops));
  } catch {
    /* 隐私模式/空间不足时忽略 */
  }
}

export function clearOutbox(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* 忽略 */
  }
}

function newId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  } catch {
    /* 忽略 */
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function enqueueOutbox(op: NewOutboxOp): OutboxOp {
  const full = { ...op, id: newId(), at: new Date().toISOString() } as OutboxOp;
  const ops = loadOutbox();
  ops.push(full);
  saveOutbox(ops);
  return full;
}

/**
 * 离线临时 ID → 服务端真实 ID 的映射（跨多次补交保留）。
 * 任务创建成功后、后续引用临时实例的操作补交前如果又断网，下次还能继续解析。
 */
export interface TempIdMap {
  /** 临时任务 ID → 真实任务 ID */
  tasks: Record<string, number>;
  /** `${真实任务 ID}|${dueDate}` → 真实实例 ID */
  instances: Record<string, number>;
  /** 临时时间块 ID → 真实时间块 ID */
  blocks: Record<string, number>;
}

const TEMP_MAP_KEY = "etoe.tempmap.v1";

export function loadTempMap(): TempIdMap {
  try {
    const raw = localStorage.getItem(TEMP_MAP_KEY);
    if (!raw) return { tasks: {}, instances: {}, blocks: {} };
    const parsed = JSON.parse(raw) as Partial<TempIdMap>;
    return {
      tasks: parsed?.tasks && typeof parsed.tasks === "object" ? parsed.tasks : {},
      instances: parsed?.instances && typeof parsed.instances === "object" ? parsed.instances : {},
      blocks: parsed?.blocks && typeof parsed.blocks === "object" ? parsed.blocks : {},
    };
  } catch {
    return { tasks: {}, instances: {}, blocks: {} };
  }
}

export function saveTempMap(map: TempIdMap): void {
  try {
    localStorage.setItem(TEMP_MAP_KEY, JSON.stringify(map));
  } catch {
    /* 忽略 */
  }
}

export function clearTempMap(): void {
  try {
    localStorage.removeItem(TEMP_MAP_KEY);
  } catch {
    /* 忽略 */
  }
}
