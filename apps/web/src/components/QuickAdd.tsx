import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { parseQuickAdd } from "../lib/quickparse";
import { relativeDay } from "../lib/date";
import { remindLabel, repeatLabel } from "../lib/recurrence";
import { durationLabel } from "../lib/duration";
import type { Task } from "../types";

export function QuickAdd({ onClose, initial = "" }: { onClose: () => void; initial?: string }) {
  const { saveTask, addInboxItem, today, state } = useStore();
  const [text, setText] = useState(initial);
  const [shake, setShake] = useState(false);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const projectNames = useMemo(() => state.projects.map((p) => p.name), [state.projects]);
  const parsed = useMemo(() => parseQuickAdd(text, today, projectNames), [text, today, projectNames]);
  const hasTitle = parsed.title.length > 0;
  const project = parsed.project
    ? state.projects.find((p) => p.name.toLowerCase() === parsed.project!.toLowerCase()) ?? null
    : null;

  async function captureInbox() {
    const raw = text.trim();
    if (!raw || busy) {
      setShake(true);
      window.setTimeout(() => setShake(false), 400);
      return;
    }
    setBusy(true);
    try {
      await addInboxItem(raw);
      onClose();
    } catch {
      /* 错误已通过 toast 提示，保持打开 */
    } finally {
      setBusy(false);
    }
  }

  function submit() {
    if (busy) return;
    if (!hasTitle) {
      setShake(true);
      window.setTimeout(() => setShake(false), 400);
      return;
    }
    const task: Task = {
      id: -Date.now(),
      title: parsed.title,
      projectId: project?.id ?? null,
      notes: "",
      priority: parsed.priority,
      tags: parsed.tags.slice(0, 5),
      checklist: [],
      subtasks: [],
      repeat: parsed.repeat ?? { kind: "once" },
      startDate: parsed.date ?? today,
      dueDate: null,
      dueTime: parsed.time,
      remindAt: state.settings.allDayRemindAt || "09:00",
      remindOffsets: parsed.remindOffsets ?? [0],
      remindMax: 3,
      estimateMinutes: parsed.estimateMinutes,
      pauseUntil: null,
      status: "active",
      version: 1,
      effectiveFrom: parsed.date ?? today,
      createdAt: new Date().toISOString(),
      deletedAt: null,
    };
    saveTask(task)
      .then(onClose)
      .catch(() => {
        /* 错误已 toast，保持打开让用户改 */
      });
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div className={`quick${shake ? " shake" : ""}`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="quick-input">
          <span className="quick-plus">＋</span>
          <input
            ref={inputRef}
            value={text}
            placeholder="快记一句话：明天 9点 交周报 @工作 #汇报 90分钟 提前1小时"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) submit();
              if (e.key === "Escape") onClose();
            }}
          />
        </div>
        <div className="quick-parse">
          {parsed.date && <span className="pill">{relativeDay(parsed.date, today)}</span>}
          {parsed.time && <span className="pill">{parsed.time}</span>}
          {parsed.estimateMinutes && <span className="pill">预计 {durationLabel(parsed.estimateMinutes)}</span>}
          {project && (
            <span className="pill">
              <i className="dot" style={{ background: project.color }} />@{project.name}
            </span>
          )}
          {parsed.repeat && <span className="pill">{repeatLabel(parsed.repeat)}</span>}
          {parsed.tags.map((t) => (
            <span key={t} className="pill">
              #{t}
            </span>
          ))}
          {parsed.remindOffsets && parsed.remindOffsets.length > 0 && (
            <span className="pill">{remindLabel(parsed.remindOffsets)}</span>
          )}
          {parsed.remindOffsets && parsed.remindOffsets.length === 0 && <span className="pill">不提醒</span>}
          {parsed.priority === 2 && <span className="pill warn">高优先级</span>}
          {parsed.priority === 0 && <span className="pill">低优先级</span>}
          {!parsed.date &&
            !parsed.time &&
            !parsed.repeat &&
            parsed.tags.length === 0 &&
            !parsed.project &&
            parsed.remindOffsets === null && (
              <span className="hint">可以写「明天 9点 交周报 @工作 #汇报 提前1小时」</span>
            )}
        </div>
        <div className="quick-foot">
          <span className="hint">Enter 添加任务 · Esc 取消</span>
          <div className="inline">
            <button className="ghost sm" disabled={busy || !text.trim()} onClick={() => void captureInbox()}>
              记到收集箱
            </button>
            <button className="primary sm" disabled={busy} onClick={submit}>
              添加任务
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
