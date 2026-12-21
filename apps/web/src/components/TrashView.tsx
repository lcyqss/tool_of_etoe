import { useCallback, useEffect, useMemo, useState } from "react";
import { api, taskFromApi, type ApiTrash, type TrashKind } from "../lib/api";
import { useStore } from "../store";
import type { Instance, Task } from "../types";
import { atTime, dateLabel } from "../lib/date";
import { repeatLabel } from "../lib/recurrence";

type TrashFilter = "all" | TrashKind;

const KIND_LABEL: Record<TrashKind, string> = {
  task: "任务",
  project: "项目",
  goal: "目标",
  block: "时间块",
  inbox: "速记",
};

const FILTERS: { key: TrashFilter; label: string; countKey: keyof ApiTrash["counts"] }[] = [
  { key: "all", label: "全部", countKey: "total" },
  { key: "task", label: "任务", countKey: "tasks" },
  { key: "project", label: "项目", countKey: "projects" },
  { key: "goal", label: "目标", countKey: "goals" },
  { key: "block", label: "时间块", countKey: "blocks" },
  { key: "inbox", label: "速记", countKey: "inbox" },
];

/** 恢复前的一行要能看一眼就知道：类型、原定时间、状态、删除时间 */
function trashTaskStatus(task: Task, inst: Instance | undefined) {
  const dueIso = atTime(task.startDate, task.dueTime ?? task.remindAt ?? "09:00");
  const dueMs = new Date(dueIso).getTime();
  const now = Date.now();

  if (inst?.status === "done") {
    const late = inst.doneAt ? new Date(inst.doneAt).getTime() > dueMs : false;
    return late
      ? { text: "逾期完成", tone: "warn" as const }
      : { text: "按时完成", tone: "ok" as const };
  }
  if (inst?.status === "skipped") return { text: "已跳过", tone: "muted" as const };

  if (task.repeat.kind === "once") {
    if (dueMs < now) {
      const days = Math.max(1, Math.ceil((now - dueMs) / 86400000));
      return { text: `逾期 ${days} 天`, tone: "warn" as const };
    }
    return { text: "未到期", tone: "muted" as const };
  }
  return { text: repeatLabel(task.repeat), tone: "muted" as const };
}

interface TrashEntry {
  key: string;
  kind: TrashKind;
  id: number;
  title: string;
  deletedAt: string;
  meta: string[];
  notes?: string;
  task?: Task;
  swatch?: string;
  status?: { text: string; tone: "ok" | "warn" | "muted" };
}

function deletedLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** 回收站：统一查看并恢复被删除的任务、项目、目标、时间块和速记 */
export function TrashView({ onOpenTask }: { onOpenTask: (t: Task) => void }) {
  const { state, reload, notify } = useStore();
  const [data, setData] = useState<ApiTrash | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<TrashFilter>("all");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await api.trash());
    } catch (e) {
      setError(e instanceof Error ? e.message : "读取回收站失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const entries = useMemo<TrashEntry[]>(() => {
    if (!data) return [];
    const arr: TrashEntry[] = [];

    for (const t of data.items.tasks) {
      const task = taskFromApi(t);
      const inst = state.instances.find((i) => i.taskId === task.id);
      const project = state.projects.find((p) => p.id === task.projectId);
      const status = trashTaskStatus(task, inst);
      const meta: string[] = [
        project ? project.name : "收件箱",
        `原定 ${dateLabel(task.startDate)}${task.dueTime ? ` ${task.dueTime}` : ""}`,
      ];
      if (task.repeat.kind !== "once") meta.push(repeatLabel(task.repeat));
      if (task.tags.length) meta.push(...task.tags.slice(0, 3).map((tag) => `#${tag}`));
      arr.push({
        key: `task:${task.id}`,
        kind: "task",
        id: task.id,
        title: task.title,
        deletedAt: t.deletedAt,
        meta,
        notes: task.notes,
        task,
        status,
      });
    }

    for (const p of data.items.projects) {
      arr.push({
        key: `project:${p.id}`,
        kind: "project",
        id: p.id,
        title: p.name,
        deletedAt: p.deletedAt,
        meta: ["恢复后回到项目列表"],
        swatch: p.color,
      });
    }

    for (const g of data.items.goals) {
      const meta = [`进度 ${g.currentValue} / ${g.targetValue}${g.unit || ""}`];
      if (g.dueDate) meta.push(`截止 ${g.dueDate}`);
      if (g.status === "done") meta.push("已完成");
      arr.push({
        key: `goal:${g.id}`,
        kind: "goal",
        id: g.id,
        title: g.title,
        deletedAt: g.deletedAt,
        meta,
        notes: g.notes || undefined,
      });
    }

    for (const b of data.items.blocks) {
      const project = state.projects.find((p) => p.id === b.projectId);
      const meta = [`${dateLabel(b.date)} ${b.startTime}–${b.endTime}`];
      if (project) meta.push(project.name);
      arr.push({
        key: `block:${b.id}`,
        kind: "block",
        id: b.id,
        title: b.title,
        deletedAt: b.deletedAt,
        meta,
        notes: b.notes || undefined,
      });
    }

    for (const i of data.items.inbox) {
      arr.push({
        key: `inbox:${i.id}`,
        kind: "inbox",
        id: i.id,
        title: i.content,
        deletedAt: i.deletedAt,
        meta: i.convertedAt ? ["曾转为任务"] : [],
      });
    }

    return arr.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1));
  }, [data, state.instances, state.projects]);

  async function restore(kind: TrashKind, id: number, title: string) {
    if (busy) return;
    setBusy(`${kind}:${id}`);
    try {
      await api.restoreTrash(kind, id);
      notify(`已恢复「${title}」`);
      await reload();
      await load();
    } catch (e) {
      notify(e instanceof Error ? e.message : "恢复失败");
    } finally {
      setBusy("");
    }
  }

  async function purge(kind: TrashKind, id: number, title: string) {
    if (busy) return;
    setBusy(`${kind}:${id}`);
    try {
      await api.deleteTrash(kind, id);
      setConfirming(null);
      notify(`已彻底删除「${title}」`);
      await reload();
      await load();
    } catch (e) {
      notify(e instanceof Error ? e.message : "删除失败");
    } finally {
      setBusy("");
    }
  }

  async function emptyAll() {
    if (busy || !data) return;
    setBusy("empty");
    try {
      const r = await api.emptyTrash();
      const total =
        r.removed.tasks +
        r.removed.projects +
        r.removed.goals +
        r.removed.blocks +
        r.removed.inbox;
      setConfirmEmpty(false);
      notify(`已清空回收站（${total} 项）`);
      await reload();
      await load();
    } catch (e) {
      notify(e instanceof Error ? e.message : "清空失败");
    } finally {
      setBusy("");
    }
  }

  if (loading && !data) return <div className="empty sm">正在读取回收站…</div>;
  if (error && !data)
    return (
      <div className="empty">
        {error}
        <div>
          <button className="ghost sm" onClick={() => void load()}>
            重试
          </button>
        </div>
      </div>
    );

  const counts = data?.counts ?? {
    tasks: 0,
    projects: 0,
    goals: 0,
    blocks: 0,
    inbox: 0,
    total: 0,
  };
  const q = query.trim().toLowerCase();
  const byFilter = filter === "all" ? entries : entries.filter((e) => e.kind === filter);
  const visible = q
    ? byFilter.filter(
        (e) =>
          e.title.toLowerCase().includes(q) ||
          (e.notes ?? "").toLowerCase().includes(q) ||
          e.meta.some((m) => m.toLowerCase().includes(q)),
      )
    : byFilter;
  const truncated =
    !!data &&
    ((data.items.tasks.length < counts.tasks) ||
      (data.items.projects.length < counts.projects) ||
      (data.items.goals.length < counts.goals) ||
      (data.items.blocks.length < counts.blocks) ||
      (data.items.inbox.length < counts.inbox));

  if (counts.total === 0) {
    return (
      <div className="empty">
        回收站是空的。删除的任务、项目、目标、时间块和速记会先来到这里，可随时恢复。
      </div>
    );
  }

  return (
    <div className="task-list trash-view">
      <div className="list-bar trash-bar">
        <span className="list-count">回收站共 {counts.total} 项</span>
        <span className="hint">按删除时间排序；恢复任务会按今天重新生成待办</span>
        <div className="trash-bar-actions">
          <button className="ghost sm" disabled={loading || !!busy} onClick={() => void load()}>
            {loading ? "刷新中…" : "刷新"}
          </button>
          <button
            className="ghost sm danger"
            disabled={!!busy}
            onClick={() => setConfirmEmpty(true)}
          >
            清空回收站
          </button>
        </div>
      </div>

      <div className="trash-tools">
        <div className="chips trash-filter">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              className={`chip${filter === f.key ? " on" : ""}`}
              onClick={() => setFilter(f.key)}
            >
              {f.label} {counts[f.countKey]}
            </button>
          ))}
        </div>
        <div className="trash-search">
          <input
            className="control"
            value={query}
            placeholder="搜索标题、备注或信息"
            aria-label="搜索回收站"
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button className="ghost sm trash-search-clear" onClick={() => setQuery("")}>
              清除
            </button>
          )}
        </div>
      </div>

      {confirmEmpty && (
        <div className="trash-confirm-bar">
          <span className="hint">
            确认彻底删除回收站里的全部 {counts.total} 项？此操作不可恢复。
          </span>
          <button className="ghost sm danger" disabled={!!busy} onClick={() => void emptyAll()}>
            {busy === "empty" ? "清空中…" : "确认清空"}
          </button>
          <button className="ghost sm" disabled={!!busy} onClick={() => setConfirmEmpty(false)}>
            取消
          </button>
        </div>
      )}

      {truncated && <div className="hint trash-limit">每类最多显示最近 {data?.limit ?? 200} 条。</div>}

      {visible.length === 0 ? (
        <div className="empty sm">{q ? "没有匹配的回收站条目。" : "这一类里没有内容。"}</div>
      ) : (
        visible.map((entry) => {
          const keyBusy = busy === `${entry.kind}:${entry.id}`;
          return (
            <div key={entry.key} className="line as-div trash-row" data-kind={entry.kind}>
              <span className={`badge trash-kind trash-kind-${entry.kind}`}>{KIND_LABEL[entry.kind]}</span>
              {entry.task ? (
                <button className="line-main bare" onClick={() => onOpenTask(entry.task!)}>
                  <span className="line-title">
                    {entry.title}
                    {entry.status && (
                      <em className={`badge status-${entry.status.tone}`}>{entry.status.text}</em>
                    )}
                  </span>
                  <span className="line-meta">
                    {entry.meta.map((m, i) => (
                      <span key={i}>{m}</span>
                    ))}
                    <span className="muted">删除于 {deletedLabel(entry.deletedAt)}</span>
                  </span>
                  {entry.notes && <span className="line-notes">{entry.notes}</span>}
                </button>
              ) : (
                <div className="line-main trash-main">
                  <span className="line-title">
                    {entry.swatch && <i className="trash-swatch" style={{ background: entry.swatch }} />}
                    <span className="trash-title-text">{entry.title}</span>
                  </span>
                  <span className="line-meta">
                    {entry.meta.map((m, i) => (
                      <span key={i}>{m}</span>
                    ))}
                    <span className="muted">删除于 {deletedLabel(entry.deletedAt)}</span>
                  </span>
                  {entry.notes && <span className="line-notes">{entry.notes}</span>}
                </div>
              )}
              <div className="trash-actions">
                {confirming === entry.key ? (
                  <>
                    <span className="hint trash-warn">彻底删除后不可恢复</span>
                    <button
                      className="ghost sm danger"
                      disabled={keyBusy}
                      onClick={() => void purge(entry.kind, entry.id, entry.title)}
                    >
                      {keyBusy ? "删除中…" : "确认删除"}
                    </button>
                    <button className="ghost sm" onClick={() => setConfirming(null)}>
                      取消
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      className="ghost sm"
                      disabled={keyBusy || (!!busy && busy !== `${entry.kind}:${entry.id}`)}
                      onClick={() => void restore(entry.kind, entry.id, entry.title)}
                    >
                      {keyBusy ? "处理中…" : "恢复"}
                    </button>
                    <button
                      className="ghost sm danger"
                      disabled={!!busy}
                      onClick={() => setConfirming(entry.key)}
                    >
                      彻底删除
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
