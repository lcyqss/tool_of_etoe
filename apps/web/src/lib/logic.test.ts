import { describe, expect, it } from "vitest";
import { addDays, diffDays, isoWeekday, weekdayLabel } from "./date";
import { parseQuickAdd } from "./quickparse";
import { nextOccurrence, occursOn, remindLabel, repeatLabel } from "./recurrence";
import { syncLocalInstances } from "./offlineTask";
import { dueDateBadge } from "./deadline";
import { durationLabel, durationSecondsLabel } from "./duration";
import {
  DEFAULT_SAVED_VIEW_FILTERS,
  filterTasksForSavedView,
  normalizeSavedViewFilters,
  savedViewSummary,
} from "./savedView";
import type { Project, Task } from "../types";

const TODAY = "2026-12-20"; // 周日

describe("日期工具", () => {
  it("addDays / diffDays 跨月跨年", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(diffDays("2026-12-20", "2026-12-25")).toBe(5);
    expect(weekdayLabel("2026-12-20")).toBe("周日");
    expect(isoWeekday(new Date(2026, 11, 20))).toBe(7);
  });
});

describe("快速添加自然语言解析", () => {
  const projects = ["工作", "学习"];

  it("日期、时间、项目、标签、提醒提前量", () => {
    const p = parseQuickAdd("明天 9点 交周报 @工作 #汇报 提前1小时", TODAY, projects);
    expect(p).toMatchObject({
      title: "交周报",
      date: "2026-12-21",
      time: "09:00",
      project: "工作",
      tags: ["汇报"],
      remindOffsets: [-60],
    });
  });

  it("下周三 / 本周日 / N天后 / N周后 / 月底 / 跨年日期", () => {
    expect(parseQuickAdd("下周三 下午3点半 开会", TODAY).date).toBe("2026-12-23");
    expect(parseQuickAdd("下周三 下午3点半 开会", TODAY).time).toBe("15:30");
    expect(parseQuickAdd("本周日 20:00 打电话", TODAY).date).toBe("2026-12-20");
    expect(parseQuickAdd("3天后 交房租 提前30分钟", TODAY)).toMatchObject({
      date: "2026-12-23",
      remindOffsets: [-30],
    });
    expect(parseQuickAdd("2周后 复盘", TODAY).date).toBe("2027-01-03");
    expect(parseQuickAdd("月底 复盘", TODAY).date).toBe("2026-12-31");
    expect(parseQuickAdd("本月底 复盘", TODAY).date).toBe("2026-12-31");
    expect(parseQuickAdd("下月底 复盘", TODAY).date).toBe("2027-01-31");
    expect(parseQuickAdd("下个月底 复盘", TODAY).date).toBe("2027-01-31");
    expect(parseQuickAdd("1月5日 10:15 复诊", TODAY)).toMatchObject({
      date: "2027-01-05",
      time: "10:15",
    });
  });

  it("预计时长：90分钟 / 1.5小时，且不误伤时间和提前量", () => {
    const a = parseQuickAdd("写方案 90分钟", TODAY);
    expect(a.title).toBe("写方案");
    expect(a.estimateMinutes).toBe(90);
    const b = parseQuickAdd("复习 1.5小时 明天", TODAY);
    expect(b.title).toBe("复习");
    expect(b.estimateMinutes).toBe(90);
    expect(b.date).toBe("2026-12-21");
    const c = parseQuickAdd("10点30分 开会", TODAY);
    expect(c.time).toBe("10:30");
    expect(c.title).toBe("开会");
    expect(c.estimateMinutes).toBeNull();
    const d = parseQuickAdd("明天 9点 交周报 提前1小时", TODAY);
    expect(d.remindOffsets).toEqual([-60]);
    expect(d.estimateMinutes).toBeNull();
  });

  it("循环规则、优先级、不提醒、未知项目保留", () => {
    expect(parseQuickAdd("每2天 喝水", TODAY).repeat).toEqual({ kind: "daily", interval: 2 });
    expect(parseQuickAdd("每两天 喝水", TODAY).repeat).toEqual({ kind: "daily", interval: 2 });
    expect(parseQuickAdd("每周一三五 晨跑", TODAY).repeat).toEqual({ kind: "weekly", days: [1, 3, 5] });
    expect(parseQuickAdd("每月15号 交房租", TODAY).repeat).toEqual({ kind: "monthly", day: 15 });
    expect(parseQuickAdd("不提醒 买牛奶", TODAY)).toMatchObject({
      title: "买牛奶",
      remindOffsets: [],
    });
    const unknown = parseQuickAdd("@不存在 测试", TODAY, projects);
    expect(unknown.title).toBe("@不存在 测试");
    expect(unknown.project).toBeNull();
    expect(parseQuickAdd("交报告 ！！", TODAY).priority).toBe(2);
    expect(parseQuickAdd("随便看看 !低", TODAY).priority).toBe(0);
  });
});

describe("循环规则与文案", () => {
  const base: Task = {
    id: 1,
    title: "t",
    projectId: null,
    priority: 1,
    tags: [],
    checklist: [],
    subtasks: [],
    repeat: { kind: "daily", interval: 1 },
    startDate: "2026-12-01",
    dueDate: null,
    dueTime: null,
    remindAt: "09:00",
    remindOffsets: [0],
    remindMax: 3,
    estimateMinutes: null,
    pauseUntil: null,
    status: "active",
    version: 1,
    effectiveFrom: "2026-12-01",
    createdAt: "2026-12-01T00:00:00.000Z",
  };

  it("occursOn 支持每天 / 每 N 天 / 每周 / 每月月末 clamp", () => {
    expect(occursOn(base, "2026-12-02")).toBe(true);
    const every2: Task = { ...base, repeat: { kind: "daily", interval: 2 } };
    expect(occursOn(every2, "2026-12-02")).toBe(false);
    expect(occursOn(every2, "2026-12-03")).toBe(true);
    const weekly: Task = { ...base, repeat: { kind: "weekly", days: [1, 5] } };
    expect(occursOn(weekly, "2026-12-21")).toBe(true); // 周一
    expect(occursOn(weekly, "2026-12-22")).toBe(false);
    const monthly: Task = { ...base, repeat: { kind: "monthly", day: 31 } };
    expect(occursOn(monthly, "2027-02-28")).toBe(true);
    expect(occursOn(monthly, "2027-04-30")).toBe(true);
    expect(occursOn(monthly, "2027-04-29")).toBe(false);
  });

  it("nextOccurrence / repeatLabel / remindLabel", () => {
    const weekly: Task = { ...base, repeat: { kind: "weekly", days: [1, 5] } };
    expect(nextOccurrence(weekly, TODAY)).toBe("2026-12-21");
    expect(nextOccurrence(base, TODAY)).toBe(TODAY);
    expect(repeatLabel({ kind: "weekly", days: [1, 2, 3, 4, 5] })).toBe("工作日");
    expect(repeatLabel({ kind: "daily", interval: 3 })).toBe("每 3 天");
    expect(repeatLabel({ kind: "monthly", day: 15 })).toBe("每月 15 号");
    expect(remindLabel([0, -60, -15])).toBe("提前 1 小时 + 提前 15 分 + 到点");
    expect(remindLabel([])).toBe("不提醒");
  });
});

describe("离线任务本地实例合成", () => {
  const base: Task = {
    id: -900,
    title: "离线任务",
    projectId: null,
    priority: 1,
    tags: [],
    checklist: [],
    subtasks: [],
    repeat: { kind: "once" },
    startDate: TODAY,
    dueDate: null,
    dueTime: "09:00",
    remindAt: "09:00",
    remindOffsets: [0],
    remindMax: 3,
    estimateMinutes: null,
    pauseUntil: null,
    status: "active",
    version: 1,
    effectiveFrom: TODAY,
    createdAt: "2026-12-20T00:00:00.000Z",
  };

  it("新建任务只生成当天实例，重复合成幂等不重复", () => {
    const once: Task = { ...base, id: -901 };
    const first = syncLocalInstances(once, [], TODAY, "09:00");
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ taskId: -901, dueDate: TODAY, status: "pending" });
    expect(first[0].id).toBeLessThan(0);
    expect(first[0].dueAt).toBeTruthy();
    const second = syncLocalInstances(once, first, TODAY, "09:00");
    expect(second).toHaveLength(1);
    expect(second[0].id).toBe(first[0].id);
    // 别的任务的实例原样保留
    const other = { ...first[0], id: 77, taskId: 5 };
    const mixed = syncLocalInstances(once, [other, ...first], TODAY, "09:00");
    expect(mixed.some((i) => i.id === 77)).toBe(true);
    expect(mixed.filter((i) => i.taskId === -901)).toHaveLength(1);
  });

  it("循环任务补窗口内实例；已完成保留，改规则移除未完成的旧实例", () => {
    const daily: Task = { ...base, id: -902, repeat: { kind: "daily", interval: 1 }, effectiveFrom: TODAY };
    const first = syncLocalInstances(daily, [], TODAY, "09:00");
    const mine = first.filter((i) => i.taskId === -902);
    expect(mine).toHaveLength(15); // 今天 ~ 未来 14 天
    expect(mine.some((i) => i.dueDate === "2027-01-03")).toBe(true);

    const doneToday = mine.map((i) => (i.dueDate === TODAY ? { ...i, status: "done" as const } : i));
    // 起始日改到后天：今天/明天未完成的实例消失，已完成的今天实例保留
    const shifted: Task = { ...daily, startDate: addDays(TODAY, 2) };
    const next = syncLocalInstances(shifted, doneToday, TODAY, "09:00").filter((i) => i.taskId === -902);
    expect(next.some((i) => i.dueDate === TODAY && i.status === "done")).toBe(true);
    expect(next.some((i) => i.status === "pending" && i.dueDate < addDays(TODAY, 2))).toBe(false);
    expect(next.filter((i) => i.status === "pending")).toHaveLength(13);

    // 顺延过的日期（movedFrom）不再补新实例；被「只改这一次」覆盖的实例保持不动
    const moved = next.map((i) =>
      i.dueDate === addDays(TODAY, 2)
        ? { ...i, dueDate: addDays(TODAY, 3), isOverridden: true, movedFrom: [addDays(TODAY, 2)] }
        : i,
    );
    const afterMove = syncLocalInstances(shifted, moved, TODAY, "09:00").filter((i) => i.taskId === -902);
    expect(afterMove.some((i) => i.dueDate === addDays(TODAY, 2))).toBe(false);
    expect(
      afterMove.some((i) => i.dueDate === addDays(TODAY, 3) && i.isOverridden && i.status === "pending"),
    ).toBe(true);
  });
});

describe("保存的筛选视图与截止日期", () => {
  const projects: Project[] = [
    { id: 1, name: "工作", color: "#336699" },
    { id: 2, name: "学习", color: "#996633" },
  ];
  const mk = (patch: Partial<Task> & { id: number; title: string }): Task => ({
    projectId: null,
    notes: "",
    priority: 1,
    tags: [],
    checklist: [],
    subtasks: [],
    repeat: { kind: "once" },
    startDate: TODAY,
    dueDate: null,
    dueTime: null,
    remindAt: "09:00",
    remindOffsets: [0],
    remindMax: 3,
    estimateMinutes: null,
    pauseUntil: null,
    status: "active",
    version: 1,
    effectiveFrom: TODAY,
    createdAt: "2026-12-20T00:00:00.000Z",
    ...patch,
  });
  const tasks: Task[] = [
    mk({ id: 1, title: "写周报", projectId: 1, priority: 2, tags: ["汇报"], dueDate: "2026-12-20" }),
    mk({ id: 2, title: "复习英语", projectId: 2, priority: 1, tags: ["学习"], dueDate: "2026-12-22" }),
    mk({ id: 3, title: "交房租", priority: 1, dueDate: "2026-12-19" }),
    mk({ id: 4, title: "整理桌面", status: "paused" }),
  ];

  it("筛选：状态 / 项目 / 标签 / 优先级 / 截止日期 / 关键词 / 排序", () => {
    const ctx = { today: TODAY, projects };
    const overdue = filterTasksForSavedView(
      tasks,
      { ...DEFAULT_SAVED_VIEW_FILTERS, due: "overdue" },
      ctx,
    );
    expect(overdue.map((t) => t.id)).toEqual([3]);
    const dueWeek = filterTasksForSavedView(
      tasks,
      { ...DEFAULT_SAVED_VIEW_FILTERS, due: "week" },
      ctx,
    );
    expect(dueWeek.map((t) => t.id).sort()).toEqual([1, 2]);
    const todayDue = filterTasksForSavedView(
      tasks,
      { ...DEFAULT_SAVED_VIEW_FILTERS, due: "today" },
      ctx,
    );
    expect(todayDue.map((t) => t.id)).toEqual([1]);
    const noDue = filterTasksForSavedView(
      tasks,
      { ...DEFAULT_SAVED_VIEW_FILTERS, due: "none", status: "all" },
      ctx,
    );
    expect(noDue.map((t) => t.id)).toEqual([4]);

    const workHigh = filterTasksForSavedView(
      tasks,
      { ...DEFAULT_SAVED_VIEW_FILTERS, projectId: 1, minPriority: 2, tag: "#汇报" },
      ctx,
    );
    expect(workHigh.map((t) => t.id)).toEqual([1]);
    const keyword = filterTasksForSavedView(
      tasks,
      { ...DEFAULT_SAVED_VIEW_FILTERS, q: "学习" },
      ctx,
    );
    expect(keyword.map((t) => t.id)).toEqual([2]);
    const paused = filterTasksForSavedView(
      tasks,
      { ...DEFAULT_SAVED_VIEW_FILTERS, status: "paused" },
      ctx,
    );
    expect(paused.map((t) => t.id)).toEqual([4]);
    const inboxOnly = filterTasksForSavedView(
      tasks,
      { ...DEFAULT_SAVED_VIEW_FILTERS, projectId: "none", status: "all" },
      ctx,
    );
    expect(inboxOnly.map((t) => t.id).sort()).toEqual([3, 4]);
    const byDue = filterTasksForSavedView(
      tasks,
      { ...DEFAULT_SAVED_VIEW_FILTERS, sort: "due" },
      ctx,
    );
    // 默认只含进行中任务；无截止日期永远排最后
    expect(byDue.map((t) => t.id)).toEqual([3, 1, 2]);
    const byDueAll = filterTasksForSavedView(
      tasks,
      { ...DEFAULT_SAVED_VIEW_FILTERS, sort: "due", status: "all" },
      ctx,
    );
    expect(byDueAll.map((t) => t.id)).toEqual([3, 1, 2, 4]);
    const byPriority = filterTasksForSavedView(
      tasks,
      { ...DEFAULT_SAVED_VIEW_FILTERS, sort: "priority", status: "all" },
      ctx,
    );
    expect(byPriority[0].id).toBe(1);
    expect(byPriority[byPriority.length - 1].id).toBe(4);
  });

  it("视图摘要与截止日期告警", () => {
    const filters = normalizeSavedViewFilters({
      q: "  周报 ",
      projectId: 1,
      tag: " #汇报 ",
      minPriority: 2,
      due: "today",
    });
    expect(filters.q).toBe("周报");
    expect(filters.tag).toBe("汇报");
    expect(savedViewSummary(filters, projects)).toEqual([
      "关键词「周报」",
      "项目：工作",
      "#汇报",
      "高优先级",
      "今天截止",
    ]);
    expect(dueDateBadge("2026-12-19", TODAY)).toMatchObject({ text: "已过截止 1 天", tone: "warn" });
    expect(dueDateBadge("2026-12-20", TODAY)).toMatchObject({ text: "今天截止", tone: "warn" });
    expect(dueDateBadge("2026-12-21", TODAY)).toMatchObject({ text: "明天截止", tone: "soon" });
    expect(dueDateBadge("2026-12-20", TODAY, false)?.tone).toBe("muted");
    expect(dueDateBadge(null, TODAY)).toBeNull();
    expect(durationLabel(90)).toBe("1 小时 30 分钟");
    expect(durationSecondsLabel(0)).toBe("0 分钟");
    expect(durationSecondsLabel(45)).toBe("45 秒");
    expect(durationSecondsLabel(90)).toBe("2 分钟");
    expect(durationSecondsLabel(5400)).toBe("1 小时 30 分钟");
  });
});
