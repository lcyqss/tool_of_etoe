import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { broadcastPlan } from "./realtime.ts";

const file = process.env.ETOE_DB ?? resolve(process.cwd(), "data/app.db");
/** 数据库文件的绝对路径，备份脚本按它推导备份目录 */
export const dbFile = file;
mkdirSync(dirname(file), { recursive: true });

const schema = readFileSync(fileURLToPath(new URL("./schema.sql", import.meta.url)), "utf8");

export const db = new DatabaseSync(file);
db.exec(schema);

/**
 * 老库补列。schema.sql 用的是 CREATE TABLE IF NOT EXISTS，
 * 对已存在的表不会加字段，所以增量迁移只能写在这里。
 */
function migrate(): void {
  const cols = db.prepare("PRAGMA table_info(user)").all() as unknown as { name: string }[];
  const has = (name: string) => cols.some((c) => c.name === name);

  if (!has("role")) db.exec("ALTER TABLE user ADD COLUMN role TEXT NOT NULL DEFAULT 'member'");
  if (!has("status")) db.exec("ALTER TABLE user ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  if (!has("disabled_at")) db.exec("ALTER TABLE user ADD COLUMN disabled_at TEXT");
  if (!has("last_login_at")) db.exec("ALTER TABLE user ADD COLUMN last_login_at TEXT");

  // 没有管理员时，把最早创建的那个用户升为管理员，否则没人能进管理页
  const admins = (db.prepare("SELECT COUNT(*) AS n FROM user WHERE role = 'admin'").get() as { n: number }).n;
  if (admins === 0) {
    db.exec("UPDATE user SET role = 'admin' WHERE id = (SELECT MIN(id) FROM user)");
  }

  // 顺延过的实例要记住"原来在哪一天"，否则补齐实例时会把它又生成一遍
  const instCols = db.prepare("PRAGMA table_info(task_instance)").all() as unknown as { name: string }[];
  if (!instCols.some((c) => c.name === "moved_from")) {
    db.exec("ALTER TABLE task_instance ADD COLUMN moved_from TEXT");
  }
  // 实例级"今天不再提醒"：任务仍然待办，只是今天不再弹
  if (!instCols.some((c) => c.name === "mute_until")) {
    db.exec("ALTER TABLE task_instance ADD COLUMN mute_until TEXT");
  }
  // 真正响过多少次（含推迟后的提醒和逾期催促），只用于显示，不参与每日额度
  if (!instCols.some((c) => c.name === "fire_count")) {
    db.exec("ALTER TABLE task_instance ADD COLUMN fire_count INTEGER NOT NULL DEFAULT 0");
  }
  // 本轮提醒的首次处置（done/skip/snooze），用于「首次选择优先」的仲裁
  if (!instCols.some((c) => c.name === "acted_kind")) {
    db.exec("ALTER TABLE task_instance ADD COLUMN acted_kind TEXT");
  }
}

migrate();

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  totp_secret: string | null;
  timezone: string;
  all_day_remind_at: string;
  created_at: string;
  role: "admin" | "member";
  status: "active" | "disabled";
  disabled_at: string | null;
  last_login_at: string | null;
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
  mute_until: string | null;
  /** 本轮提醒的首次处置：done / skip / snooze；下一条提醒触发时清空 */
  acted_kind: string | null;
  fire_count: number;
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
  // 实时通道：告诉所有在线设备「计划变了」
  broadcastPlan(next);
  return next;
}
