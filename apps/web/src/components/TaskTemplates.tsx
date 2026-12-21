import { useState } from "react";
import type { TaskTemplate, TaskTemplateData } from "../types";
import { useStore } from "../store";
import { durationLabel } from "../lib/duration";
import { X } from "./Icons";

function templateRepeatLabel(data: TaskTemplateData): string {
  if (data.kind !== "recurring" || !data.rrule) return "不循环";
  const r = data.rrule;
  if (r.type === "daily") return (r.interval ?? 1) === 1 ? "每天" : `每 ${r.interval} 天`;
  if (r.type === "weekly") {
    const days = [...(r.days ?? [])].sort((a, b) => a - b);
    const names = ["日", "一", "二", "三", "四", "五", "六"];
    if (days.length === 5 && days.every((d) => d <= 5)) return "工作日";
    return `每周${days.map((d) => names[d % 7]).join("、")}`;
  }
  return `每月 ${r.day ?? 1} 号`;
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

/** 从模板新建任务：选择模板即可在今日创建一条任务（子任务/清单勾选重置） */
export function TaskTemplatePicker({ onClose }: { onClose: () => void }) {
  const { state, useTaskTemplate, removeTaskTemplate } = useStore();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const templates = state.taskTemplates;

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
              模板会按今天创建一条新任务，保留项目、优先级、标签、预计时长与循环；子任务与检查清单恢复为未完成。
            </p>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭模板">
            <X size={16} />
          </button>
        </div>

        {templates.length === 0 ? (
          <div className="empty sm template-empty">
            还没有模板。打开任意已有任务，在抽屉底部点「存为模板」，或在任务行菜单里复制/编辑后保存。
          </div>
        ) : (
          <div className="template-list">
            {templates.map((tpl) => {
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
