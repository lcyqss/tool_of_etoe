import { useMemo, useState } from "react";
import type { Priority, TaskTemplate, TaskTemplateData } from "../types";
import { useStore } from "../store";
import { durationLabel } from "../lib/duration";
import { X } from "./Icons";

function templateRepeatLabel(data: TaskTemplateData): string {
  if (data.kind !== "recurring" || !data.rrule) return "不循环";
  const r = data.rrule;
  const until = r.until ? `（至 ${r.until}）` : "";
  if (r.type === "daily") return ((r.interval ?? 1) === 1 ? "每天" : `每 ${r.interval} 天`) + until;
  if (r.type === "weekly") {
    const days = [...(r.days ?? [])].sort((a, b) => a - b);
    const names = ["日", "一", "二", "三", "四", "五", "六"];
    if (days.length === 5 && days.every((d) => d <= 5)) return `工作日${until}`;
    return `每周${days.map((d) => names[d % 7]).join("、")}${until}`;
  }
  return `每月 ${r.day ?? 1} 号${until}`;
}

function templateSummary(data: TaskTemplateData, projectName: string | null): string[] {
  const parts: string[] = [];
  if (projectName) parts.push(projectName);
  parts.push(templateRepeatLabel(data));
  if (data.estimateMinutes) parts.push(`预计 ${durationLabel(data.estimateMinutes)}`);
  if (data.dueTime) parts.push(data.dueTime);
  if (data.subtasks.length) parts.push(`子任务 ${data.subtasks.length}`);
  if (data.checklist.length) parts.push(`清单 ${data.checklist.length}`);
  if (data.tags.length) parts.push(data.tags.map((t) => `#${t}`).join(" "));
  return parts;
}

/** 从模板新建任务：支持搜索、编辑内容、从已有任务覆盖更新、离线使用模板创建任务 */
export function TaskTemplatePicker({ onClose }: { onClose: () => void }) {
  const { state, useTaskTemplate, removeTaskTemplate } = useStore();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<TaskTemplate | null>(null);
  const templates = state.taskTemplates;
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter((tpl) => {
      const d = tpl.data;
      return (
        tpl.name.toLowerCase().includes(q) ||
        d.title.toLowerCase().includes(q) ||
        d.tags.some((tag) => tag.toLowerCase().includes(q)) ||
        d.subtasks.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [templates, search]);

  if (editing) {
    const latest = templates.find((t) => t.id === editing.id) ?? editing;
    return <TemplateEditDialog template={latest} onClose={() => setEditing(null)} />;
  }

  async function useTemplate(tpl: TaskTemplate) {
    if (busyId !== null) return;
    setBusyId(tpl.id);
    try {
      await useTaskTemplate(tpl.id);
      onClose();
    } catch {
      /* 错误已 toast */
    } finally {
      setBusyId(null);
    }
  }

  async function removeTemplate(tpl: TaskTemplate) {
    if (busyId !== null) return;
    if (confirmId !== tpl.id) {
      setConfirmId(tpl.id);
      window.setTimeout(() => setConfirmId((prev) => (prev === tpl.id ? null : prev)), 3000);
      return;
    }
    setBusyId(tpl.id);
    try {
      await removeTaskTemplate(tpl.id);
      setConfirmId(null);
    } catch {
      /* 错误已 toast */
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div
        className="proj-card template-dialog"
        role="dialog"
        aria-label="任务模板"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="template-dialog-head">
          <div>
            <h3>从模板新建</h3>
            <p className="hint">
              模板会按今天创建一条新任务，保留项目、优先级、标签、预计时长与循环；子任务与检查清单恢复为未完成。离线时也可从模板创建任务，联网后自动同步。
            </p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭模板">
            <X size={16} />
          </button>
        </div>

        {templates.length > 0 && (
          <input
            className="control template-search"
            value={search}
            placeholder="搜索模板名称 / 任务标题 / 标签 / 子任务…"
            aria-label="搜索模板"
            onChange={(e) => setSearch(e.target.value)}
          />
        )}

        {templates.length === 0 ? (
          <div className="empty sm template-empty">
            还没有模板。打开任意已有任务，在抽屉底部点「存为模板」，或在任务行菜单里复制/编辑后保存。
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty sm template-empty">没有匹配的模板。</div>
        ) : (
          <div className="template-list">
            {filtered.map((tpl) => {
              const data = tpl.data;
              const project = data.projectId
                ? state.projects.find((p) => p.id === data.projectId) ?? null
                : null;
              return (
                <div className="template-row" key={tpl.id}>
                  <div className="template-main">
                    <div className="template-name">{tpl.name}</div>
                    <div className="template-task-title">{data.title}</div>
                    <div className="template-meta">
                      {templateSummary(data, project?.name ?? null).map((part) => (
                        <span key={part}>{part}</span>
                      ))}
                    </div>
                    {data.subtasks.length > 0 && (
                      <div className="hint template-subtasks">
                        子任务：{data.subtasks.join(" / ")}
                      </div>
                    )}
                  </div>
                  <div className="inline template-actions">
                    <button
                      className="primary sm"
                      disabled={busyId !== null}
                      onClick={() => void useTemplate(tpl)}
                    >
                      {busyId === tpl.id ? "创建中…" : "使用模板"}
                    </button>
                    <button
                      className="ghost sm"
                      disabled={busyId !== null}
                      onClick={() => setEditing(tpl)}
                    >
                      编辑
                    </button>
                    <button
                      className={`ghost sm danger${confirmId === tpl.id ? " armed" : ""}`}
                      disabled={busyId !== null}
                      onClick={() => void removeTemplate(tpl)}
                    >
                      {confirmId === tpl.id ? "确认删除？" : "删除"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <div className="proj-foot">
          <span className="hint">模板随账号同步，也包含在 JSON 导出备份中</span>
          <button className="ghost sm" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}

function TemplateEditDialog({
  template,
  onClose,
}: {
  template: TaskTemplate;
  onClose: () => void;
}) {
  const { state, updateTaskTemplate, overwriteTaskTemplateFromTask } = useStore();
  const d = template.data;
  const [name, setName] = useState(template.name);
  const [title, setTitle] = useState(d.title);
  const [projectId, setProjectId] = useState(d.projectId ? String(d.projectId) : "");
  const [priority, setPriority] = useState<Priority>(d.priority);
  const [estimate, setEstimate] = useState(d.estimateMinutes ? String(d.estimateMinutes) : "");
  const [dueTime, setDueTime] = useState(d.dueTime ?? "");
  const [tags, setTags] = useState(d.tags.join(", "));
  const [subtasks, setSubtasks] = useState(d.subtasks.join("\n"));
  const [checklist, setChecklist] = useState(d.checklist.map((c) => c.text).join("\n"));
  const [notes, setNotes] = useState(d.notes);
  const [overwriteTaskId, setOverwriteTaskId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const activeTasks = state.tasks.filter((t) => t.status !== "archived");

  async function save() {
    const trimmedName = name.trim();
    const trimmedTitle = title.trim();
    if (!trimmedName) {
      setError("模板名称不能为空");
      return;
    }
    if (!trimmedTitle) {
      setError("任务标题不能为空");
      return;
    }
    const estimateRaw = estimate.trim();
    if (estimateRaw) {
      const n = Number(estimateRaw);
      if (!Number.isInteger(n) || n < 1 || n > 1440) {
        setError("预计时长要在 1–1440 分钟之间");
        return;
      }
    }
    setBusy(true);
    setError("");
    try {
      const data: Record<string, unknown> = {
        ...d,
        title: trimmedTitle,
        projectId: projectId ? Number(projectId) : null,
        priority,
        estimateMinutes: estimateRaw ? Number(estimateRaw) : null,
        dueTime: dueTime || null,
        tags: tags
          .split(/[,，]/)
          .map((t) => t.trim().replace(/^#/, ""))
          .filter(Boolean)
          .slice(0, 5),
        subtasks: subtasks
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 30),
        checklist: checklist
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 20)
          .map((text) => ({ text, done: false })),
        notes,
      };
      await updateTaskTemplate(template.id, { name: trimmedName, data });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function overwriteFromTask() {
    if (!overwriteTaskId) {
      setError("请选择要用来覆盖模板的任务");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await overwriteTaskTemplateFromTask(template.id, Number(overwriteTaskId));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "覆盖失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div
        className="proj-card template-edit-dialog"
        role="dialog"
        aria-label="编辑模板"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="template-dialog-head">
          <div>
            <h3>编辑模板</h3>
            <p className="hint">修改模板名称与任务默认内容；循环规则沿用原模板（可在任务抽屉修改后覆盖更新）。</p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭编辑模板">
            <X size={16} />
          </button>
        </div>

        <div className="template-edit-grid two">
          <div>
            <label className="auth-label">模板名称</label>
            <input
              className="control"
              aria-label="模板名称"
              autoFocus
              value={name}
              maxLength={40}
              onChange={(e) => {
                setName(e.target.value);
                setError("");
              }}
            />
          </div>
          <div>
            <label className="auth-label">任务标题</label>
            <input
              className="control"
              aria-label="模板任务标题"
              value={title}
              maxLength={80}
              onChange={(e) => {
                setTitle(e.target.value);
                setError("");
              }}
            />
          </div>
          <div>
            <label className="auth-label">项目</label>
            <select
              className="control"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              <option value="">收件箱（无项目）</option>
              {state.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="auth-label">优先级</label>
            <select
              className="control"
              value={priority}
              onChange={(e) => setPriority(Number(e.target.value) as Priority)}
            >
              <option value={0}>低</option>
              <option value={1}>普通</option>
              <option value={2}>高</option>
            </select>
          </div>
          <div>
            <label className="auth-label">预计时长（分钟）</label>
            <input
              className="control"
              type="number"
              min={1}
              max={1440}
              aria-label="模板预计时长"
              value={estimate}
              placeholder="不设置"
              onChange={(e) => {
                setEstimate(e.target.value);
                setError("");
              }}
            />
          </div>
          <div>
            <label className="auth-label">提醒时刻</label>
            <input
              className="control time"
              type="time"
              aria-label="模板提醒时刻"
              value={dueTime}
              onChange={(e) => setDueTime(e.target.value)}
            />
          </div>
        </div>
        <label className="auth-label">标签（逗号分隔）</label>
        <input
          className="control"
          aria-label="模板标签"
          value={tags}
          placeholder="比如：工作, 汇报"
          onChange={(e) => setTags(e.target.value)}
        />
        <div className="template-edit-grid two">
          <div>
            <label className="auth-label">子任务（每行一个）</label>
            <textarea
              className="control"
              rows={3}
              aria-label="模板子任务"
              value={subtasks}
              onChange={(e) => setSubtasks(e.target.value)}
            />
          </div>
          <div>
            <label className="auth-label">检查清单（每行一项）</label>
            <textarea
              className="control"
              rows={3}
              aria-label="模板检查清单"
              value={checklist}
              onChange={(e) => setChecklist(e.target.value)}
            />
          </div>
        </div>
        <label className="auth-label">备注</label>
        <textarea
          className="control"
          rows={2}
          aria-label="模板备注"
          value={notes}
          maxLength={2000}
          onChange={(e) => setNotes(e.target.value)}
        />

        {error && <div className="field-error">{error}</div>}
        <div className="proj-foot">
          <span className="hint">循环：{templateRepeatLabel(d)}</span>
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              取消
            </button>
            <button className="primary sm" disabled={busy} onClick={() => void save()}>
              {busy ? "保存中…" : "保存模板"}
            </button>
          </div>
        </div>

        <div className="template-overwrite">
          <div className="setting-title">从已有任务覆盖更新</div>
          <div className="hint">用某条未归档任务的全部属性、循环和子任务重置当前模板内容（模板名称不变）。</div>
          <div className="inline mt8">
            <select
              className="control"
              aria-label="选择要覆盖模板的任务"
              value={overwriteTaskId}
              onChange={(e) => setOverwriteTaskId(e.target.value)}
            >
              <option value="">选择任务…</option>
              {activeTasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                  {t.status === "paused" ? "（已暂停）" : ""}
                </option>
              ))}
            </select>
            <button
              className="ghost sm"
              disabled={busy || !overwriteTaskId}
              onClick={() => void overwriteFromTask()}
            >
              用所选任务覆盖
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
