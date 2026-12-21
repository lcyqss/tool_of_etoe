import type { Project, SavedViewFilters, Task } from "../types";
import { addDays } from "./date";

export const DEFAULT_SAVED_VIEW_FILTERS: SavedViewFilters = {
  q: "",
  projectId: null,
  tag: "",
  minPriority: null,
  status: "active",
  due: "any",
  sort: "planned",
  desc: false,
};

export function normalizeSavedViewFilters(
  partial: Partial<SavedViewFilters> | null | undefined,
): SavedViewFilters {
  const p = partial ?? {};
  return {
    q: typeof p.q === "string" ? p.q.trim().slice(0, 60) : DEFAULT_SAVED_VIEW_FILTERS.q,
    projectId: p.projectId === undefined ? DEFAULT_SAVED_VIEW_FILTERS.projectId : p.projectId,
    tag:
      typeof p.tag === "string"
        ? p.tag.trim().replace(/^#/, "").slice(0, 12)
        : DEFAULT_SAVED_VIEW_FILTERS.tag,
    minPriority:
      p.minPriority === undefined
        ? DEFAULT_SAVED_VIEW_FILTERS.minPriority
        : p.minPriority === 0 || p.minPriority === 1 || p.minPriority === 2
          ? p.minPriority
          : null,
    status: p.status ?? DEFAULT_SAVED_VIEW_FILTERS.status,
    due: p.due ?? DEFAULT_SAVED_VIEW_FILTERS.due,
    sort: p.sort ?? DEFAULT_SAVED_VIEW_FILTERS.sort,
    desc: p.desc ?? DEFAULT_SAVED_VIEW_FILTERS.desc,
  };
}

/** 按保存的筛选条件过滤并排序任务模板（不含归档任务，日期条件基于用户今天） */
export function filterTasksForSavedView(
  tasks: Task[],
  filters: SavedViewFilters,
  ctx: { today: string; projects: Project[] },
): Task[] {
  const { today, projects } = ctx;
  const projectMap = new Map(projects.map((p) => [p.id, p.name.toLowerCase()]));
  const needle = filters.q.trim().toLowerCase();
  const tagNeedle = filters.tag.trim().replace(/^#/, "").toLowerCase();
  const weekEnd = addDays(today, 7);

  const matches = tasks.filter((task) => {
    if (task.status === "archived") return false;
    if (filters.status === "active" && task.status !== "active") return false;
    if (filters.status === "paused" && task.status !== "paused") return false;
    if (filters.projectId === "none" && task.projectId !== null) return false;
    if (typeof filters.projectId === "number" && task.projectId !== filters.projectId) return false;
    if (filters.minPriority !== null && task.priority < filters.minPriority) return false;
    if (tagNeedle && !task.tags.some((tag) => tag.toLowerCase() === tagNeedle)) return false;
    switch (filters.due) {
      case "overdue":
        if (!task.dueDate || task.dueDate >= today) return false;
        break;
      case "today":
        if (task.dueDate !== today) return false;
        break;
      case "week":
        if (!task.dueDate || task.dueDate < today || task.dueDate > weekEnd) return false;
        break;
      case "none":
        if (task.dueDate) return false;
        break;
      case "has":
        if (!task.dueDate) return false;
        break;
      default:
        break;
    }
    if (needle) {
      const projectName = task.projectId ? projectMap.get(task.projectId) ?? "" : "";
      const hit =
        task.title.toLowerCase().includes(needle) ||
        (task.notes ?? "").toLowerCase().includes(needle) ||
        task.tags.some((tag) => tag.toLowerCase().includes(needle)) ||
        projectName.includes(needle);
      if (!hit) return false;
    }
    return true;
  });

  const dir = filters.desc ? -1 : 1;
  const plannedKey = (t: Task) => `${t.startDate} ${t.dueTime ?? "99:99"}`;
  return matches.sort((a, b) => {
    let cmp = 0;
    if (filters.sort === "due") {
      if (!a.dueDate && !b.dueDate) cmp = 0;
      else if (!a.dueDate) return 1;
      else if (!b.dueDate) return -1;
      else cmp = a.dueDate.localeCompare(b.dueDate);
      if (cmp === 0) cmp = plannedKey(a).localeCompare(plannedKey(b));
    } else if (filters.sort === "priority") {
      cmp = b.priority - a.priority;
      if (cmp === 0) cmp = plannedKey(a).localeCompare(plannedKey(b));
    } else if (filters.sort === "created") {
      cmp = a.createdAt.localeCompare(b.createdAt);
    } else {
      cmp = plannedKey(a).localeCompare(plannedKey(b));
    }
    if (cmp === 0) cmp = a.id - b.id;
    if (filters.sort === "due" && (!a.dueDate || !b.dueDate)) return cmp;
    return cmp * dir;
  });
}

export function savedViewSummary(filters: SavedViewFilters, projects: Project[]): string[] {
  const parts: string[] = [];
  if (filters.q.trim()) parts.push(`关键词「${filters.q.trim()}」`);
  if (filters.projectId === "none") parts.push("收件箱");
  else if (typeof filters.projectId === "number") {
    const project = projects.find((p) => p.id === filters.projectId);
    parts.push(`项目：${project?.name ?? "已删除项目"}`);
  }
  if (filters.tag.trim()) parts.push(`#${filters.tag.trim().replace(/^#/, "")}`);
  if (filters.minPriority === 2) parts.push("高优先级");
  else if (filters.minPriority === 1) parts.push("普通及以上");
  else if (filters.minPriority === 0) parts.push("低优先级及以上");
  if (filters.status === "paused") parts.push("已暂停");
  else if (filters.status === "all") parts.push("全部状态");
  if (filters.due === "overdue") parts.push("已过截止日期");
  else if (filters.due === "today") parts.push("今天截止");
  else if (filters.due === "week") parts.push("7 天内截止");
  else if (filters.due === "none") parts.push("未设截止日期");
  else if (filters.due === "has") parts.push("有截止日期");
  return parts;
}

export function savedViewSortLabel(filters: SavedViewFilters): string {
  const base =
    filters.sort === "due"
      ? "按截止日期"
      : filters.sort === "priority"
        ? "按优先级"
        : filters.sort === "created"
          ? "按创建时间"
          : "按计划日期";
  return `${base}${filters.desc ? " ↓" : " ↑"}`;
}
