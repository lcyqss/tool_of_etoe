/**
 * CalDAV 双向同步第一阶段：
 * - Basic 鉴权：用户名 + 带 read/write scope 的个人 API 令牌
 * - 发现：principal → calendar-home-set → 两个日历集合（任务 VTODO / 日程 VEVENT）
 * - 读写：PROPFIND / REPORT（calendar-query、calendar-multiget、sync-collection）/ GET / PUT / DELETE
 * - 同步：按用户 planVersion 惰性对比资源快照生成 change log，sync-token 支持增量同步与删除通知
 * - 任务集合（VTODO）映射任务标题/备注/优先级/标签/截止日期时刻/循环规则/完成归档
 * - 日程集合（VEVENT）映射时间块标题/备注/起止时间（24 小时内）
 */
import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  db,
  bumpPlan,
  planVersion,
  type TaskRow,
  type UserRow,
} from "./db.ts";
import { hashToken } from "./auth.ts";
import { ApiError, icsEscape } from "./domain.ts";
import { tokenScopesList } from "./tokens.ts";
import { materialize } from "./materialize.ts";
import { recordTaskRevision } from "./revisions.ts";
import { dispatchWebhookEvent } from "./webhooks.ts";
import { validateRrule, type Rrule } from "./recurrence.ts";
import { addDays, isoWeekday, localDate, localTime, nowIso, zonedToUtc } from "./time.ts";

const CALDAV_ROOT = "/api/v1/caldav";
const DAV_HEADER = "1, 2, 3, calendar-access, sync-collection";
const ALLOW_HEADER = "OPTIONS, GET, HEAD, PROPFIND, REPORT, PUT, DELETE, PROPPATCH, MKCOL, MKCALENDAR";
const SYNC_PREFIX = "http://etoe.pidexe.eu.org/ns/sync/";
const MAX_SYNC_REVS = 1000;

type Collection = "tasks" | "events";

interface LinkRow {
  id: number;
  user_id: number;
  collection: Collection;
  resource: string;
  uid: string;
  entity_id: number;
  created_at: string;
}

interface BlockRow {
  id: number;
  user_id: number;
  title: string;
  notes: string | null;
  date: string;
  start_time: string;
  end_time: string;
  project_id: number | null;
  task_id: number | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface CalDavStateRow {
  user_id: number;
  collection: Collection;
  plan_version: number;
  sync_rev: number;
  snapshot: string;
  updated_at: string;
}

interface RenderedResource {
  resource: string;
  uid: string;
  entityId: number;
  etag: string;
  ics: string;
  updatedAt: string;
}

interface IcsProp {
  name: string;
  params: Record<string, string>;
  value: string;
}

interface ParsedTask {
  uid: string;
  title: string;
  notes: string;
  priority: number;
  tags: string[];
  startDate: string;
  dueTime: string | null;
  rrule: Rrule | null;
  status: string;
  hasProject: boolean;
  projectId: number | null;
  hasChecklist: boolean;
  checklist: { text: string; done: boolean }[];
  hasSubtasks: boolean;
  subtasks: { title: string; done: boolean }[];
  hasRemindOffsets: boolean;
  remindOffsets: number[];
  hasRemindMax: boolean;
  remindMax: number;
  hasRemindAt: boolean;
  remindAt: string | null;
  hasPauseUntil: boolean;
  pauseUntil: string | null;
}

interface ParsedBlock {
  uid: string;
  title: string;
  notes: string;
  date: string;
  startTime: string;
  endTime: string;
  status: string;
}

/* ---------- 通用工具 ---------- */

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function icsUtc(iso: string): string {
  return iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function etagOf(ics: string): string {
  return `"${createHash("sha256").update(ics).digest("hex").slice(0, 24)}"`;
}

function xml(s: string): string {
  // 只用于元素文本内容（不用于属性），引号保留原样，ETag 等值更直观
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function xmlUnescape(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function icsUnescape(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch !== "\\" || i + 1 >= s.length) {
      out += ch;
      continue;
    }
    const next = s[++i];
    if (next === "n" || next === "N") out += "\n";
    else if (next === "," || next === ";" || next === "\\") out += next;
    else out += next;
  }
  return out;
}

function validZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/* ---------- 鉴权 ---------- */

function unauthorized(reply: FastifyReply): void {
  reply.header("WWW-Authenticate", 'Basic realm="eToe CalDAV", charset="UTF-8"');
  reply.code(401).type("text/plain; charset=utf-8").send("Unauthorized");
}

function authenticateCalDav(req: FastifyRequest, reply: FastifyReply, needWrite: boolean): UserRow | null {
  const header = req.headers.authorization ?? "";
  let token = "";
  let basicUser: string | null = null;
  if (header.startsWith("Basic ")) {
    try {
      const decoded = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
      const idx = decoded.indexOf(":");
      if (idx < 0) {
        unauthorized(reply);
        return null;
      }
      basicUser = decoded.slice(0, idx);
      token = decoded.slice(idx + 1);
    } catch {
      unauthorized(reply);
      return null;
    }
  } else if (header.startsWith("Bearer ")) {
    token = header.slice(7).trim();
  }
  if (!token) {
    unauthorized(reply);
    return null;
  }
  const row = db
    .prepare(
      `SELECT u.*, t.id AS api_token_id, t.last_used_at AS api_token_last_used_at,
              t.scopes AS api_token_scopes
         FROM api_token t JOIN user u ON u.id = t.user_id
        WHERE t.token_hash = ? AND t.kind = 'api' AND t.revoked_at IS NULL
          AND (t.expires_at IS NULL OR t.expires_at > ?)`,
    )
    .get(hashToken(token), nowIso()) as unknown as
    | (UserRow & {
        api_token_id: number;
        api_token_last_used_at: string | null;
        api_token_scopes: string | null;
      })
    | undefined;
  if (!row || (basicUser !== null && row.username.toLowerCase() !== basicUser.toLowerCase())) {
    unauthorized(reply);
    return null;
  }
  if (row.status !== "active") {
    reply.code(403).type("text/plain; charset=utf-8").send("Account disabled");
    return null;
  }
  const scopes = tokenScopesList(row.api_token_scopes);
  if (!scopes.includes(needWrite ? "write" : "read")) {
    reply.code(403).type("text/plain; charset=utf-8").send("Insufficient token scope");
    return null;
  }
  const now = Date.now();
  if (!row.api_token_last_used_at || now - Date.parse(row.api_token_last_used_at) > 60_000) {
    db.prepare("UPDATE api_token SET last_used_at = ? WHERE id = ?").run(
      new Date(now).toISOString(),
      row.api_token_id,
    );
  }
  return row;
}

/* ---------- 路径与 href ---------- */

function principalHref(user: UserRow): string {
  return `${CALDAV_ROOT}/principals/${encodeURIComponent(user.username)}/`;
}

function homeHref(user: UserRow): string {
  return `${CALDAV_ROOT}/calendars/${encodeURIComponent(user.username)}/`;
}

function collectionHref(user: UserRow, collection: Collection): string {
  return `${homeHref(user)}${collection}/`;
}

function resourceHref(user: UserRow, collection: Collection, resource: string): string {
  return `${collectionHref(user, collection)}${encodeURIComponent(resource)}`;
}

function pathSegments(req: FastifyRequest): string[] {
  const raw = String(req.url ?? "/").split("?")[0];
  let rest = raw.startsWith(CALDAV_ROOT) ? raw.slice(CALDAV_ROOT.length) : raw;
  if (!rest.startsWith("/")) rest = "/" + rest;
  return rest
    .split("/")
    .filter(Boolean)
    .map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });
}

function responseXml(href: string, props: string): string {
  return `<D:response><D:href>${xml(href)}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
}

function multiStatusXml(responses: string[], extra = ""): string {
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n` +
    `<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/">` +
    responses.join("") +
    extra +
    `</D:multistatus>`
  );
}

function sendXml(reply: FastifyReply, body: string, status = 207): FastifyReply {
  reply.header("DAV", DAV_HEADER);
  reply.code(status).type("application/xml; charset=utf-8").send(body);
  return reply;
}

/* ---------- 权限集合名与 UID ---------- */

function canonicalResource(collection: Collection, id: number): string {
  return collection === "tasks" ? `task-${id}.ics` : `block-${id}.ics`;
}

function canonicalUid(collection: Collection, id: number): string {
  return collection === "tasks" ? `etoe-task-${id}@etoe` : `etoe-block-${id}@etoe`;
}

function parseSyncToken(raw: string, collection: Collection): number | null {
  const s = raw.trim();
  if (!s.startsWith(SYNC_PREFIX + collection + "/")) return null;
  const tail = s.slice((SYNC_PREFIX + collection + "/").length);
  if (!/^\d+$/.test(tail)) return null;
  return Number(tail);
}

function syncTokenOf(collection: Collection, rev: number): string {
  return `${SYNC_PREFIX}${collection}/${rev}`;
}

/* ---------- iCalendar 生成 ---------- */

function rruleValue(r: Rrule, timed: boolean, clock: string, tz: string): string {
  const parts = [`FREQ=${r.type.toUpperCase()}`];
  if (r.interval && r.interval > 1) parts.push(`INTERVAL=${r.interval}`);
  if (r.type === "weekly" && r.days?.length) {
    const map = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
    parts.push(`BYDAY=${r.days.map((d) => map[d % 7]).join(",")}`);
  }
  if (r.type === "monthly" && r.day) parts.push(`BYMONTHDAY=${r.day}`);
  if (r.until) {
    if (timed) parts.push(`UNTIL=${icsUtc(zonedToUtc(r.until, clock, tz))}`);
    else parts.push(`UNTIL=${r.until.replace(/-/g, "")}`);
  }
  return parts.join(";");
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw || "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function parseJsonNumberArray(raw: string | null | undefined): number[] {
  try {
    const parsed = JSON.parse(raw || "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is number => typeof x === "number" && Number.isInteger(x)) : [];
  } catch {
    return [];
  }
}

function parseJsonRrule(raw: string | null | undefined): Rrule | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Rrule | null;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function parseStoredChecklist(raw: unknown): { text: string; done: boolean }[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x))
      .map((x) => ({ text: typeof x.text === "string" ? x.text : "", done: x.done === true }))
      .filter((x) => x.text.length > 0)
      .slice(0, 20);
  } catch {
    return [];
  }
}

function storedSubtasks(taskId: number): { title: string; done: boolean }[] {
  const rows = db
    .prepare("SELECT title, done FROM task_subtask WHERE task_id = ? ORDER BY sort, id")
    .all(taskId) as unknown as { title: string; done: number }[];
  return rows.map((r) => ({ title: r.title, done: r.done === 1 })).slice(0, 30);
}

function projectNameForTask(userId: number, projectId: number | null): string {
  if (!projectId) return "";
  const row = db
    .prepare("SELECT name FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
    .get(projectId, userId) as { name: string } | undefined;
  return row?.name ?? "";
}

function projectIdByName(userId: number, name: string): number | null {
  if (!name) return null;
  const row = db
    .prepare("SELECT id FROM project WHERE user_id = ? AND name = ? COLLATE NOCASE AND deleted_at IS NULL")
    .get(userId, name) as { id: number } | undefined;
  return row?.id ?? null;
}

function taskToIcs(user: UserRow, task: TaskRow, uid: string): string {
  const stamp = icsUtc(task.updated_at || task.created_at || nowIso());
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//eToe//CalDAV//CN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VTODO",
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    `SUMMARY:${icsEscape(task.title)}`,
  ];
  const desc = (task.notes ?? "").trim();
  if (desc) lines.push(`DESCRIPTION:${icsEscape(desc)}`);
  const tags = parseJsonStringArray(task.tags);
  if (tags.length) lines.push(`CATEGORIES:${tags.map((t) => icsEscape(t)).join(",")}`);
  lines.push(`PRIORITY:${task.priority === 2 ? 1 : task.priority === 0 ? 9 : 5}`);
  lines.push("STATUS:NEEDS-ACTION");
  if (task.due_time) {
    lines.push(`DUE:${icsUtc(zonedToUtc(task.start_date, task.due_time, user.timezone))}`);
  } else {
    lines.push(`DUE;VALUE=DATE:${task.start_date.replace(/-/g, "")}`);
  }
  const rrule = parseJsonRrule(task.rrule);
  if (rrule && task.kind === "recurring") {
    lines.push(`RRULE:${rruleValue(rrule, !!task.due_time, task.due_time ?? "09:00", user.timezone)}`);
  }
  if (task.status === "paused") lines.push("X-ETOE-STATUS:PAUSED");
  const projectName = projectNameForTask(user.id, task.project_id ?? null);
  if (projectName) lines.push(`X-ETOE-PROJECT:${icsEscape(projectName)}`);
  for (const item of parseStoredChecklist(task.checklist)) {
    lines.push(`X-ETOE-CHECKLIST;DONE=${item.done ? "TRUE" : "FALSE"}:${icsEscape(item.text)}`);
  }
  for (const sub of storedSubtasks(task.id)) {
    lines.push(`X-ETOE-SUBTASK;DONE=${sub.done ? "TRUE" : "FALSE"}:${icsEscape(sub.title)}`);
  }
  const offsets = parseJsonNumberArray(task.remind_offsets);
  lines.push(`X-ETOE-REMIND-OFFSETS:${(offsets.length ? offsets : [0]).join(",")}`);
  lines.push(`X-ETOE-REMIND-MAX:${typeof task.remind_max === "number" && task.remind_max >= 1 ? task.remind_max : 3}`);
  if (task.remind_at) lines.push(`X-ETOE-REMIND-AT:${task.remind_at}`);
  if (task.pause_until) lines.push(`X-ETOE-PAUSE-UNTIL:${task.pause_until}`);
  lines.push("END:VTODO", "END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}

function blockToIcs(user: UserRow, block: BlockRow, uid: string): string {
  const stamp = icsUtc(block.updated_at || block.created_at || nowIso());
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//eToe//CalDAV//CN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${icsUtc(zonedToUtc(block.date, block.start_time, user.timezone))}`,
  ];
  const endDate = block.end_time < block.start_time ? addDays(block.date, 1) : block.date;
  lines.push(`DTEND:${icsUtc(zonedToUtc(endDate, block.end_time, user.timezone))}`);
  lines.push(`SUMMARY:${icsEscape(block.title)}`);
  const desc = (block.notes ?? "").trim();
  if (desc) lines.push(`DESCRIPTION:${icsEscape(desc)}`);
  lines.push("TRANSP:OPAQUE", "END:VEVENT", "END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}

/* ---------- 资源列表与同步状态 ---------- */

function linkRows(userId: number, collection: Collection): LinkRow[] {
  return db
    .prepare("SELECT * FROM caldav_link WHERE user_id = ? AND collection = ? ORDER BY id")
    .all(userId, collection) as unknown as LinkRow[];
}

function listCurrentResources(user: UserRow, collection: Collection): RenderedResource[] {
  const links = linkRows(user.id, collection);
  const byEntity = new Map<number, LinkRow>();
  for (const l of links) if (!byEntity.has(l.entity_id)) byEntity.set(l.entity_id, l);
  const out: RenderedResource[] = [];
  if (collection === "tasks") {
    const rows = db
      .prepare("SELECT * FROM task WHERE user_id = ? AND deleted_at IS NULL AND status <> 'archived' ORDER BY id")
      .all(user.id) as unknown as TaskRow[];
    for (const t of rows) {
      const link = byEntity.get(t.id);
      const resource = link?.resource ?? canonicalResource("tasks", t.id);
      const uid = link?.uid ?? canonicalUid("tasks", t.id);
      const ics = taskToIcs(user, t, uid);
      out.push({ resource, uid, entityId: t.id, etag: etagOf(ics), ics, updatedAt: t.updated_at });
    }
  } else {
    const rows = db
      .prepare("SELECT * FROM time_block WHERE user_id = ? AND deleted_at IS NULL ORDER BY id")
      .all(user.id) as unknown as BlockRow[];
    for (const b of rows) {
      const link = byEntity.get(b.id);
      const resource = link?.resource ?? canonicalResource("events", b.id);
      const uid = link?.uid ?? canonicalUid("events", b.id);
      const ics = blockToIcs(user, b, uid);
      out.push({ resource, uid, entityId: b.id, etag: etagOf(ics), ics, updatedAt: b.updated_at });
    }
  }
  return out;
}

function pruneChanges(userId: number, collection: Collection): void {
  const revs = db
    .prepare("SELECT DISTINCT rev FROM caldav_change WHERE user_id = ? AND collection = ? ORDER BY rev DESC")
    .all(userId, collection) as unknown as { rev: number }[];
  if (revs.length <= MAX_SYNC_REVS) return;
  const cutoff = revs[MAX_SYNC_REVS - 1].rev;
  db.prepare("DELETE FROM caldav_change WHERE user_id = ? AND collection = ? AND rev < ?").run(
    userId,
    collection,
    cutoff,
  );
}

function refreshCalDavState(user: UserRow, collection: Collection): CalDavStateRow {
  let state = db
    .prepare("SELECT * FROM caldav_state WHERE user_id = ? AND collection = ?")
    .get(user.id, collection) as unknown as CalDavStateRow | undefined;
  const ts = nowIso();
  if (!state) {
    db.prepare(
      `INSERT INTO caldav_state(user_id, collection, plan_version, sync_rev, snapshot, updated_at)
       VALUES(?,?,?,?,?,?)`,
    ).run(user.id, collection, -1, 0, "{}", ts);
    state = db
      .prepare("SELECT * FROM caldav_state WHERE user_id = ? AND collection = ?")
      .get(user.id, collection) as unknown as CalDavStateRow;
  }
  const pv = planVersion(user.id);
  if (state.plan_version === pv) return state;

  const resources = listCurrentResources(user, collection);
  const current: Record<string, string> = {};
  for (const r of resources) current[r.resource] = r.etag;
  let old: Record<string, string> = {};
  try {
    const parsed = JSON.parse(state.snapshot || "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) old = parsed as Record<string, string>;
  } catch {
    old = {};
  }
  const changes: { resource: string; deleted: number }[] = [];
  for (const [resource, etag] of Object.entries(current)) {
    if (old[resource] !== etag) changes.push({ resource, deleted: 0 });
  }
  for (const resource of Object.keys(old)) {
    if (!(resource in current)) changes.push({ resource, deleted: 1 });
  }
  let rev = state.sync_rev;
  if (changes.length) {
    rev = state.sync_rev + 1;
    const ins = db.prepare(
      "INSERT INTO caldav_change(user_id, collection, rev, resource, deleted, created_at) VALUES(?,?,?,?,?,?)",
    );
    for (const c of changes) ins.run(user.id, collection, rev, c.resource, c.deleted, ts);
    pruneChanges(user.id, collection);
  }
  const snapshot = JSON.stringify(current);
  db.prepare(
    "UPDATE caldav_state SET plan_version = ?, sync_rev = ?, snapshot = ?, updated_at = ? WHERE user_id = ? AND collection = ?",
  ).run(pv, rev, snapshot, ts, user.id, collection);
  return { user_id: user.id, collection, plan_version: pv, sync_rev: rev, snapshot, updated_at: ts };
}

/* ---------- iCalendar 解析 ---------- */

function splitHead(head: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let inQuote = false;
  for (const ch of head) {
    if (ch === '"') inQuote = !inQuote;
    if (ch === ";" && !inQuote) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  return parts;
}

function parsePropLine(line: string): IcsProp | null {
  const colon = line.indexOf(":");
  if (colon <= 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const parts = splitHead(head);
  const name = parts[0].toUpperCase();
  const params: Record<string, string> = {};
  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i];
    const eq = seg.indexOf("=");
    if (eq <= 0) continue;
    const key = seg.slice(0, eq).toUpperCase();
    let val = seg.slice(eq + 1);
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
    params[key] = val;
  }
  return { name, params, value };
}

function parseComponents(text: string): { name: string; props: IcsProp[] }[] {
  const unfolded = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n[ \t]/g, "");
  const components: { name: string; props: IcsProp[] }[] = [];
  let current: { name: string; props: IcsProp[] } | null = null;
  let nested = 0;
  for (const rawLine of unfolded.split("\n")) {
    const line = rawLine.replace(/\s+$/, "");
    if (!line) continue;
    const prop = parsePropLine(line);
    if (!prop) continue;
    if (prop.name === "BEGIN") {
      const comp = prop.value.trim().toUpperCase();
      if (comp === "VTODO" || comp === "VEVENT") {
        if (!current) current = { name: comp, props: [] };
        else nested += 1;
      } else if (current) {
        nested += 1;
      }
      continue;
    }
    if (prop.name === "END") {
      if (current) {
        if (nested > 0) nested -= 1;
        else {
          components.push(current);
          current = null;
        }
      }
      continue;
    }
    if (current && nested === 0) current.props.push(prop);
  }
  return components;
}

function findProp(props: IcsProp[], name: string): IcsProp | undefined {
  const upper = name.toUpperCase();
  return props.find((p) => p.name === upper);
}

function parseComponent(body: string, expected: "VTODO" | "VEVENT"): IcsProp[] {
  if (!/BEGIN:VCALENDAR/i.test(body)) {
    throw new ApiError(400, "CALDAV_INVALID_DATA", "请求体不是有效的 iCalendar（VCALENDAR）");
  }
  const comps = parseComponents(body);
  const comp = comps.find((c) => c.name === expected);
  if (!comp) throw new ApiError(400, "CALDAV_INVALID_DATA", `请求里没有 ${expected} 组件`);
  return comp.props;
}

interface ParsedDateTime {
  date: string;
  time: string | null;
  utcMs: number;
}

function parseIcsDateTime(prop: IcsProp, userTz: string): ParsedDateTime | null {
  const raw = prop.value.trim();
  const isDate = prop.params.VALUE === "DATE" || /^\d{8}$/.test(raw);
  if (isDate) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(raw);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return {
      date: `${m[1]}-${m[2]}-${m[3]}`,
      time: null,
      utcMs: Date.UTC(y, mo - 1, d, 0, 0, 0),
    };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(raw);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  let h = Number(m[4]);
  const mi = Number(m[5]);
  const sec = Number(m[6] ?? "0");
  const isUtc = !!m[7];
  if (h === 24) h = 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || sec > 59) return null;
  if (isUtc) {
    const dt = new Date(Date.UTC(y, mo - 1, d, h, mi, sec));
    return { date: localDate(userTz, dt), time: localTime(userTz, dt), utcMs: dt.getTime() };
  }
  if (prop.params.TZID) {
    const zone = validZone(prop.params.TZID) ? prop.params.TZID : userTz;
    const wallDate = `${m[1]}-${m[2]}-${m[3]}`;
    const wallTime = `${pad2(h)}:${pad2(mi)}`;
    const iso = new Date(Date.parse(zonedToUtc(wallDate, wallTime, zone)) + sec * 1000).toISOString();
    const dt = new Date(iso);
    return { date: localDate(userTz, dt), time: localTime(userTz, dt), utcMs: dt.getTime() };
  }
  return {
    date: `${m[1]}-${m[2]}-${m[3]}`,
    time: `${pad2(h)}:${pad2(mi)}`,
    utcMs: Date.UTC(y, mo - 1, d, h, mi, sec),
  };
}

function parseIcsList(raw: string): string[] {
  const items: string[] = [];
  let cur = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length) {
      cur += ch + raw[++i];
      continue;
    }
    if (ch === ",") {
      items.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  items.push(cur);
  return items.map((x) => icsUnescape(x).trim()).filter(Boolean);
}

function clampInt(raw: string | undefined, min: number, max: number, fallback: number): number {
  if (!raw || !/^-?\d+$/.test(raw.trim())) return fallback;
  const n = Number(raw.trim());
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function parseRruleValue(raw: string, userTz: string, fallbackDate: string): Rrule {
  const map: Record<string, string> = {};
  for (const seg of raw.split(";")) {
    const eq = seg.indexOf("=");
    if (eq <= 0) continue;
    map[seg.slice(0, eq).trim().toUpperCase()] = seg.slice(eq + 1).trim();
  }
  const freq = (map.FREQ ?? "").toUpperCase();
  let rrule: Rrule;
  if (freq === "DAILY") {
    rrule = { type: "daily", interval: clampInt(map.INTERVAL, 1, 30, 1) };
  } else if (freq === "WEEKLY") {
    const dayMap: Record<string, number> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };
    const days = (map.BYDAY ?? "")
      .split(",")
      .map((x) => dayMap[x.trim().slice(-2).toUpperCase()])
      .filter((n): n is number => typeof n === "number");
    if (!days.length) days.push(isoWeekday(fallbackDate));
    rrule = { type: "weekly", days: [...new Set(days)].sort((a, b) => a - b) };
  } else if (freq === "MONTHLY") {
    const fallbackDay = Number(fallbackDate.slice(8, 10)) || 1;
    rrule = { type: "monthly", day: clampInt(map.BYMONTHDAY, 1, 31, Math.min(31, Math.max(1, fallbackDay))) };
  } else {
    throw new ApiError(400, "CALDAV_UNSUPPORTED", "CalDAV 第一阶段仅支持每天 / 每周 / 每月循环规则");
  }
  if (map.UNTIL) {
    const um = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(map.UNTIL.trim());
    if (um) {
      if (um[4] && um[7]) {
        const dt = new Date(
          Date.UTC(Number(um[1]), Number(um[2]) - 1, Number(um[3]), Number(um[4]), Number(um[5]), Number(um[6] ?? "0")),
        );
        rrule.until = localDate(userTz, dt);
      } else {
        rrule.until = `${um[1]}-${um[2]}-${um[3]}`;
      }
    }
  }
  const err = validateRrule(rrule);
  if (err) throw new ApiError(400, "CALDAV_INVALID_RRULE", err);
  return rrule;
}

function parseTaskPayload(user: UserRow, body: string): ParsedTask {
  const props = parseComponent(body, "VTODO");
  const uid = icsUnescape(findProp(props, "UID")?.value ?? "").trim().slice(0, 200);
  const title = icsUnescape(findProp(props, "SUMMARY")?.value ?? "").trim().slice(0, 80) || "未命名任务";
  const notes = icsUnescape(findProp(props, "DESCRIPTION")?.value ?? "").trim().slice(0, 2000);
  const prioRaw = findProp(props, "PRIORITY")?.value.trim();
  const prioNum = prioRaw && /^-?\d+$/.test(prioRaw) ? Number(prioRaw) : 0;
  const priority = prioNum >= 1 && prioNum <= 4 ? 2 : prioNum >= 5 && prioNum <= 5 ? 1 : prioNum >= 6 && prioNum <= 9 ? 0 : 1;
  const tags: string[] = [];
  for (const rawTag of parseIcsList(findProp(props, "CATEGORIES")?.value ?? "")) {
    const tag = rawTag.replace(/^#/, "").trim();
    if (!tag) continue;
    const clipped = tag.slice(0, 12);
    if (!tags.includes(clipped)) tags.push(clipped);
    if (tags.length >= 5) break;
  }
  const dueProp = findProp(props, "DUE");
  const startProp = findProp(props, "DTSTART");
  let dt: ParsedDateTime | null = null;
  if (dueProp) {
    dt = parseIcsDateTime(dueProp, user.timezone);
    if (!dt) throw new ApiError(400, "CALDAV_INVALID_DATA", "DUE 日期时间格式无法识别");
  } else if (startProp) {
    dt = parseIcsDateTime(startProp, user.timezone);
    if (!dt) throw new ApiError(400, "CALDAV_INVALID_DATA", "DTSTART 日期时间格式无法识别");
  }
  const startDate = dt?.date ?? localDate(user.timezone);
  const dueTime = dt ? dt.time : null;
  const rruleProp = findProp(props, "RRULE");
  const rrule = rruleProp ? parseRruleValue(rruleProp.value, user.timezone, startDate) : null;
  const status = (findProp(props, "STATUS")?.value ?? "").trim().toUpperCase();

  const projectProp = findProp(props, "X-ETOE-PROJECT");
  const hasProject = !!projectProp;
  const projectId = projectProp ? projectIdByName(user.id, icsUnescape(projectProp.value).trim().slice(0, 20)) : null;

  const checklistProps = props.filter((p) => p.name === "X-ETOE-CHECKLIST");
  const hasChecklist = checklistProps.length > 0;
  const checklist: { text: string; done: boolean }[] = [];
  for (const p of checklistProps) {
    const text = icsUnescape(p.value).trim().slice(0, 60);
    if (!text) continue;
    checklist.push({ text, done: (p.params.DONE ?? "").toUpperCase() === "TRUE" });
    if (checklist.length >= 20) break;
  }

  const subtaskProps = props.filter((p) => p.name === "X-ETOE-SUBTASK");
  const hasSubtasks = subtaskProps.length > 0;
  const subtasks: { title: string; done: boolean }[] = [];
  for (const p of subtaskProps) {
    const title = icsUnescape(p.value).trim().slice(0, 80);
    if (!title) continue;
    subtasks.push({ title, done: (p.params.DONE ?? "").toUpperCase() === "TRUE" });
    if (subtasks.length >= 30) break;
  }

  const offsetsProp = findProp(props, "X-ETOE-REMIND-OFFSETS");
  const hasRemindOffsets = !!offsetsProp;
  const remindOffsets: number[] = [];
  if (offsetsProp) {
    for (const raw of offsetsProp.value.split(",")) {
      const n = Number(raw.trim());
      if (!Number.isInteger(n) || n < -1440 || n > 1440 || remindOffsets.includes(n)) continue;
      remindOffsets.push(n);
      if (remindOffsets.length >= 5) break;
    }
  }
  const maxProp = findProp(props, "X-ETOE-REMIND-MAX");
  const hasRemindMax = !!maxProp;
  const maxNum = maxProp ? Number(maxProp.value.trim()) : 3;
  const remindMax = Number.isInteger(maxNum) && maxNum >= 1 && maxNum <= 5 ? maxNum : 3;
  const remindAtProp = findProp(props, "X-ETOE-REMIND-AT");
  const hasRemindAt = !!remindAtProp;
  const remindAtRaw = remindAtProp ? remindAtProp.value.trim() : "";
  const remindAt = /^([01]\d|2[0-3]):[0-5]\d$/.test(remindAtRaw) ? remindAtRaw : null;
  const pauseProp = findProp(props, "X-ETOE-PAUSE-UNTIL");
  const hasPauseUntil = !!pauseProp;
  const pauseRaw = pauseProp ? pauseProp.value.trim() : "";
  const pauseUntil = /^\d{4}-\d{2}-\d{2}$/.test(pauseRaw) ? pauseRaw : null;

  return {
    uid,
    title,
    notes,
    priority,
    tags,
    startDate,
    dueTime,
    rrule,
    status,
    hasProject,
    projectId,
    hasChecklist,
    checklist,
    hasSubtasks,
    subtasks,
    hasRemindOffsets,
    remindOffsets,
    hasRemindMax,
    remindMax,
    hasRemindAt,
    remindAt,
    hasPauseUntil,
    pauseUntil,
  };
}

function parseDurationMs(raw: string): number | null {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(raw.trim());
  if (!m) return null;
  const w = Number(m[1] ?? "0");
  const d = Number(m[2] ?? "0");
  const h = Number(m[3] ?? "0");
  const mi = Number(m[4] ?? "0");
  const s = Number(m[5] ?? "0");
  return ((((w * 7 + d) * 24 + h) * 60 + mi) * 60 + s) * 1000;
}

function parseBlockPayload(user: UserRow, body: string): ParsedBlock {
  const props = parseComponent(body, "VEVENT");
  if (findProp(props, "RRULE") || findProp(props, "RDATE")) {
    throw new ApiError(400, "CALDAV_UNSUPPORTED", "CalDAV 第一阶段暂不支持循环日程，可改用任务循环或拆成单次日程");
  }
  const uid = icsUnescape(findProp(props, "UID")?.value ?? "").trim().slice(0, 200);
  const title = icsUnescape(findProp(props, "SUMMARY")?.value ?? "").trim().slice(0, 60) || "未命名日程";
  const notes = icsUnescape(findProp(props, "DESCRIPTION")?.value ?? "").trim().slice(0, 1000);
  const status = (findProp(props, "STATUS")?.value ?? "").trim().toUpperCase();
  const startProp = findProp(props, "DTSTART");
  if (!startProp) throw new ApiError(400, "CALDAV_INVALID_DATA", "VEVENT 缺少 DTSTART");
  const start = parseIcsDateTime(startProp, user.timezone);
  if (!start) throw new ApiError(400, "CALDAV_INVALID_DATA", "DTSTART 日期时间格式无法识别");
  if (start.time === null) {
    // 全天事件：第一阶段只支持单日 00:00–23:59
    const endProp = findProp(props, "DTEND");
    if (endProp) {
      const end = parseIcsDateTime(endProp, user.timezone);
      if (!end) throw new ApiError(400, "CALDAV_INVALID_DATA", "DTEND 日期格式无法识别");
      if (end.date !== start.date && end.date !== addDays(start.date, 1)) {
        throw new ApiError(400, "CALDAV_UNSUPPORTED", "CalDAV 第一阶段暂不支持跨多日的全天日程");
      }
    } else if (findProp(props, "DURATION")) {
      const ms = parseDurationMs(findProp(props, "DURATION")!.value);
      if (ms === null || ms > 86_400_000) {
        throw new ApiError(400, "CALDAV_UNSUPPORTED", "CalDAV 第一阶段暂不支持跨多日的全天日程");
      }
    }
    return { uid, title, notes, date: start.date, startTime: "00:00", endTime: "23:59", status };
  }
  let end: ParsedDateTime | null = null;
  const endProp = findProp(props, "DTEND");
  if (endProp) {
    end = parseIcsDateTime(endProp, user.timezone);
    if (!end) throw new ApiError(400, "CALDAV_INVALID_DATA", "DTEND 日期时间格式无法识别");
    if (end.time === null) throw new ApiError(400, "CALDAV_INVALID_DATA", "DTEND 需要具体的日期和时间");
  } else if (findProp(props, "DURATION")) {
    const ms = parseDurationMs(findProp(props, "DURATION")!.value);
    if (ms === null || ms <= 0) throw new ApiError(400, "CALDAV_INVALID_DATA", "DURATION 格式无法识别");
    const endDt = new Date(start.utcMs + ms);
    end = { date: localDate(user.timezone, endDt), time: localTime(user.timezone, endDt), utcMs: endDt.getTime() };
  } else {
    throw new ApiError(400, "CALDAV_INVALID_DATA", "VEVENT 缺少 DTEND 或 DURATION");
  }
  if (end.utcMs <= start.utcMs) {
    throw new ApiError(400, "CALDAV_INVALID_DATA", "日程结束时间必须晚于开始时间");
  }
  if (end.date === start.date) {
    if (end.time! <= start.time) {
      throw new ApiError(400, "CALDAV_INVALID_DATA", "日程结束时间必须晚于开始时间");
    }
    return { uid, title, notes, date: start.date, startTime: start.time, endTime: end.time!, status };
  }
  if (end.date === addDays(start.date, 1)) {
    if (end.time! >= start.time) {
      throw new ApiError(400, "CALDAV_UNSUPPORTED", "日程需在 24 小时内结束，且跨午夜时结束时刻需早于开始时刻");
    }
    return { uid, title, notes, date: start.date, startTime: start.time, endTime: end.time!, status };
  }
  throw new ApiError(400, "CALDAV_UNSUPPORTED", "日程需在 24 小时内结束");
}

/* ---------- 时间块冲突 ---------- */

function clockMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

function blockSpan(date: string, startTime: string, endTime: string): { start: number; end: number } | null {
  const s = clockMinutes(startTime);
  const e = clockMinutes(endTime);
  if (s === e) return null;
  const [y, m, d] = date.split("-").map(Number);
  const day = Math.floor(Date.UTC(y, m - 1, d) / 86_400_000) * 1440;
  const duration = e > s ? e - s : 1440 - s + e;
  return { start: day + s, end: day + s + duration };
}

function assertNoBlockConflict(
  userId: number,
  date: string,
  startTime: string,
  endTime: string,
  excludeId = 0,
): void {
  if (startTime === endTime) {
    throw new ApiError(400, "CALDAV_INVALID_DATA", "开始时间和结束时间不能相同");
  }
  const candidate = blockSpan(date, startTime, endTime);
  if (!candidate) throw new ApiError(400, "CALDAV_INVALID_DATA", "时间不合法");
  const rows = db
    .prepare(
      `SELECT id, title, date, start_time, end_time FROM time_block
        WHERE user_id = ? AND deleted_at IS NULL AND date BETWEEN ? AND ? AND id <> ?`,
    )
    .all(userId, addDays(date, -1), addDays(date, 1), excludeId) as unknown as {
    id: number;
    title: string;
    date: string;
    start_time: string;
    end_time: string;
  }[];
  for (const row of rows) {
    const span = blockSpan(row.date, row.start_time, row.end_time);
    if (!span) continue;
    if (candidate.start < span.end && candidate.end > span.start) {
      throw new ApiError(409, "CALDAV_CONFLICT", `与已有日程「${row.title}」时间冲突`);
    }
  }
}

/* ---------- 写操作 ---------- */

function softDeleteTask(user: UserRow, taskId: number): void {
  const ts = nowIso();
  db.prepare(
    "UPDATE task SET status = 'archived', deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?",
  ).run(ts, ts, taskId, user.id);
  db.prepare("DELETE FROM task_instance WHERE task_id = ? AND user_id = ? AND status = 'pending'").run(
    taskId,
    user.id,
  );
  bumpPlan(user.id);
}

function softDeleteBlock(user: UserRow, blockId: number): void {
  const ts = nowIso();
  db.prepare("UPDATE time_block SET deleted_at = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(
    ts,
    ts,
    blockId,
    user.id,
  );
  bumpPlan(user.id);
}

function replaceDavSubtasks(userId: number, taskId: number, subtasks: { title: string; done: boolean }[]): void {
  db.prepare("DELETE FROM task_subtask WHERE task_id = ? AND user_id = ?").run(taskId, userId);
  const stmt = db.prepare(
    "INSERT INTO task_subtask(user_id, task_id, title, done, sort, created_at) VALUES(?,?,?,?,?,?)",
  );
  const ts = nowIso();
  for (let i = 0; i < subtasks.length; i++) {
    stmt.run(userId, taskId, subtasks[i].title, subtasks[i].done ? 1 : 0, i, ts);
  }
}

function createTaskFromDav(user: UserRow, parsed: ParsedTask): TaskRow {
  const ts = nowIso();
  const info = db
    .prepare(
      `INSERT INTO task(user_id, project_id, title, notes, priority, tags, checklist, kind, start_date,
                        due_time, remind_at, rrule, remind_offsets, remind_max, status, version,
                        effective_from, sort, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'active', 1, ?, 0, ?, ?)`,
    )
    .run(
      user.id,
      parsed.hasProject ? parsed.projectId : null,
      parsed.title,
      parsed.notes || null,
      parsed.priority,
      JSON.stringify(parsed.tags),
      JSON.stringify(parsed.hasChecklist ? parsed.checklist : []),
      parsed.rrule ? "recurring" : "once",
      parsed.startDate,
      parsed.dueTime,
      parsed.hasRemindAt ? parsed.remindAt : user.all_day_remind_at || "09:00",
      parsed.rrule ? JSON.stringify(parsed.rrule) : null,
      JSON.stringify(parsed.hasRemindOffsets ? parsed.remindOffsets : [0]),
      parsed.hasRemindMax ? parsed.remindMax : 3,
      parsed.startDate,
      ts,
      ts,
    );
  const created = db.prepare("SELECT * FROM task WHERE id = ?").get(Number(info.lastInsertRowid)) as unknown as TaskRow;
  if (parsed.hasSubtasks) replaceDavSubtasks(user.id, created.id, parsed.subtasks);
  recordTaskRevision(null, created);
  materialize(user);
  dispatchWebhookEvent(user.id, "task.created", {
    taskId: created.id,
    title: created.title,
    projectId: created.project_id,
    kind: created.kind,
    startDate: created.start_date,
    dueTime: created.due_time,
  });
  bumpPlan(user.id);
  return created;
}

function updateTaskFromDav(user: UserRow, before: TaskRow, parsed: ParsedTask): TaskRow {
  const ts = nowIso();
  const nextKind = parsed.rrule ? "recurring" : "once";
  const remindAt = parsed.hasRemindAt ? parsed.remindAt : (before.remind_at ?? (parsed.dueTime ? null : user.all_day_remind_at || "09:00"));
  const projectId = parsed.hasProject ? parsed.projectId : before.project_id;
  const checklist = parsed.hasChecklist ? parsed.checklist : parseStoredChecklist(before.checklist);
  const remindOffsets = parsed.hasRemindOffsets ? parsed.remindOffsets : parseJsonNumberArray(before.remind_offsets);
  const remindMax = parsed.hasRemindMax ? parsed.remindMax : (before.remind_max ?? 3);
  const pauseUntil = parsed.hasPauseUntil ? parsed.pauseUntil : before.pause_until;
  db.prepare(
    `UPDATE task
        SET project_id = ?, title = ?, notes = ?, priority = ?, tags = ?, checklist = ?, kind = ?, start_date = ?,
            due_time = ?, rrule = ?, remind_at = ?, remind_offsets = ?, remind_max = ?, pause_until = ?,
            version = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`,
  ).run(
    projectId,
    parsed.title,
    parsed.notes || null,
    parsed.priority,
    JSON.stringify(parsed.tags),
    JSON.stringify(checklist),
    nextKind,
    parsed.startDate,
    parsed.dueTime,
    parsed.rrule ? JSON.stringify(parsed.rrule) : null,
    remindAt,
    JSON.stringify(remindOffsets),
    remindMax,
    pauseUntil,
    before.version + 1,
    ts,
    before.id,
    user.id,
  );
  if (parsed.hasSubtasks) replaceDavSubtasks(user.id, before.id, parsed.subtasks);
  const updated = db.prepare("SELECT * FROM task WHERE id = ?").get(before.id) as unknown as TaskRow;
  if (before.title !== updated.title) {
    db.prepare("UPDATE task_instance SET title_snapshot = ? WHERE task_id = ? AND status = 'pending'").run(
      updated.title,
      updated.id,
    );
  }
  recordTaskRevision(before, updated);
  materialize(user);
  bumpPlan(user.id);
  return updated;
}

function createBlockFromDav(user: UserRow, parsed: ParsedBlock): BlockRow {
  assertNoBlockConflict(user.id, parsed.date, parsed.startTime, parsed.endTime);
  const ts = nowIso();
  const info = db
    .prepare(
      `INSERT INTO time_block(user_id, title, notes, date, start_time, end_time, project_id, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
    )
    .run(user.id, parsed.title, parsed.notes || null, parsed.date, parsed.startTime, parsed.endTime, null, ts, ts);
  bumpPlan(user.id);
  return db.prepare("SELECT * FROM time_block WHERE id = ?").get(Number(info.lastInsertRowid)) as unknown as BlockRow;
}

function updateBlockFromDav(user: UserRow, before: BlockRow, parsed: ParsedBlock): BlockRow {
  assertNoBlockConflict(user.id, parsed.date, parsed.startTime, parsed.endTime, before.id);
  db.prepare(
    `UPDATE time_block
        SET title = ?, notes = ?, date = ?, start_time = ?, end_time = ?, updated_at = ?
      WHERE id = ? AND user_id = ?`,
  ).run(parsed.title, parsed.notes || null, parsed.date, parsed.startTime, parsed.endTime, nowIso(), before.id, user.id);
  bumpPlan(user.id);
  return db.prepare("SELECT * FROM time_block WHERE id = ?").get(before.id) as unknown as BlockRow;
}

/* ---------- PROPFIND / REPORT 属性 ---------- */

const SUPPORTED_REPORTS =
  `<D:supported-report-set>` +
  `<D:supported-report><D:report><C:calendar-query/></D:report></D:supported-report>` +
  `<D:supported-report><D:report><C:calendar-multiget/></D:report></D:supported-report>` +
  `<D:supported-report><D:report><D:sync-collection/></D:report></D:supported-report>` +
  `</D:supported-report-set>`;

function rootProps(user: UserRow): string {
  const p = xml(principalHref(user));
  return (
    `<D:resourcetype><D:collection/></D:resourcetype>` +
    `<D:displayname>eToe CalDAV</D:displayname>` +
    `<D:current-user-principal><D:href>${p}</D:href></D:current-user-principal>` +
    `<D:principal-URL><D:href>${p}</D:href></D:principal-URL>`
  );
}

function principalProps(user: UserRow): string {
  const p = xml(principalHref(user));
  return (
    `<D:resourcetype><D:principal/></D:resourcetype>` +
    `<D:displayname>${xml(user.username)}</D:displayname>` +
    `<D:current-user-principal><D:href>${p}</D:href></D:current-user-principal>` +
    `<D:principal-URL><D:href>${p}</D:href></D:principal-URL>` +
    `<D:calendar-home-set><D:href>${xml(homeHref(user))}</D:href></D:calendar-home-set>` +
    SUPPORTED_REPORTS
  );
}

function homeProps(user: UserRow): string {
  const p = xml(principalHref(user));
  return (
    `<D:resourcetype><D:collection/></D:resourcetype>` +
    `<D:displayname>eToe</D:displayname>` +
    `<D:current-user-principal><D:href>${p}</D:href></D:current-user-principal>` +
    `<D:principal-URL><D:href>${p}</D:href></D:principal-URL>`
  );
}

function collectionProps(user: UserRow, collection: Collection, state: CalDavStateRow): string {
  const p = xml(principalHref(user));
  return (
    `<D:resourcetype><D:collection/><C:calendar/></D:resourcetype>` +
    `<D:displayname>${collection === "tasks" ? "eToe 任务" : "eToe 日程"}</D:displayname>` +
    `<D:current-user-principal><D:href>${p}</D:href></D:current-user-principal>` +
    `<D:owner><D:href>${p}</D:href></D:owner>` +
    `<C:supported-calendar-component-set><C:comp name="${collection === "tasks" ? "VTODO" : "VEVENT"}"/></C:supported-calendar-component-set>` +
    `<C:supported-calendar-data><C:calendar-data content-type="text/calendar" version="2.0"/></C:supported-calendar-data>` +
    `<C:calendar-description>${collection === "tasks" ? "eToe 任务（VTODO）" : "eToe 日程时间块（VEVENT）"}</C:calendar-description>` +
    `<CS:calendar-color>#2F6F5EFF</CS:calendar-color>` +
    `<D:current-user-privilege-set><D:privilege><D:read/></D:privilege><D:privilege><D:write/></D:privilege><D:privilege><D:write-content/></D:privilege><D:privilege><D:bind/></D:privilege><D:privilege><D:unbind/></D:privilege></D:current-user-privilege-set>` +
    SUPPORTED_REPORTS +
    `<CS:getctag>${xml(`etoe-${collection}-${state.sync_rev}`)}</CS:getctag>` +
    `<D:sync-token>${xml(syncTokenOf(collection, state.sync_rev))}</D:sync-token>`
  );
}

function resourceProps(r: RenderedResource): string {
  const modified = r.updatedAt ? new Date(r.updatedAt).toUTCString() : new Date().toUTCString();
  return (
    `<D:resourcetype/>` +
    `<D:getetag>${xml(r.etag)}</D:getetag>` +
    `<D:getcontenttype>text/calendar; charset=utf-8</D:getcontenttype>` +
    `<D:getlastmodified>${xml(modified)}</D:getlastmodified>` +
    `<D:displayname>${xml(r.resource)}</D:displayname>`
  );
}

function reportResponse(user: UserRow, collection: Collection, r: RenderedResource, withData: boolean): string {
  const props =
    `<D:getetag>${xml(r.etag)}</D:getetag>` +
    (withData ? `<C:calendar-data>${xml(r.ics)}</C:calendar-data>` : "");
  return responseXml(resourceHref(user, collection, r.resource), props);
}

function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return true;
  const normalized = (s: string) => s.trim().replace(/^W\//, "").replace(/^"|"$/g, "");
  const target = normalized(etag);
  for (const part of header.split(",")) {
    if (part.trim() === "*") return true;
    if (normalized(part) === target) return true;
  }
  return false;
}

function parseRequestHrefs(body: string): string[] {
  const out: string[] = [];
  const re = /<(?:[A-Za-z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?href>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) out.push(xmlUnescape(m[1]).trim());
  return out;
}

function parseRequestBodySyncToken(body: string): string {
  const m = /<(?:[A-Za-z0-9_-]+:)?sync-token\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?sync-token>/i.exec(body);
  return m ? xmlUnescape(m[1]).trim() : "";
}

/* ---------- 路由处理 ---------- */

export function registerCalDav(app: FastifyInstance): void {
  // Fastify 默认只注册标准 HTTP 方法；WebDAV/CalDAV 的扩展方法要先显式声明
  for (const m of ["PROPFIND", "REPORT", "PROPPATCH"]) app.addHttpMethod(m, { hasBody: true });
  for (const m of ["MKCOL", "MKCALENDAR"]) app.addHttpMethod(m);

  const handler = async (req: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    const method = req.method.toUpperCase();
    if (method === "OPTIONS") {
      reply
        .header("DAV", DAV_HEADER)
        .header("Allow", ALLOW_HEADER)
        .header("MS-Author-Via", "DAV")
        .code(200)
        .type("text/plain; charset=utf-8")
        .send("");
      return reply;
    }
    const write = method === "PUT" || method === "DELETE" || method === "PROPPATCH" || method === "MKCOL" || method === "MKCALENDAR";
    const user = authenticateCalDav(req, reply, write);
    if (!user) return;

    reply.header("DAV", DAV_HEADER);
    reply.header("MS-Author-Via", "DAV");

    const segs = pathSegments(req);
    const bodyText = typeof req.body === "string" ? req.body : "";
    const depthHeader = String(req.headers.depth ?? "infinity").toLowerCase();
    const depthOne = depthHeader === "1" || depthHeader === "infinity";

    // 根路径：principal 发现
    if (segs.length === 0) {
      if (method === "PROPFIND") {
        return sendXml(reply, multiStatusXml([responseXml(`${CALDAV_ROOT}/`, rootProps(user))]));
      }
      if (method === "GET" || method === "HEAD") {
        reply.code(200).type("text/plain; charset=utf-8").send("eToe CalDAV\n");
        return reply;
      }
      reply.code(405).header("Allow", ALLOW_HEADER).send();
      return reply;
    }

    // principals/{username}
    if (segs[0] === "principals" && segs.length >= 2 && segs.length <= 3) {
      if (segs[1].toLowerCase() !== user.username.toLowerCase()) {
        reply.code(404).type("text/plain; charset=utf-8").send("Calendar principal not found");
        return reply;
      }
      if (method === "PROPFIND") {
        return sendXml(reply, multiStatusXml([responseXml(principalHref(user), principalProps(user))]));
      }
      if (method === "GET" || method === "HEAD") {
        reply.code(200).type("text/plain; charset=utf-8").send(`eToe CalDAV principal: ${user.username}\n`);
        return reply;
      }
      reply.code(405).header("Allow", ALLOW_HEADER).send();
      return reply;
    }

    // calendars/{username}/...
    if (segs[0] !== "calendars" || segs.length < 2 || segs[1].toLowerCase() !== user.username.toLowerCase()) {
      reply.code(404).type("text/plain; charset=utf-8").send("Not found");
      return reply;
    }

    // calendar home
    if (segs.length === 2) {
      if (method === "PROPFIND") {
        const responses = [responseXml(homeHref(user), homeProps(user))];
        if (depthOne) {
          for (const collection of ["tasks", "events"] as Collection[]) {
            const state = refreshCalDavState(user, collection);
            responses.push(
              responseXml(collectionHref(user, collection), collectionProps(user, collection, state)),
            );
          }
        }
        return sendXml(reply, multiStatusXml(responses));
      }
      if (method === "GET" || method === "HEAD") {
        reply.code(200).type("text/plain; charset=utf-8").send("eToe CalDAV calendar home\n");
        return reply;
      }
      reply.code(405).header("Allow", ALLOW_HEADER).send();
      return reply;
    }

    const collectionSeg = segs[2];
    if (collectionSeg !== "tasks" && collectionSeg !== "events") {
      reply.code(404).type("text/plain; charset=utf-8").send("Calendar collection not found");
      return reply;
    }
    const collection = collectionSeg as Collection;

    // calendar collection
    if (segs.length === 3) {
      const state = refreshCalDavState(user, collection);
      const resources = listCurrentResources(user, collection);
      if (method === "PROPFIND") {
        const responses = [responseXml(collectionHref(user, collection), collectionProps(user, collection, state))];
        if (depthOne) {
          for (const r of resources) {
            responses.push(
              responseXml(resourceHref(user, collection, r.resource), resourceProps(r)),
            );
          }
        }
        return sendXml(reply, multiStatusXml(responses));
      }
      if (method === "REPORT") {
        // calendar-query
        if (/<(?:[A-Za-z0-9_-]+:)?calendar-query\b/i.test(bodyText)) {
          const wantedOther = collection === "tasks" ? /name="VEVENT"/i.test(bodyText) : /name="VTODO"/i.test(bodyText);
          const withData = /calendar-data/i.test(bodyText) || !/prop\b/i.test(bodyText);
          const list = wantedOther ? [] : resources;
          const responses = list.map((r) => reportResponse(user, collection, r, withData));
          return sendXml(reply, multiStatusXml(responses));
        }
        // calendar-multiget
        if (/<(?:[A-Za-z0-9_-]+:)?calendar-multiget\b/i.test(bodyText)) {
          const withData = /calendar-data/i.test(bodyText) || !/prop\b/i.test(bodyText);
          const byResource = new Map(resources.map((r) => [r.resource, r]));
          const responses: string[] = [];
          for (const rawHref of parseRequestHrefs(bodyText)) {
            let resource = rawHref;
            try {
              const url = new URL(rawHref, "http://caldav.local");
              const parts = url.pathname.split("/").filter(Boolean);
              resource = decodeURIComponent(parts[parts.length - 1] ?? "");
            } catch {
              const parts = rawHref.split("/").filter(Boolean);
              resource = decodeURIComponent(parts[parts.length - 1] ?? "");
            }
            const found = byResource.get(resource);
            if (found) {
              responses.push(reportResponse(user, collection, found, withData));
            } else {
              responses.push(
                `<D:response><D:href>${xml(rawHref)}</D:href><D:status>HTTP/1.1 404 Not Found</D:status></D:response>`,
              );
            }
          }
          return sendXml(reply, multiStatusXml(responses));
        }
        // sync-collection
        if (/<(?:[A-Za-z0-9_-]+:)?sync-collection\b/i.test(bodyText)) {
          const tokenRaw = parseRequestBodySyncToken(bodyText);
          const currentToken = syncTokenOf(collection, state.sync_rev);
          const withData = /calendar-data/i.test(bodyText);
          // 首次同步（空 sync-token）：返回当前全部资源 + 最新 token
          if (!tokenRaw) {
            const responses = resources.map((r) => reportResponse(user, collection, r, withData));
            return sendXml(
              reply,
              multiStatusXml(responses, `<D:sync-token>${xml(currentToken)}</D:sync-token>`),
            );
          }
          const parsedRev = parseSyncToken(tokenRaw, collection);
          if (parsedRev === null || parsedRev < 0 || parsedRev > state.sync_rev) {
            reply
              .code(403)
              .type("application/xml; charset=utf-8")
              .send(
                `<?xml version="1.0" encoding="utf-8"?><D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>`,
              );
            return reply;
          }
          const sinceRev = parsedRev;
          if (sinceRev === state.sync_rev) {
            return sendXml(reply, multiStatusXml([], `<D:sync-token>${xml(currentToken)}</D:sync-token>`));
          }
          const minRow = db
            .prepare("SELECT MIN(rev) AS minRev FROM caldav_change WHERE user_id = ? AND collection = ?")
            .get(user.id, collection) as { minRev: number | null };
          if (minRow.minRev === null || sinceRev < minRow.minRev - 1) {
            reply
              .code(403)
              .type("application/xml; charset=utf-8")
              .send(
                `<?xml version="1.0" encoding="utf-8"?><D:error xmlns:D="DAV:"><D:valid-sync-token/></D:error>`,
              );
            return reply;
          }
          const rows = db
            .prepare(
              `SELECT resource, deleted FROM caldav_change
                WHERE user_id = ? AND collection = ? AND rev > ?
                ORDER BY id ASC`,
            )
            .all(user.id, collection, sinceRev) as unknown as { resource: string; deleted: number }[];
          const latest = new Map<string, number>();
          for (const row of rows) latest.set(row.resource, row.deleted);
          const byResource = new Map(resources.map((r) => [r.resource, r]));
          const responses: string[] = [];
          for (const [resource, deleted] of latest) {
            const href = resourceHref(user, collection, resource);
            const found = deleted ? undefined : byResource.get(resource);
            if (found) {
              responses.push(reportResponse(user, collection, found, withData));
            } else {
              responses.push(
                `<D:response><D:href>${xml(href)}</D:href><D:status>HTTP/1.1 404 Not Found</D:status></D:response>`,
              );
            }
          }
          return sendXml(
            reply,
            multiStatusXml(responses, `<D:sync-token>${xml(currentToken)}</D:sync-token>`),
          );
        }
        return sendXml(reply, multiStatusXml([], `<D:sync-token>${xml(syncTokenOf(collection, state.sync_rev))}</D:sync-token>`));
      }
      if (method === "GET" || method === "HEAD") {
        // 便于调试/外部订阅：把集合里所有资源合成一个 VCALENDAR
        const inner = resources
          .map((r) =>
            r.ics
              .replace(/\r\n/g, "\n")
              .split("\n")
              .filter(
                (l) => l && l !== "BEGIN:VCALENDAR" && l !== "END:VCALENDAR" && l !== "VERSION:2.0" && l !== "PRODID:-//eToe//CalDAV//CN" && l !== "CALSCALE:GREGORIAN",
              )
              .join("\r\n"),
          )
          .join("\r\n");
        const body =
          "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//eToe//CalDAV//CN\r\nCALSCALE:GREGORIAN\r\n" +
          (inner ? inner + "\r\n" : "") +
          "END:VCALENDAR\r\n";
        reply.header("ETag", `"${createHash("sha256").update(body).digest("hex").slice(0, 24)}"`);
        reply.code(200).type("text/calendar; charset=utf-8").send(body);
        return reply;
      }
      if (method === "PROPPATCH") {
        // 第一阶段接受客户端的显示属性修改但忽略内容，返回成功避免客户端反复重试
        return sendXml(reply, multiStatusXml([responseXml(collectionHref(user, collection), "")]));
      }
      if (method === "MKCOL" || method === "MKCALENDAR") {
        reply.code(405).header("Allow", ALLOW_HEADER).type("text/plain; charset=utf-8").send(" calendars are fixed");
        return reply;
      }
      reply.code(405).header("Allow", ALLOW_HEADER).send();
      return reply;
    }

    // 单个日历资源
    if (segs.length === 4) {
      const resource = segs[3];
      if (!resource || resource.length > 200 || /[\x00-\x1f]/.test(resource)) {
        reply.code(400).type("text/plain; charset=utf-8").send("Invalid resource name");
        return reply;
      }
      const resources = listCurrentResources(user, collection);
      const existing = resources.find((r) => r.resource === resource) ?? null;

      if (method === "GET" || method === "HEAD") {
        if (!existing) {
          reply.code(404).type("text/plain; charset=utf-8").send("Calendar resource not found");
          return reply;
        }
        if (req.headers["if-none-match"] && etagMatches(String(req.headers["if-none-match"]), existing.etag)) {
          reply.code(304).header("ETag", existing.etag).send();
          return reply;
        }
        reply.header("ETag", existing.etag);
        const modifiedAt = existing.updatedAt ? new Date(existing.updatedAt) : new Date();
        reply.header(
          "Last-Modified",
          Number.isNaN(modifiedAt.getTime()) ? new Date().toUTCString() : modifiedAt.toUTCString(),
        );
        reply.code(200).type("text/calendar; charset=utf-8").send(existing.ics);
        return reply;
      }

      if (method === "PUT") {
        if (existing) {
          if (req.headers["if-match"] && !etagMatches(String(req.headers["if-match"]), existing.etag)) {
            reply.code(412).type("text/plain; charset=utf-8").send("Precondition Failed (If-Match)");
            return reply;
          }
          if (String(req.headers["if-none-match"] ?? "") === "*") {
            reply.code(412).type("text/plain; charset=utf-8").send("Precondition Failed (If-None-Match)");
            return reply;
          }
        } else {
          if (req.headers["if-match"]) {
            reply.code(412).type("text/plain; charset=utf-8").send("Precondition Failed (If-Match)");
            return reply;
          }
        }
        if (collection === "tasks") {
          const parsed = parseTaskPayload(user, bodyText);
          if (existing) {
            const before = db
              .prepare("SELECT * FROM task WHERE id = ? AND user_id = ?")
              .get(existing.entityId, user.id) as unknown as TaskRow | undefined;
            if (!before) {
              reply.code(404).type("text/plain; charset=utf-8").send("Task not found");
              return reply;
            }
            if (parsed.status === "COMPLETED" || parsed.status === "CANCELLED") {
              softDeleteTask(user, before.id);
              reply.code(204).send();
              return reply;
            }
            const updated = updateTaskFromDav(user, before, parsed);
            const link = db
              .prepare("SELECT * FROM caldav_link WHERE user_id = ? AND collection = 'tasks' AND entity_id = ?")
              .get(user.id, before.id) as unknown as LinkRow | undefined;
            const hrefUid = link?.uid ?? canonicalUid("tasks", before.id);
            const ics = taskToIcs(user, updated, hrefUid);
            reply.header("ETag", etagOf(ics));
            reply.code(204).send();
            return reply;
          }
          // 新资源：清理同 href 的失效映射，检查 UID 冲突
          db.prepare("DELETE FROM caldav_link WHERE user_id = ? AND collection = 'tasks' AND resource = ?").run(
            user.id,
            resource,
          );
          if (parsed.uid) {
            if (resources.some((r) => r.uid === parsed.uid)) {
              reply
                .code(409)
                .type("application/xml; charset=utf-8")
                .send(
                  `<?xml version="1.0" encoding="utf-8"?><D:error xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><C:no-uid-conflict/></D:error>`,
                );
              return reply;
            }
            const stale = db
              .prepare("SELECT * FROM caldav_link WHERE user_id = ? AND collection = 'tasks' AND uid = ?")
              .get(user.id, parsed.uid) as unknown as LinkRow | undefined;
            if (stale) {
              db.prepare("DELETE FROM caldav_link WHERE id = ?").run(stale.id);
            }
          }
          const created = createTaskFromDav(user, parsed);
          const uid = parsed.uid || canonicalUid("tasks", created.id);
          db.prepare(
            "INSERT INTO caldav_link(user_id, collection, resource, uid, entity_id, created_at) VALUES(?,?,?,?,?,?)",
          ).run(user.id, "tasks", resource, uid, created.id, nowIso());
          const ics = taskToIcs(user, created, uid);
          reply.header("ETag", etagOf(ics));
          reply.code(201).send();
          return reply;
        }
        // events
        const parsed = parseBlockPayload(user, bodyText);
        if (existing) {
          const before = db
            .prepare("SELECT * FROM time_block WHERE id = ? AND user_id = ?")
            .get(existing.entityId, user.id) as unknown as BlockRow | undefined;
          if (!before) {
            reply.code(404).type("text/plain; charset=utf-8").send("Time block not found");
            return reply;
          }
          if (parsed.status === "CANCELLED") {
            softDeleteBlock(user, before.id);
            reply.code(204).send();
            return reply;
          }
          const updated = updateBlockFromDav(user, before, parsed);
          const link = db
            .prepare("SELECT * FROM caldav_link WHERE user_id = ? AND collection = 'events' AND entity_id = ?")
            .get(user.id, before.id) as unknown as LinkRow | undefined;
          const hrefUid = link?.uid ?? canonicalUid("events", before.id);
          const ics = blockToIcs(user, updated, hrefUid);
          reply.header("ETag", etagOf(ics));
          reply.code(204).send();
          return reply;
        }
        db.prepare("DELETE FROM caldav_link WHERE user_id = ? AND collection = 'events' AND resource = ?").run(
          user.id,
          resource,
        );
        if (parsed.uid) {
          if (resources.some((r) => r.uid === parsed.uid)) {
            reply
              .code(409)
              .type("application/xml; charset=utf-8")
              .send(
                `<?xml version="1.0" encoding="utf-8"?><D:error xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><C:no-uid-conflict/></D:error>`,
              );
            return reply;
          }
          const stale = db
            .prepare("SELECT * FROM caldav_link WHERE user_id = ? AND collection = 'events' AND uid = ?")
            .get(user.id, parsed.uid) as unknown as LinkRow | undefined;
          if (stale) db.prepare("DELETE FROM caldav_link WHERE id = ?").run(stale.id);
        }
        const created = createBlockFromDav(user, parsed);
        const uid = parsed.uid || canonicalUid("events", created.id);
        db.prepare(
          "INSERT INTO caldav_link(user_id, collection, resource, uid, entity_id, created_at) VALUES(?,?,?,?,?,?)",
        ).run(user.id, "events", resource, uid, created.id, nowIso());
        const ics = blockToIcs(user, created, uid);
        reply.header("ETag", etagOf(ics));
        reply.code(201).send();
        return reply;
      }

      if (method === "DELETE") {
        if (!existing) {
          reply.code(404).type("text/plain; charset=utf-8").send("Calendar resource not found");
          return reply;
        }
        if (req.headers["if-match"] && !etagMatches(String(req.headers["if-match"]), existing.etag)) {
          reply.code(412).type("text/plain; charset=utf-8").send("Precondition Failed (If-Match)");
          return reply;
        }
        if (collection === "tasks") softDeleteTask(user, existing.entityId);
        else softDeleteBlock(user, existing.entityId);
        reply.code(204).send();
        return reply;
      }

      if (method === "PROPFIND") {
        if (!existing) {
          reply.code(404).type("text/plain; charset=utf-8").send("Calendar resource not found");
          return reply;
        }
        return sendXml(
          reply,
          multiStatusXml([responseXml(resourceHref(user, collection, existing.resource), resourceProps(existing))]),
        );
      }

      reply.code(405).header("Allow", ALLOW_HEADER).send();
      return reply;
    }

    reply.code(404).type("text/plain; charset=utf-8").send("Not found");
    return reply;
  };

  const methods = [
    "GET",
    "HEAD",
    "PROPFIND",
    "REPORT",
    "PUT",
    "DELETE",
    "OPTIONS",
    "PROPPATCH",
    "MKCOL",
    "MKCALENDAR",
  ] as const;

  app.route({ method: [...methods], url: CALDAV_ROOT, handler, exposeHeadRoute: false });
  app.route({ method: [...methods], url: `${CALDAV_ROOT}/*`, handler, exposeHeadRoute: false });
}
