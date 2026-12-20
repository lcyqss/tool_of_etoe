export const pad2 = (n: number) => String(n).padStart(2, "0");

export function dateKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function todayKey(): string {
  return dateKey(new Date());
}

/** 当前设备（浏览器/WebView）的 IANA 时区名 */
export function deviceTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** 指定 IANA 时区里“今天”的 YYYY-MM-DD；非法时区退回设备本地日期 */
export function todayKeyInZone(tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const value = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    const y = value("year");
    const m = value("month");
    const d = value("day");
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    /* 忽略，退回本地日期 */
  }
  return todayKey();
}

export function addDays(key: string, n: number): string {
  const d = parseKey(key);
  d.setDate(d.getDate() + n);
  return dateKey(d);
}

/** b - a 的整天数，用 UTC 计算，避开时区与夏令时 */
export function diffDays(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

/** 1 = 周一 … 7 = 周日 */
export function isoWeekday(d: Date): number {
  const w = d.getDay();
  return w === 0 ? 7 : w;
}

export const WEEK_CN = ["日", "一", "二", "三", "四", "五", "六"];

export function weekdayLabel(key: string): string {
  return `周${WEEK_CN[parseKey(key).getDay()]}`;
}

/** 10月31日 周五 */
export function dateLabel(key: string): string {
  const d = parseKey(key);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${weekdayLabel(key)}`;
}

export function relativeDay(key: string, today = todayKey()): string {
  const delta = diffDays(today, key);
  if (delta === 0) return "今天";
  if (delta === 1) return "明天";
  if (delta === 2) return "后天";
  if (delta === -1) return "昨天";
  if (delta > 2 && delta < 7) return weekdayLabel(key);
  return dateLabel(key);
}

export function nowMinutes(): number {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function nowTimeLabel(): string {
  const d = new Date();
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function minutesLabel(min: number): string {
  const m = Math.max(0, Math.round(min));
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h} 小时 ${r} 分` : `${h} 小时`;
}

/** 某天某个时刻 → UTC ISO */
export function atTime(dateKeyStr: string, hhmm: string): string {
  const d = parseKey(dateKeyStr);
  const [h, m] = hhmm.split(":").map(Number);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
}

/** ISO 字符串 → 本地 HH:mm */
export function clockOf(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}
