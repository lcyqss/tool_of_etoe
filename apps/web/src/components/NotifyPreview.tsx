import { useState } from "react";
import { useStore } from "../store";
import { Phone, Monitor } from "./Icons";
import { isOverdue, repeatLabel } from "../lib/recurrence";

/** 通知预览：把 02 §3 的文案模板变成能点的卡片 */
export function NotifyPreview({ onClose }: { onClose: () => void }) {
  const { rows, toggle, snooze, notify } = useStore();
  const [tab, setTab] = useState<"phone" | "win">("phone");

  const sample =
    rows.find((r) => r.inst.status === "pending" && isOverdue(r)) ??
    rows.find((r) => r.inst.status === "pending" && r.inst.dueDate === new Date().toISOString().slice(0, 10)) ??
    rows.find((r) => r.inst.status === "pending");

  const title = sample?.task.title ?? "吃维生素 B";
  const project = sample?.project?.name ?? "健康";
  const time = sample?.task.dueTime ?? sample?.task.remindAt ?? "08:00";
  const repeat = sample ? repeatLabel(sample.task.repeat) : "每天";

  function done() {
    if (sample) toggle(sample.inst.id);
    notify("已完成");
    onClose();
  }

  function later() {
    if (sample) snooze(sample.inst.id, 10);
    onClose();
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <div>
            <h3>通知长这样</h3>
            <p className="hint">三个按钮就地操作，不用打开 App</p>
          </div>
          <div className="seg small">
            <button className={tab === "phone" ? "on" : ""} onClick={() => setTab("phone")}>
              <Phone size={13} /> 手机
            </button>
            <button className={tab === "win" ? "on" : ""} onClick={() => setTab("win")}>
              <Monitor size={13} /> 电脑
            </button>
          </div>
        </header>

        <div className="notify-stage">
          {tab === "phone" ? (
            <div className="android-notif">
              <div className="an-top">
                <span className="an-app">eToe</span>
                <span className="an-when">现在</span>
              </div>
              <div className="an-title">{title}</div>
              <div className="an-body">
                {project} · {time} · {repeat}
              </div>
              <div className="an-actions">
                <button onClick={done}>完成</button>
                <button onClick={later}>10 分钟后</button>
                <button onClick={onClose}>打开</button>
              </div>
            </div>
          ) : (
            <div className="win-toast">
              <div className="wt-top">
                <span className="wt-app">eToe</span>
                <span className="wt-when">现在</span>
              </div>
              <div className="wt-title">{title}</div>
              <div className="wt-body">
                {project} · {time} · {repeat}
              </div>
              <div className="wt-actions">
                <button onClick={done}>完成</button>
                <button onClick={later}>10 分钟后</button>
              </div>
            </div>
          )}
        </div>

        <div className="modal-note">
          <p>
            <strong>逾期</strong>会是「还没完成：{title}」，<strong>免打扰</strong>结束后合并成「夜间有 N 条提醒」。
          </p>
          <p className="hint">点上面的按钮是真的会改数据，可以试试。</p>
        </div>
      </div>
    </div>
  );
}
