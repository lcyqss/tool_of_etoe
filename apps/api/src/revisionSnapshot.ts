/** 任务版本快照：纯函数，供迁移回填与修订记录共用（不依赖运行时 db）。 */
import type { TaskRow } from "./db.ts";
import type { Rrule } from "./recurrence.ts";

export interface TaskSnapshot {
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
  rrule: Rrule | null;
  remindOffsets: number[];
  remindMax: number;
  estimateMinutes: number | null;
  subtasks: { title: string; done: boolean }[];
}

function parseJson<T>(raw: string | null, fallback: T): T {
  try {
    if (raw === null || raw === undefined || raw === "") return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function snapshotFromTaskRow(t: TaskRow): TaskSnapshot {
  const tags = parseJson<unknown>(t.tags, []);
  const checklist = parseJson<unknown>(t.checklist, []);
  const offsets = parseJson<unknown>(t.remind_offsets, []);
  const rrule = parseJson<Rrule | null>(t.rrule, null);
  return {
    title: t.title,
    projectId: t.project_id ?? null,
    notes: t.notes ?? "",
    priority: t.priority,
    tags: Array.isArray(tags) ? tags.filter((x): x is string => typeof x === "string") : [],
    checklist: Array.isArray(checklist)
      ? checklist
          .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
          .map((x) => ({ text: String(x.text ?? ""), done: x.done === true }))
      : [],
    kind: t.kind,
    startDate: t.start_date,
    dueDate: t.due_date ?? null,
    dueTime: t.due_time ?? null,
    remindAt: t.remind_at ?? null,
    rrule: rrule && typeof rrule === "object" ? rrule : null,
    remindOffsets: Array.isArray(offsets) ? offsets.filter((x): x is number => typeof x === "number") : [],
    remindMax: t.remind_max,
    estimateMinutes: t.estimate_minutes ?? null,
    subtasks: [],
  };
}

export function snapshotFromJson(raw: string, fallback: TaskSnapshot): TaskSnapshot {
  try {
    const parsed = JSON.parse(raw) as Partial<TaskSnapshot>;
    if (!parsed || typeof parsed !== "object") return fallback;
    return {
      title: typeof parsed.title === "string" ? parsed.title : fallback.title,
      projectId: typeof parsed.projectId === "number" ? parsed.projectId : null,
      notes: typeof parsed.notes === "string" ? parsed.notes : fallback.notes,
      priority: typeof parsed.priority === "number" ? parsed.priority : fallback.priority,
      tags: Array.isArray(parsed.tags) ? parsed.tags.filter((x): x is string => typeof x === "string") : fallback.tags,
      checklist: Array.isArray(parsed.checklist)
        ? (parsed.checklist as unknown[])
            .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
            .map((x) => ({ text: String(x.text ?? ""), done: x.done === true }))
        : fallback.checklist,
      kind: parsed.kind === "recurring" ? "recurring" : "once",
      startDate: typeof parsed.startDate === "string" ? parsed.startDate : fallback.startDate,
      dueDate:
        typeof parsed.dueDate === "string"
          ? parsed.dueDate
          : parsed.dueDate === null
            ? null
            : fallback.dueDate,
      dueTime: parsed.dueTime === null ? null : typeof parsed.dueTime === "string" ? parsed.dueTime : fallback.dueTime,
      remindAt: parsed.remindAt === null ? null : typeof parsed.remindAt === "string" ? parsed.remindAt : fallback.remindAt,
      rrule: parsed.rrule && typeof parsed.rrule === "object" ? (parsed.rrule as Rrule) : null,
      remindOffsets: Array.isArray(parsed.remindOffsets)
        ? parsed.remindOffsets.filter((x): x is number => typeof x === "number")
        : fallback.remindOffsets,
      remindMax: typeof parsed.remindMax === "number" ? parsed.remindMax : fallback.remindMax,
      estimateMinutes:
        typeof parsed.estimateMinutes === "number"
          ? parsed.estimateMinutes
          : parsed.estimateMinutes === null
            ? null
            : fallback.estimateMinutes,
      subtasks: Array.isArray(parsed.subtasks)
        ? (parsed.subtasks as unknown[])
            .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
            .map((x) => ({ title: String(x.title ?? ""), done: x.done === true }))
            .filter((x) => x.title)
        : fallback.subtasks,
    };
  } catch {
    return fallback;
  }
}

const FIELD_LABELS: { key: keyof TaskSnapshot; label: string }[] = [
  { key: "title", label: "标题" },
  { key: "projectId", label: "项目" },
  { key: "notes", label: "备注" },
  { key: "priority", label: "优先级" },
  { key: "tags", label: "标签" },
  { key: "checklist", label: "清单" },
  { key: "kind", label: "循环规则" },
  { key: "rrule", label: "循环规则" },
  { key: "startDate", label: "计划日期" },
  { key: "dueDate", label: "截止日期" },
  { key: "dueTime", label: "时间" },
  { key: "remindAt", label: "提醒时刻" },
  { key: "remindOffsets", label: "提醒提前量" },
  { key: "remindMax", label: "每日提醒次数" },
  { key: "estimateMinutes", label: "预计时长" },
  { key: "subtasks", label: "子任务" },
];

export function changedFieldLabels(before: TaskSnapshot, after: TaskSnapshot): string[] {
  const labels: string[] = [];
  for (const { key, label } of FIELD_LABELS) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key]) && !labels.includes(label)) {
      labels.push(label);
    }
  }
  return labels;
}
