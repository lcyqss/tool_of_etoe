import type { Instance, Task } from "../types";
import { addDays, atTime, diffDays } from "./date";
import { occursOn } from "./recurrence";

/** 与服务端 materialize 一致：补实例的窗口是昨天 ~ 未来 14 天 */
export const LOCAL_WINDOW_BACK = 1;
export const LOCAL_WINDOW_AHEAD = 14;

let localInstSeq = 0;
/** 离线合成实例的本地临时负数 ID（不会和真实自增 ID 冲突） */
function newLocalInstanceId(): number {
  localInstSeq = (localInstSeq + 1) % 1000;
  return -(Date.now() * 1000 + localInstSeq);
}

function syntheticInstance(task: Task, dueDate: string, dueAt: string): Instance {
  return {
    id: newLocalInstanceId(),
    taskId: task.id,
    dueDate,
    dueAt,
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
}

/**
 * 离线时在本地模拟服务端 materialize：给一个任务（新建的临时任务，或离线改过规则的真实任务）
 * 重新对齐待办实例。
 * - 已完�?已跳过、被「只改这一次」覆盖的实例保持不动
 * - 窗口内新规则不再出现的 pending 实例被移除（改了「从明天生效」时保留生效日之前的旧实例）
 * - 新规则需要但还不存在的日期合成负数 ID 的本地实例，联网后由服务端实例替换
 * 其它任务的实例原样保留；时间按本机时区计算，联网同步后以服务端时区结果为准。
 */
export function syncLocalInstances(
  task: Task,
  all: Instance[],
  today: string,
  allDayRemindAt = "09:00",
): Instance[] {
  const from = addDays(today, -LOCAL_WINDOW_BACK);
  const to = addDays(today, LOCAL_WINDOW_AHEAD);
  const mine = all.filter((i) => i.taskId === task.id);
  const others = all.filter((i) => i.taskId !== task.id);

  const desired = new Map<string, string>();
  if (task.status === "active") {
    const clock = task.dueTime ?? task.remindAt ?? allDayRemindAt ?? "09:00";
    const consumed = new Set<string>();
    for (const r of mine) {
      for (const d of r.movedFrom ?? []) if (d) consumed.add(d);
    }
    if (task.repeat.kind === "once") {
      const date = task.startDate;
      // 一次性任务可能已经过期很久，只要在 365 天内且不晚于窗口末尾都保留
      if (
        date <= to &&
        diffDays(date, today) <= 365 &&
        occursOn(task, date) &&
        !consumed.has(date)
      ) {
        desired.set(date, atTime(date, clock));
      }
    } else {
      for (let d = from; d <= to; d = addDays(d, 1)) {
        if (occursOn(task, d) && !consumed.has(d)) desired.set(d, atTime(d, clock));
      }
    }
  }

  const kept: Instance[] = [];
  for (const r of mine) {
    if (r.status !== "pending" || r.isOverridden) {
      kept.push(r);
      continue;
    }
    const dueAt = desired.get(r.dueDate);
    if (dueAt !== undefined) {
      kept.push(r.dueAt === dueAt ? r : { ...r, dueAt });
      continue;
    }
    // 改规则选了「从明天生效」：生效日之前的旧实例保留（服务端同样处理）
    if (task.status === "active" && r.dueDate < task.effectiveFrom) {
      kept.push(r);
    }
  }

  const existingKeys = new Set(mine.map((r) => r.dueDate));
  for (const [date, dueAt] of desired) {
    if (existingKeys.has(date)) continue;
    kept.push(syntheticInstance(task, date, dueAt));
  }

  return [...others, ...kept];
}
