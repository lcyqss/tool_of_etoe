export interface FocusOpenDetail {
  taskId?: number | null;
  autoStart?: boolean;
  mode?: "pomodoro" | "stopwatch";
  targetMinutes?: number;
}

export const FOCUS_OPEN_EVENT = "etoe:focus-open";
export const FOCUS_RECORDED_EVENT = "etoe:focus-recorded";

/** 从任务行 / 任务抽屉 / 每日规划打开专注计时器，可选立即开始番茄钟 */
export function openFocusTimer(detail: FocusOpenDetail): void {
  window.dispatchEvent(new CustomEvent<FocusOpenDetail>(FOCUS_OPEN_EVENT, { detail }));
}

/** 专注记录保存后通知关注页（每日规划 / 日终收尾）刷新今日统计 */
export function notifyFocusRecorded(): void {
  window.dispatchEvent(new Event(FOCUS_RECORDED_EVENT));
}
