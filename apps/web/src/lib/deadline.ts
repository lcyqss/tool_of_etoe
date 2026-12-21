import { dateLabel, diffDays, relativeDay } from "./date";

export interface DueBadge {
  text: string;
  tone: "warn" | "soon" | "normal" | "muted";
}

/** 截止日期展示：相对今天给出逾期/今天/7 天内/具体日期，已完成的任务不再告警 */
export function dueDateBadge(
  dueDate: string | null | undefined,
  today: string,
  active = true,
): DueBadge | null {
  if (!dueDate) return null;
  if (!active) return { text: `截止 ${dateLabel(dueDate)}`, tone: "muted" };
  if (dueDate < today) return { text: `已过截止 ${diffDays(dueDate, today)} 天`, tone: "warn" };
  if (dueDate === today) return { text: "今天截止", tone: "warn" };
  const delta = diffDays(today, dueDate);
  if (delta === 1) return { text: "明天截止", tone: "soon" };
  if (delta > 1 && delta <= 7) return { text: `${relativeDay(dueDate, today)}截止`, tone: "soon" };
  return { text: `截止 ${dateLabel(dueDate)}`, tone: "normal" };
}
