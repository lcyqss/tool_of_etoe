import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { parseQuickAdd } from "../lib/quickparse";
import type { ApiAiQuickParseResult } from "../lib/api";
import { api } from "../lib/api";
import { relativeDay } from "../lib/date";
import { remindLabel, repeatLabel } from "../lib/recurrence";
import { durationLabel } from "../lib/duration";
import type { Task } from "../types";

export function QuickAdd({ onClose, initial = "" }: { onClose: () => void; initial?: string }) {
  const { saveTask, addInboxItem, today, state, notify } = useStore();
  const [text, setText] = useState(initial);
  const [shake, setShake] = useState(false);
  const [busy, setBusy] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiResult, setAiResult] = useState<ApiAiQuickParseResult | null>(null);
  const aiSeq = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    api
      .aiConfig()
      .then((cfg) => setAiEnabled(!!cfg.configured))
      .catch(() => setAiEnabled(false));
  }, []);

  const projectNames = useMemo(() => state.projects.map((p) => p.name), [state.projects]);
  const parsed = useMemo(() => parseQuickAdd(text, today, projectNames), [text, today, projectNames]);
  const effective = useMemo(() => {
    if (!aiResult) return parsed;
    return {
      ...parsed,
      title: aiResult.title || parsed.title,
      date: aiResult.date ?? parsed.date,
      time: aiResult.time ?? parsed.time,
      tags: aiResult.tags.length ? aiResult.tags : parsed.tags,
      priority: aiResult.priority,
      project: aiResult.projectName ?? parsed.project,
      remindOffsets: aiResult.remindOffsets ?? parsed.remindOffsets,
      estimateMinutes: aiResult.estimateMinutes ?? parsed.estimateMinutes,
    };
  }, [parsed, aiResult]);
  const hasTitle = effective.title.length > 0;
  const project = effective.project
    ? state.projects.find((p) => p.name.toLowerCase() === effective.project!.toLowerCase()) ?? null
    : null;

  async function aiParse() {
    const raw = text.trim();
    if (!raw || aiBusy || busy) return;
    const seq = ++aiSeq.current;
    setAiBusy(true);
    try {
      const r = await api.aiQuickParse(raw);
      if (aiSeq.current !== seq) return;
      setAiResult(r.result);
      notify("AI 已解析，请确认预览后添加");
    } catch (e) {
      notify(e instanceof Error ? e.message : "AI 解析失败");
    } finally {
      setAiBusy(false);
    }
  }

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
      title: effective.title,
      projectId: project?.id ?? null,
      notes: "",
      priority: effective.priority,
      tags: effective.tags.slice(0, 5),
      checklist: [],
      subtasks: [],
      repeat: effective.repeat ?? { kind: "once" },
      startDate: effective.date ?? today,
      dueDate: null,
      dueTime: effective.time,
      remindAt: state.settings.allDayRemindAt || "09:00",
      remindOffsets: effective.remindOffsets ?? [0],
      remindMax: 3,
      estimateMinutes: effective.estimateMinutes,
      pauseUntil: null,
      status: "active",
      version: 1,
      effectiveFrom: effective.date ?? today,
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
            onChange={(e) => {
              aiSeq.current += 1;
              setText(e.target.value);
              setAiResult(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) submit();
              if (e.key === "Escape") onClose();
            }}
          />
        </div>
        <div className="quick-parse">
          {aiResult && <span className="pill warn">AI 解析</span>}
          {effective.date && <span className="pill">{relativeDay(effective.date, today)}</span>}
          {effective.time && <span className="pill">{effective.time}</span>}
          {effective.estimateMinutes && <span className="pill">预计 {durationLabel(effective.estimateMinutes)}</span>}
          {project && (
            <span className="pill">
              <i className="dot" style={{ background: project.color }} />@{project.name}
            </span>
          )}
          {effective.repeat && <span className="pill">{repeatLabel(effective.repeat)}</span>}
          {effective.tags.map((t) => (
            <span key={t} className="pill">
              #{t}
            </span>
          ))}
          {effective.remindOffsets && effective.remindOffsets.length > 0 && (
            <span className="pill">{remindLabel(effective.remindOffsets)}</span>
          )}
          {effective.remindOffsets && effective.remindOffsets.length === 0 && <span className="pill">不提醒</span>}
          {effective.priority === 2 && <span className="pill warn">高优先级</span>}
          {effective.priority === 0 && <span className="pill">低优先级</span>}
          {!effective.date &&
            !effective.time &&
            !effective.repeat &&
            effective.tags.length === 0 &&
            !project &&
            effective.remindOffsets === null && (
              <span className="hint">可以写「明天 9点 交周报 @工作 #汇报 提前1小时」</span>
            )}
        </div>
        <div className="quick-foot">
          <span className="hint">Enter 添加任务 · Esc 取消</span>
          <div className="inline">
            {aiEnabled && (
              <button
                className="ghost sm"
                disabled={aiBusy || busy || !text.trim()}
                title="把输入发给已配置的 AI 服务解析；先预览，再确认添加"
                onClick={() => void aiParse()}
              >
                {aiBusy ? "AI 解析中…" : "AI 解析"}
              </button>
            )}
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
