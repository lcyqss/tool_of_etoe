import { diffDays, isoWeekday } from "./time.ts";

export interface Rrule {
  type: "daily" | "weekly" | "monthly";
  interval?: number;
  days?: number[];
  day?: number;
  until?: string;
}

export interface TaskLike {
  id: number;
  kind: "once" | "recurring";
  start_date: string;
  effective_from: string;
  rrule: string | null;
  status: string;
}

/** 这条任务在指定日期是否应该出现（docs/spec/02 §1.2） */
export function occursOn(task: TaskLike, date: string): boolean {
  if (task.status !== "active") return false;
  if (date < task.start_date) return false;
  if (date < task.effective_from) return false;
  if (task.kind === "once") return date === task.start_date;

  let r: Rrule | null = null;
  try {
    r = task.rrule ? (JSON.parse(task.rrule) as Rrule) : null;
  } catch {
    return false;
  }
  if (!r) return false;
  if (r.until && date > r.until) return false;

  switch (r.type) {
    case "daily":
      return diffDays(task.start_date, date) % Math.max(1, r.interval ?? 1) === 0;
    case "weekly":
      return (r.days ?? []).includes(isoWeekday(date));
    case "monthly": {
      const [y, m, d] = date.split("-").map(Number);
      const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return d === Math.min(r.day ?? 1, last);
    }
    default:
      return false;
  }
}

/** 校验 rrule 形状，返回错误信息或 null */
export function validateRrule(input: unknown): string | null {
  if (input === null || input === undefined) return "循环规则不能为空";
  if (typeof input !== "object") return "循环规则格式不对";
  const r = input as Rrule;
  if (!["daily", "weekly", "monthly"].includes(r.type)) return "不支持的循环类型";
  if (r.type === "daily" && r.interval !== undefined) {
    if (!Number.isInteger(r.interval) || r.interval < 1 || r.interval > 30) return "间隔要在 1–30 天";
  }
  if (r.type === "weekly") {
    if (!Array.isArray(r.days) || r.days.length === 0) return "每周循环至少要选一天";
    if (r.days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) return "星期取值要在 1–7";
  }
  if (r.type === "monthly") {
    if (!Number.isInteger(r.day) || (r.day ?? 0) < 1 || (r.day ?? 0) > 31) return "日期要在 1–31";
  }
  if (r.until && !/^\d{4}-\d{2}-\d{2}$/.test(r.until)) return "截止日格式要是 YYYY-MM-DD";
  return null;
}
