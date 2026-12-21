import { useMemo, useState } from "react";
import type { Priority, SavedView, SavedViewFilters } from "../types";
import { useStore } from "../store";
import { dateLabel, relativeDay } from "../lib/date";
import { durationLabel } from "../lib/duration";
import { dueDateBadge } from "../lib/deadline";
import { repeatLabel } from "../lib/recurrence";
import {
  filterTasksForSavedView,
  normalizeSavedViewFilters,
  savedViewSortLabel,
  savedViewSummary,
} from "../lib/savedView";
import { Filter } from "./Icons";

const ICONS = ["", "📌", "⭐", "🔥", "🎯", "📚", "💼", "🧘"];

const DUE_OPTIONS: { value: SavedViewFilters["due"]; label: string }[] = [
  { value: "any", label: "不限截止日期" },
  { value: "has", label: "有截止日期" },
  { value: "none", label: "未设截止日期" },
  { value: "overdue", label: "已过截止日期" },
  { value: "today", label: "今天截止" },
  { value: "week", label: "7 天内截止" },
];

export function SavedViewDialog({
  view,
  onClose,
  onSaved,
}: {
  view: SavedView | null;
  onClose: () => void;
  onSaved?: (v: SavedView) => void;
}) {
  const { state, createSavedView, updateSavedView } = useStore();
  const initial = normalizeSavedViewFilters(view?.filters);
  const [name, setName] = useState(view?.name ?? "");
  const [icon, setIcon] = useState(view?.icon ?? "");
  const [q, setQ] = useState(initial.q);
  const [projectId, setProjectId] = useState(
    initial.projectId === null ? "any" : String(initial.projectId),
  );
  const [tag, setTag] = useState(initial.tag);
  const [minPriority, setMinPriority] = useState(
    initial.minPriority === null ? "" : String(initial.minPriority),
  );
  const [status, setStatus] = useState<SavedViewFilters["status"]>(initial.status);
  const [due, setDue] = useState<SavedViewFilters["due"]>(initial.due);
  const [sort, setSort] = useState<SavedViewFilters["sort"]>(initial.sort);
  const [desc, setDesc] = useState(initial.desc);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const tagSuggestions = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of state.tasks) {
      if (t.status !== "active") continue;
      for (const x of t.tags) m.set(x, (m.get(x) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t]) => t);
  }, [state.tasks]);

  async function save() {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("给视图起个名字吧");
      return;
    }
    const filters = normalizeSavedViewFilters({
      q,
      projectId: projectId === "any" ? null : projectId === "none" ? "none" : Number(projectId),
      tag,
      minPriority: minPriority === "" ? null : (Number(minPriority) as Priority),
      status,
      due,
      sort,
      desc,
    });
    setBusy(true);
    setError("");
    try {
      const saved = view
        ? await updateSavedView(view.id, { name: trimmed, icon: icon || null, filters })
        : await createSavedView({ name: trimmed, icon: icon || null, filters });
      onSaved?.(saved);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div className="proj-card view-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h3>{view ? "编辑视图" : "新建保存视图"}</h3>
        <p className="hint view-dialog-hint">
          把常用筛选组合保存成一个视图，侧栏和手机端都可以一键打开，还能固定到手机底部导航。
        </p>

        <div className="view-form-grid">
          <div className="view-form-name">
            <label className="auth-label">视图名称</label>
            <input
              className="control"
              autoFocus
              value={name}
              maxLength={30}
              placeholder="比如：高优先级工作、逾期未完成"
              onChange={(e) => {
                setName(e.target.value);
                setError("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) void save();
              }}
            />
          </div>
          <div>
            <label className="auth-label">图标</label>
            <div className="chips view-icon-chips">
              {ICONS.map((ic) => (
                <button
                  key={ic || "none"}
                  type="button"
                  className={`chip${icon === ic ? " on" : ""}`}
                  onClick={() => setIcon(ic)}
                  title={ic ? "使用该图标" : "不使用图标"}
                >
                  {ic || "无"}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="view-form-grid two">
          <div>
            <label className="auth-label">关键词</label>
            <input
              className="control"
              value={q}
              maxLength={60}
              placeholder="标题 / 备注 / 标签 / 项目"
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <div>
            <label className="auth-label">项目</label>
            <select className="control" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="any">不限项目</option>
              <option value="none">收件箱（无项目）</option>
              {state.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="auth-label">标签</label>
            <input
              className="control"
              value={tag}
              maxLength={12}
              placeholder="不筛选留空；可写 工作 或 #工作"
              list="view-tag-options"
              onChange={(e) => setTag(e.target.value)}
            />
            <datalist id="view-tag-options">
              {tagSuggestions.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>
          <div>
            <label className="auth-label">优先级</label>
            <select className="control" value={minPriority} onChange={(e) => setMinPriority(e.target.value)}>
              <option value="">不限优先级</option>
              <option value="1">普通及以上</option>
              <option value="2">仅高优先级</option>
            </select>
          </div>
          <div>
            <label className="auth-label">任务状态</label>
            <select
              className="control"
              value={status}
              onChange={(e) => setStatus(e.target.value as SavedViewFilters["status"])}
            >
              <option value="active">进行中</option>
              <option value="paused">已暂停</option>
              <option value="all">全部（不含归档）</option>
            </select>
          </div>
          <div>
            <label className="auth-label">截止日期</label>
            <select
              className="control"
              value={due}
              onChange={(e) => setDue(e.target.value as SavedViewFilters["due"])}
            >
              {DUE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="auth-label">排序</label>
            <select
              className="control"
              value={sort}
              onChange={(e) => setSort(e.target.value as SavedViewFilters["sort"])}
            >
              <option value="planned">按计划日期</option>
              <option value="due">按截止日期</option>
              <option value="priority">按优先级</option>
              <option value="created">按创建时间</option>
            </select>
          </div>
          <div>
            <label className="auth-label">方向</label>
            <div className="chips">
              <button
                type="button"
                className={`chip${!desc ? " on" : ""}`}
                onClick={() => setDesc(false)}
              >
                正序 ↑
              </button>
              <button
                type="button"
                className={`chip${desc ? " on" : ""}`}
                onClick={() => setDesc(true)}
              >
                倒序 ↓
              </button>
            </div>
          </div>
        </div>

        {error && <div className="field-error">{error}</div>}

        <div className="proj-foot">
          <span />
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              取消
            </button>
            <button className="primary sm" onClick={() => void save()} disabled={busy}>
              {view ? "保存修改" : "创建视图"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function SavedViewPage({
  view,
  onOpenTask,
  onEdit,
  onDelete,
}: {
  view: SavedView;
  onOpenTask: (task: import("../types").Task) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { state, today } = useStore();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const tasks = useMemo(
    () =>
      filterTasksForSavedView(state.tasks, view.filters, {
        today,
        projects: state.projects,
      }),
    [state.tasks, state.projects, view.filters, today],
  );
  const summary = savedViewSummary(view.filters, state.projects);
  const finishedOnceIds = useMemo(
    () =>
      new Set(
        state.instances
          .filter((i) => i.status === "done" || i.status === "skipped")
          .map((i) => i.taskId),
      ),
    [state.instances],
  );
  const isFinishedOnce = (task: import("../types").Task) =>
    task.repeat.kind === "once" && finishedOnceIds.has(task.id);
  const pendingTasks = tasks.filter((t) => !isFinishedOnce(t));
  const finishedTasks = tasks.filter(isFinishedOnce);

  const renderTask = (task: import("../types").Task, muted = false) => {
    const project = task.projectId
      ? state.projects.find((p) => p.id === task.projectId) ?? null
      : null;
    const deadline = dueDateBadge(task.dueDate, today, !muted && task.status !== "paused");
    const planned = relativeDay(task.startDate, today);
    return (
      <button
        key={task.id}
        className={`line saved-view-line${task.status === "paused" || muted ? " is-paused" : ""}${
          muted ? " is-done" : ""
        }`}
        onClick={() => onOpenTask(task)}
      >
        <span className={`prio p${task.priority}`} />
        <span className="line-main">
          <span className="line-title">
            {task.priority === 2 && <em className="badge high">高</em>}
            {task.title}
            {task.status === "paused" && <em className="badge">已暂停</em>}
            {muted && <em className="badge">已完成</em>}
            {task.id < 0 && <em className="badge">待同步</em>}
          </span>
          <span className="line-meta">
            {project && (
              <span>
                <i className="dot" style={{ background: project.color }} />
                {project.name}
              </span>
            )}
            <span>
              计划 {planned}
              {task.dueTime ? ` ${task.dueTime}` : ""}
            </span>
            {deadline && <span className={`due-tag ${deadline.tone}`}>{deadline.text}</span>}
            {task.estimateMinutes ? (
              <span>预计 {durationLabel(task.estimateMinutes)}</span>
            ) : null}
            <span>{repeatLabel(task.repeat)}</span>
            {task.tags.slice(0, 3).map((t) => (
              <span key={t}>#{t}</span>
            ))}
          </span>
          {task.notes && <span className="line-notes">{task.notes}</span>}
        </span>
        <span className="line-side">
          {task.dueDate && (
            <span className="next muted">{dateLabel(task.dueDate).split(" ")[0]}</span>
          )}
        </span>
      </button>
    );
  };

  return (
    <div className="saved-view-page">
      <div className="saved-view-head">
        <div className="saved-view-heading">
          <div className="saved-view-title">
            <span className="view-icon">{view.icon || <Filter size={18} />}</span>
            {view.name}
          </div>
          <div className="saved-view-chips">
            {summary.length === 0 ? (
              <span className="hint">全部进行中任务</span>
            ) : (
              summary.map((s) => (
                <span className="chip sm" key={s}>
                  {s}
                </span>
              ))
            )}
            <span className="hint">· {savedViewSortLabel(view.filters)}</span>
          </div>
        </div>
        <div className="inline saved-view-actions">
          <button className="ghost sm" onClick={onEdit}>
            编辑筛选
          </button>
          <button
            className={`ghost sm danger${confirmDelete ? " armed" : ""}`}
            onClick={() => {
              if (!confirmDelete) {
                setConfirmDelete(true);
                window.setTimeout(() => setConfirmDelete(false), 3000);
                return;
              }
              onDelete();
            }}
          >
            {confirmDelete ? "确认删除？" : "删除视图"}
          </button>
        </div>
      </div>

      <div className="list-bar">
        <span className="list-count">匹配 {tasks.length} 个任务</span>
      </div>

      {tasks.length === 0 ? (
        <div className="empty">
          没有匹配该视图的任务。
          <br />
          可以点「编辑筛选」调整条件，或新建任务后再回来看看。
        </div>
      ) : (
        <>
          <div className="task-list">{pendingTasks.map((task) => renderTask(task))}</div>
          {pendingTasks.length === 0 && finishedTasks.length > 0 && (
            <div className="empty sm">没有未完成的任务了</div>
          )}
          {finishedTasks.length > 0 && (
            <details className="saved-view-done">
              <summary>已完成的一次性任务 {finishedTasks.length}</summary>
              <div className="task-list">{finishedTasks.map((task) => renderTask(task, true))}</div>
            </details>
          )}
        </>
      )}
    </div>
  );
}
