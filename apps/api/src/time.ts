/** 时区与日期工具。全部按 UTC 存，按用户时区算"本地日期"。 */

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour12: false,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

function parts(tz: string, at: Date): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of fmt(tz).formatToParts(at)) out[p.type] = p.value;
  return out;
}

/** 某时刻在该时区的偏移（分钟，东八区 = 480） */
export function offsetMinutes(tz: string, at: Date): number {
  const p = parts(tz, at);
  const asUTC = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second),
  );
  return Math.round((asUTC - at.getTime()) / 60_000);
}

/** "2026-10-31" + "08:00" + 时区 → UTC ISO */
export function zonedToUtc(date: string, hhmm: string, tz: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  const naive = Date.UTC(y, m - 1, d, h, mi, 0);
  let ts = naive;
  // 两轮足够（跨夏令时的边界也能收敛）
  for (let i = 0; i < 2; i++) {
    ts = naive - offsetMinutes(tz, new Date(ts)) * 60_000;
  }
  return new Date(ts).toISOString();
}

export function localDate(tz: string, at: Date = new Date()): string {
  const p = parts(tz, at);
  return `${p.year}-${p.month}-${p.day}`;
}

export function localTime(tz: string, at: Date = new Date()): string {
  const p = parts(tz, at);
  return `${p.hour}:${p.minute}`;
}

export function addDays(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}

export function diffDays(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

export function isoWeekday(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return w === 0 ? 7 : w;
}

export function nowIso(): string {
  return new Date().toISOString();
}
