import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { parseQuickAdd } from "../lib/quickparse";
import { relativeDay } from "../lib/date";
import { repeatLabel } from "../lib/recurrence";
import type { Task } from "../types";

export function QuickAdd({ onClose, initial = "" }: { onClose: () => void; initial?: string }) {
  const { saveTask, today, state } = useStore();
  const [text, setText] = useState(initial);
  const [shake, setShake] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const parsed = useMemo(() => parseQuickAdd(text, today), [text, today]);
  const hasTitle = parsed.title.length > 0;

  function submit() {
    if (!hasTitle) {
      setShake(true);
      window.setTimeout(() => setShake(false), 400);
      return;
    }
    const task: Task = {
      id: -Date.now(),
      title: parsed.title,
      projectId: null,
      notes: "",
      priority: parsed.priority,
      tags: parsed.tags.slice(0, 5),
      checklist: [],
      repeat: parsed.repeat ?? { kind: "once" },
      startDate: parsed.date ?? today,
      dueTime: parsed.time,
      remindAt: state.settings.allDayRemindAt || "09:00",
      remindOffsets: [0],
      remindMax: 3,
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
            placeholder="明天 9点 交周报 #工作"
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
          {parsed.repeat && <span className="pill">{repeatLabel(parsed.repeat)}</span>}
          {parsed.tags.map((t) => (
            <span key={t} className="pill">
              #{t}
            </span>
          ))}
          {parsed.priority === 2 && <span className="pill warn">高优先级</span>}
          {parsed.priority === 0 && <span className="pill">低优先级</span>}
          {!parsed.date && !parsed.time && !parsed.repeat && parsed.tags.length === 0 && (
            <span className="hint">可以写「明天 9点 交周报 #工作」</span>
          )}
        </div>
        <div className="quick-foot">
          <span className="hint">Enter 创建 · Esc 取消</span>
          <button className="primary sm" onClick={submit}>
            添加
          </button>
        </div>
      </div>
    </div>
  );
}
