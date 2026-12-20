import { useEffect, useMemo, useRef, useState } from "react";
import type { Task } from "../types";
import { api, taskFromApi, type ApiTask } from "../lib/api";
import { dateLabel } from "../lib/date";
import { Search } from "./Icons";

export type PaletteNavKind = "today" | "calendar" | "upcoming" | "inbox" | "goals" | "history" | "archive" | "stats" | "settings";

interface PaletteAction {
  key: string;
  group: string;
  title: string;
  sub?: string;
  run: () => void | Promise<void>;
}

interface SearchTask extends ApiTask {
  projectName?: string | null;
}

interface SearchInstance {
  id: number;
  taskId: number;
  dueDate: string;
  status: string;
  title: string;
  projectName: string | null;
}

const NAV_ITEMS: { label: string; kind: PaletteNavKind }[] = [
  { label: "前往今日", kind: "today" },
  { label: "日历", kind: "calendar" },
  { label: "接下来 7 天", kind: "upcoming" },
  { label: "收件箱", kind: "inbox" },
  { label: "目标", kind: "goals" },
  { label: "回顾", kind: "history" },
  { label: "归档", kind: "archive" },
  { label: "统计", kind: "stats" },
  { label: "设置", kind: "settings" },
];

/** 全局搜索 / 命令面板：找任务、备注、标签、项目和历史记录，或快速跳转 */
export function CommandPalette({
  onClose,
  onQuickAdd,
  onNewTask,
  onOpenTask,
  onNavigate,
}: {
  onClose: () => void;
  onQuickAdd: () => void;
  onNewTask: () => void;
  onOpenTask: (t: Task) => void;
  onNavigate: (kind: PaletteNavKind) => void;
}) {
  const [q, setQ] = useState("");
  const [tasks, setTasks] = useState<SearchTask[]>([]);
  const [instances, setInstances] = useState<SearchInstance[]>([]);
  const [loading, setLoading] = useState(false);
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const text = q.trim();
    if (!text) {
      setTasks([]);
      setInstances([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = window.setTimeout(() => {
      api
        .search(text)
        .then((r) => {
          if (cancelled) return;
          setTasks(r.tasks);
          setInstances(r.instances);
        })
        .catch(() => {
          if (!cancelled) {
            setTasks([]);
            setInstances([]);
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [q]);

  const actions = useMemo<PaletteAction[]>(() => {
    const text = q.trim().toLowerCase();
    const list: PaletteAction[] = [];
    if (!text) {
      list.push({
        key: "quick",
        group: "操作",
        title: "快速添加",
        sub: "一句话记下待办 · Ctrl+K",
        run: onQuickAdd,
      });
      list.push({ key: "new", group: "操作", title: "新建任务", sub: "打开完整编辑抽屉", run: onNewTask });
      for (const n of NAV_ITEMS) {
        list.push({ key: `nav-${n.kind}`, group: "跳转", title: n.label, sub: "打开视图", run: () => onNavigate(n.kind) });
      }
      return list;
    }
    for (const t of tasks) {
      list.push({
        key: `task-${t.id}`,
        group: "任务",
        title: t.title,
        sub: [
          t.projectName,
          t.kind === "recurring" ? "循环" : "一次",
          t.status === "paused" ? "已暂停" : t.status === "archived" ? "已归档" : "",
          t.notes ? t.notes.slice(0, 42) : "",
        ]
          .filter(Boolean)
          .join(" · "),
        run: () => onOpenTask(taskFromApi(t)),
      });
    }
    for (const i of instances) {
      const status = i.status === "done" ? "已完成" : i.status === "skipped" ? "已跳过" : "待办";
      list.push({
        key: `inst-${i.id}`,
        group: "历史记录",
        title: i.title,
        sub: `${dateLabel(i.dueDate)} · ${status}${i.projectName ? " · " + i.projectName : ""}`,
        run: async () => {
          try {
            const raw = await api.task(i.taskId);
            onOpenTask(taskFromApi(raw));
          } catch {
            onClose();
          }
        },
      });
    }
    for (const n of NAV_ITEMS) {
      if (n.label.toLowerCase().includes(text)) {
        list.push({ key: `nav-${n.kind}`, group: "跳转", title: n.label, sub: "打开视图", run: () => onNavigate(n.kind) });
      }
    }
    return list;
  }, [q, tasks, instances, onClose, onNavigate, onNewTask, onOpenTask, onQuickAdd]);

  useEffect(() => {
    setSel(0);
  }, [actions.length, q]);

  const execute = (a: PaletteAction | undefined) => {
    if (!a) return;
    try {
      void Promise.resolve(a.run());
    } catch {
      /* 忽略 */
    }
  };

  return (
    <div className="modal-wrap palette-wrap" onMouseDown={onClose}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Search size={16} />
          <input
            ref={inputRef}
            value={q}
            placeholder="搜索任务、备注、标签、项目、历史记录… 或输入视图名跳转"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              else if (e.key === "ArrowDown") {
                e.preventDefault();
                setSel((s) => (actions.length ? (s + 1) % actions.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSel((s) => (actions.length ? (s - 1 + actions.length) % actions.length : 0));
              } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                execute(actions[sel]);
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="palette-list">
          {loading && <div className="palette-empty">搜索中…</div>}
          {!loading && q.trim() && actions.length === 0 && <div className="palette-empty">没有找到匹配项</div>}
          {!loading &&
            actions.map((a, idx) => {
              const showGroup = idx === 0 || actions[idx - 1].group !== a.group;
              return (
                <div key={a.key}>
                  {showGroup && <div className="palette-group">{a.group}</div>}
                  <button
                    className={`palette-item${idx === sel ? " on" : ""}`}
                    onMouseEnter={() => setSel(idx)}
                    onClick={() => execute(a)}
                  >
                    <span className="palette-title">{a.title}</span>
                    {a.sub && <span className="palette-sub">{a.sub}</span>}
                  </button>
                </div>
              );
            })}
        </div>
      </div>
    </div>
  );
}
