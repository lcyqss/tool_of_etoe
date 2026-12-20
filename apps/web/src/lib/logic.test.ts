import { describe, expect, it } from "vitest";
import { addDays, diffDays, isoWeekday, weekdayLabel } from "./date";
import { parseQuickAdd } from "./quickparse";
import { nextOccurrence, occursOn, remindLabel, repeatLabel } from "./recurrence";
import type { Task } from "../types";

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
    repeat: { kind: "daily", interval: 1 },
    startDate: "2026-12-01",
    dueTime: null,
    remindAt: "09:00",
    remindOffsets: [0],
    remindMax: 3,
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
