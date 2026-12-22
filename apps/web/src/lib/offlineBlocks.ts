import type { TimeBlock, TimeBlockInput } from "../types";
import { loadOutbox, saveOutbox, type NewOutboxOp, type OutboxOp } from "./outbox";

/**
 * Web 时间块离线缓存与待同步叠加：
 * - 已知时间块缓存在 localStorage，断网打开日历/刷新时仍可展示与编辑；
 * - 离线增删改写入 outbox（临时负数 ID 的时间块后续更新会合并进 block-create）；
 * - 显示时把 outbox 中的未同步操作叠加到缓存/服务器结果上。
 */
const CACHE_KEY = "etoe.blocks.cache.v1";
const TEMP_SEQ_KEY = "etoe.blocks.tempseq";

function isBlock(x: unknown): x is TimeBlock {
  if (!x || typeof x !== "object") return false;
  const b = x as Record<string, unknown>;
  return (
    typeof b.id === "number" &&
    typeof b.title === "string" &&
    typeof b.date === "string" &&
    typeof b.startTime === "string" &&
    typeof b.endTime === "string"
  );
}

export function loadBlockCache(): TimeBlock[] {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isBlock);
  } catch {
    return [];
  }
}

export function saveBlockCache(list: TimeBlock[]): void {
  try {
    if (list.length === 0) localStorage.removeItem(CACHE_KEY);
    else localStorage.setItem(CACHE_KEY, JSON.stringify(list));
  } catch {
    /* 忽略隐私模式/空间不足 */
  }
}

export function clearBlockCache(): void {
  try {
    localStorage.removeItem(CACHE_KEY);
    localStorage.removeItem(TEMP_SEQ_KEY);
  } catch {
    /* 忽略 */
  }
}

/** 日历区间内的缓存时间块（包含区间首日之前开始、跨午夜到次日的块按开始日期近似） */
export function loadCachedBlocks(from: string, to: string): TimeBlock[] {
  return loadBlockCache().filter((b) => b.date >= from && b.date <= to);
}

/** 服务器拉取某个区间后替换区间内缓存，保留仍有待同步操作/临时 ID 的本地块 */
export function saveServerBlocks(from: string, to: string, serverBlocks: TimeBlock[]): TimeBlock[] {
  const cached = loadBlockCache();
  const outbox = loadOutbox();
  const pendingIds = new Set<number>();
  for (const op of outbox) {
    if (op.type === "block-create") pendingIds.add(op.tempId);
    else if (op.type === "block-update" || op.type === "block-delete") pendingIds.add(op.blockId);
  }
  const outside = cached.filter((b) => b.date < from || b.date > to);
  const keep = cached.filter(
    (b) => b.date >= from && b.date <= to && (b.id < 0 || pendingIds.has(b.id)),
  );
  const merged = [...outside, ...serverBlocks, ...keep];
  saveBlockCache(merged);
  return merged;
}

/** 将 outbox 中未同步的时间块操作叠加到一组时间块上 */
export function applyPendingBlockOps(base: TimeBlock[]): TimeBlock[] {
  let list = base.map((b) => ({ ...b }));
  for (const op of loadOutbox()) {
    if (op.type === "block-create") {
      const p = op.payload;
      const now = new Date().toISOString();
      const block: TimeBlock = {
        id: op.tempId,
        title: p.title,
        notes: p.notes ?? "",
        date: p.date,
        startTime: p.startTime,
        endTime: p.endTime,
        projectId: p.projectId ?? null,
        taskId: p.taskId ?? null,
        createdAt: now,
        updatedAt: now,
      };
      list = [...list.filter((b) => b.id !== op.tempId), block];
    } else if (op.type === "block-update") {
      list = list.map((b) =>
        b.id === op.blockId ? { ...b, ...op.payload, updatedAt: new Date().toISOString() } : b,
      );
    } else if (op.type === "block-delete") {
      list = list.filter((b) => b.id !== op.blockId);
    }
  }
  return list;
}

function nextTempId(): number {
  try {
    const n = (Number(localStorage.getItem(TEMP_SEQ_KEY) ?? "0") || 0) + 1;
    localStorage.setItem(TEMP_SEQ_KEY, String(n));
    return -n;
  } catch {
    return -Math.floor(100000 + Math.random() * 800000);
  }
}

export function createOfflineBlock(payload: TimeBlockInput, queueOffline: (op: NewOutboxOp) => void): TimeBlock {
  const tempId = nextTempId();
  const now = new Date().toISOString();
  const block: TimeBlock = {
    id: tempId,
    title: payload.title,
    notes: payload.notes ?? "",
    date: payload.date,
    startTime: payload.startTime,
    endTime: payload.endTime,
    projectId: payload.projectId ?? null,
    taskId: payload.taskId ?? null,
    createdAt: now,
    updatedAt: now,
  };
  saveBlockCache([...loadBlockCache().filter((b) => b.id !== tempId), block]);
  queueOffline({ type: "block-create", tempId, payload });
  return block;
}

export function updateOfflineBlock(
  id: number,
  patch: Partial<TimeBlockInput>,
  queueOffline: (op: NewOutboxOp) => void,
): void {
  saveBlockCache(
    loadBlockCache().map((b) => (b.id === id ? { ...b, ...patch, updatedAt: new Date().toISOString() } : b)),
  );
  if (id < 0) {
    const ops = loadOutbox();
    let found = false;
    const next: OutboxOp[] = ops.map((op) => {
      if (op.type === "block-create" && op.tempId === id) {
        found = true;
        return { ...op, payload: { ...op.payload, ...patch } as TimeBlockInput };
      }
      return op;
    });
    if (found) {
      saveOutbox(next);
      return;
    }
  }
  queueOffline({ type: "block-update", blockId: id, payload: patch });
}

export function deleteOfflineBlock(id: number, queueOffline: (op: NewOutboxOp) => void): void {
  saveBlockCache(loadBlockCache().filter((b) => b.id !== id));
  if (id < 0) {
    const ops = loadOutbox();
    const next = ops.filter(
      (op) =>
        !(
          (op.type === "block-create" && op.tempId === id) ||
          (op.type === "block-update" && op.blockId === id) ||
          (op.type === "block-delete" && op.blockId === id)
        ),
    );
    if (next.length !== ops.length) {
      saveOutbox(next);
      return;
    }
  }
  queueOffline({ type: "block-delete", blockId: id });
}

/** 离线临时时间块创建成功后：替换缓存中的临时 ID，并记住映射 */
export function resolveTempBlock(tempId: number, created: TimeBlock): void {
  const cached = loadBlockCache();
  const had = cached.some((b) => b.id === tempId);
  const next = cached.map((b) => (b.id === tempId ? { ...created } : b));
  if (!had) next.push(created);
  saveBlockCache(next);
}

export function replaceCachedBlock(id: number, updated: TimeBlock): void {
  const cached = loadBlockCache();
  const had = cached.some((b) => b.id === id);
  const next = cached.map((b) => (b.id === id ? { ...updated } : b));
  if (!had) next.push(updated);
  saveBlockCache(next);
}

export function removeCachedBlock(id: number): void {
  saveBlockCache(loadBlockCache().filter((b) => b.id !== id));
}
