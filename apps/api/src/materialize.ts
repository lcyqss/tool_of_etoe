import { db, bumpPlan, type TaskRow, type UserRow } from "./db.ts";
import { occursOn } from "./recurrence.ts";
import { addDays, diffDays, localDate, localTime, nowIso, zonedToUtc } from "./time.ts";

export const WINDOW_BACK = 1;
export const WINDOW_AHEAD = 14;

/**
 * 补齐实例：删掉"不该再有"的 pending，插入缺的（docs/spec/02 §1.3）。
 * 已完成/已跳过、以及被用户「只改这一次」覆盖的实例，永远不动。
 */
export function materialize(user: UserRow): number {
  const today = localDate(user.timezone);
  const from = addDays(today, -WINDOW_BACK);
  const to = addDays(today, WINDOW_AHEAD);

  // 暂停到指定日期的任务到期自动恢复（effective_from 设为今天，避免补出暂停期间的实例）
  const resumed = db
    .prepare(
      "UPDATE task SET status = 'active', pause_until = NULL, effective_from = ?, updated_at = ? WHERE user_id = ? AND status = 'paused' AND pause_until IS NOT NULL AND pause_until <= ?",
    )
    .run(today, nowIso(), user.id, today);
  if (Number(resumed.changes) > 0) bumpPlan(user.id);

  const tasks = db
    .prepare("SELECT * FROM task WHERE user_id = ? AND status = 'active'")
    .all(user.id) as unknown as TaskRow[];

  // 取窗口内所有状态的实例：完成/跳过的也占着 (task_id, due_date) 唯一键，
  // 如果只查 pending，就会每轮都尝试插入、被 IGNORE 掉、却仍算作"有变更"
  const allRows = db
    .prepare(
      `SELECT id, task_id, due_date, due_at, status, is_overridden, moved_from
         FROM task_instance
        WHERE user_id = ? AND due_date BETWEEN ? AND ?`,
    )
    .all(user.id, from, to) as unknown as {
    id: number;
    task_id: number;
    due_date: string;
    due_at: string;
    status: string;
    is_overridden: number;
    moved_from: string | null;
  }[];

  // 被顺延走的那些日期，不要再补一条新的出来。
  // moved_from 可能是 "2026-11-01,2026-11-02"（连续顺延过两次）
  const consumed = new Set<string>();
  for (const r of allRows) {
    if (!r.moved_from) continue;
    for (const d of r.moved_from.split(",")) {
      if (d) consumed.add(`${r.task_id}@${d}`);
    }
  }

  const desired = new Map<string, { task: TaskRow; date: string }>();
  for (const task of tasks) {
    // 一次性任务只有一天，而且可能已经过期很久——不能被生成窗口排除掉，
    // 否则"9 天前该交的周报"会直接从界面上消失。
    if (task.kind === "once") {
      const date = task.start_date;
      if (date <= to && diffDays(date, today) <= 365 && occursOn(task, date) && !consumed.has(`${task.id}@${date}`)) {
        desired.set(`${task.id}@${date}`, { task, date });
      }
      continue;
    }
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (occursOn(task, d) && !consumed.has(`${task.id}@${d}`)) {
        desired.set(`${task.id}@${d}`, { task, date: d });
      }
    }
  }

  const existingKeys = new Set(allRows.map((r) => `${r.task_id}@${r.due_date}`));
  const pending = allRows.filter((r) => r.status === "pending");
  const pendingMap = new Map(pending.map((p) => [`${p.task_id}@${p.due_date}`, p]));
  const effectiveFrom = new Map(tasks.map((t) => [t.id, t.effective_from]));
  let changed = 0;
  let nDel = 0;
  let nIns = 0;
  let nTouch = 0;

  const del = db.prepare("DELETE FROM task_instance WHERE id = ?");
  for (const row of pending) {
    if (row.is_overridden) continue;
    const key = `${row.task_id}@${row.due_date}`;
    if (desired.has(key)) continue;
    // 改规则时选了「从明天生效」：今天的实例属于旧规则，保留
    const eff = effectiveFrom.get(row.task_id);
    if (eff && row.due_date < eff) continue;
    del.run(row.id);
    nDel++;
    changed++;
  }

  const ins = db.prepare(
    `INSERT OR IGNORE INTO task_instance
       (task_id, user_id, due_date, due_at, title_snapshot, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const touch = db.prepare("UPDATE task_instance SET due_at = ? WHERE id = ?");
  for (const [key, { task, date }] of desired) {
    const clock = task.due_time ?? task.remind_at ?? user.all_day_remind_at;
    const dueAt = zonedToUtc(date, clock, user.timezone);
    const row = pendingMap.get(key);
    if (row) {
      // 时间被改了：把还没发生的实例挪到新时刻
      if (!row.is_overridden && row.due_at !== dueAt) {
        touch.run(dueAt, row.id);
        nTouch++;
        changed++;
      }
      continue;
    }
    if (existingKeys.has(key)) continue; // 已存在但是已完成/已跳过，别重复插
    // 一次性任务可能落在窗口外（老任务），唯一键会挡掉重复插入，
    // 所以用 changes 判断到底有没有真的写进去
    const info = ins.run(task.id, user.id, date, dueAt, task.title, nowIso());
    if (Number(info.changes) > 0) {
      nIns++;
      changed++;
    }
  }

  if (changed > 0) bumpPlan(user.id);
  return changed;
}

/**
 * 用户切换时区后，把尚未完成的实例按新的本地墙钟时间重排。
 * - 普通实例：沿用任务当前时刻（due_time / remind_at / 全天默认提醒时刻），日期不变；
 * - 「只改这一次」覆盖过时刻的实例：沿用旧时区里的本地时刻，避免自定义时间被重置；
 * - 已完成/已跳过等历史实例保持原样，不改写历史发生时间。
 */
export function rezonePendingInstances(user: UserRow, oldTz: string, newTz: string): number {
  const rows = db
    .prepare(
      `SELECT i.id, i.due_date, i.due_at, i.is_overridden, t.due_time, t.remind_at
         FROM task_instance i
         JOIN task t ON t.id = i.task_id
        WHERE i.user_id = ? AND i.status = 'pending'`,
    )
    .all(user.id) as unknown as {
    id: number;
    due_date: string;
    due_at: string;
    is_overridden: number;
    due_time: string | null;
    remind_at: string | null;
  }[];
  const upd = db.prepare("UPDATE task_instance SET due_at = ? WHERE id = ?");
  let changed = 0;
  for (const r of rows) {
    const old = new Date(r.due_at);
    if (Number.isNaN(old.getTime())) continue;
    const clock =
      r.is_overridden === 1
        ? localTime(oldTz, old)
        : (r.due_time ?? r.remind_at ?? user.all_day_remind_at);
    const next = zonedToUtc(r.due_date, clock, newTz);
    if (next !== old.toISOString()) {
      upd.run(next, r.id);
      changed += 1;
    }
  }
  return changed;
}
