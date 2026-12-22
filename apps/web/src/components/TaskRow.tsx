import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Row } from "../types";
import { useStore } from "../store";
import { isOverdue, repeatLabel } from "../lib/recurrence";
import { clockOf, dateLabel, diffDays, minutesLabel, nowMinutes, relativeDay, toMinutes } from "../lib/date";
import { durationLabel } from "../lib/duration";
import { dueDateBadge } from "../lib/deadline";
import { openFocusTimer } from "../lib/focusBus";
import { Bell, Check, Dots } from "./Icons";

function overdueText(row: Row, today: string): string {
  if (row.inst.dueDate < today) {
    return `逾期 ${diffDays(row.inst.dueDate, today)} 天`;
  }
  if (row.task.dueTime) {
    return `逾期 ${minutesLabel(nowMinutes() - toMinutes(row.task.dueTime))}`;
  }
  return "逾期";
}

export function TaskRow({
  row,
  onOpen,
  compact,
  selected,
  action,
  onMore,
}: {
  row: Row;
  onOpen: () => void;
  compact?: boolean;
  selected?: boolean;
  /** 可选的轻盈行内操作（例如即将到来视图的改期/跳过） */
  action?: ReactNode;
  /** 改期（只改这一次）打开的实例编辑；不传则等同 onOpen */
  onMore?: () => void;
}) {
  const { toggle, today, mute, skip, archiveTask, duplicateTask } = useStore();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const { inst, task, project } = row;
  const done = inst.status === "done";
  const skipped = inst.status === "skipped";
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setConfirmDelete(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [menuOpen]);
  const closeMenu = () => {
    setMenuOpen(false);
    setConfirmDelete(false);
  };
  const overdue = isOverdue(row);
  const deadline = dueDateBadge(task.dueDate, today, !done && !skipped);
  const checklistDone = task.checklist.filter((c) => c.done).length;
  const subtaskDone = (task.subtasks ?? []).filter((s) => s.done).length;
  const remindersLeft = Math.max(0, task.remindMax - inst.remindCount);
  // 没有设置具体时间的任务，也用实例的真实时刻（全天任务 = 提醒时刻），
  // 否则列表里只有"今天"，看不出什么时候该做。
  // 实例不在返回窗口内时，退回到任务的提醒时刻（两者是同一个值）
  const clock = task.dueTime ?? (inst ? clockOf(inst.dueAt) : task.remindAt);
  const snoozeUntil = inst.snoozeUntil ? new Date(inst.snoozeUntil) : null;
  const snoozed = snoozeUntil !== null && snoozeUntil.getTime() > Date.now();
  // 今天不再提醒（实例级静音）
  const muteUntil = inst.muteUntil ? new Date(inst.muteUntil) : null;
  const muted = muteUntil !== null && muteUntil.getTime() > Date.now();

  return (
    <div className={`row${done ? " is-done" : ""}${skipped ? " is-skipped" : ""}${overdue ? " is-overdue" : ""}${selected ? " is-selected" : ""}${selected !== undefined ? " is-picking" : ""}`}>
      {selected !== undefined && (
        <span className={`pickbox${selected ? " on" : ""}`} aria-hidden>
          {selected && <Check size={11} />}
        </span>
      )}
      <button
        className={`circle${done ? " on" : ""}${skipped ? " skip" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          toggle(inst.id);
        }}
        aria-label={done ? "撤销完成" : "标记完成"}
        title={done ? "撤销完成" : "标记完成"}
      >
        {done && <Check size={13} />}
        {skipped && <span className="dash" />}
      </button>

      <button className="row-body" onClick={onOpen}>
        <div className="row-title">
          {task.title}
          {task.id < 0 && <em className="badge">待同步</em>}
        </div>
        <div className="row-meta">
          {project && (
            <span className="proj">
              <i style={{ background: project.color }} />
              {project.name}
            </span>
          )}
          {inst.dueDate !== today && !done && (
            <span className={overdue ? "warn when" : "when"}>{relativeDay(inst.dueDate, today)}</span>
          )}
          {clock && <span className={overdue ? "warn clock" : "clock"}>{clock}</span>}
          {deadline && <span className={`due-tag ${deadline.tone}`}>{deadline.text}</span>}
          {task.estimateMinutes ? <span className="tag">预计 {durationLabel(task.estimateMinutes)}</span> : null}
          {inst.isOverridden && (inst.movedFrom?.length ?? 0) > 0 && !done && (
            <span className="tag">顺延自 {dateLabel(inst.movedFrom![0])}</span>
          )}
          {snoozed && clock !== "" && (
            <span className="tag">推迟到 {clockOf(snoozeUntil!.toISOString())}</span>
          )}
          {muted && <span className="tag">今天不再提醒</span>}
          {task.repeat.kind !== "once" && <span>{repeatLabel(task.repeat)}</span>}
          {task.tags.slice(0, 2).map((t) => (
            <span key={t} className="tag">
              #{t}
            </span>
          ))}
          {task.checklist.length > 0 && (
            <span className="num">
              清单 {checklistDone}/{task.checklist.length}
            </span>
          )}
          {(task.subtasks?.length ?? 0) > 0 && (
            <span className="num">
              子任务 {subtaskDone}/{task.subtasks.length}
            </span>
          )}
          {skipped && <span>已跳过</span>}
          {remindersLeft === 0 && !done && !skipped && (
            <span className="warn">今日自动提醒已用完</span>
          )}
          {/* 响过几次就显示几次：含推迟后的提醒和逾期催促 */}
          {(inst.fireCount ?? 0) > 0 && !done && !skipped && (
            <span className="num">已提醒 {inst.fireCount} 次</span>
          )}
        </div>
      </button>

      <div className="row-side">
        {action}
        {overdue && !compact && <span className="overdue-pill">{overdueText(row, today)}</span>}
        {task.remindOffsets.length > 0 && (
          <button
            className={`icon-btn bellbtn${muted ? " off" : ""}`}
            title={muted ? "恢复今天的提醒" : "今天不再提醒"}
            aria-label={muted ? "恢复今天的提醒" : "今天不再提醒"}
            onClick={(e) => {
              e.stopPropagation();
              mute(inst.id, !muted);
            }}
          >
            <Bell size={14} className="bell" />
          </button>
        )}
        <div className="row-menu-wrap" ref={menuRef}>
          <button
            className="icon-btn row-more-btn"
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((v) => !v);
              setConfirmDelete(false);
            }}
            aria-label="更多操作"
            title="更多操作"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <Dots size={16} />
          </button>
          {menuOpen && (
            <div className="row-menu" role="menu" onClick={(e) => e.stopPropagation()}>
              <button
                role="menuitem"
                onClick={() => {
                  closeMenu();
                  onOpen();
                }}
              >
                编辑任务
              </button>
              {task.id > 0 && task.status !== "archived" && (
                <button
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    openFocusTimer({ taskId: task.id, autoStart: true });
                  }}
                >
                  开始专注
                </button>
              )}
              {task.id > 0 && task.status !== "archived" && (
                <button
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    void duplicateTask(task.id).catch(() => undefined);
                  }}
                >
                  复制任务
                </button>
              )}
              <button
                role="menuitem"
                onClick={() => {
                  closeMenu();
                  (onMore ?? onOpen)();
                }}
              >
                改期（只改这一次）
              </button>
              {inst.status === "pending" && (
                <button
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    skip(inst.id);
                  }}
                >
                  跳过这次
                </button>
              )}
              {inst.status !== "pending" && (
                <button
                  role="menuitem"
                  onClick={() => {
                    closeMenu();
                    toggle(inst.id);
                  }}
                >
                  恢复为待办
                </button>
              )}
              <button
                role="menuitem"
                className={`danger${confirmDelete ? " armed" : ""}`}
                onClick={() => {
                  if (!confirmDelete) {
                    setConfirmDelete(true);
                    return;
                  }
                  closeMenu();
                  void archiveTask(task.id);
                }}
              >
                {confirmDelete ? "确认删除？" : "删除任务"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
