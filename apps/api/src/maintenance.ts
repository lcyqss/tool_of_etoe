/**
 * 维护任务：按用户设置自动清理超过保留天数的回收站内容。
 * trashRetentionDays = 0 表示关闭；保留天数按回收时间（task 为 deleted_at/updated_at）计算。
 */
import { db, bumpPlan, type UserRow } from "./db.ts";
import { getSettings } from "./domain.ts";

export function purgeExpiredTrash(nowMs: number = Date.now()): {
  users: number;
  tasks: number;
  projects: number;
  goals: number;
  blocks: number;
  inbox: number;
} {
  const result = { users: 0, tasks: 0, projects: 0, goals: 0, blocks: 0, inbox: 0 };
  let users: (UserRow & { trash_retention_days?: number })[];
  try {
    users = db.prepare("SELECT * FROM user WHERE status = 'active'").all() as unknown as UserRow[];
  } catch {
    return result;
  }
  for (const user of users) {
    let days = 0;
    try {
      days = Number(getSettings(user.id).trashRetentionDays ?? 0);
    } catch {
      days = 0;
    }
    if (!Number.isFinite(days) || days <= 0) continue;
    const cutoff = new Date(nowMs - days * 86_400_000).toISOString();
    let removedTasks = 0;
    let removedProjects = 0;
    let removedGoals = 0;
    let removedBlocks = 0;
    let removedInbox = 0;
    db.exec("BEGIN");
    try {
      const expiredTaskIds = (
        db
          .prepare(
            `SELECT id FROM task
              WHERE user_id = ? AND status = 'archived'
                AND COALESCE(deleted_at, updated_at, created_at) < ?`,
          )
          .all(user.id, cutoff) as unknown as { id: number }[]
      ).map((r) => r.id);
      for (const taskId of expiredTaskIds) {
        db.prepare("DELETE FROM task_subtask WHERE task_id = ? AND user_id = ?").run(taskId, user.id);
        db.prepare("DELETE FROM task_revision WHERE task_id = ? AND user_id = ?").run(taskId, user.id);
        db.prepare("DELETE FROM task_instance WHERE task_id = ? AND user_id = ?").run(taskId, user.id);
        db.prepare("DELETE FROM task WHERE id = ? AND user_id = ?").run(taskId, user.id);
      }
      removedTasks = expiredTaskIds.length;

      const expiredProjectIds = (
        db
          .prepare("SELECT id FROM project WHERE user_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?")
          .all(user.id, cutoff) as unknown as { id: number }[]
      ).map((r) => r.id);
      const ts = new Date(nowMs).toISOString();
      for (const projectId of expiredProjectIds) {
        db.prepare("UPDATE task SET project_id = NULL, updated_at = ? WHERE project_id = ? AND user_id = ?").run(
          ts,
          projectId,
          user.id,
        );
        db.prepare("UPDATE goal SET project_id = NULL, updated_at = ? WHERE project_id = ? AND user_id = ?").run(
          ts,
          projectId,
          user.id,
        );
        db.prepare("UPDATE time_block SET project_id = NULL, updated_at = ? WHERE project_id = ? AND user_id = ?").run(
          ts,
          projectId,
          user.id,
        );
        db.prepare("DELETE FROM project WHERE id = ? AND user_id = ?").run(projectId, user.id);
      }
      removedProjects = expiredProjectIds.length;

      removedGoals = Number(
        db
          .prepare("DELETE FROM goal WHERE user_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?")
          .run(user.id, cutoff).changes,
      );
      removedBlocks = Number(
        db
          .prepare("DELETE FROM time_block WHERE user_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?")
          .run(user.id, cutoff).changes,
      );
      removedInbox = Number(
        db
          .prepare("DELETE FROM inbox_item WHERE user_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?")
          .run(user.id, cutoff).changes,
      );
      // 过期临时/归档任务可能仍留在用户其它记录中；清理关联的 caldav_link 避免悬空
      if (removedTasks > 0) {
        try {
          db.prepare(
            "DELETE FROM caldav_link WHERE user_id = ? AND collection = 'tasks' AND entity_id NOT IN (SELECT id FROM task WHERE user_id = ?)",
          ).run(user.id, user.id);
        } catch {
          /* 旧库/表缺失时忽略 */
        }
      }
      db.exec("COMMIT");
    } catch {
      db.exec("ROLLBACK");
      continue;
    }
    if (removedTasks + removedProjects + removedGoals + removedBlocks + removedInbox > 0) {
      result.users += 1;
      result.tasks += removedTasks;
      result.projects += removedProjects;
      result.goals += removedGoals;
      result.blocks += removedBlocks;
      result.inbox += removedInbox;
      bumpPlan(user.id);
    }
  }
  return result;
}
