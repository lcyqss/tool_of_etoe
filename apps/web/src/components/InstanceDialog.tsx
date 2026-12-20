import { useState } from "react";
import type { Row } from "../types";
import { useStore } from "../store";
import { atTime, clockOf, dateLabel, relativeDay } from "../lib/date";

/**
 * 单次实例编辑：只改这一条（某天的这一次），不影响任务模板和以后的循环规则。
 * 支持改到任意日期/时间、跳过这一次、恢复为待办。
 */
export function InstanceDialog({ row, onClose }: { row: Row; onClose: () => void }) {
  const { today, reschedule, skip, toggle } = useStore();
  const { inst, task, project } = row;
  const [date, setDate] = useState(inst.dueDate);
  const [time, setTime] = useState(
    clockOf(inst.dueAt) || task.dueTime || task.remindAt || "09:00",
  );
  const [error, setError] = useState("");

  const isPending = inst.status === "pending";
  const isDone = inst.status === "done";

  function save() {
    if (!date) {
      setError("请选择日期");
      return;
    }
    if (!/^\d{2}:\d{2}$/.test(time)) {
      setError("请选择时间");
      return;
    }
    reschedule(inst.id, date, atTime(date, time));
    onClose();
  }

  function skipThis() {
    skip(inst.id);
    onClose();
  }

  function restore() {
    toggle(inst.id);
    onClose();
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div className="proj-card" onMouseDown={(e) => e.stopPropagation()}>
        <h3>仅改这一次</h3>
        <p className="hint">
          <strong>{task.title}</strong>
          {project ? ` · ${project.name}` : ""} · 原定 {dateLabel(inst.dueDate)}
          {clockOf(inst.dueAt) ? ` ${clockOf(inst.dueAt)}` : ""}
        </p>
        <p className="hint">只调整这一条实例，不改变任务模板和以后的循环规则。</p>
        <div className="inline" style={{ marginTop: 12 }}>
          <input
            className="control date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value || today)}
          />
          <input
            className="control time"
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value || "09:00")}
          />
        </div>
        <div className="hint mt6">
          改后：{relativeDay(date, today)} {time}
        </div>
        {error && <div className="field-error">{error}</div>}
        <div className="proj-foot">
          <div className="inline">
            {isPending && (
              <button
                className="ghost sm"
                onClick={() => {
                  reschedule(inst.id, today, atTime(today, time));
                  onClose();
                }}
              >
                改到今天
              </button>
            )}
            {isPending && (
              <button className="ghost sm" onClick={skipThis}>
                跳过这次
              </button>
            )}
            {isDone && (
              <button className="ghost sm" onClick={restore}>
                恢复为待办
              </button>
            )}
          </div>
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              取消
            </button>
            <button className="primary sm" onClick={save}>
              保存
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
