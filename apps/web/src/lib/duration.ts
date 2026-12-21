/** 分钟数转中文时长：30 → 30 分钟，90 → 1 小时 30 分钟 */
export function durationLabel(minutes: number | null | undefined): string {
  if (!minutes || minutes <= 0) return "";
  if (minutes < 60) return `${minutes} 分钟`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

/** 秒数转中文时长：用于专注统计（不足 1 分钟按秒，否则四舍五入到分钟） */
export function durationSecondsLabel(seconds: number | null | undefined): string {
  const s = Math.max(0, Math.round(seconds ?? 0));
  if (s <= 0) return "0 分钟";
  if (s < 60) return `${s} 秒`;
  return durationLabel(Math.round(s / 60)) || "0 分钟";
}
