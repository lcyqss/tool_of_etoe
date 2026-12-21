/** 任务版本历史：每次创建/编辑/回滚追加一份快照，支持查看历史与一键恢复到旧版本。 */
import { db, type TaskRow } from "./db.ts";
import { nowIso } from "./time.ts";
import {
  changedFieldLabels,
  snapshotFromJson,
  snapshotFromTaskRow,
  type TaskSnapshot,
} from "./revisionSnapshot.ts";
import { checklistField, dateStr, intIn, offsetsField, str, subtasksField, tagsField, timeStr } from "./domain.ts";
import { validateRrule } from "./recurrence.ts";

const MAX_REVISIONS_PER_TASK = 50;
const DEFAULT_REVISION_LIMIT = 30;

export interface TaskRevisionRow {
  id: number;
  user_id: number;
  task_id: number;
  version: number;
  snapshot: string;
  summary: string;
  created_at: string;
}

function snapshotForTask(t: TaskRow): TaskSnapshot {
  const snap = snapshotFromTaskRow(t);
  const rows = db
    .prepare("SELECT title, done FROM task_subtask WHERE task_id = ? AND user_id = ? ORDER BY sort, id")
    .all(t.id, t.user_id) as unknown as { title: string; done: number }[];
  snap.subtasks = rows.map((r) => ({ title: r.title, done: r.done === 1 }));
  return snap;
}

function insertRevision(userId: number, taskId: number, version: number, snapshot: TaskSnapshot, summary: string, createdAt: string): void {
  db.prepare(
    "INSERT INTO task_revision(user_id, task_id, version, snapshot, summary, created_at) VALUES(?,?,?,?,?,?)",
  ).run(userId, taskId, version, JSON.stringify(snapshot), summary.slice(0, 120), createdAt);
  db.prepare(
    `DELETE FROM task_revision
      WHERE user_id = ? AND task_id = ? AND id NOT IN (
        SELECT id FROM task_revision WHERE user_id = ? AND task_id = ? ORDER BY id DESC LIMIT ?
      )`,
  ).run(userId, taskId, userId, taskId, MAX_REVISIONS_PER_TASK);
}

export function captureTaskSnapshot(t: TaskRow): TaskSnapshot {
  return snapshotForTask(t);
}

export function ensureTaskRevisionBaseline(t: TaskRow, snapshot?: TaskSnapshot): void {
  const count = (
    db
      .prepare("SELECT COUNT(*) AS n FROM task_revision WHERE user_id = ? AND task_id = ?")
      .get(t.user_id, t.id) as { n: number }
  ).n;
  if (count > 0) return;
  insertRevision(
    t.user_id,
    t.id,
    t.version,
    snapshot ?? snapshotForTask(t),
    "初始版本",
    t.updated_at || t.created_at || nowIso(),
  );
}

export function recordTaskRevision(
  before: TaskRow | null,
  after: TaskRow,
  opts: { summary?: string; createdAt?: string; beforeSnapshot?: TaskSnapshot } = {},
): void {
  try {
    if (before) ensureTaskRevisionBaseline(before, opts.beforeSnapshot);
    const afterSnap = snapshotForTask(after);
    let summary = opts.summary ?? "";
    if (!summary) {
      if (!before) {
        summary = "创建任务";
      } else {
        const labels = changedFieldLabels(opts.beforeSnapshot ?? snapshotForTask(before), afterSnap);
        summary = labels.length ? `修改：${labels.join("、")}` : "编辑任务";
      }
    }
    insertRevision(
      after.user_id,
      after.id,
      after.version,
      afterSnap,
      summary,
      opts.createdAt ?? after.updated_at ?? nowIso(),
    );
  } catch {
    /* 版本记录失败不影响任务保存主流程 */
  }
}

export function listTaskRevisions(task: TaskRow, limit = DEFAULT_REVISION_LIMIT) {
  ensureTaskRevisionBaseline(task);
  const n = Math.min(100, Math.max(1, Math.floor(limit) || DEFAULT_REVISION_LIMIT));
  const fallback = snapshotForTask(task);
  const rows = db
    .prepare("SELECT * FROM task_revision WHERE user_id = ? AND task_id = ? ORDER BY id DESC LIMIT ?")
    .all(task.user_id, task.id, n) as unknown as TaskRevisionRow[];
  return rows.map((r) => ({
    id: r.id,
    taskId: r.task_id,
    version: r.version,
    summary: r.summary,
    createdAt: r.created_at,
    snapshot: snapshotFromJson(r.snapshot, fallback),
  }));
}

export function getTaskRevision(userId: number, taskId: number, revisionId: number): TaskRevisionRow | undefined {
  return db
    .prepare("SELECT * FROM task_revision WHERE id = ? AND user_id = ? AND task_id = ?")
    .get(revisionId, userId, taskId) as unknown as TaskRevisionRow | undefined;
}

export interface RestoredTaskFields {
  title: string;
  projectId: number | null;
  notes: string | null;
  priority: number;
  tags: string;
  checklist: string;
  kind: "once" | "recurring";
  startDate: string;
  dueDate: string | null;
  dueTime: string | null;
  remindAt: string | null;
  rrule: string | null;
  remindOffsets: string;
  remindMax: number;
  estimateMinutes: number | null;
  subtasks: { title: string; done: boolean }[];
}

function tryOr<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/** 从历史快照校验并还原可编辑字段；损坏字段回退当前值，已删除项目自动置空。 */
export function restoreTaskFieldsFromRevision(task: TaskRow, revision: TaskRevisionRow): RestoredTaskFields {
  const fallback = snapshotForTask(task);
  const snap = snapshotFromJson(revision.snapshot, fallback);
  let kind: "once" | "recurring" = fallback.kind;
  let rruleJson: string | null = task.rrule;
  try {
    if (snap.kind === "recurring") {
      const err = validateRrule(snap.rrule);
      if (err) throw new Error(err);
      kind = "recurring";
      rruleJson = JSON.stringify(snap.rrule);
    } else {
      kind = "once";
      rruleJson = null;
    }
  } catch {
    kind = fallback.kind;
    rruleJson = task.rrule;
  }
  let projectId = typeof snap.projectId === "number" && Number.isInteger(snap.projectId) && snap.projectId > 0 ? snap.projectId : null;
  if (projectId !== null) {
    const owned = db
      .prepare("SELECT id FROM project WHERE id = ? AND user_id = ? AND deleted_at IS NULL")
      .get(projectId, task.user_id);
    if (!owned) projectId = null;
  }
  const rawOffsets = snap.remindOffsets.length ? snap.remindOffsets : fallback.remindOffsets;
  const startDate = tryOr(() => dateStr(snap.startDate, "startDate"), fallback.startDate);
  let dueDate: string | null =
    snap.dueDate === null
      ? null
      : tryOr(() => dateStr(snap.dueDate, "dueDate"), fallback.dueDate);
  if (dueDate && dueDate < startDate) {
    dueDate = fallback.dueDate && fallback.dueDate >= startDate ? fallback.dueDate : null;
  }
  return {
    title: tryOr(() => str(snap.title, "title", 1, 80), fallback.title),
    projectId,
    notes: typeof snap.notes === "string" && snap.notes.length ? snap.notes.slice(0, 2000) : null,
    priority: tryOr(() => intIn(snap.priority, "priority", 0, 2, fallback.priority), fallback.priority),
    tags: JSON.stringify(tryOr(() => tagsField(snap.tags, "tags"), fallback.tags)),
    checklist: JSON.stringify(tryOr(() => checklistField(snap.checklist, "checklist"), fallback.checklist)),
    kind,
    startDate,
    dueDate,
    dueTime: snap.dueTime === null ? null : tryOr(() => timeStr(snap.dueTime, "dueTime"), fallback.dueTime),
    remindAt: snap.remindAt === null ? null : tryOr(() => timeStr(snap.remindAt, "remindAt"), fallback.remindAt),
    rrule: rruleJson,
    remindOffsets: JSON.stringify(
      tryOr(() => (rawOffsets.length ? offsetsField(rawOffsets, "remindOffsets") : fallback.remindOffsets), fallback.remindOffsets),
    ),
    remindMax: tryOr(() => intIn(snap.remindMax, "remindMax", 1, 5, fallback.remindMax), fallback.remindMax),
    estimateMinutes:
      snap.estimateMinutes === null
        ? null
        : tryOr(() => {
            const n = Number(snap.estimateMinutes);
            if (!Number.isInteger(n) || n < 1 || n > 1440) throw new Error("bad estimate");
            return n;
          }, fallback.estimateMinutes),
    subtasks: tryOr(() => subtasksField(snap.subtasks, "subtasks"), fallback.subtasks),
  };
}
