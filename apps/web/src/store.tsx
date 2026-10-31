import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { AppState, Instance, Row, Settings, Task } from "./types";
import { makeSeed } from "./data/seed";
import { addDays, atTime, todayKey } from "./lib/date";
import { rebuildInstances, toRows } from "./lib/recurrence";

const KEY = "etoe.proto.v1";
const BACK = 10;
const AHEAD = 14;

interface ToastState {
  msg: string;
  action?: { label: string; run: () => void };
}

interface StoreValue {
  state: AppState;
  today: string;
  rows: Row[];
  toast: ToastState | null;
  notify: (msg: string, action?: ToastState["action"]) => void;
  dismiss: () => void;
  toggle: (id: string) => void;
  skip: (id: string) => void;
  snooze: (id: string, minutes: number) => void;
  postpone: (id: string) => void;
  abandon: (id: string) => void;
  saveTask: (task: Task) => void;
  archiveTask: (id: string) => void;
  restoreTask: (id: string) => void;
  addProject: (name: string, color: string) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  resetDemo: () => void;
}

const Ctx = createContext<StoreValue | null>(null);

function rehydrate(state: AppState): AppState {
  const today = todayKey();
  return {
    ...state,
    instances: rebuildInstances(state.tasks, state.instances, addDays(today, -BACK), addDays(today, AHEAD)),
  };
}

function load(): AppState {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return rehydrate(JSON.parse(raw) as AppState);
  } catch {
    /* 坏数据就当第一次打开 */
  }
  return makeSeed();
}

let seq = 0;
const newId = () => `t-${Date.now().toString(36)}-${seq++}`;

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState>(load);
  const [toast, setToast] = useState<ToastState | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const today = todayKey();

  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(state));
  }, [state]);

  const notify = useCallback((msg: string, action?: ToastState["action"]) => {
    setToast({ msg, action });
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), 5000);
  }, []);

  const dismiss = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current);
    setToast(null);
  }, []);

  const commit = useCallback((fn: (s: AppState) => AppState) => {
    setState((s) => {
      const next = fn(s);
      return { ...next, planVersion: next.planVersion + 1, lastSyncedAt: new Date().toISOString() };
    });
  }, []);

  const rebuild = useCallback((s: AppState): AppState => {
    const t = todayKey();
    return {
      ...s,
      instances: rebuildInstances(s.tasks, s.instances, addDays(t, -BACK), addDays(t, AHEAD)),
    };
  }, []);

  const patchInstance = useCallback(
    (id: string, fn: (i: Instance) => Instance) => {
      setState((s) => ({
        ...s,
        instances: s.instances.map((i) => (i.id === id ? fn(i) : i)),
      }));
    },
    [],
  );

  const toggle = useCallback(
    (id: string) => {
      const inst = state.instances.find((i) => i.id === id);
      if (!inst) return;
      const wasDone = inst.status === "done";
      commit((s) => ({
        ...s,
        instances: s.instances.map((i) =>
          i.id === id
            ? {
                ...i,
                status: wasDone ? "pending" : "done",
                doneAt: wasDone ? undefined : new Date().toISOString(),
                doneBy: wasDone ? undefined : "web",
              }
            : i,
        ),
      }));
      notify(wasDone ? "已恢复" : "已完成", {
        label: "撤销",
        run: () =>
          setState((s) => ({
            ...s,
            instances: s.instances.map((i) =>
              i.id === id ? { ...i, status: wasDone ? "done" : "pending", doneAt: wasDone ? new Date().toISOString() : undefined } : i,
            ),
          })),
      });
    },
    [state.instances, commit, notify],
  );

  const skip = useCallback(
    (id: string) => {
      commit((s) => ({
        ...s,
        instances: s.instances.map((i) =>
          i.id === id ? { ...i, status: "skipped", skipReason: "user", doneAt: new Date().toISOString() } : i,
        ),
      }));
      notify("今天不做了", {
        label: "撤销",
        run: () => patchInstance(id, (i) => ({ ...i, status: "pending", skipReason: undefined, doneAt: undefined })),
      });
    },
    [commit, notify, patchInstance],
  );

  const snooze = useCallback(
    (id: string, minutes: number) => {
      const until = new Date(Date.now() + minutes * 60_000).toISOString();
      commit((s) => ({
        ...s,
        instances: s.instances.map((i) => (i.id === id ? { ...i, snoozeUntil: until } : i)),
      }));
      notify(`${minutes} 分钟后再提醒`);
    },
    [commit, notify],
  );

  const postpone = useCallback(
    (id: string) => {
      const inst = state.instances.find((i) => i.id === id);
      if (!inst) return;
      const task = state.tasks.find((t) => t.id === inst.taskId);
      if (!task) return;
      const time = task.dueTime ?? task.remindAt;
      const newId = `${task.id}@${today}`;
      commit((s) => ({
        ...s,
        instances: [
          ...s.instances.filter((i) => i.id !== id && i.id !== newId),
          {
            ...inst,
            id: newId,
            dueDate: today,
            dueAt: atTime(today, time),
            status: "pending" as const,
            promptedAt: new Date().toISOString(),
          },
        ],
      }));
      notify("已顺延到今天");
    },
    [state.instances, state.tasks, today, commit, notify],
  );

  const abandon = useCallback(
    (id: string) => {
      commit((s) => ({
        ...s,
        instances: s.instances.map((i) =>
          i.id === id
            ? { ...i, status: "skipped", skipReason: "abandoned", promptedAt: new Date().toISOString() }
            : i,
        ),
      }));
      notify("已放弃这条");
    },
    [commit, notify],
  );

  const saveTask = useCallback(
    (task: Task) => {
      commit((s) => {
        const exists = s.tasks.some((t) => t.id === task.id);
        const tasks = exists ? s.tasks.map((t) => (t.id === task.id ? task : t)) : [...s.tasks, task];
        return rebuild({ ...s, tasks });
      });
      notify("已保存");
    },
    [commit, notify, rebuild],
  );

  const archiveTask = useCallback(
    (id: string) => {
      commit((s) =>
        rebuild({
          ...s,
          tasks: s.tasks.map((t) =>
            t.id === id ? { ...t, status: "archived", deletedAt: new Date().toISOString() } : t,
          ),
          instances: s.instances.filter((i) => !(i.taskId === id && i.status === "pending")),
        }),
      );
      notify("已移到归档");
    },
    [commit, notify, rebuild],
  );

  const restoreTask = useCallback(
    (id: string) => {
      commit((s) =>
        rebuild({
          ...s,
          tasks: s.tasks.map((t) =>
            t.id === id ? { ...t, status: "active", deletedAt: null, effectiveFrom: todayKey() } : t,
          ),
        }),
      );
      notify("已恢复");
    },
    [commit, notify, rebuild],
  );

  const addProject = useCallback(
    (name: string, color: string) => {
      const id = `p-${Date.now().toString(36)}`;
      commit((s) => ({ ...s, projects: [...s.projects, { id, name, color }] }));
      notify(`已创建项目「${name}」`);
    },
    [commit, notify],
  );

  const updateSettings = useCallback(
    (patch: Partial<Settings>) => {
      commit((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
    },
    [commit],
  );

  const resetDemo = useCallback(() => {
    const seed = makeSeed();
    setState(seed);
    notify("演示数据已重置");
  }, [notify]);

  const rows = useMemo(
    () => toRows(state.instances, state.tasks, state.projects),
    [state.instances, state.tasks, state.projects],
  );

  const value: StoreValue = {
    state,
    today,
    rows,
    toast,
    notify,
    dismiss,
    toggle,
    skip,
    snooze,
    postpone,
    abandon,
    saveTask,
    archiveTask,
    restoreTask,
    addProject,
    updateSettings,
    resetDemo,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): StoreValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useStore 必须在 StoreProvider 内使用");
  return v;
}

export function emptyTask(): Task {
  const today = todayKey();
  return {
    id: newId(),
    title: "",
    projectId: null,
    notes: "",
    priority: 1,
    tags: [],
    checklist: [],
    repeat: { kind: "once" },
    startDate: today,
    dueTime: null,
    remindAt: "09:00",
    remindOffsets: [0],
    remindMax: 3,
    status: "active",
    version: 1,
    effectiveFrom: today,
    createdAt: new Date().toISOString(),
    deletedAt: null,
  };
}
