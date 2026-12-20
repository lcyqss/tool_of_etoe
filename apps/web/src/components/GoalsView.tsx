import { useState } from "react";
import type { Goal, GoalInput, Project } from "../types";
import { useStore } from "../store";
import { dateLabel, diffDays, relativeDay } from "../lib/date";
import { Plus } from "./Icons";

function numLabel(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

function GoalCard({
  goal,
  projects,
  today,
  busy,
  onEdit,
  onProgress,
  onToggle,
  onDelete,
}: {
  goal: Goal;
  projects: Project[];
  today: string;
  busy: boolean;
  onEdit: () => void;
  onProgress: (value: number) => void;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const [armed, setArmed] = useState(false);
  const project = goal.projectId ? projects.find((p) => p.id === goal.projectId) ?? null : null;
  const done = goal.status === "done";
  const pct = done ? 100 : Math.min(100, Math.max(0, Math.round((goal.currentValue / Math.max(0.01, goal.targetValue)) * 100)));

  let dueText = "";
  if (goal.dueDate) {
    if (done) {
      dueText = `截止 ${dateLabel(goal.dueDate)}`;
    } else if (goal.dueDate < today) {
      dueText = `截止 ${dateLabel(goal.dueDate)} · 已逾期 ${diffDays(goal.dueDate, today)} 天`;
    } else if (goal.dueDate === today) {
      dueText = "截止 今天";
    } else {
      dueText = `截止 ${dateLabel(goal.dueDate)} · ${relativeDay(goal.dueDate, today)}`;
    }
  }
  const doneText =
    done && goal.completedAt
      ? `完成于 ${new Date(goal.completedAt).toLocaleDateString("zh-CN")}`
      : "";

  function handleDelete() {
    if (!armed) {
      setArmed(true);
      window.setTimeout(() => setArmed(false), 3000);
      return;
    }
    onDelete();
  }

  return (
    <div className={`goal-card${done ? " is-done" : ""}`}>
      <div className="goal-main">
        <div className="goal-head">
          <div className="goal-title">{goal.title}</div>
          {project && (
            <span className="goal-proj">
              <i style={{ background: project.color }} />
              {project.name}
            </span>
          )}
          {done && <em className="badge ok">已完成</em>}
        </div>
        {goal.notes && <div className="hint goal-notes">{goal.notes}</div>}
        <div className="goal-progress">
          <div className="goal-track">
            <div className="goal-fill" style={{ width: `${pct}%` }} />
          </div>
          <span className="goal-num">
            {numLabel(goal.currentValue)} / {numLabel(goal.targetValue)}
            {goal.unit ? ` ${goal.unit}` : ""}
            <span className="goal-pct">{pct}%</span>
          </span>
        </div>
        {(dueText || doneText) && (
          <div className={`hint goal-meta${!done && goal.dueDate && goal.dueDate < today ? " warn" : ""}`}>
            {dueText}
            {dueText && doneText ? " · " : ""}
            {doneText}
          </div>
        )}
      </div>

      <div className="goal-actions">
        {done ? (
          <>
            <button className="ghost sm" disabled={busy} onClick={onToggle}>
              重新开始
            </button>
            <button className="ghost sm" disabled={busy} onClick={onEdit}>
              编辑
            </button>
          </>
        ) : (
          <>
            <button
              className="ghost sm"
              disabled={busy}
              aria-label="进度减一"
              title="进度减一"
              onClick={() => onProgress(Math.max(0, goal.currentValue - 1))}
            >
              −
            </button>
            <button
              className="primary sm"
              disabled={busy}
              aria-label="进度加一"
              title="进度加一"
              onClick={() => onProgress(goal.currentValue + 1)}
            >
              +1
            </button>
            <button className="ghost sm" disabled={busy} onClick={onEdit}>
              编辑
            </button>
            <button className="ghost sm" disabled={busy} onClick={onToggle}>
              完成
            </button>
          </>
        )}
        <button
          className={`ghost sm danger${armed ? " armed" : ""}`}
          disabled={busy}
          onClick={handleDelete}
        >
          {armed ? "确认删除" : "删除"}
        </button>
      </div>
    </div>
  );
}

function GoalDialog({
  goal,
  projects,
  onClose,
}: {
  goal: Goal | null;
  projects: Project[];
  onClose: () => void;
}) {
  const { addGoal, updateGoal, notify } = useStore();
  const [title, setTitle] = useState(goal?.title ?? "");
  const [notes, setNotes] = useState(goal?.notes ?? "");
  const [target, setTarget] = useState(String(goal?.targetValue ?? 1));
  const [current, setCurrent] = useState(String(goal?.currentValue ?? 0));
  const [unit, setUnit] = useState(goal?.unit ?? "");
  const [dueDate, setDueDate] = useState(goal?.dueDate ?? "");
  const [projectId, setProjectId] = useState(goal?.projectId ? String(goal.projectId) : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    const t = title.trim();
    if (!t) {
      setError("给目标起个名字");
      return;
    }
    const tv = Number(target);
    const cv = Number(current);
    if (!Number.isFinite(tv) || tv <= 0) {
      setError("目标值要大于 0");
      return;
    }
    if (!Number.isFinite(cv) || cv < 0) {
      setError("当前进度不能小于 0");
      return;
    }
    const payload: GoalInput = {
      title: t,
      notes: notes.trim(),
      targetValue: tv,
      currentValue: cv,
      unit: unit.trim(),
      dueDate: dueDate || null,
      projectId: projectId ? Number(projectId) : null,
    };
    setBusy(true);
    setError("");
    try {
      if (goal) {
        await updateGoal(goal.id, payload);
        notify("已保存");
      } else {
        await addGoal(payload);
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div className="proj-card goal-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h3>{goal ? "编辑目标" : "新建目标"}</h3>

        <label className="auth-label">目标名称</label>
        <input
          className="control"
          autoFocus
          value={title}
          maxLength={60}
          placeholder="比如：读完 10 本书、跑步 100 公里"
          onChange={(e) => {
            setTitle(e.target.value);
            setError("");
          }}
        />

        <div className="goal-form-grid">
          <div>
            <label className="auth-label">目标值</label>
            <input
              className="control"
              type="number"
              min="0.01"
              step="any"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            />
          </div>
          <div>
            <label className="auth-label">当前进度</label>
            <input
              className="control"
              type="number"
              min="0"
              step="any"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          </div>
          <div>
            <label className="auth-label">单位</label>
            <input
              className="control"
              value={unit}
              maxLength={12}
              placeholder="本 / 公里 / 次"
              onChange={(e) => setUnit(e.target.value)}
            />
          </div>
        </div>

        <div className="goal-form-grid two">
          <div>
            <label className="auth-label">截止日期（可选）</label>
            <input
              className="control"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
          </div>
          <div>
            <label className="auth-label">关联项目（可选）</label>
            <select
              className="control"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              <option value="">不关联项目</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <label className="auth-label">备注（可选）</label>
        <textarea
          className="control"
          rows={2}
          maxLength={1000}
          value={notes}
          placeholder="为什么想完成它、准备怎么拆分……"
          onChange={(e) => setNotes(e.target.value)}
        />

        {error && <div className="field-error">{error}</div>}
        <div className="proj-foot">
          <span />
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              取消
            </button>
            <button className="primary sm" disabled={busy} onClick={() => void save()}>
              {goal ? "保存" : "创建目标"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function GoalsView() {
  const { state, today, updateGoal, removeGoal, notify } = useStore();
  const [dialog, setDialog] = useState<Goal | "new" | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const active = state.goals.filter((g) => g.status === "active");
  const done = state.goals.filter((g) => g.status === "done");

  async function changeProgress(goal: Goal, value: number) {
    if (busyId !== null) return;
    setBusyId(goal.id);
    try {
      await updateGoal(goal.id, { currentValue: Math.max(0, Math.round(value * 100) / 100) });
    } catch {
      /* 错误已 toast */
    } finally {
      setBusyId(null);
    }
  }

  async function toggleGoal(goal: Goal) {
    if (busyId !== null) return;
    setBusyId(goal.id);
    try {
      await updateGoal(goal.id, { status: goal.status === "active" ? "done" : "active" });
      if (goal.status === "active") notify(`已完成目标「${goal.title}」`);
    } catch {
      /* 错误已 toast */
    } finally {
      setBusyId(null);
    }
  }

  async function deleteGoal(goal: Goal) {
    if (busyId !== null) return;
    setBusyId(goal.id);
    try {
      await removeGoal(goal.id);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="goals">
      <div className="day-head">
        <div>
          <div className="day-date">目标</div>
          <div className="day-stat">
            进行中 {active.length} 个 · 已完成 {done.length} 个
          </div>
        </div>
        <div className="inline">
          <button className="primary sm" onClick={() => setDialog("new")}>
            <Plus size={14} />
            新建目标
          </button>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <span className="section-title">进行中</span>
          <span className="section-count">{active.length}</span>
        </div>
        {active.length === 0 ? (
          <div className="empty">
            还没有进行中的目标。
            <br />
            设一个这个月想完成的事，比如「读完 10 本书」「跑步 100 公里」？
          </div>
        ) : (
          <div className="goal-list">
            {active.map((goal) => (
              <GoalCard
                key={goal.id}
                goal={goal}
                projects={state.projects}
                today={today}
                busy={busyId === goal.id}
                onEdit={() => setDialog(goal)}
                onProgress={(v) => void changeProgress(goal, v)}
                onToggle={() => void toggleGoal(goal)}
                onDelete={() => void deleteGoal(goal)}
              />
            ))}
          </div>
        )}
      </section>

      {done.length > 0 && (
        <section className="section">
          <div className="section-head">
            <span className="section-title muted">已完成</span>
            <span className="section-count">{done.length}</span>
          </div>
          <div className="goal-list">
            {done.map((goal) => (
              <GoalCard
                key={goal.id}
                goal={goal}
                projects={state.projects}
                today={today}
                busy={busyId === goal.id}
                onEdit={() => setDialog(goal)}
                onProgress={(v) => void changeProgress(goal, v)}
                onToggle={() => void toggleGoal(goal)}
                onDelete={() => void deleteGoal(goal)}
              />
            ))}
          </div>
        </section>
      )}

      {dialog && (
        <GoalDialog
          goal={dialog === "new" ? null : dialog}
          projects={state.projects}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
