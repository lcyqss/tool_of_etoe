import { db, bumpPlan, type TaskRow, type UserRow } from "./db.ts";
import { occursOn } from "./recurrence.ts";
import { addDays, diffDays, localDate, nowIso, zonedToUtc } from "./time.ts";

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

  const tasks = db
    .prepare("SELECT * FROM task WHERE user_id = ? AND status = 'active'")
    .all(user.id) as unknown as TaskRow[];

  const desired = new Map<string, { task: TaskRow; date: string }>();
  for (const task of tasks) {
    // 一次性任务只有一天，而且可能已经过期很久——不能被生成窗口排除掉，
    // 否则"9 天前该交的周报"会直接从界面上消失。
    if (task.kind === "once") {
      const date = task.start_date;
      if (date <= to && diffDays(date, today) <= 365 && occursOn(task, date)) {
        desired.set(`${task.id}@${date}`, { task, date });
      }
      continue;
    }
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (occursOn(task, d)) desired.set(`${task.id}@${d}`, { task, date: d });
    }
  }

  const pending = db
    .prepare("SELECT id, task_id, due_date, is_overridden FROM task_instance WHERE user_id = ? AND status = 'pending'")
    .all(user.id) as unknown as {
    id: number;
    task_id: number;
    due_date: string;
    is_overridden: number;
  }[];

  const existing = new Set(pending.map((p) => `${p.task_id}@${p.due_date}`));
  let changed = 0;

  const del = db.prepare("DELETE FROM task_instance WHERE id = ?");
  for (const row of pending) {
    if (row.is_overridden) continue;
    if (!desired.has(`${row.task_id}@${row.due_date}`)) {
      del.run(row.id);
      changed++;
    }
  }

  const ins = db.prepare(
    `INSERT OR IGNORE INTO task_instance
       (task_id, user_id, due_date, due_at, title_snapshot, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const [key, { task, date }] of desired) {
    if (existing.has(key)) continue;
    const clock = task.due_time ?? task.remind_at ?? user.all_day_remind_at;
    ins.run(task.id, user.id, date, zonedToUtc(date, clock, user.timezone), task.title, nowIso());
    changed++;
  }

  if (changed > 0) bumpPlan();
  return changed;
}
