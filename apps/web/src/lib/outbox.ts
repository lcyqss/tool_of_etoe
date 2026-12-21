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
    }
  | {
      id: string;
      at: string;
      type: "patch-instance";
      instanceId: number;
      body: { dueDate?: string; dueAt?: string };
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
    };

export type NewOutboxOp =
  | Omit<Extract<OutboxOp, { type: "instance-action" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "patch-instance" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "bulk" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "inbox-create" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "inbox-update" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "inbox-delete" }>, "id" | "at">
  | Omit<Extract<OutboxOp, { type: "focus-create" }>, "id" | "at">;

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
      typeof o.body === "object"
    );
  }
  if (o.type === "patch-instance") {
    return typeof o.instanceId === "number" && !!o.body && typeof o.body === "object";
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
