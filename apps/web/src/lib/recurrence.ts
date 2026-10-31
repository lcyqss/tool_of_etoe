import type { Instance, Project, Repeat, Row, Task } from "../types";
import {
  WEEK_CN,
  addDays,
  atTime,
  diffDays,
  isoWeekday,
  nowMinutes,
  parseKey,
  toMinutes,
  todayKey,
} from "./date";

/** 这条任务在指定日期是否应该出现（docs/spec/02 §1.2） */
export function occursOn(task: Task, key: string): boolean {
  if (key < task.startDate) return false;
  if (key < task.effectiveFrom) return false;
  switch (task.repeat.kind) {
    case "once":
      return key === task.startDate;
    case "daily":
      return diffDays(task.startDate, key) % Math.max(1, task.repeat.interval) === 0;
    case "weekly":
      return task.repeat.days.includes(isoWeekday(parseKey(key)));
    case "monthly": {
      const d = parseKey(key);
      const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      return d.getDate() === Math.min(task.repeat.day, last);
    }
  }
}

/** 下一次出现（含今天），最多找 180 天 */
export function nextOccurrence(task: Task, from: string): string | null {
  for (let i = 0; i < 180; i++) {
    const key = addDays(from, i);
    if (occursOn(task, key)) return key;
  }
  return null;
}

export function repeatLabel(repeat: Repeat): string {
  switch (repeat.kind) {
    case "once":
      return "不循环";
    case "daily":
      return repeat.interval === 1 ? "每天" : `每 ${repeat.interval} 天`;
    case "weekly": {
      const days = [...repeat.days].sort((a, b) => a - b);
      if (days.length === 7) return "每天";
      if (days.length === 5 && days.every((d) => d <= 5)) return "工作日";
      return `每周${days.map((d) => WEEK_CN[d % 7]).join("、")}`;
    }
    case "monthly":
      return `每月 ${repeat.day} 号`;
  }
}

export function remindLabel(offsets: number[]): string {
  if (!offsets.length) return "不提醒";
  const sorted = [...offsets].sort((a, b) => a - b);
  return sorted.map((o) => (o === 0 ? "到点" : `提前 ${-o} 分`)).join(" + ");
}

export function dueAtFor(task: Task, date: string): string {
  const time = task.dueTime ?? task.remindAt ?? "09:00";
  return atTime(date, time);
}

/**
 * 重建实例表：已完成/已跳过的保留，pending 的按当前规则重新生成。
 * 正式版由服务端调度器做（docs/spec/02 §1.3），原型里在每次保存后跑一次。
 */
export function rebuildInstances(
  tasks: Task[],
  prev: Instance[],
  from: string,
  to: string,
): Instance[] {
  // 已完成/已跳过的保留；此外，生效日之前的 pending 实例属于"旧规则"，也保留
  const eff = new Map(tasks.map((t) => [t.id, t.effectiveFrom]));
  const kept = prev.filter(
    (i) => i.status !== "pending" || i.dueDate < (eff.get(i.taskId) ?? ""),
  );
  const keptIds = new Set(kept.map((i) => i.id));
  const out = [...kept];

  for (const task of tasks) {
    if (task.status !== "active") continue;
    for (let key = from; key <= to; key = addDays(key, 1)) {
      if (!occursOn(task, key)) continue;
      const id = `${task.id}@${key}`;
      if (keptIds.has(id)) continue;
      out.push({
        id,
        taskId: task.id,
        dueDate: key,
        dueAt: dueAtFor(task, key),
        status: "pending",
        remindCount: 0,
        snoozeUntil: null,
        promptedAt: null,
      });
    }
  }
  return out;
}

/** 把实例补上 task / project，便于渲染 */
export function toRows(
  instances: Instance[],
  tasks: Task[],
  projects: Project[],
): Row[] {
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const rows: Row[] = [];
  for (const inst of instances) {
    const task = taskMap.get(inst.taskId);
    if (!task) continue;
    rows.push({
      inst,
      task,
      project: task.projectId ? projectMap.get(task.projectId) ?? null : null,
    });
  }
  return rows;
}

export interface DayBuckets {
  overdue: Row[];
  today: Row[];
  done: Row[];
  prompt: Row[]; // 逾期满 7 天、还没处理过的
}

/** 今日页需要的四个分组（docs/spec/04 §3.3） */
export function bucketToday(rows: Row[], today = todayKey(), now = nowMinutes()): DayBuckets {
  const overdue: Row[] = [];
  const todayRows: Row[] = [];
  const done: Row[] = [];
  const prompt: Row[] = [];

  for (const row of rows) {
    const { inst, task } = row;
    if (inst.status !== "pending") {
      if (inst.dueDate === today) done.push(row);
      continue;
    }
    if (inst.dueDate === today) {
      todayRows.push(row);
      continue;
    }
    if (inst.dueDate < today) {
      overdue.push(row);
      const overdueDays = diffDays(inst.dueDate, today);
      if (overdueDays > 7 && !inst.promptedAt) prompt.push(row);
    }
  }

  const byTime = (a: Row, b: Row) => {
    const ta = a.task.dueTime ? toMinutes(a.task.dueTime) : 9999;
    const tb = b.task.dueTime ? toMinutes(b.task.dueTime) : 9999;
    return ta - tb;
  };

  overdue.sort((a, b) => (a.inst.dueDate === b.inst.dueDate ? byTime(a, b) : a.inst.dueDate < b.inst.dueDate ? -1 : 1));
  todayRows.sort(byTime);
  done.sort((a, b) => (a.inst.doneAt ?? "") < (b.inst.doneAt ?? "") ? 1 : -1);
  prompt.sort((a, b) => (a.inst.dueDate < b.inst.dueDate ? -1 : 1));

  // 今天已过点、还没做的，也算逾期（显示在逾期区）
  const stillToday: Row[] = [];
  for (const row of todayRows) {
    if (row.task.dueTime && toMinutes(row.task.dueTime) < now) {
      overdue.push(row);
    } else {
      stillToday.push(row);
    }
  }
  overdue.sort((a, b) => (a.inst.dueDate < b.inst.dueDate ? -1 : a.inst.dueDate > b.inst.dueDate ? 1 : 0));

  return { overdue, today: stillToday, done, prompt };
}

export function isOverdue(row: Row, now = nowMinutes(), today = todayKey()): boolean {
  if (row.inst.status !== "pending") return false;
  if (row.inst.dueDate < today) return true;
  if (row.inst.dueDate > today) return false;
  return !!row.task.dueTime && toMinutes(row.task.dueTime) < now;
}
