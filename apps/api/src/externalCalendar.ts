/** 外部 ICS 日历订阅：安全抓取、VEVENT 解析与按区间展开（只读聚合）。 */
import { lookup } from "node:dns/promises";
import net from "node:net";
import { addDays, diffDays, isoWeekday, localDate, localTime, zonedToUtc } from "./time.ts";

export interface ParsedRRule {
  freq: "daily" | "weekly" | "monthly";
  interval: number;
  count?: number;
  untilDate?: string;
  untilUtc?: string;
  byDay?: number[];
  byMonthDay?: number;
}

export interface ExternalEventDef {
  uid: string;
  title: string;
  location: string;
  description: string;
  allDay: boolean;
  /** 定时事件：首次开始的 UTC ISO（仅非循环直接使用）；循环用 startDate + startTime + timezone 计算 */
  startUtc: string | null;
  endUtc: string | null;
  startDate: string;
  startTime: string | null;
  endDateExclusive: string | null;
  durationMs: number;
  timezone: string;
  rrule: ParsedRRule | null;
  exdates: string[];
}

export interface ExternalEventSegment {
  key: string;
  calendarId: number;
  calendarName: string;
  color: string;
  uid: string;
  title: string;
  location: string;
  description: string;
  allDay: boolean;
  date: string;
  startTime: string | null;
  endTime: string | null;
}

export interface ExternalCalendarLike {
  id: number;
  name: string;
  color: string;
  events: string;
}

export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const p = ip.split(".").map(Number);
    if (p.length !== 4 || p.some((x) => !Number.isFinite(x))) return false;
    if (p[0] === 10 || p[0] === 127 || p[0] === 0) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    if (p[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    if (s === "::1" || s === "::") return true;
    if (s.startsWith("fc") || s.startsWith("fd") || s.startsWith("fe80")) return true;
    if (s.startsWith("::ffff:")) {
      const mapped = s.slice(7);
      if (mapped.startsWith("127.") || mapped.startsWith("10.")) return true;
      if (mapped.startsWith("192.168.")) return true;
      const m = /^172\.(\d+)\./.exec(mapped);
      if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
    }
    return false;
  }
  return false;
}

export function parseFeedUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("日历地址格式不对");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("只支持 http/https 日历地址");
  }
  if (url.username || url.password) {
    throw new Error("日历地址不支持内嵌用户名密码，请使用带令牌的订阅 URL");
  }
  if (!url.hostname) throw new Error("日历地址缺少域名");
  return url;
}

export async function assertPublicFeedUrl(url: URL, allowPrivate: boolean): Promise<void> {
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const localName = host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local");
  if (localName && !allowPrivate) throw new Error("不支持抓取本机或内网地址");
  if (net.isIP(host)) {
    if (!allowPrivate && isPrivateIp(host)) throw new Error("不支持抓取内网地址");
    return;
  }
  let addrs: { address: string }[];
  try {
    addrs = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error("无法解析日历地址的域名");
  }
  if (!addrs.length) throw new Error("无法解析日历地址的域名");
  if (!allowPrivate && addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error("不支持抓取内网地址");
  }
}

const MAX_ICS_BYTES = 2_000_000;

export async function fetchIcsText(
  rawUrl: string,
  opts: { allowPrivate?: boolean } = {},
): Promise<{ text: string; status: number; finalUrl: string }> {
  const allowPrivate = opts.allowPrivate ?? process.env.ETOE_CALENDAR_ALLOW_PRIVATE === "1";
  let current = parseFeedUrl(rawUrl);
  for (let redirects = 0; redirects <= 3; redirects++) {
    await assertPublicFeedUrl(current, allowPrivate);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let res: Response;
    try {
      res = await fetch(current.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          Accept: "text/calendar, text/plain;q=0.8, */*;q=0.5",
          "User-Agent": "eToe-Calendar/0.1",
        },
      });
    } catch (err) {
      clearTimeout(timer);
      if (controller.signal.aborted) throw new Error("获取外部日历超时（8 秒）");
      throw new Error(`获取外部日历失败：${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get("location");
        if (!loc) throw new Error("日历地址重定向缺少 Location");
        current = parseFeedUrl(new URL(loc, current).toString());
        continue;
      }
      if (!res.ok) throw new Error(`外部日历返回 HTTP ${res.status}`);
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > MAX_ICS_BYTES) throw new Error("外部日历内容超过 2MB 上限");
      const chunks: Uint8Array[] = [];
      let total = 0;
      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.length;
          if (total > MAX_ICS_BYTES) {
            try {
              await reader.cancel();
            } catch {
              /* 忽略 */
            }
            throw new Error("外部日历内容超过 2MB 上限");
          }
          chunks.push(value);
        }
      } else {
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.length > MAX_ICS_BYTES) throw new Error("外部日历内容超过 2MB 上限");
        chunks.push(buf);
      }
      const text = new TextDecoder("utf-8").decode(Buffer.concat(chunks as unknown as Uint8Array[]));
      if (!/BEGIN:VCALENDAR/i.test(text)) {
        throw new Error("这不是有效的 ICS 日历（缺少 VCALENDAR）");
      }
      return { text, status: res.status, finalUrl: current.toString() };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("日历地址重定向次数过多（最多 3 次）");
}

/* ---------- ICS 解析 ---------- */

function unfoldIcs(text: string): string[] {
  const raw = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of raw) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else {
      out.push(line);
    }
  }
  return out;
}

interface IcsProp {
  name: string;
  params: Record<string, string>;
  value: string;
}

function parseProp(line: string): IcsProp | null {
  const idx = line.indexOf(":");
  if (idx <= 0) return null;
  const left = line.slice(0, idx);
  const value = line.slice(idx + 1);
  const parts = left.split(";");
  const name = parts[0].trim().toUpperCase();
  const params: Record<string, string> = {};
  for (const p of parts.slice(1)) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).trim().toUpperCase()] = p.slice(eq + 1).trim().replace(/^"|"$/g, "");
  }
  return { name, params, value };
}

function unescapeIcs(v: string): string {
  return v
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
    .trim();
}

function validTimezoneOr(tz: string, fallback: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return fallback;
  }
}

interface ParsedDate {
  date: string;
  time: string | null;
  allDay: boolean;
  utc: string | null;
  timezone: string;
}

function parseIcsDate(value: string, params: Record<string, string>, fallbackTz: string): ParsedDate | null {
  const v = value.trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (m) {
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    return { date, time: null, allDay: true, utc: null, timezone: fallbackTz };
  }
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v);
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const time = `${m[4]}:${m[5]}`;
  if (m[7]) {
    const iso = new Date(
      Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0)),
    ).toISOString();
    return { date, time, allDay: false, utc: iso, timezone: "UTC" };
  }
  const timezone = validTimezoneOr(params.TZID || fallbackTz, fallbackTz);
  return { date, time, allDay: false, utc: zonedToUtc(date, time, timezone), timezone };
}

function parseDurationMs(v: string): number {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(v.trim());
  if (!m) return 0;
  const days = Number(m[2] ?? 0) + Number(m[1] ?? 0) * 7;
  return (
    days * 86_400_000 +
    Number(m[3] ?? 0) * 3_600_000 +
    Number(m[4] ?? 0) * 60_000 +
    Number(m[5] ?? 0) * 1000
  );
}

const WEEKDAY_MAP: Record<string, number> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };

function parseRRule(value: string, start: ParsedDate, fallbackTz: string): ParsedRRule | null {
  const parts: Record<string, string> = {};
  for (const seg of value.trim().split(";")) {
    const eq = seg.indexOf("=");
    if (eq > 0) parts[seg.slice(0, eq).toUpperCase()] = seg.slice(eq + 1).toUpperCase();
  }
  const freqRaw = parts.FREQ;
  const freq = freqRaw === "DAILY" ? "daily" : freqRaw === "WEEKLY" ? "weekly" : freqRaw === "MONTHLY" ? "monthly" : null;
  if (!freq) return null;
  const interval = Math.min(366, Math.max(1, Math.floor(Number(parts.INTERVAL ?? 1)) || 1));
  const out: ParsedRRule = { freq, interval };
  if (parts.COUNT) {
    const n = Number(parts.COUNT);
    if (Number.isFinite(n) && n > 0) out.count = Math.min(1000, Math.floor(n));
  }
  if (parts.UNTIL) {
    const parsed = parseIcsDate(parts.UNTIL, {}, start.timezone || fallbackTz);
    if (parsed) {
      if (parsed.allDay) out.untilDate = parsed.date;
      else if (parsed.utc) out.untilUtc = parsed.utc;
    }
  }
  if (parts.BYDAY) {
    const days = parts.BYDAY.split(",")
      .map((x) => WEEKDAY_MAP[x.replace(/^[+-]?\d+/, "")])
      .filter((x): x is number => !!x);
    if (days.length) out.byDay = [...new Set(days)].sort((a, b) => a - b);
  }
  if (parts.BYMONTHDAY) {
    const d = Number(parts.BYMONTHDAY.split(",")[0]);
    if (Number.isInteger(d) && d >= 1 && d <= 31) out.byMonthDay = d;
  }
  return out;
}

export function parseIcsEvents(text: string, fallbackTz = "UTC"): ExternalEventDef[] {
  const lines = unfoldIcs(text);
  const blocks: IcsProp[][] = [];
  let cur: IcsProp[] | null = null;
  let depth = 0;
  for (const line of lines) {
    const upper = line.trim().toUpperCase();
    if (upper === "BEGIN:VEVENT") {
      cur = [];
      depth = 1;
      continue;
    }
    if (upper === "END:VEVENT") {
      if (cur) blocks.push(cur);
      cur = null;
      depth = 0;
      continue;
    }
    if (cur) {
      if (upper.startsWith("BEGIN:")) depth++;
      else if (upper.startsWith("END:")) depth--;
      else {
        const p = parseProp(line);
        if (p) cur.push(p);
      }
    }
  }

  const out: ExternalEventDef[] = [];
  let seq = 0;
  for (const props of blocks) {
    const get = (name: string) => props.find((p) => p.name === name);
    const getAll = (name: string) => props.filter((p) => p.name === name);
    if ((get("STATUS")?.value ?? "").trim().toUpperCase() === "CANCELLED") continue;
    const startProp = get("DTSTART");
    if (!startProp) continue;
    const start = parseIcsDate(startProp.value, startProp.params, fallbackTz);
    if (!start) continue;
    const endProp = get("DTEND");
    const endParsed = endProp ? parseIcsDate(endProp.value, endProp.params, start.timezone || fallbackTz) : null;
    const durationMsProp = get("DURATION") ? parseDurationMs(get("DURATION")!.value) : 0;
    const title = unescapeIcs(get("SUMMARY")?.value ?? "") || "(无标题)";
    const location = unescapeIcs(get("LOCATION")?.value ?? "").slice(0, 200);
    const description = unescapeIcs(get("DESCRIPTION")?.value ?? "").slice(0, 1000);
    const uid = (get("UID")?.value ?? "").trim() || `event-${seq++}`;
    const rruleProp = get("RRULE");
    const rrule = rruleProp ? parseRRule(rruleProp.value, start, fallbackTz) : null;
    const exdates: string[] = [];
    for (const ex of getAll("EXDATE")) {
      for (const raw of ex.value.split(",")) {
        const parsed = parseIcsDate(raw, ex.params, start.timezone || fallbackTz);
        if (parsed) exdates.push(parsed.date);
      }
    }
    if (start.allDay) {
      let endExclusive = endParsed?.date ?? "";
      if (durationMsProp > 0) endExclusive = addDays(start.date, Math.max(1, Math.round(durationMsProp / 86_400_000)));
      if (!endExclusive || endExclusive <= start.date) endExclusive = addDays(start.date, 1);
      out.push({
        uid,
        title,
        location,
        description,
        allDay: true,
        startUtc: null,
        endUtc: null,
        startDate: start.date,
        startTime: null,
        endDateExclusive: endExclusive,
        durationMs: 0,
        timezone: fallbackTz,
        rrule,
        exdates,
      });
      continue;
    }
    const startMs = Date.parse(start.utc!);
    let endMs = endParsed?.utc ? Date.parse(endParsed.utc) : NaN;
    if (!Number.isFinite(endMs)) endMs = startMs + (durationMsProp > 0 ? durationMsProp : 3_600_000);
    if (endMs <= startMs) endMs = startMs + 3_600_000;
    out.push({
      uid,
      title,
      location,
      description,
      allDay: false,
      startUtc: start.utc,
      endUtc: new Date(endMs).toISOString(),
      startDate: start.date,
      startTime: start.time!,
      endDateExclusive: null,
      durationMs: Math.max(60_000, endMs - startMs),
      timezone: start.timezone,
      rrule,
      exdates,
    });
    if (out.length >= 5000) break;
  }
  return out;
}

/* ---------- 区间展开 ---------- */

function plusOneMinute(clock: string): string {
  const [h, m] = clock.split(":").map(Number);
  const total = (h * 60 + m + 1) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function expandTimedRange(
  calendar: ExternalCalendarLike,
  def: ExternalEventDef,
  startUtc: string,
  endUtc: string,
  userTz: string,
  from: string,
  to: string,
  occKey: string,
  out: ExternalEventSegment[],
): void {
  const s = new Date(startUtc);
  const e = new Date(endUtc);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return;
  const sDate = localDate(userTz, s);
  const sTime = localTime(userTz, s);
  const eDate = localDate(userTz, e);
  const eTime = localTime(userTz, e);
  let endDate = eDate;
  let endClock = eTime;
  if (endClock === "00:00" && endDate > sDate) {
    endDate = addDays(endDate, -1);
    endClock = "24:00";
  } else if (endDate === sDate && endClock === sTime) {
    endClock = plusOneMinute(sTime);
    if (endClock === "00:00") {
      endDate = addDays(sDate, 1);
      endClock = "24:00";
    }
  }
  if (endDate < from || sDate > to) return;
  const startDay = sDate < from ? from : sDate;
  const lastDay = endDate > to ? to : endDate;
  for (let d = startDay; d <= lastDay; d = addDays(d, 1)) {
    let segStart = d === sDate ? sTime : "00:00";
    let segEnd = d === endDate ? endClock : "24:00";
    if (segStart === segEnd) segEnd = plusOneMinute(segStart);
    if (segStart === "00:00" && segEnd === "00:00") continue;
    out.push({
      key: `${calendar.id}:${def.uid}:${occKey}:${d}`,
      calendarId: calendar.id,
      calendarName: calendar.name,
      color: calendar.color,
      uid: def.uid,
      title: def.title,
      location: def.location,
      description: def.description,
      allDay: false,
      date: d,
      startTime: segStart,
      endTime: segEnd,
    });
    if (out.length >= 4000) return;
  }
}

function expandAllDayOccurrence(
  calendar: ExternalCalendarLike,
  def: ExternalEventDef,
  occDate: string,
  userTz: string,
  from: string,
  to: string,
  out: ExternalEventSegment[],
): void {
  const days = Math.max(1, diffDays(def.startDate, def.endDateExclusive ?? addDays(def.startDate, 1)));
  const last = addDays(occDate, days - 1);
  if (last < from || occDate > to) return;
  const start = occDate < from ? from : occDate;
  const end = last > to ? to : last;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    out.push({
      key: `${calendar.id}:${def.uid}:${occDate}:${d}`,
      calendarId: calendar.id,
      calendarName: calendar.name,
      color: calendar.color,
      uid: def.uid,
      title: def.title,
      location: def.location,
      description: def.description,
      allDay: true,
      date: d,
      startTime: null,
      endTime: null,
    });
    if (out.length >= 4000) return;
  }
}

function occursOnRRule(def: ExternalEventDef, rrule: ParsedRRule, date: string): boolean {
  const start = def.startDate;
  if (date < start) return false;
  if (rrule.freq === "daily") {
    return diffDays(start, date) % rrule.interval === 0;
  }
  if (rrule.freq === "weekly") {
    const days = diffDays(start, date);
    if (days < 0) return false;
    const weekDiff = Math.floor(days / 7);
    if (weekDiff % rrule.interval !== 0) return false;
    const wd = isoWeekday(date);
    return rrule.byDay?.length ? rrule.byDay.includes(wd) : wd === isoWeekday(start);
  }
  // monthly
  const [sy, sm, sd] = start.split("-").map(Number);
  const [y, m, d] = date.split("-").map(Number);
  const months = (y - sy) * 12 + (m - sm);
  if (months < 0 || months % rrule.interval !== 0) return false;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const want = Math.min(rrule.byMonthDay ?? sd, lastDay);
  return d === want;
}

export function expandExternalCalendarEvents(
  calendars: ExternalCalendarLike[],
  from: string,
  to: string,
  userTz: string,
): ExternalEventSegment[] {
  const out: ExternalEventSegment[] = [];
  for (const calendar of calendars) {
    let defs: ExternalEventDef[];
    try {
      const parsed = JSON.parse(calendar.events || "[]");
      defs = Array.isArray(parsed) ? (parsed as ExternalEventDef[]) : [];
    } catch {
      defs = [];
    }
    for (const def of defs) {
      if (!def || typeof def.title !== "string") continue;
      const exset = new Set(def.exdates ?? []);
      if (!def.rrule) {
        if (def.allDay) {
          if (!exset.has(def.startDate)) {
            expandAllDayOccurrence(calendar, def, def.startDate, userTz, from, to, out);
          }
        } else if (def.startUtc && def.endUtc) {
          expandTimedRange(
            calendar,
            def,
            def.startUtc,
            def.endUtc,
            userTz,
            from,
            to,
            def.startDate,
            out,
          );
        }
        continue;
      }
      const rrule = def.rrule;
      const start = def.startDate;
      const untilDate = rrule.untilDate;
      const untilMs = rrule.untilUtc ? Date.parse(rrule.untilUtc) : NaN;
      let seen = 0;
      const maxIterations = 20_000;
      let iterations = 0;
      // 从开始日逐日推进；只展开到区间结束（或 UNTIL），同时遵守 COUNT
      for (let d = start; d <= to; d = addDays(d, 1)) {
        if (++iterations > maxIterations) break;
        if (untilDate && d > untilDate) break;
        if (!occursOnRRule(def, rrule, d)) continue;
        let occStartUtc: string | null = null;
        if (!def.allDay) {
          occStartUtc =
            def.timezone === "UTC"
              ? `${d}T${def.startTime ?? "00:00"}:00.000Z`
              : zonedToUtc(d, def.startTime ?? "00:00", def.timezone);
          if (Number.isFinite(untilMs) && Date.parse(occStartUtc) > untilMs) break;
        }
        seen++;
        if (rrule.count && seen > rrule.count) break;
        if (exset.has(d)) continue;
        if (def.allDay) {
          expandAllDayOccurrence(calendar, def, d, userTz, from, to, out);
        } else if (occStartUtc) {
          const occEndUtc = new Date(Date.parse(occStartUtc) + (def.durationMs || 3_600_000)).toISOString();
          expandTimedRange(calendar, def, occStartUtc, occEndUtc, userTz, from, to, d, out);
        }
        if (out.length >= 4000) break;
      }
    }
    if (out.length >= 4000) break;
  }
  return out
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        Number(b.allDay) - Number(a.allDay) ||
        (a.startTime ?? "00:00").localeCompare(b.startTime ?? "00:00") ||
        a.title.localeCompare(b.title),
    )
    .slice(0, 4000);
}
