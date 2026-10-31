import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const file = process.env.ETOE_DB ?? resolve(process.cwd(), "data/app.db");
/** 数据库文件的绝对路径，备份脚本按它推导备份目录 */
export const dbFile = file;
mkdirSync(dirname(file), { recursive: true });

const schema = readFileSync(fileURLToPath(new URL("./schema.sql", import.meta.url)), "utf8");

export const db = new DatabaseSync(file);
db.exec(schema);

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  totp_secret: string | null;
  timezone: string;
  all_day_remind_at: string;
  created_at: string;
}

export interface TaskRow {
  id: number;
  user_id: number;
  project_id: number | null;
  title: string;
  notes: string | null;
  priority: number;
  tags: string;
  checklist: string;
  kind: "once" | "recurring";
  start_date: string;
  due_time: string | null;
  remind_at: string | null;
  rrule: string | null;
  remind_offsets: string;
  remind_max: number;
  status: string;
  version: number;
  effective_from: string;
  sort: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface InstanceRow {
  id: number;
  task_id: number;
  user_id: number;
  due_date: string;
  due_at: string;
  is_overridden: number;
  title_snapshot: string;
  status: string;
  done_at: string | null;
  done_by: string | null;
  skip_reason: string | null;
  snooze_until: string | null;
  snooze_count: number;
  remind_count: number;
  last_reminded_at: string | null;
  prompted_at: string | null;
  created_at: string;
}

export function getState(key: string, fallback: string): string {
  const row = db.prepare("SELECT value FROM server_state WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? fallback;
}

export function setState(key: string, value: string): void {
  db.prepare(
    "INSERT INTO server_state(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
}

export function planVersion(): number {
  return Number(getState("plan_version", "1"));
}

export function bumpPlan(): number {
  const next = planVersion() + 1;
  setState("plan_version", String(next));
  return next;
}
