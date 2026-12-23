import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { App as CapApp } from "@capacitor/app";
import { StoreProvider, emptyTask, useStore } from "./store";
import type { InboxItem, Instance, Project, Row, SavedView, Task } from "./types";
import { TaskRow } from "./components/TaskRow";
import { TaskDrawer } from "./components/TaskDrawer";
import { InstanceDialog } from "./components/InstanceDialog";
import { CommandPalette } from "./components/CommandPalette";
import { QuickAdd } from "./components/QuickAdd";
import { NotifyPreview } from "./components/NotifyPreview";
import { Toast } from "./components/Toast";
import { Bookmark, Calendar, CalendarDays, Chart, Chevron, Clock, Filter, Gear, History as HistoryIcon, Inbox, Menu, Plus, Search, Target, Trash, Users, Zap } from "./components/Icons";
import { Logo } from "./components/Logo";
import { AuthScreen, BootScreen, ErrorScreen } from "./components/Auth";
import { NativePanel } from "./components/NativePanel";
import { AdminView } from "./components/AdminView";
import { StatsView } from "./components/StatsView";
import { CalendarView } from "./components/CalendarView";
import { GoalsView } from "./components/GoalsView";
import { ReviewDialog } from "./components/ReviewDialog";
import { FocusTimer } from "./components/FocusTimer";
import { TokenPanel } from "./components/TokenPanel";
import { PasskeyPanel } from "./components/PasskeyPanel";
import { AiPanel } from "./components/AiPanel";
import { SharedListsView } from "./components/SharedListsView";
import { WebhookPanel } from "./components/WebhookPanel";
import { CalendarSubscriptionPanel } from "./components/CalendarSubscriptionPanel";
import { ReminderDiagnosticsPanel } from "./components/ReminderDiagnosticsPanel";
import { TrashView } from "./components/TrashView";
import { ProjectDialog } from "./components/ProjectDialog";
import { SavedViewDialog, SavedViewPage } from "./components/SavedViews";
import { DailyRitual, RitualBanner } from "./components/DailyRitual";
import { TaskTemplatePicker } from "./components/TaskTemplates";
import { ExternalCalendarPanel } from "./components/ExternalCalendarPanel";
import { isNative } from "./native";
import { getThemePref, setThemePref, type ThemePref } from "./lib/theme";
import { bucketToday, nextOccurrence, remindLabel, repeatLabel } from "./lib/recurrence";
import { api, getBase, instanceFromApi } from "./lib/api";
import { addDays, atTime, clockOf, dateLabel, deviceTimezone, diffDays, minutesLabel, relativeDay, todayKey } from "./lib/date";
import { dueDateBadge } from "./lib/deadline";
import { filterTasksForSavedView } from "./lib/savedView";
import { parseQuickAdd } from "./lib/quickparse";

type View =
  | { kind: "today" }
  | { kind: "calendar" }
  | { kind: "inbox" }
  | { kind: "shared" }
  | { kind: "goals" }
  | { kind: "project"; id: number }
  | { kind: "tag"; name: string }
  | { kind: "saved"; id: number }
  | { kind: "trash" }
  | { kind: "history" }
  | { kind: "admin" }
  | { kind: "settings" };

interface MobileTab {
  key: string;
  label: string;
  icon: ReactNode;
  view: View;
}

const BUILTIN_MOBILE_TABS: Record<string, { label: string; icon: ReactNode; view: View }> = {
  today: { label: "今日", icon: <Calendar size={18} />, view: { kind: "today" } },
  calendar: { label: "日历", icon: <CalendarDays size={18} />, view: { kind: "calendar" } },
  inbox: { label: "收集箱", icon: <Inbox size={18} />, view: { kind: "inbox" } },
  goals: { label: "目标", icon: <Target size={18} />, view: { kind: "goals" } },
  history: { label: "回顾", icon: <HistoryIcon size={18} />, view: { kind: "history" } },
  trash: { label: "回收站", icon: <Trash size={18} />, view: { kind: "trash" } },
};

function sameView(a: View, b: View): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "project" || a.kind === "saved") return a.id === (b as { id: number }).id;
  if (a.kind === "tag") return a.name === (b as { name: string }).name;
  return true;
}

export default function App() {
  return (
    <StoreProvider>
      <Gate />
    </StoreProvider>
  );
}

function Gate() {
  const { status } = useStore();
  if (status === "loading") return <BootScreen label="正在连接服务器…" />;
  if (status === "error") return <ErrorScreen />;
  if (status === "anon") return <AuthScreen />;
  return <Shell />;
}

function Shell() {
  const { state, rows, offline, pendingOps, removeSavedView, today } = useStore();
  const [view, setView] = useState<View>({ kind: "today" });
  const [editing, setEditing] = useState<Task | null>(null);
  const [editingInst, setEditingInst] = useState<Row | null>(null);
  const [quick, setQuick] = useState(false);
  const [notifyOpen, setNotifyOpen] = useState(false);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [quickSeed, setQuickSeed] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [todayTab, setTodayTab] = useState<"today" | "upcoming">("today");
  const [projectDialog, setProjectDialog] = useState<Project | "new" | null>(null);
  const [viewDialog, setViewDialog] = useState<SavedView | "new" | null>(null);
  const [ritual, setRitual] = useState<{ tab: "plan" | "shutdown" } | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);

  // 手机端「更多」面板：切换视图后自动收起
  useEffect(() => {
    setMoreOpen(false);
  }, [view]);

  // 再次点击侧栏/底部「今日」时回到「今天」标签，而不是停留在接下来 7 天
  const navigate = (v: View) => {
    if (v.kind === "today") setTodayTab("today");
    setView(v);
  };

  // 安卓返回键：先关弹层，再回今日，最后才退出
  const backRef = useRef<() => boolean>(() => false);
  backRef.current = () => {
    if (paletteOpen) {
      setPaletteOpen(false);
      return true;
    }
    if (moreOpen) {
      setMoreOpen(false);
      return true;
    }
    if (ritual) {
      setRitual(null);
      return true;
    }
    if (templatesOpen) {
      setTemplatesOpen(false);
      return true;
    }
    if (quick) {
      setQuick(false);
      return true;
    }
    if (editingInst) {
      setEditingInst(null);
      return true;
    }
    if (editing) {
      setEditing(null);
      return true;
    }
    if (notifyOpen) {
      setNotifyOpen(false);
      return true;
    }
    if (phoneOpen) {
      setPhoneOpen(false);
      return true;
    }
    if (view.kind !== "today") {
      setView({ kind: "today" });
      return true;
    }
    return false;
  };

  useEffect(() => {
    if (!isNative()) return;
    let remove: (() => void) | undefined;
    void CapApp.addListener("backButton", () => {
      if (!backRef.current()) void CapApp.exitApp();
    }).then((handle) => {
      remove = () => void handle.remove();
    });
    return () => remove?.();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setQuick(true);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "p") {
        e.preventDefault();
        setPaletteOpen(true);
      } else if (!typing && (e.key === "n" || e.key === "N") && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        setEditing(emptyTask(state.settings.allDayRemindAt));
      } else if (e.key === "Escape") {
        setQuick(false);
        setNotifyOpen(false);
        setPaletteOpen(false);
        setRitual(null);
        setTemplatesOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.settings.allDayRemindAt]);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const demo = params.get("demo");
    const q = params.get("q");
    if (q) setQuickSeed(q);
    // Android 原生主界面的「网页长尾」入口通过 hash 直接打开对应页面
    const hash = location.hash.replace(/^#/, "");
    if (hash === "settings") setView({ kind: "settings" });
    if (hash === "stats") setView({ kind: "history" });
    if (hash === "trash") setView({ kind: "trash" });
    if (hash === "inbox") setView({ kind: "inbox" });
    if (hash === "calendar") setView({ kind: "calendar" });
    if (hash === "goals") setView({ kind: "goals" });
    if (hash === "ritual") setRitual({ tab: "plan" });
    if (hash === "templates") setTemplatesOpen(true);
    if (!demo) return;
    if (demo === "quick") setQuick(true);
    if (demo === "notify") setNotifyOpen(true);
    if (demo === "phone") setPhoneOpen(true);
    if (demo === "drawer")
      setEditing(
        state.tasks.find((t) => t.title.includes("单词")) ??
          state.tasks[0] ??
          emptyTask(state.settings.allDayRemindAt),
      );
    if (demo === "new") setEditing(emptyTask(state.settings.allDayRemindAt));
    if (demo === "soon") {
      const d = new Date(Date.now() + 5 * 60000);
      const hh = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
      setEditing({ ...emptyTask(state.settings.allDayRemindAt), dueTime: hh, startDate: todayKey() });
    }
    if (demo === "admin") setView({ kind: "admin" });
    if (demo === "stats" || demo === "history") setView({ kind: "history" });
    if (demo === "settings") setView({ kind: "settings" });
    if (demo === "trash" || demo === "archive") setView({ kind: "trash" });
    if (demo === "inbox") setView({ kind: "inbox" });
    if (demo === "project") setProjectDialog(state.projects[0] ?? "new");
    // 只在首次挂载时读一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const title =
    view.kind === "today"
      ? "今日"
      : view.kind === "calendar"
        ? "日历"
        : view.kind === "inbox"
          ? "收集箱"
          : view.kind === "shared"
            ? "共享清单"
            : view.kind === "goals"
            ? "目标"
            : view.kind === "project"
              ? state.projects.find((p) => p.id === view.id)?.name ?? "项目"
              : view.kind === "tag"
                ? `#${view.name}`
                : view.kind === "saved"
                  ? state.savedViews.find((v) => v.id === view.id)?.name ?? "视图"
                  : view.kind === "trash"
                  ? "回收站"
                  : view.kind === "history"
                    ? "回顾"
                    : view.kind === "admin"
                      ? "管理员"
                      : "设置";

  return (
    <div className="app">
      <Sidebar
        view={view}
        setView={navigate}
        rows={rows}
        onNew={() => setEditing(emptyTask(state.settings.allDayRemindAt))}
        onNewProject={() => setProjectDialog("new")}
        onEditProject={(p) => setProjectDialog(p)}
        onNewView={() => setViewDialog("new")}
        onEditView={(v) => setViewDialog(v)}
      />

      <main className="main">
        <header className="topbar">
          <div className="topbar-left">
            <h1>{title}</h1>
          </div>
          <div className="topbar-right">
            <button className="search search-btn" onClick={() => setPaletteOpen(true)} title="搜索或跳转（Ctrl+P）">
              <Search size={15} />
              <span className="search-placeholder">搜索或跳转…</span>
              <kbd>Ctrl P</kbd>
            </button>
            <FocusTimer />
            <button
              className="ghost ritual-btn"
              onClick={() =>
                setRitual({
                  tab:
                    state.dailyPlans.find((p) => p.date === today)?.shutdownAt
                      ? "shutdown"
                      : "plan",
                })
              }
              title="每日规划与日终收尾"
              aria-label="每日规划"
            >
              <Target size={15} />
              <span>每日规划</span>
            </button>
            <button
              className="ghost template-btn"
              onClick={() => setTemplatesOpen(true)}
              title="从模板新建任务"
              aria-label="从模板新建"
            >
              <Bookmark size={15} />
              <span>模板</span>
            </button>
            <button
              className="ghost new-task-btn"
              onClick={() => setEditing(emptyTask(state.settings.allDayRemindAt))}
              title="新建任务（N）"
            >
              <Plus size={15} />
              新建
            </button>
            <button className="primary quick-btn" onClick={() => setQuick(true)} title="快记（Ctrl+K）" aria-label="快记">
              <Zap size={15} />
              快记
            </button>
          </div>
        </header>

        {offline && (
          <div className="offline-banner">
            离线模式 · 当前显示{" "}
            {state.lastSyncedAt
              ? new Date(state.lastSyncedAt).toLocaleString("zh-CN", { hour12: false })
              : "上次同步"}{" "}
            的缓存数据
            {pendingOps > 0
              ? ` · ${pendingOps} 个操作待同步，恢复网络后自动提交`
              : " · 可继续完成/跳过/推迟/改期任务，恢复网络后自动同步"}
          </div>
        )}

        <div className="content">
          {view.kind === "today" && (
            <TodayPage
              tab={todayTab}
              onTabChange={setTodayTab}
              onOpen={setEditing}
              onOpenInstance={setEditingInst}
              onOpenRitual={(tab) => setRitual({ tab })}
            />
          )}
          {view.kind === "calendar" && (
            <CalendarView
              onOpen={setEditing}
              onOpenInstance={setEditingInst}
              onCreateTask={(seed) =>
                setEditing({
                  ...emptyTask(state.settings.allDayRemindAt),
                  title: seed.title.slice(0, 80),
                  notes: seed.notes.slice(0, 2000),
                  startDate: seed.startDate,
                  dueTime: seed.dueTime,
                })
              }
            />
          )}
          {view.kind === "inbox" && <InboxView onOpen={setEditing} />}
          {view.kind === "shared" && <SharedListsView />}
          {view.kind === "goals" && <GoalsView />}
          {view.kind === "project" && (
            <TaskList
              tasks={state.tasks.filter((t) => t.status !== "archived" && t.projectId === view.id)}
              onOpen={setEditing}
              query=""
              empty="这个项目还没有任务。"
            />
          )}
          {view.kind === "tag" && (
            <TaskList
              tasks={state.tasks.filter((t) => t.status !== "archived" && t.tags.includes(view.name))}
              onOpen={setEditing}
              query=""
              empty="没有带这个标签的任务。"
            />
          )}
          {view.kind === "saved" &&
            (() => {
              const saved = state.savedViews.find((v) => v.id === view.id);
              if (!saved) return <div className="empty">视图不存在或已被删除。</div>;
              return (
                <SavedViewPage
                  view={saved}
                  onOpenTask={setEditing}
                  onEdit={() => setViewDialog(saved)}
                  onDelete={() => {
                    void removeSavedView(saved.id)
                      .then(() => setView({ kind: "today" }))
                      .catch(() => undefined);
                  }}
                />
              );
            })()}
          {view.kind === "trash" && <TrashView onOpenTask={setEditing} />}
          {view.kind === "history" && <ReviewPage onOpen={setEditing} />}
          {view.kind === "admin" && <AdminView />}
          {view.kind === "settings" && <SettingsView />}
        </div>
      </main>

      {(() => {
        const configured = (
          state.settings.mobileTabs?.length
            ? state.settings.mobileTabs
            : ["today", "calendar", "inbox"]
        ).slice(0, 4);
        const resolved = configured.flatMap((key): MobileTab[] => {
          if (key.startsWith("view:")) {
            const id = Number(key.slice(5));
            const saved = state.savedViews.find((v) => v.id === id);
            if (!saved) return [];
            return [
              {
                key,
                label: saved.name,
                icon: saved.icon ? <span className="nav-emoji">{saved.icon}</span> : <Filter size={17} />,
                view: { kind: "saved", id } as View,
              },
            ];
          }
          const def = BUILTIN_MOBILE_TABS[key];
          return def ? [{ key, ...def }] : [];
        });
        const tabs: MobileTab[] = resolved.length
          ? resolved
          : ["today", "calendar", "inbox"].map((key) => ({
              key,
              ...BUILTIN_MOBILE_TABS[key],
            }));
        const moreActive = !tabs.some((tab) => sameView(tab.view, view));
        return (
          <nav
            className="bottom-nav"
            aria-label="主导航"
            style={{ gridTemplateColumns: `repeat(${tabs.length + 1}, 1fr)` }}
          >
            {tabs.map((tab) => (
              <button
                key={tab.key}
                className={sameView(tab.view, view) ? "on" : ""}
                onClick={() => navigate(tab.view)}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            ))}
            <button className={moreActive ? "on" : ""} onClick={() => setMoreOpen(true)}>
              <Menu size={18} />
              <span>更多</span>
            </button>
          </nav>
        );
      })()}
      <button className="mobile-fab primary" onClick={() => setQuick(true)} aria-label="快记">
        <Zap size={18} />
        <span>快记</span>
      </button>
      {moreOpen && (
        <MoreSheet
          view={view}
          setView={navigate}
          onClose={() => setMoreOpen(false)}
          onOpenTemplates={() => {
            setMoreOpen(false);
            setTemplatesOpen(true);
          }}
          onNewView={() => {
            setMoreOpen(false);
            setViewDialog("new");
          }}
          onNewProject={() => {
            setMoreOpen(false);
            setProjectDialog("new");
          }}
          onEditProject={(p) => {
            setMoreOpen(false);
            setProjectDialog(p);
          }}
        />
      )}

      {editing && <TaskDrawer task={editing} onClose={() => setEditing(null)} />}
      {editingInst && <InstanceDialog row={editingInst} onClose={() => setEditingInst(null)} />}
      {paletteOpen && (
        <CommandPalette
          onClose={() => setPaletteOpen(false)}
          onQuickAdd={() => {
            setPaletteOpen(false);
            setQuick(true);
          }}
          onNewTask={() => {
            setPaletteOpen(false);
            setEditing(emptyTask(state.settings.allDayRemindAt));
          }}
          onOpenTask={(t) => {
            setPaletteOpen(false);
            setEditing(t);
          }}
          onNavigate={(kind) => {
            setPaletteOpen(false);
            if (kind === "history") navigate({ kind: "history" });
            else if (kind === "today") navigate({ kind: "today" });
            else if (kind === "calendar") navigate({ kind: "calendar" });
            else if (kind === "inbox") navigate({ kind: "inbox" });
            else if (kind === "goals") navigate({ kind: "goals" });
            else if (kind === "trash") navigate({ kind: "trash" });
            else navigate({ kind: "settings" });
          }}
          onOpenSavedView={(id) => {
            setPaletteOpen(false);
            navigate({ kind: "saved", id });
          }}
        />
      )}
      {projectDialog && (
        <ProjectDialog
          project={projectDialog === "new" ? null : projectDialog}
          onClose={() => setProjectDialog(null)}
        />
      )}
      {viewDialog && (
        <SavedViewDialog
          view={viewDialog === "new" ? null : viewDialog}
          onClose={() => setViewDialog(null)}
          onSaved={(v) => {
            if (viewDialog === "new") navigate({ kind: "saved", id: v.id });
          }}
        />
      )}
      {ritual && <DailyRitual initialTab={ritual.tab} onClose={() => setRitual(null)} />}
      {templatesOpen && <TaskTemplatePicker onClose={() => setTemplatesOpen(false)} />}
      {quick && <QuickAdd onClose={() => setQuick(false)} initial={quickSeed} />}
      {notifyOpen && <NotifyPreview onClose={() => setNotifyOpen(false)} />}
      {phoneOpen && (
        <div className="modal-wrap" onMouseDown={() => setPhoneOpen(false)}>
          <div className="phone" onMouseDown={(e) => e.stopPropagation()}>
            <div className="phone-screen">
              <div className="phone-content">
                <TodayView onOpen={setEditing} query="" compact />
              </div>
            </div>
          </div>
        </div>
      )}

      <Toast />
    </div>
  );
}

function Sidebar({
  view,
  setView,
  rows,
  onNew,
  onNewProject,
  onEditProject,
  onNewView,
  onEditView,
}: {
  view: View;
  setView: (v: View) => void;
  rows: Row[];
  onNew: () => void;
  onNewProject: () => void;
  onEditProject: (p: Project) => void;
  onNewView: () => void;
  onEditView: (v: SavedView) => void;
}) {
  const { state, me, today, sharedInvitations } = useStore();
  const [projectsOpen, setProjectsOpen] = useState(true);
  const [tagsOpen, setTagsOpen] = useState(true);
  const [viewsOpen, setViewsOpen] = useState(true);

  const todayCount = rows.filter(
    (r) => r.inst.status === "pending" && r.inst.dueDate <= today,
  ).length;
  const upcomingEnd = addDays(today, 7);
  const upcomingCount = rows.filter(
    (r) =>
      r.inst.status === "pending" &&
      r.inst.dueDate > today &&
      r.inst.dueDate <= upcomingEnd,
  ).length;
  const inboxCount =
    state.inbox.length +
    state.tasks.filter((t) => t.status === "active" && t.projectId === null).length;
  const trashCount = state.trashCount;
  const savedViewCounts = useMemo(() => {
    const m = new Map<number, number>();
    for (const v of state.savedViews) {
      m.set(
        v.id,
        filterTasksForSavedView(state.tasks, v.filters, { today, projects: state.projects }).length,
      );
    }
    return m;
  }, [state.savedViews, state.tasks, state.projects, today]);
  const tags = useMemo(() => {
    // 标签是"还有事要做"的入口：做完的一次性任务不再计数，
    // 否则侧栏会长期挂着一堆点进去什么都没有的标签
    const finished = new Set(
      state.instances
        .filter((i) => i.status === "done" || i.status === "skipped")
        .map((i) => i.taskId),
    );
    const m = new Map<string, number>();
    for (const t of state.tasks) {
      if (t.status !== "active") continue;
      if (t.repeat.kind === "once" && finished.has(t.id)) continue;
      for (const tag of t.tags) m.set(tag, (m.get(tag) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  }, [state.tasks, state.instances]);

  const active = (k: string, id?: number) =>
    view.kind === k && (id === undefined || (view as { id?: number }).id === id);

  return (
    <aside className="sidebar">
      <div className="brand">
        <Logo size={26} />
        <span className="brand-name">eToe</span>
      </div>

      <nav>
        <button className={`nav${view.kind === "today" ? " on" : ""}`} onClick={() => setView({ kind: "today" })}>
          <Calendar size={16} />
          今日
          {todayCount > 0 && <span className="count">{todayCount}</span>}
        </button>
        <button className={`nav${view.kind === "calendar" ? " on" : ""}`} onClick={() => setView({ kind: "calendar" })}>
          <CalendarDays size={16} />
          日历
        </button>
        <button className={`nav${active("inbox") ? " on" : ""}`} onClick={() => setView({ kind: "inbox" })}>
          <Inbox size={16} />
          收集箱
          {inboxCount > 0 && <span className="count">{inboxCount}</span>}
        </button>
        <button className={`nav${view.kind === "shared" ? " on" : ""}`} onClick={() => setView({ kind: "shared" })}>
          <Users size={16} />
          共享清单
          {sharedInvitations.length > 0 && <span className="count">{sharedInvitations.length}</span>}
        </button>
        <button className={`nav${view.kind === "goals" ? " on" : ""}`} onClick={() => setView({ kind: "goals" })}>
          <Target size={16} />
          目标
          {state.goals.filter((g) => g.status === "active").length > 0 && (
            <span className="count">{state.goals.filter((g) => g.status === "active").length}</span>
          )}
        </button>
        <button className={`nav${view.kind === "history" ? " on" : ""}`} onClick={() => setView({ kind: "history" })}>
          <HistoryIcon size={16} />
          回顾
        </button>

        <div className="nav-group">
          <button
            className="nav-group-toggle"
            onClick={() => setViewsOpen((v) => !v)}
            aria-expanded={viewsOpen}
          >
            <Chevron size={12} className={viewsOpen ? "rot" : ""} />
            <span>视图</span>
          </button>
          <button
            className="icon-btn tiny"
            onClick={() => {
              setViewsOpen(true);
              onNewView();
            }}
            aria-label="新建视图"
            title="把常用筛选保存成视图"
          >
            <Plus size={14} />
          </button>
        </div>
        {viewsOpen &&
          (state.savedViews.length === 0 ? (
            <div className="nav-empty hint">保存常用筛选，一键打开</div>
          ) : (
            state.savedViews.map((v) => (
              <div key={v.id} className="nav-row">
                <button
                  className={`nav sub${view.kind === "saved" && view.id === v.id ? " on" : ""}`}
                  onClick={() => setView({ kind: "saved", id: v.id })}
                  title={v.name}
                >
                  {v.icon ? <span className="nav-emoji">{v.icon}</span> : <Filter size={14} />}
                  <span className="nav-text">{v.name}</span>
                  <span className="count">{savedViewCounts.get(v.id) ?? 0}</span>
                </button>
                <button
                  className="proj-more"
                  onClick={() => onEditView(v)}
                  title="编辑视图"
                  aria-label="编辑视图"
                >
                  ⋯
                </button>
              </div>
            ))
          ))}

        <div className="nav-group">
          <button
            className="nav-group-toggle"
            onClick={() => setProjectsOpen((v) => !v)}
            aria-expanded={projectsOpen}
          >
            <Chevron size={12} className={projectsOpen ? "rot" : ""} />
            <span>项目</span>
          </button>
          <button
            className="icon-btn tiny"
            onClick={() => {
              setProjectsOpen(true);
              onNewProject();
            }}
            aria-label="新建项目"
          >
            <Plus size={14} />
          </button>
        </div>

        {projectsOpen &&
          state.projects.map((p) => {
            const n = state.tasks.filter((t) => t.status === "active" && t.projectId === p.id).length;
            return (
              <div key={p.id} className="nav-row">
                <button
                  className={`nav sub${active("project", p.id) ? " on" : ""}`}
                  onClick={() => setView({ kind: "project", id: p.id })}
                  title={p.name}
                >
                  <i className="dot" style={{ background: p.color }} />
                  <span className="nav-text">{p.name}</span>
                  <span className="count">{n}</span>
                </button>
                <button
                  className="proj-more"
                  onClick={() => onEditProject(p)}
                  title="项目设置（改名 / 换色 / 删除）"
                  aria-label="项目设置"
                >
                  ⋯
                </button>
              </div>
            );
          })}

        {tags.length > 0 && (
          <div className="nav-group">
            <button
              className="nav-group-toggle"
              onClick={() => setTagsOpen((v) => !v)}
              aria-expanded={tagsOpen}
            >
              <Chevron size={12} className={tagsOpen ? "rot" : ""} />
              <span>标签</span>
            </button>
          </div>
        )}
        {tagsOpen &&
          tags.map(([tag, n]) => (
            <button
              key={tag}
              className={`nav sub${view.kind === "tag" && view.name === tag ? " on" : ""}`}
              onClick={() => setView({ kind: "tag", name: tag })}
              title={`#${tag}`}
            >
              <span className="hash">#</span>
              {tag}
              <span className="count">{n}</span>
            </button>
          ))}

        <div className="nav-spacer" />

        <button className={`nav${view.kind === "trash" ? " on" : ""}`} onClick={() => setView({ kind: "trash" })}>
          <Trash size={16} />
          回收站
          {trashCount > 0 && <span className="count">{trashCount}</span>}
        </button>

        {me?.role === "admin" && (
          <button className={`nav${view.kind === "admin" ? " on" : ""}`} onClick={() => setView({ kind: "admin" })}>
            <Users size={16} />
            管理员
          </button>
        )}
        <button className={`nav${view.kind === "settings" ? " on" : ""}`} onClick={() => setView({ kind: "settings" })}>
          <Gear size={16} />
          设置
        </button>
      </nav>

      <div className="sidebar-foot">
        <span className="sync-dot" />
        已连接 · 计划版本 {state.planVersion}
      </div>
    </aside>
  );
}

/** 今日页：把「今天」和「接下来 7 天」收进同一页的两个标签，避免侧栏入口重复 */
function TodayPage({
  tab,
  onTabChange,
  onOpen,
  onOpenInstance,
  onOpenRitual,
}: {
  tab: "today" | "upcoming";
  onTabChange: (tab: "today" | "upcoming") => void;
  onOpen: (t: Task) => void;
  onOpenInstance: (r: Row) => void;
  onOpenRitual: (tab: "plan" | "shutdown") => void;
}) {
  return (
    <div className="today-page">
      <div className="page-tabs" role="tablist" aria-label="今日视图">
        <button
          role="tab"
          aria-selected={tab === "today"}
          className={tab === "today" ? "on" : ""}
          onClick={() => onTabChange("today")}
        >
          今天
        </button>
        <button
          role="tab"
          aria-selected={tab === "upcoming"}
          className={tab === "upcoming" ? "on" : ""}
          onClick={() => onTabChange("upcoming")}
        >
          接下来 7 天
        </button>
      </div>
      {tab === "today" && <RitualBanner onOpen={onOpenRitual} />}
      {tab === "today" ? (
        <TodayView onOpen={onOpen} onOpenInstance={onOpenInstance} query="" />
      ) : (
        <UpcomingView onOpen={onOpen} onOpenInstance={onOpenInstance} query="" />
      )}
    </div>
  );
}

/** 回顾页：复盘报告 / 数据统计 / 历史记录合并到同一页面的三个标签 */
function ReviewPage({ onOpen }: { onOpen: (t: Task) => void }) {
  const { today } = useStore();
  const [tab, setTab] = useState<"report" | "stats" | "history">("report");
  const [reviewOpen, setReviewOpen] = useState(false);
  return (
    <div className="review-page">
      <div className="page-tabs" role="tablist" aria-label="回顾视图">
        <button
          role="tab"
          aria-selected={tab === "report"}
          className={tab === "report" ? "on" : ""}
          onClick={() => setTab("report")}
        >
          复盘报告
        </button>
        <button
          role="tab"
          aria-selected={tab === "stats"}
          className={tab === "stats" ? "on" : ""}
          onClick={() => setTab("stats")}
        >
          数据统计
        </button>
        <button
          role="tab"
          aria-selected={tab === "history"}
          className={tab === "history" ? "on" : ""}
          onClick={() => setTab("history")}
        >
          历史记录
        </button>
      </div>
      {tab === "report" && (
        <section className="review-landing">
          <div className="review-landing-card">
            <div>
              <h2>复盘报告</h2>
              <p className="hint">
                汇总完成情况、每日记录、项目分布、习惯连续与目标进度；打开后可切换 7 / 14 / 30 / 90 天，并复制或导出 Markdown / JSON。
              </p>
            </div>
            <button className="primary" onClick={() => setReviewOpen(true)}>
              生成复盘报告
            </button>
          </div>
        </section>
      )}
      {tab === "stats" && <StatsView />}
      {tab === "history" && <HistoryView onOpen={onOpen} />}
      {reviewOpen && <ReviewDialog days={7} today={today} onClose={() => setReviewOpen(false)} />}
    </div>
  );
}

/** 手机端「更多」底部面板：目标 / 项目 / 标签 / 回收站 / 设置 / 管理员 */
function MoreSheet({
  view,
  setView,
  onClose,
  onOpenTemplates,
  onNewView,
  onNewProject,
  onEditProject,
}: {
  view: View;
  setView: (v: View) => void;
  onClose: () => void;
  onOpenTemplates: () => void;
  onNewView: () => void;
  onNewProject: () => void;
  onEditProject: (p: Project) => void;
}) {
  const { state, me } = useStore();
  const tags = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of state.tasks) {
      if (t.status !== "active") continue;
      for (const tag of t.tags) m.set(tag, (m.get(tag) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [state.tasks]);
  return (
    <div className="more-sheet-wrap" onMouseDown={onClose}>
      <div className="more-sheet" role="dialog" aria-label="更多" onMouseDown={(e) => e.stopPropagation()}>
        <div className="more-sheet-head">
          <span className="setting-title">更多</span>
          <button className="icon-btn" onClick={onClose} aria-label="关闭更多">
            ×
          </button>
        </div>
        <div className="more-grid">
          <button
            className={`more-item${view.kind === "goals" ? " on" : ""}`}
            onClick={() => setView({ kind: "goals" })}
          >
            <Target size={18} />
            <span>目标</span>
          </button>
          <button
            className={`more-item${view.kind === "shared" ? " on" : ""}`}
            onClick={() => setView({ kind: "shared" })}
          >
            <Users size={18} />
            <span>共享清单</span>
          </button>
          <button className="more-item" onClick={onOpenTemplates}>
            <Bookmark size={18} />
            <span>模板新建</span>
          </button>
          <button
            className={`more-item${view.kind === "trash" ? " on" : ""}`}
            onClick={() => setView({ kind: "trash" })}
          >
            <Trash size={18} />
            <span>回收站</span>
          </button>
          <button
            className={`more-item${view.kind === "settings" ? " on" : ""}`}
            onClick={() => setView({ kind: "settings" })}
          >
            <Gear size={18} />
            <span>设置</span>
          </button>
          <button
            className={`more-item${view.kind === "history" ? " on" : ""}`}
            onClick={() => setView({ kind: "history" })}
          >
            <HistoryIcon size={18} />
            <span>回顾与统计</span>
          </button>
          {me?.role === "admin" && (
            <button
              className={`more-item${view.kind === "admin" ? " on" : ""}`}
              onClick={() => setView({ kind: "admin" })}
            >
              <Users size={18} />
              <span>管理员</span>
            </button>
          )}
        </div>

        <div className="more-section">
          <div className="nav-group">
            <span>视图</span>
            <button className="icon-btn tiny" onClick={onNewView} aria-label="新建视图">
              <Plus size={14} />
            </button>
          </div>
          {state.savedViews.length === 0 ? (
            <div className="hint">把常用筛选保存成视图，手机端也能一键打开。</div>
          ) : (
            <div className="more-tags">
              {state.savedViews.map((v) => (
                <button
                  key={v.id}
                  className={`chip${view.kind === "saved" && view.id === v.id ? " on" : ""}`}
                  onClick={() => setView({ kind: "saved", id: v.id })}
                >
                  {v.icon ? `${v.icon} ` : ""}
                  {v.name}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="more-section">
          <div className="nav-group">
            <span>项目</span>
            <button className="icon-btn tiny" onClick={onNewProject} aria-label="新建项目">
              <Plus size={14} />
            </button>
          </div>
          {state.projects.length === 0 ? (
            <div className="hint">还没有项目，点右上角 + 新建。</div>
          ) : (
            state.projects.map((p) => (
              <div className="more-row" key={p.id}>
                <button
                  className={`nav sub${view.kind === "project" && view.id === p.id ? " on" : ""}`}
                  onClick={() => setView({ kind: "project", id: p.id })}
                >
                  <i className="dot" style={{ background: p.color }} />
                  <span className="nav-text">{p.name}</span>
                </button>
                <button
                  className="proj-more"
                  aria-label="项目设置"
                  onClick={() => onEditProject(p)}
                >
                  ⋯
                </button>
              </div>
            ))
          )}
        </div>

        {tags.length > 0 && (
          <div className="more-section">
            <div className="nav-group">
              <span>标签</span>
            </div>
            <div className="more-tags">
              {tags.map(([tag, n]) => (
                <button
                  key={tag}
                  className={`chip${view.kind === "tag" && view.name === tag ? " on" : ""}`}
                  onClick={() => setView({ kind: "tag", name: tag })}
                >
                  #{tag} <span className="count">{n}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function BulkTaskEditDialog({
  count,
  onClose,
  onSave,
}: {
  count: number;
  onClose: () => void;
  onSave: (patch: { estimateMinutes?: number | null; dueDate?: string | null }) => Promise<void>;
}) {
  const [estimateMode, setEstimateMode] = useState("keep");
  const [estimateCustom, setEstimateCustom] = useState("");
  const [dueMode, setDueMode] = useState("keep");
  const [dueValue, setDueValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function apply() {
    const patch: { estimateMinutes?: number | null; dueDate?: string | null } = {};
    if (estimateMode === "clear") {
      patch.estimateMinutes = null;
    } else if (estimateMode === "custom") {
      const n = Number(estimateCustom);
      if (!estimateCustom.trim() || !Number.isInteger(n) || n < 1 || n > 1440) {
        setError("自定义预计时长要在 1–1440 分钟之间");
        return;
      }
      patch.estimateMinutes = n;
    } else if (estimateMode !== "keep") {
      patch.estimateMinutes = Number(estimateMode);
    }
    if (dueMode === "clear") {
      patch.dueDate = null;
    } else if (dueMode === "set") {
      if (!dueValue) {
        setError("请选择截止日期");
        return;
      }
      patch.dueDate = dueValue;
    }
    if (patch.estimateMinutes === undefined && patch.dueDate === undefined) {
      setError("请选择至少一项要修改的内容");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSave(patch);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "批量设置失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div
        className="proj-card bulk-edit-dialog"
        role="dialog"
        aria-label="批量设置任务"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <h3>批量设置</h3>
        <p className="hint">对选中的 {count} 个任务统一修改预计时长和/或截止日期，不影响其它字段。</p>
        <div className="bulk-edit-field">
          <label className="auth-label" htmlFor="bulk-estimate-mode">
            预计时长
          </label>
          <select
            id="bulk-estimate-mode"
            className="control"
            aria-label="批量预计时长"
            value={estimateMode}
            onChange={(e) => {
              setEstimateMode(e.target.value);
              setError("");
            }}
          >
            <option value="keep">不修改</option>
            <option value="clear">清除预计时长</option>
            <option value="15">15 分钟</option>
            <option value="30">30 分钟</option>
            <option value="60">1 小时</option>
            <option value="90">1 小时 30 分钟</option>
            <option value="120">2 小时</option>
            <option value="custom">自定义分钟…</option>
          </select>
          {estimateMode === "custom" && (
            <input
              className="control mt8"
              type="number"
              min={1}
              max={1440}
              aria-label="自定义批量预计时长"
              placeholder="1–1440 分钟"
              value={estimateCustom}
              onChange={(e) => {
                setEstimateCustom(e.target.value);
                setError("");
              }}
            />
          )}
        </div>
        <div className="bulk-edit-field">
          <label className="auth-label" htmlFor="bulk-due-mode">
            截止日期
          </label>
          <select
            id="bulk-due-mode"
            className="control"
            aria-label="批量截止日期模式"
            value={dueMode}
            onChange={(e) => {
              setDueMode(e.target.value);
              setError("");
            }}
          >
            <option value="keep">不修改</option>
            <option value="clear">清除截止日期</option>
            <option value="set">设为指定日期</option>
          </select>
          {dueMode === "set" && (
            <input
              className="control mt8"
              type="date"
              aria-label="批量截止日期"
              value={dueValue}
              onChange={(e) => {
                setDueValue(e.target.value);
                setError("");
              }}
            />
          )}
        </div>
        {error && <div className="field-error">{error}</div>}
        <div className="proj-foot">
          <span className="hint">已选 {count} 个任务</span>
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              取消
            </button>
            <button className="primary sm" disabled={busy} onClick={() => void apply()}>
              {busy ? "保存中…" : "应用批量设置"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** 绕过 hook 规则的小工具：Sidebar 里表单提交时调用 */
function TodayView({
  onOpen,
  onOpenInstance,
  query,
  compact,
}: {
  onOpen: (t: Task) => void;
  onOpenInstance?: (r: Row) => void;
  query: string;
  compact?: boolean;
}) {
  const { rows, today, bulkAction, bulkUpdateTasks, state } = useStore();
  const [showDone, setShowDone] = useState(!compact);
  // 批量处理：选中的实例 id
  const demoBulk = new URLSearchParams(window.location.search).get("demo") === "bulk";
  const [selecting, setSelecting] = useState(demoBulk);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const promptDays = state.settings.overduePromptDays ?? 7;
  const buckets = useMemo(
    () => bucketToday(rows, today, undefined, promptDays),
    [rows, today, promptDays],
  );

  const match = (r: Row) =>
    !query ||
    r.task.title.toLowerCase().includes(query.toLowerCase()) ||
    r.task.tags.some((t) => t.toLowerCase().includes(query.toLowerCase())) ||
    // 搜项目名也能命中（比如搜「工作」）
    (r.project?.name ?? "").toLowerCase().includes(query.toLowerCase());

  const overdue = buckets.overdue.filter(match);
  const pending = buckets.today.filter(match);
  const done = buckets.done.filter(match);
  const todayTotal = pending.length + overdue.filter((r) => r.inst.dueDate === today).length + done.length;
  const doneToday = done.filter((r) => r.inst.dueDate === today).length;

  const toggleSel = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
    setBulkEditOpen(false);
  };
  const selectedTaskIds = useMemo(() => {
    const ids = new Set<number>();
    for (const inst of state.instances) {
      if (selected.has(inst.id) && inst.taskId > 0) ids.add(inst.taskId);
    }
    return [...ids];
  }, [selected, state.instances]);
  const runBulk = (action: "done" | "skip" | "postpone") => {
    bulkAction([...selected], action);
    stopSelecting();
  };
  const rowFor = (r: Row) => (
    <TaskRow
      key={r.inst.id}
      row={r}
      selected={selecting ? selected.has(r.inst.id) : undefined}
      onOpen={() => (selecting ? toggleSel(r.inst.id) : onOpen(r.task))}
      onMore={onOpenInstance ? () => onOpenInstance(r) : undefined}
    />
  );

  // 截图/演示用：?demo=bulk 时自动勾上前两条
  useEffect(() => {
    if (!demoBulk || selected.size > 0) return;
    const pick = [...buckets.overdue, ...buckets.today].slice(0, 2).map((r) => r.inst.id);
    if (pick.length) setSelected(new Set(pick));
  }, [demoBulk, buckets.overdue, buckets.today, selected.size]);

  if (compact) {
    return (
      <div className="phone-today">
        <div className="pt-head">
          <div>
            <div className="pt-date">{dateLabel(today)}</div>
            <div className="pt-stat">
              今天 {todayTotal} 件 · 逾期 {overdue.length} 件
            </div>
          </div>
          <div className="pt-progress">
            {doneToday}/{todayTotal || 0}
          </div>
        </div>
        <div className="pt-list">
          {overdue.length > 0 && <div className="pt-label warn">逾期</div>}
          {overdue.map((r) => (
            <TaskRow
              key={r.inst.id}
              row={r}
              onOpen={() => onOpen(r.task)}
              onMore={onOpenInstance ? () => onOpenInstance(r) : undefined}
              compact
            />
          ))}
          {pending.length > 0 && <div className="pt-label">今天</div>}
          {pending.map((r) => (
            <TaskRow
              key={r.inst.id}
              row={r}
              onOpen={() => onOpen(r.task)}
              onMore={onOpenInstance ? () => onOpenInstance(r) : undefined}
              compact
            />
          ))}
          {overdue.length + pending.length === 0 && <div className="empty sm">今天空着</div>}
        </div>
        <div className="pt-done">
          {doneToday} 已完成
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="day-head">
        <div className="day-head-main">
          <div className="day-date">{dateLabel(today)}</div>
          <div className="day-stat">
            今天 {todayTotal} 件 · 逾期 {overdue.length} 件 · 已完成 {doneToday}/{todayTotal}
          </div>
          <div className="day-progress" aria-hidden>
            <i style={{ width: `${todayTotal ? Math.min(100, Math.round((doneToday / todayTotal) * 100)) : 0}%` }} />
          </div>
        </div>
        {overdue.length + pending.length > 1 && (
          <button
            className="ghost sm"
            onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
          >
            {selecting ? "退出选择" : "批量处理"}
          </button>
        )}
      </div>

      {buckets.prompt.length > 0 && <PromptCard rows={buckets.prompt} />}

      {overdue.length > 0 && (
        <section className="section">
          <div className="section-head">
            <span className="section-title warn">逾期</span>
            <span className="section-count">{overdue.length}</span>
          </div>
          <div className="list-card">
            {overdue.slice(0, selecting ? overdue.length : 7).map(rowFor)}
          </div>
          {overdue.length > 7 && <div className="more">还有 {overdue.length - 7} 条逾期</div>}
        </section>
      )}

      <section className="section">
        <div className="section-head">
          <span className="section-title">今天</span>
          <span className="section-count">{pending.length}</span>
        </div>
        {pending.length > 0 && <div className="list-card">{pending.map(rowFor)}</div>}
        {pending.length === 0 && (
          <div className={`empty${overdue.length > 0 ? " sm" : ""}`}>
            {overdue.length > 0 ? (
              "今天没有待办了。"
            ) : (
              <>
                今天空着。
                <br />
                点顶部「快记」或按 <kbd>Ctrl</kbd> + <kbd>K</kbd> 加一件？
              </>
            )}
          </div>
        )}
      </section>

      <section className="section">
        <button className="section-head as-button" onClick={() => setShowDone((v) => !v)}>
          <span className="section-title muted">已完成</span>
          <span className="section-count">{done.length}</span>
          <Chevron size={14} className={showDone ? "rot" : ""} />
        </button>
        {showDone && done.length > 0 && (
          <div className="list-card">
            {done.map((r) => (
              <TaskRow key={r.inst.id} row={r} onOpen={() => onOpen(r.task)} />
            ))}
          </div>
        )}
      </section>

      <div className="tip">
        提示：<kbd>Ctrl</kbd> + <kbd>K</kbd> 或顶部「快记」快速添加，<kbd>N</kbd> 新建任务。
      </div>

      {selecting && <div style={{ height: 64 }} />}
      {selecting && (
        <div className="bulkbar">
          <span className="bulk-count">已选 {selected.size} 条</span>          <button className="ghost sm" onClick={() => setSelected(new Set([...overdue, ...pending].map((r) => r.inst.id)))}>
            全选
          </button>
          <button className="primary sm" disabled={!selected.size} onClick={() => runBulk("done")}>
            完成
          </button>
          <button className="ghost sm" disabled={!selected.size} onClick={() => runBulk("postpone")}>
            顺延到今天
          </button>
          <button className="ghost sm" disabled={!selected.size} onClick={() => runBulk("skip")}>
            放弃
          </button>
          <button
            className="ghost sm"
            disabled={!selected.size || selectedTaskIds.length === 0}
            onClick={() => setBulkEditOpen(true)}
          >
            批量设置
          </button>
          <button className="ghost sm" onClick={stopSelecting}>
            取消
          </button>
        </div>
      )}
      {bulkEditOpen && (
        <BulkTaskEditDialog
          count={selectedTaskIds.length}
          onClose={() => setBulkEditOpen(false)}
          onSave={async (patch) => {
            await bulkUpdateTasks(selectedTaskIds, patch);
            stopSelecting();
          }}
        />
      )}
    </>
  );
}

/** 回顾页的「历史记录」标签：按天查看最近 7 / 30 天的完成、跳过与待办记录 */
function HistoryView({ onOpen }: { onOpen: (t: Task) => void }) {
  const { state, today } = useStore();
  const [days, setDays] = useState(7);
  const [items, setItems] = useState<Instance[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    const from = addDays(today, -(days - 1));
    setLoading(true);
    setError("");
    api
      .instancesRange(from, today)
      .then((r) => {
        if (!cancelled) setItems(r.items.map(instanceFromApi));
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "加载失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [days, today]);

  const groups = useMemo(() => {
    const from = addDays(today, -(days - 1));
    const taskMap = new Map(state.tasks.map((t) => [t.id, t]));
    const projMap = new Map(state.projects.map((p) => [p.id, p]));
    const filtered = items.filter((i) => i.dueDate >= from && i.dueDate <= today && taskMap.has(i.taskId));
    const dates = Array.from({ length: days }, (_, i) => addDays(from, i)).reverse();
    return dates.map((date) => {
      const list: Row[] = filtered
        .filter((i) => i.dueDate === date)
        .sort((a, b) => (a.dueAt < b.dueAt ? -1 : a.dueAt > b.dueAt ? 1 : 0))
        .map((inst) => {
          const task = taskMap.get(inst.taskId)!;
          return { inst, task, project: task.projectId ? projMap.get(task.projectId) ?? null : null };
        });
      return { date, list };
    });
  }, [items, state.tasks, state.projects, days, today]);

  const doneTotal = items.filter(
    (i) => i.dueDate >= addDays(today, -(days - 1)) && i.dueDate <= today && i.status === "done",
  ).length;
  const yesterday = addDays(today, -1);

  return (
    <div className="history">
      <div className="day-head">
        <div>
          <div className="day-date">历史记录</div>
          <div className="day-stat">最近 {days} 天完成 {doneTotal} 件</div>
        </div>
        <div className="chips">
          {[7, 30].map((d) => (
            <button key={d} className={`chip${days === d ? " on" : ""}`} onClick={() => setDays(d)}>
              最近 {d} 天
            </button>
          ))}
        </div>
      </div>
      {loading && <div className="empty sm">加载中…</div>}
      {error && <div className="field-error">{error}</div>}
      {!loading &&
        !error &&
        groups.map(({ date, list }) => {
          const doneCount = list.filter((r) => r.inst.status === "done").length;
          const skipped = list.filter((r) => r.inst.status === "skipped").length;
          const remaining = list.length - doneCount - skipped;
          const title = date === today ? "今天" : date === yesterday ? "昨天" : dateLabel(date);
          return (
            <section className="section upcoming-day" key={date}>
              <div className="section-head">
                <span className="section-title">
                  {title}
                  {date !== today && date !== yesterday && (
                    <span className="hint" style={{ marginLeft: 8, fontWeight: 400 }}>
                      {relativeDay(date, today)}
                    </span>
                  )}
                </span>
                <span className="section-count">
                  {doneCount} 完成{skipped ? ` · ${skipped} 跳过` : ""}
                  {remaining > 0 ? ` · ${remaining} 未完成` : ""}
                </span>
              </div>
              {list.length === 0 ? (
                <div className="empty sm">当天没有记录</div>
              ) : (
                list.map((r) => <TaskRow key={r.inst.id} row={r} onOpen={() => onOpen(r.task)} />)
              )}
            </section>
          );
        })}
    </div>
  );
}

/** 接下来 7 天：把未来一周（明天 ~ 今天+7）的待办按天摆出来，方便提前安排 */
function UpcomingView({
  onOpen,
  onOpenInstance,
  query,
}: {
  onOpen: (t: Task) => void;
  onOpenInstance: (r: Row) => void;
  query: string;
}) {
  const { rows, today, reschedule, skip } = useStore();
  const tomorrow = addDays(today, 1);
  const q = query.trim().toLowerCase();
  const days = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) => {
        const date = addDays(today, i + 1);
        const delta = i + 1;
        const title = delta === 1 ? "明天" : delta === 2 ? "后天" : dateLabel(date);
        const list = rows
          .filter(
            (r) =>
              r.inst.status === "pending" &&
              r.inst.dueDate === date &&
              (!q ||
                r.task.title.toLowerCase().includes(q) ||
                r.task.tags.some((tag) => tag.toLowerCase().includes(q)) ||
                (r.project?.name ?? "").toLowerCase().includes(q)),
          )
          .sort((a, b) => (a.inst.dueAt < b.inst.dueAt ? -1 : a.inst.dueAt > b.inst.dueAt ? 1 : 0));
        return { date, title, list };
      }),
    [rows, today, q],
  );
  const total = days.reduce((sum, d) => sum + d.list.length, 0);

  return (
    <div className="upcoming">
      <div className="day-head">
        <div>
          <div className="day-date">接下来 7 天</div>
          <div className="day-stat">共 {total} 件待办 · 提前看到未来一周的安排</div>
        </div>
      </div>
      {days.map(({ date, title, list }) => (
        <section className="section upcoming-day" key={date}>
          <div className="section-head">
            <span className="section-title">
              {title}
              {title !== "明天" && title !== "后天" && (
                <span className="hint" style={{ marginLeft: 8, fontWeight: 400 }}>{relativeDay(date, today)}</span>
              )}
            </span>
            <span className="section-count">{list.length}</span>
          </div>
          {list.length === 0 ? (
            <div className="empty sm">没有安排</div>
          ) : (
            list.map((r) => (
              <TaskRow
                key={r.inst.id}
                row={r}
                onOpen={() => onOpen(r.task)}
                onMore={() => onOpenInstance(r)}
                action={
                  <span className="inline upcoming-actions">
                    {date !== tomorrow && (
                      <button
                        className="ghost sm"
                        title="改到明天"
                        onClick={(e) => {
                          e.stopPropagation();
                          reschedule(r.inst.id, tomorrow);
                        }}
                      >
                        →明天
                      </button>
                    )}
                    <button
                      className="ghost sm"
                      title="只跳过这一次"
                      onClick={(e) => {
                        e.stopPropagation();
                        skip(r.inst.id);
                      }}
                    >
                      跳过
                    </button>
                  </span>
                }
              />
            ))
          )}
        </section>
      ))}
    </div>
  );
}

function PromptCard({ rows }: { rows: Row[] }) {
  const { postpone, abandon, state, today } = useStore();
  const promptDays = state.settings.overduePromptDays ?? 7;
  // 今天的这条已经有了（每天重复的任务），就没必要"顺延到今天"
  const hasToday = (taskId: number) =>
    state.instances.some((i) => i.taskId === taskId && i.dueDate === today && i.status === "pending");
  return (
    <section className="prompt-card">
      <div className="prompt-head">这几条已经放了 {promptDays} 天以上，怎么处理？</div>
      {rows.slice(0, 3).map((r) => (
        <div key={r.inst.id} className="prompt-row">
          <div className="prompt-main">
            <span className="prompt-title">{r.task.title}</span>
            <span className="hint">逾期 {diffDays(r.inst.dueDate, todayKey())} 天</span>
          </div>
          <div className="prompt-actions">
            {!hasToday(r.task.id) && (
              <button className="ghost sm" onClick={() => postpone(r.inst.id)}>
                顺延到今天
              </button>
            )}
            <button className="ghost sm" onClick={() => abandon(r.inst.id)}>
              放弃
            </button>
          </div>
        </div>
      ))}
      {rows.length > 3 && <div className="hint">还有 {rows.length - 3} 条待处理</div>}
    </section>
  );
}

/** 收集箱：速记先放这儿，稍后一键转任务（自动识别日期/时间/项目/标签），或直接删除 */
function InboxView({ onOpen }: { onOpen: (t: Task) => void }) {
  const { state, today, notify, addInboxItem, updateInboxItem, deleteInboxItem, convertInboxItem } = useStore();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [saving, setSaving] = useState(false);
  const [convertingId, setConvertingId] = useState<number | null>(null);

  const unprojected = state.tasks.filter((t) => t.status !== "archived" && t.projectId === null);

  async function capture() {
    const content = text.trim();
    if (!content || busy) return;
    setBusy(true);
    try {
      await addInboxItem(content);
      setText("");
    } catch {
      /* 错误已 toast，保留输入方便重试 */
    } finally {
      setBusy(false);
    }
  }

  function startEdit(item: InboxItem) {
    setEditingId(item.id);
    setEditText(item.content);
  }

  async function saveEdit(id: number) {
    const content = editText.trim();
    if (!content || saving) return;
    setSaving(true);
    try {
      await updateInboxItem(id, content);
      setEditingId(null);
    } catch {
      /* 错误已 toast */
    } finally {
      setSaving(false);
    }
  }

  async function convert(item: InboxItem) {
    if (convertingId !== null) return;
    const parsed = parseQuickAdd(
      item.content,
      today,
      state.projects.map((p) => p.name),
    );
    if (!parsed.title) {
      notify("这条速记里没有可用的任务标题，请先编辑一下");
      return;
    }
    const project = parsed.project
      ? state.projects.find((p) => p.name.toLowerCase() === parsed.project!.toLowerCase()) ?? null
      : null;
    const task: Task = {
      id: -Date.now(),
      title: parsed.title.slice(0, 80),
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
    setConvertingId(item.id);
    try {
      await convertInboxItem(item.id, task);
      if (editingId === item.id) setEditingId(null);
    } catch {
      /* 错误已 toast */
    } finally {
      setConvertingId(null);
    }
  }

  return (
    <div className="inbox-view">
      <section className="inbox-capture">
        <textarea
          value={text}
          placeholder="随手记下想法、待办或安排，稍后再整理…（可直接写「明天 9点 交周报 @工作 #汇报」）"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void capture();
            }
          }}
          aria-label="速记内容"
        />
        <div className="inbox-capture-foot">
          <span className="hint">Ctrl/⌘ + Enter 保存 · 转为任务时自动识别日期、项目与标签</span>
          <button className="primary sm" disabled={!text.trim() || busy} onClick={() => void capture()}>
            记下
          </button>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <span className="section-title">速记</span>
          <span className="section-count">{state.inbox.length}</span>
        </div>
        {state.inbox.length === 0 ? (
          <div className="empty sm">还没有速记。想到什么先记下，稍后再整理。</div>
        ) : (
          <div className="list-card inbox-list">
            {state.inbox.map((item) => (
              <div key={item.id} className={`inbox-item${editingId === item.id ? " editing" : ""}`}>
              {editingId === item.id ? (
                <>
                  <textarea
                    className="inbox-edit"
                    autoFocus
                    value={editText}
                    onChange={(e) => setEditText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void saveEdit(item.id);
                      }
                      if (e.key === "Escape") setEditingId(null);
                    }}
                  />
                  <div className="inbox-item-actions">
                    <button className="ghost sm" onClick={() => setEditingId(null)}>
                      取消
                    </button>
                    <button
                      className="primary sm"
                      disabled={!editText.trim() || saving}
                      onClick={() => void saveEdit(item.id)}
                    >
                      保存
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="inbox-item-main">
                    <div className="inbox-item-text">
                      {item.content}
                      {item.id < 0 && <em className="badge">待同步</em>}
                    </div>
                    <div className="hint">
                      {new Date(item.createdAt).toLocaleString("zh-CN", {
                        month: "numeric",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                        hour12: false,
                      })}
                    </div>
                  </div>
                  <div className="inbox-item-actions">
                    <button
                      className="ghost sm"
                      disabled={convertingId === item.id}
                      onClick={() => void convert(item)}
                    >
                      {convertingId === item.id ? "转换中…" : "转为任务"}
                    </button>
                    <button className="ghost sm" onClick={() => startEdit(item)}>
                      编辑
                    </button>
                    <button className="ghost sm danger" onClick={() => void deleteInboxItem(item.id)}>
                      删除
                    </button>
                  </div>
                </>
              )}
            </div>
          ))}
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-head">
          <span className="section-title muted">未归类任务</span>
          <span className="section-count">{unprojected.length}</span>
        </div>
        <TaskList tasks={unprojected} onOpen={onOpen} query="" empty="没有未归类的任务。" />
      </section>
    </div>
  );
}

type SortKey = "due" | "priority" | "created";

function TaskList({
  tasks,
  onOpen,
  query,
  empty,
}: {
  tasks: Task[];
  onOpen: (t: Task) => void;
  query: string;
  empty: string;
}) {
  const { state, today } = useStore();
  const [sortKey, setSortKey] = useState<SortKey>("due");
  const [desc, setDesc] = useState(false);
  const [showDone, setShowDone] = useState(false);

  const { pending, done } = useMemo(() => {
    const q = query.toLowerCase();
    const projectName = (id: number | null) =>
      (id === null ? "" : (state.projects.find((p) => p.id === id)?.name ?? "")).toLowerCase();
    const filtered = tasks.filter(
      (t) =>
        !q ||
        t.title.toLowerCase().includes(q) ||
        t.tags.some((tag) => tag.toLowerCase().includes(q)) ||
        (t.notes ?? "").toLowerCase().includes(q) ||
        projectName(t.projectId).includes(q),
    );

    const pend: { task: Task; next: string | null; inst?: Instance }[] = [];
    const fin: { task: Task; inst: Instance }[] = [];

    for (const t of filtered) {
      const inst = t.repeat.kind === "once" ? state.instances.find((i) => i.taskId === t.id) : undefined;
      if (t.repeat.kind === "once" && inst && (inst.status === "done" || inst.status === "skipped")) {
        fin.push({ task: t, inst });
      } else {
        const next = nextOccurrence(t, today);
        // 找这条任务"下一次"的实例，用来显示确切时刻
        const nextInst = next ? state.instances.find((i) => i.taskId === t.id && i.dueDate === next) : undefined;
        pend.push({ task: t, next, inst: nextInst });
      }
    }

    const dir = desc ? -1 : 1;
    const dueKey = (x: { task: Task; next: string | null }) =>
      `${x.next ?? "9999-99-99"} ${x.task.dueTime ?? "99:99"}`;

    pend.sort((a, b) => {
      if (sortKey === "priority") {
        const d = a.task.priority - b.task.priority;
        if (d !== 0) return d * dir;
        return dueKey(a) < dueKey(b) ? -1 : 1;
      }
      if (sortKey === "created") {
        return (a.task.createdAt < b.task.createdAt ? -1 : 1) * dir;
      }
      const ak = dueKey(a);
      const bk = dueKey(b);
      return (ak < bk ? -1 : ak > bk ? 1 : 0) * dir;
    });

    fin.sort((a, b) => ((a.inst.doneAt ?? "") < (b.inst.doneAt ?? "") ? 1 : -1));

    return { pending: pend, done: fin };
  }, [tasks, query, today, state.instances, state.projects, sortKey, desc]);

  if (pending.length === 0 && done.length === 0) return <div className="empty">{empty}</div>;

  const renderRow = (task: Task, next: string | null, inst?: Instance) => {
    const project = state.projects.find((p) => p.id === task.projectId);
    const paused = task.status === "paused";
    const finished = !!inst;
    const checklistDone = task.checklist.filter((c) => c.done).length;
    const remind = task.remindOffsets.length > 0;
    // 没设具体时间的任务也显示实例时刻，避免"只有今天"看不出什么时候
    // 实例不在返回窗口时，退回到任务的提醒时刻（同一个值）
    const clock = task.dueTime ?? (inst ? clockOf(inst.dueAt) : task.remindAt);
    const snoozed = !!inst?.snoozeUntil && new Date(inst.snoozeUntil).getTime() > Date.now();
    // 这个列表是按"任务"列的，逾期实例不会单独占一行——至少要在行上标出来
    const lateInst = state.instances.find(
      (i) => i.taskId === task.id && i.status === "pending" && i.dueDate < today,
    );
    const lateDays = lateInst ? diffDays(lateInst.dueDate, today) : 0;
    const deadline = dueDateBadge(task.dueDate, today, !finished);

    return (
      <button key={task.id} className={`line${finished ? " is-done" : ""}`} onClick={() => onOpen(task)}>
        <span className={`prio p${task.priority}`} />
        <span className="line-main">
          <span className="line-title">
            {task.priority === 2 && <em className="badge high">高</em>}
            {task.title}
            {task.id < 0 && <em className="badge">待同步</em>}
            {paused && <em className="badge">已暂停</em>}
          </span>

          <span className="line-meta">
            {project && <span>{project.name}</span>}
            <span>{repeatLabel(task.repeat)}</span>
            {clock && <span className={lateInst ? "warn" : "num"}>{clock}</span>}
            {lateInst && <span className="warn">逾期 {lateDays} 天</span>}
            {deadline && <span className={`due-tag ${deadline.tone}`}>{deadline.text}</span>}
            {snoozed && <span className="tag">推迟到 {clockOf(inst?.snoozeUntil ?? null)}</span>}
            {task.tags.slice(0, 3).map((t) => (
              <span key={t}>#{t}</span>
            ))}
            {checklistDone > 0 && (
              <span className="num">
                清单 {checklistDone}/{task.checklist.length}
              </span>
            )}
            {remind && <span className="bell-mark">🔔 {remindLabel(task.remindOffsets)}</span>}
          </span>

          {task.notes && <span className="line-notes">{task.notes}</span>}
        </span>

        <span className="line-side">
          {finished ? (
            <span className="next muted">
              完成 {inst?.doneAt ? new Date(inst.doneAt).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" }) : ""}
            </span>
          ) : next ? (
            <span className="next">{`${relativeDay(next, today)}${clock ? " " + clock : ""}`}</span>
          ) : lateInst ? (
            <span className="next warn">{dateLabel(lateInst.dueDate)}</span>
          ) : (
            <span className="next muted">不出现</span>
          )}
        </span>
      </button>
    );
  };

  return (
    <div className="task-list">
      <div className="list-bar">
        <span className="list-count">未完成 {pending.length}</span>
        <div className="sort-mini">
          <select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)} aria-label="排序方式">
            <option value="due">按时间</option>
            <option value="priority">按优先级</option>
            <option value="created">按创建</option>
          </select>
          <button onClick={() => setDesc((d) => !d)} title={desc ? "当前：倒序" : "当前：正序"}>
            {desc ? "↓" : "↑"}
          </button>
        </div>
      </div>

      {pending.length === 0 && done.length > 0 && (
        <div className="empty sm">没有未完成的任务了</div>
      )}
      {pending.map(({ task, next }) => renderRow(task, next))}

      {done.length > 0 && (
        <>
          <button className="section-head as-button" onClick={() => setShowDone((v) => !v)}>
            <span className="section-title muted">已完成</span>
            <span className="section-count">{done.length}</span>
            <Chevron size={14} className={showDone ? "rot" : ""} />
          </button>
          {showDone && done.map(({ task, inst }) => renderRow(task, null, inst))}
        </>
      )}
    </div>
  );
}

function RenameUser() {
  const { notify, me, reload } = useStore();
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  function start() {
    setUsername(me?.username ?? "");
    setPassword("");
    setError("");
    setOpen(true);
  }

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const r = await api.changeUsername(username.trim(), password);
      notify(`用户名已改为 ${r.username}`);
      setOpen(false);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "改名失败");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button className="ghost sm" onClick={start}>
        修改用户名
      </button>
    );
  }

  return (
    <div className="pwd-inline">
      <input
        className="control"
        autoFocus
        value={username}
        maxLength={32}
        placeholder="新用户名（3–32 位）"
        onChange={(e) => setUsername(e.target.value)}
      />
      <input
        className="control"
        type="password"
        placeholder="当前密码"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <div className="inline">
        <button className="ghost sm" onClick={() => setOpen(false)}>
          取消
        </button>
        <button
          className="primary sm"
          disabled={busy || !password || username.trim().length < 3}
          onClick={() => void submit()}
        >
          保存
        </button>
      </div>
      {error && <div className="field-error">{error}</div>}
    </div>
  );
}

function TotpSettings({ enabled }: { enabled: boolean }) {
  const { notify, reload } = useStore();
  const [mode, setMode] = useState<"idle" | "setup" | "disable" | "codes">("idle");
  const [secret, setSecret] = useState("");
  const [uri, setUri] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function beginSetup() {
    setBusy(true);
    setError("");
    try {
      const r = await api.totpSetup();
      setSecret(r.secret);
      setUri(r.uri);
      setCode("");
      setMode("setup");
    } catch (e) {
      setError(e instanceof Error ? e.message : "生成密钥失败");
    } finally {
      setBusy(false);
    }
  }

  async function enable() {
    setBusy(true);
    setError("");
    try {
      const r = await api.totpEnable(secret, code.trim());
      notify("已开启两步验证");
      setRecoveryCodes(r.recoveryCodes ?? []);
      setCode("");
      setMode("codes");
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "开启失败");
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    setError("");
    try {
      await api.totpDisable(password, code.trim());
      notify("已关闭两步验证");
      setMode("idle");
      setCode("");
      setPassword("");
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "关闭失败");
    } finally {
      setBusy(false);
    }
  }

  if (mode === "codes") {
    return (
      <div className="pwd-inline">
        <div className="hint" style={{ lineHeight: 1.7, color: "var(--warn)" }}>
          <strong>请立即保存下面 10 个恢复码</strong>：它们只显示这一次，每个只能使用一次；
          手机丢失或无法打开身份验证器时，用它代替 6 位动态码登录。
        </div>
        <pre
          style={{
            margin: 0,
            padding: 10,
            background: "#f7f5f0",
            borderRadius: 8,
            lineHeight: 1.7,
            userSelect: "all",
            fontSize: 12.5,
          }}
        >
          {recoveryCodes.join("\n")}
        </pre>
        <div className="inline">
          <button
            className="ghost sm"
            onClick={() => {
              void navigator.clipboard
                ?.writeText(recoveryCodes.join("\n"))
                .then(() => notify("已复制恢复码"))
                .catch(() => notify("复制失败，请手动选择复制"));
            }}
          >
            复制恢复码
          </button>
          <button
            className="primary sm"
            onClick={() => {
              setRecoveryCodes([]);
              setMode("idle");
            }}
          >
            我已保存，完成
          </button>
        </div>
      </div>
    );
  }

  if (mode === "idle") {
    return enabled ? (
      <button
        className="ghost sm"
        onClick={() => {
          setError("");
          setCode("");
          setPassword("");
          setMode("disable");
        }}
      >
        关闭两步验证
      </button>
    ) : (
      <button className="ghost sm" disabled={busy} onClick={() => void beginSetup()}>
        开启两步验证
      </button>
    );
  }

  return (
    <div className="pwd-inline">
      {mode === "setup" && (
        <>
          <div className="hint" style={{ lineHeight: 1.7 }}>
            在身份验证器 App（Google Authenticator / 微软 Authenticator / 1Password 等）里手动添加密钥：
            <br />
            <code style={{ wordBreak: "break-all", userSelect: "all" }}>{secret}</code>
            <br />
            或导入 URI：<code style={{ wordBreak: "break-all", fontSize: 11 }}>{uri}</code>
          </div>
          <input
            className="control"
            inputMode="numeric"
            maxLength={6}
            placeholder="输入 6 位动态码确认"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          />
        </>
      )}
      {mode === "disable" && (
        <>
          <input
            className="control"
            type="password"
            placeholder="当前密码"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <input
            className="control"
            inputMode="numeric"
            maxLength={6}
            placeholder="当前 6 位动态码"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
          />
        </>
      )}
      <div className="inline">
        <button
          className="ghost sm"
          onClick={() => {
            setMode("idle");
            setError("");
          }}
        >
          取消
        </button>
        <button
          className="primary sm"
          disabled={busy || code.length !== 6 || (mode === "disable" && !password)}
          onClick={() => void (mode === "setup" ? enable() : disable())}
        >
          {mode === "setup" ? "确认开启" : "确认关闭"}
        </button>
      </div>
      {error && <div className="field-error">{error}</div>}
    </div>
  );
}

function ClearDialog({ scope, onClose }: { scope: "tasks" | "archived"; onClose: () => void }) {
  const { notify, me, reload, state } = useStore();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const word = me?.username ?? "";
  const ok = typed.trim() === word;

  const heavy = scope === "tasks";
  const archived = state.tasks.filter((t) => t.status === "archived").length;

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const r = await api.clearData(scope, typed.trim());
      const { tasks, instances } = r.removed;
      notify(`已清空 ${tasks} 个任务、${instances} 条记录`);
      await reload();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "清空失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div className="proj-card" onMouseDown={(e) => e.stopPropagation()}>
        <h3>{heavy ? "清空全部任务与项目？" : "清空回收站任务？"}</h3>
        <p className="hint">
          {heavy ? (
            <>
              会删除你名下<strong>所有项目、任务和历史记录</strong>，账号、设置、登录设备保留。
              <strong>不可恢复</strong>，只能从备份整库回滚。
            </>
          ) : (
            <>
              会彻底删除回收站里的 {archived} 个任务及其记录，项目和未删除任务不受影响；项目、目标、时间块、速记请到「回收站」清空。
            </>
          )}
        </p>
        <label className="auth-label">
          输入用户名 <strong>{word}</strong> 确认
        </label>
        <input
          className="control"
          autoFocus
          value={typed}
          placeholder={word}
          onChange={(e) => setTyped(e.target.value)}
        />
        {error && <div className="field-error">{error}</div>}
        <div className="proj-foot">
          <span />
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              取消
            </button>
            <button className="ghost sm danger" disabled={!ok || busy} onClick={() => void submit()}>
              确认清空
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function ChangePassword() {
  const { notify } = useStore();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError("");
    try {
      await api.changePassword(current, next);
      notify("密码已修改");
      setOpen(false);
      setCurrent("");
      setNext("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "修改失败");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button className="ghost sm" onClick={() => setOpen(true)}>
        修改密码
      </button>
    );
  }

  return (
    <div className="pwd-inline">
      <input
        className="control"
        type="password"
        placeholder="当前密码"
        value={current}
        onChange={(e) => setCurrent(e.target.value)}
      />
      <input
        className="control"
        type="password"
        placeholder="新密码（至少 8 位）"
        value={next}
        onChange={(e) => setNext(e.target.value)}
      />
      <div className="inline">
        <button className="ghost sm" onClick={() => setOpen(false)}>
          取消
        </button>
        <button className="primary sm" disabled={busy || !current || next.length < 8} onClick={() => void submit()}>
          保存
        </button>
      </div>
      {error && <div className="field-error">{error}</div>}
    </div>
  );
}

type SettingsTab = "reminders" | "sync" | "automation" | "account" | "appearance" | "data";

const SETTINGS_TABS: { key: SettingsTab; label: string }[] = [
  { key: "reminders", label: "提醒与时间" },
  { key: "sync", label: "同步与设备" },
  { key: "automation", label: "自动化与集成" },
  { key: "account", label: "账号与安全" },
  { key: "appearance", label: "外观" },
  { key: "data", label: "数据" },
];

function SettingsView() {
  const { state, updateSettings, reload, logout, me, notify, settingsSavedAt, setTimezone } = useStore();
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(() => {
    try {
      const saved = localStorage.getItem("etoe.settingsTab");
      if (saved && SETTINGS_TABS.some((t) => t.key === saved)) return saved as SettingsTab;
    } catch {
      /* 忽略 */
    }
    return "reminders";
  });
  useEffect(() => {
    try {
      localStorage.setItem("etoe.settingsTab", settingsTab);
    } catch {
      /* 忽略 */
    }
  }, [settingsTab]);
  const [clearScope, setClearScope] = useState<"tasks" | "archived" | null>(null);
  const [pendingImport, setPendingImport] = useState<unknown | null>(null);
  const [tzBusy, setTzBusy] = useState(false);
  const deviceTz = useMemo(() => deviceTimezone(), []);
  const tzOptions = useMemo(() => {
    let list: string[] = [];
    try {
      const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
      list = intl.supportedValuesOf?.("timeZone") ?? [];
    } catch {
      list = [];
    }
    if (list.length === 0) {
      list = [
        "Asia/Shanghai",
        "Asia/Hong_Kong",
        "Asia/Taipei",
        "Asia/Tokyo",
        "Asia/Singapore",
        "Europe/London",
        "Europe/Paris",
        "America/New_York",
        "America/Chicago",
        "America/Denver",
        "America/Los_Angeles",
        "Australia/Sydney",
        "Pacific/Auckland",
        "UTC",
      ];
    }
    const all = new Set(list);
    all.add(deviceTz);
    all.add("Asia/Shanghai");
    if (me?.timezone) all.add(me.timezone);
    return [...all].sort((a, b) => a.localeCompare(b));
  }, [deviceTz, me?.timezone]);
  const [backupStatus, setBackupStatus] = useState<{
    ok: boolean;
    count: number;
    latestAt: string | null;
    ageHours: number | null;
  } | null>(null);
  const [themePref, setThemePrefState] = useState<ThemePref>(() => getThemePref());
  const [backupError, setBackupError] = useState(false);
  const importRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let cancelled = false;
    api
      .health()
      .then((h) => {
        if (!cancelled) setBackupStatus(h.backup ?? null);
      })
      .catch(() => {
        if (!cancelled) setBackupError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  // 域名走 Cloudflare 代理，/download/* 会被边缘缓存（约 4 小时）；
  // 每次打开设置页用一个时间戳查询参数绕过旧缓存，保证下载到刚发布的包
  const [downloadTag] = useState(() => Date.now());
  // 设置是改完就自动保存的，给一个短暂的"已保存"提示，否则用户不知道生效了没
  const [flash, setFlash] = useState("");
  useEffect(() => {
    if (!settingsSavedAt) return;
    setFlash("已保存");
    const t = window.setTimeout(() => setFlash(""), 1600);
    return () => window.clearTimeout(t);
  }, [settingsSavedAt]);

  const muteUntilMs = state.settings.muteUntil ? new Date(state.settings.muteUntil).getTime() : 0;
  const validMobileTabKeys = new Set([
    "today",
    "calendar",
    "inbox",
    "goals",
    "history",
    "trash",
    ...state.savedViews.map((v) => `view:${v.id}`),
  ]);
  const sanitizedMobileTabs = (
    state.settings.mobileTabs?.length
      ? state.settings.mobileTabs
      : ["today", "calendar", "inbox"]
  )
    .filter((key) => validMobileTabKeys.has(key))
    .slice(0, 4);
  const activeMobileTabs = sanitizedMobileTabs.length
    ? sanitizedMobileTabs
    : ["today", "calendar", "inbox"];
  const mobileTabOptions = [
    { key: "today", label: "今日" },
    { key: "calendar", label: "日历" },
    { key: "inbox", label: "收集箱" },
    { key: "goals", label: "目标" },
    { key: "history", label: "回顾" },
    { key: "trash", label: "回收站" },
    ...state.savedViews.map((v) => ({
      key: `view:${v.id}`,
      label: `${v.icon ? `${v.icon} ` : ""}视图 · ${v.name}`,
    })),
  ];

  function toggleMobileTab(key: string) {
    if (activeMobileTabs.includes(key)) {
      if (activeMobileTabs.length <= 1) {
        notify("至少保留 1 个底部标签");
        return;
      }
      updateSettings({ mobileTabs: activeMobileTabs.filter((x) => x !== key) });
    } else {
      if (activeMobileTabs.length >= 4) {
        notify("最多选 4 个底部标签");
        return;
      }
      updateSettings({ mobileTabs: [...activeMobileTabs, key] });
    }
  }

  async function applyTimezone(tz: string) {
    if (!tz || tz === me?.timezone || tzBusy) return;
    setTzBusy(true);
    try {
      await setTimezone(tz);
    } catch {
      /* 错误已 toast，下拉框保持原值 */
    } finally {
      setTzBusy(false);
    }
  }

  function setMute(when: number | "morning" | null) {
    if (when === null) {
      updateSettings({ muteUntil: null });
    } else if (when === "morning") {
      const d = new Date();
      d.setHours(8, 0, 0, 0);
      if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
      updateSettings({ muteUntil: d.toISOString() });
    } else {
      updateSettings({ muteUntil: new Date(Date.now() + when * 60_000).toISOString() });
    }
  }

  /** 下载地址跟随当前服务器：浏览器用同源，App 里用登录时填的服务器 */
  function downloadUrl(file: string): string {
    const base = getBase() || window.location.origin;
    return `${base.replace(/\/+$/, "")}/download/${file}?v=${downloadTag}`;
  }

  async function removeDevice(id: string): Promise<void> {
    try {
      await api.removeDevice(Number(id));
      notify("已移除该设备，它需要重新登录");
      await reload();
    } catch (e) {
      notify(e instanceof Error ? e.message : "移除失败");
    }
  }

  async function setPrimaryDevice(id: string): Promise<void> {
    try {
      await api.setDevicePrimary(Number(id));
      notify("已设为主设备；多端提醒路由为主设备优先时由它先响铃");
      await reload();
    } catch (e) {
      notify(e instanceof Error ? e.message : "设置失败");
    }
  }

  function saveBlob(text: string, type: string, filename: string) {
    const blob = new Blob([text], { type });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function exportJson() {
    // 必须走服务端全量导出：本地 state 只有窗口内的实例，不是完整备份
    try {
      const data = await api.exportJson();
      saveBlob(JSON.stringify(data, null, 2), "application/json", "etoe-export.json");
    } catch (e) {
      notify(e instanceof Error ? e.message : "导出失败");
    }
  }

  async function exportIcs() {
    // .ics 需要登录态：统一封装里浏览器带 Cookie、App 内带 Bearer
    try {
      const text = await api.exportIcs();
      saveBlob(text, "text/calendar", "etoe.ics");
    } catch (e) {
      notify(e instanceof Error ? e.message : "导出失败");
    }
  }

  async function onImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (
        !parsed ||
        typeof parsed !== "object" ||
        !Array.isArray(parsed.projects) ||
        !Array.isArray(parsed.tasks) ||
        !Array.isArray(parsed.instances)
      ) {
        throw new Error("不是有效的 eToe 导出文件（缺少 projects / tasks / instances）");
      }
      setPendingImport(parsed);
    } catch (err) {
      notify(err instanceof Error ? err.message : "读取文件失败");
    }
  }

  return (
    <div className="settings">
      <div className="settings-tabs" role="tablist" aria-label="设置分组">
        {SETTINGS_TABS.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={settingsTab === t.key}
            className={settingsTab === t.key ? "on" : ""}
            onClick={() => setSettingsTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {settingsTab === "reminders" && (
      <section>
        <h3>
          提醒
          {flash && <em className="badge ok">{flash}</em>}
          <span className="hint" style={{ marginLeft: 8, fontWeight: 400 }}>
            改动会自动保存
          </span>
        </h3>
        <div className="setting-row">
          <div>
            <div className="setting-title">免打扰</div>
            <div className="hint">这段时间一条都不发，解除后合并补一条</div>
          </div>
          <div className="inline">
            <input
              className="control time"
              type="time"
              value={state.settings.quietHours.from}
              onChange={(e) =>
                updateSettings({ quietHours: { ...state.settings.quietHours, from: e.target.value } })
              }
            />
            <span className="hint">至</span>
            <input
              className="control time"
              type="time"
              value={state.settings.quietHours.to}
              onChange={(e) =>
                updateSettings({ quietHours: { ...state.settings.quietHours, to: e.target.value } })
              }
            />
            <label className="switch">
              <input
                type="checkbox"
                checked={state.settings.quietHours.enabled}
                onChange={(e) =>
                  updateSettings({ quietHours: { ...state.settings.quietHours, enabled: e.target.checked } })
                }
              />
              <span>开启</span>
            </label>
          </div>
        </div>

        <div className="setting-row">
          <div>
            <div className="setting-title">推迟选项</div>
            <div className="hint">
              最多选 3 档（按从短到长）；Windows 通知会直接列出各档，Android 点「稍后…」弹出选择
              {` · 默认 ${(state.settings.snoozeOptions?.[0] ?? 10)} 分钟后`}
            </div>
          </div>
          <div className="chips">
            {[5, 10, 30, 60, 120].map((m) => {
              const current = state.settings.snoozeOptions?.length ? state.settings.snoozeOptions : [10];
              const on = current.includes(m);
              return (
                <button
                  key={m}
                  className={`chip${on ? " on" : ""}`}
                  disabled={!on && current.length >= 3}
                  onClick={() => {
                    let next = on ? current.filter((x) => x !== m) : [...current, m].sort((a, b) => a - b);
                    if (next.length === 0) next = [m];
                    if (next.length > 3) next = next.slice(0, 3);
                    updateSettings({ snoozeOptions: next });
                  }}
                >
                  {m} 分钟
                </button>
              );
            })}
          </div>
        </div>

        <div className="setting-row">
          <div>
            <div className="setting-title">逾期催促</div>
            <div className="hint">过了点还没做，30 分钟和 90 分钟各再提醒一次；不占每日提醒次数，23:00 之后不催</div>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={state.settings.overdueNudge?.enabled ?? true}
              onChange={(e) =>
                updateSettings({
                  overdueNudge: { ...(state.settings.overdueNudge ?? { offsets: [30, 90] }), enabled: e.target.checked },
                })
              }
            />
            <span>开启</span>
          </label>
        </div>

        <div className="setting-row">
          <div>
            <div className="setting-title">多端提醒路由</div>
            <div className="hint">
              {state.settings.reminderRouting === "primary"
                ? "主设备优先：多台设备同时在线时只让主设备响铃；主设备离线约 1.5 秒后其它设备自动补位，避免漏提醒"
                : "全部设备都响：手机和电脑各自提醒，并自动去重（通知栏操作首次选择优先）"}
            </div>
          </div>
          <div className="chips routing-chips">
            <button
              className={`chip${state.settings.reminderRouting !== "primary" ? " on" : ""}`}
              onClick={() => updateSettings({ reminderRouting: "all" })}
            >
              全部设备
            </button>
            <button
              className={`chip${state.settings.reminderRouting === "primary" ? " on" : ""}`}
              onClick={() => updateSettings({ reminderRouting: "primary" })}
            >
              主设备优先
            </button>
          </div>
        </div>

        <div className="setting-row">
          <div>
            <div className="setting-title">静默模式</div>
            <div className="hint">
              {muteUntilMs > Date.now()
                ? `静默中，至 ${new Date(muteUntilMs).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}；期间所有设备的提醒与汇总都不响`
                : "全局静默一段时间（会议 / 午休）：期间所有设备的提醒都不响，解除后发一条汇总"}
            </div>
          </div>
          <div className="chips">
            {muteUntilMs > Date.now() ? (
              <button className="chip on" onClick={() => updateSettings({ muteUntil: null })}>
                取消静默
              </button>
            ) : (
              <>
                <button className="chip" onClick={() => setMute(30)}>
                  30 分钟
                </button>
                <button className="chip" onClick={() => setMute(60)}>
                  1 小时
                </button>
                <button className="chip" onClick={() => setMute("morning")}>
                  到明早
                </button>
              </>
            )}
          </div>
        </div>

        <div className="setting-row">
          <div>
            <div className="setting-title">全天任务默认提醒时刻</div>
            <div className="hint">新建全天任务、或任务没有单独设置时刻时使用</div>
          </div>
          <div className="inline">
            <input
              className="control time"
              type="time"
              value={state.settings.allDayRemindAt ?? "09:00"}
              onChange={(e) => updateSettings({ allDayRemindAt: e.target.value || "09:00" })}
            />
          </div>
        </div>

        <div className="setting-row">
          <div>
            <div className="setting-title">早间汇总</div>
            <div className="hint">今天有几件事、有没有逾期；客户端本地生成，断网也发（落在免打扰时段当天不发）</div>
          </div>
          <div className="inline">
            <input
              className="control time"
              type="time"
              value={state.settings.digestMorning.time}
              onChange={(e) =>
                updateSettings({ digestMorning: { ...state.settings.digestMorning, time: e.target.value || "07:30" } })
              }
            />
            <label className="switch">
              <input
                type="checkbox"
                checked={state.settings.digestMorning.enabled}
                onChange={(e) =>
                  updateSettings({ digestMorning: { ...state.settings.digestMorning, enabled: e.target.checked } })
                }
              />
              <span>开启</span>
            </label>
          </div>
        </div>

        <div className="setting-row">
          <div>
            <div className="setting-title">晚间复盘</div>
            <div className="hint">还有几件没完成；本地生成，没有未完成事项时当天不打扰</div>
          </div>
          <div className="inline">
            <input
              className="control time"
              type="time"
              value={state.settings.digestEvening.time}
              onChange={(e) =>
                updateSettings({ digestEvening: { ...state.settings.digestEvening, time: e.target.value || "21:30" } })
              }
            />
            <label className="switch">
              <input
                type="checkbox"
                checked={state.settings.digestEvening.enabled}
                onChange={(e) =>
                  updateSettings({ digestEvening: { ...state.settings.digestEvening, enabled: e.target.checked } })
                }
              />
              <span>开启</span>
            </label>
          </div>
        </div>

        <div className="setting-row">
          <div>
            <div className="setting-title">逾期待处理提示</div>
            <div className="hint">逾期超过 {state.settings.overduePromptDays ?? 7} 天的待办，在今日页顶部提示「顺延到今天 / 放弃」</div>
          </div>
          <div className="chips">
            {[3, 7, 14, 30].map((d) => (
              <button
                key={d}
                className={`chip${(state.settings.overduePromptDays ?? 7) === d ? " on" : ""}`}
                onClick={() => updateSettings({ overduePromptDays: d })}
              >
                {d} 天
              </button>
            ))}
          </div>
        </div>

        <div className="setting-row">
          <div>
            <div className="setting-title">每日可用时长</div>
            <div className="hint">
              每日规划按此时长估算今日容量（默认 8 小时），帮助判断时间块与待办是否排得过满
            </div>
          </div>
          <div className="chips">
            {[240, 360, 480, 600, 720].map((m) => (
              <button
                key={m}
                className={`chip${(state.settings.dailyCapacityMinutes ?? 480) === m ? " on" : ""}`}
                onClick={() => updateSettings({ dailyCapacityMinutes: m })}
              >
                {m / 60} 小时
              </button>
            ))}
          </div>
        </div>

        <div className="setting-row">
          <div>
            <div className="setting-title">时区</div>
            <div className="hint">
              任务日期与提醒时间按此时区解释（当前 {me?.timezone ?? "Asia/Shanghai"}，本机 {deviceTz}）。切换后未完成实例会按新的本地墙钟时间重排，已完成等历史记录保持不变；推荐使用本机时区。
            </div>
          </div>
          <div className="inline timezone-controls">
            <select
              className="control timezone-select"
              value={me?.timezone ?? "Asia/Shanghai"}
              disabled={tzBusy}
              onChange={(e) => void applyTimezone(e.target.value)}
              aria-label="用户时区"
            >
              {tzOptions.map((z) => (
                <option key={z} value={z}>
                  {z === deviceTz ? `${z}（本机）` : z}
                </option>
              ))}
            </select>
            {me?.timezone !== deviceTz && (
              <button className="ghost sm" disabled={tzBusy} onClick={() => void applyTimezone(deviceTz)}>
                使用本机时区
              </button>
            )}
          </div>
        </div>

        <div className="setting-row">
          <div>
            <div className="setting-title">自动跟随设备时区</div>
            <div className="hint">
              登录时（Web / Android / Windows）若本机时区与账号不同，自动切换并重排未完成待办；已完成历史保持不变。
            </div>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              checked={!!state.settings.autoTimezone}
              onChange={(e) => updateSettings({ autoTimezone: e.target.checked })}
            />
            <span>开启</span>
          </label>
        </div>
      </section>
      )}

      {settingsTab === "sync" && (
        <>
          {isNative() && <NativePanel />}
          <section>
            <h3>移动端底部导航</h3>
            <div className="setting-row">
              <div>
                <div className="setting-title">
                  底部标签
                  <em className="badge ok">已选 {activeMobileTabs.length}/4</em>
                </div>
                <div className="hint">
                  选 1–4 个入口固定到手机底部导航，末尾始终保留「更多」；这里也列出已保存的视图，删掉视图会自动从导航隐藏。
                </div>
              </div>
              <span className="hint">改动会自动同步</span>
            </div>
            <div className="chips mobile-tab-options">
              {mobileTabOptions.map((opt) => {
                const on = activeMobileTabs.includes(opt.key);
                return (
                  <button
                    key={opt.key}
                    className={`chip${on ? " on" : ""}`}
                    disabled={!on && activeMobileTabs.length >= 4}
                    onClick={() => toggleMobileTab(opt.key)}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </section>
          <section>
            <h3>客户端</h3>
        <div className="setting-row">
          <div>
            <div className="setting-title">Android</div>
            <div className="hint">约 5 MB · 装好后用同一个账号登录，提醒走系统闹钟</div>
          </div>
          <a className="btn-link" href={downloadUrl("etoe-release.apk")} download>
            下载 APK
          </a>
        </div>
        <div className="setting-row">
          <div>
            <div className="setting-title">Windows</div>
            <div className="hint">
              标准版约 22 MB（需要 .NET 8 桌面运行时）；便携版约 74 MB（自包含免装运行时，首次启动稍慢）
            </div>
          </div>
          <div className="inline">
            <a className="btn-link" href={downloadUrl("eToe.exe")}>
              标准版
            </a>
            <a className="btn-link" href={downloadUrl("eToe-standalone.exe")}>
              便携版
            </a>
          </div>
        </div>
      </section>

      <section>
        <h3>设备</h3>
        {state.devices.length === 0 ? (
          <div className="setting-row">
            <div>
              <div className="setting-title">还没有绑定客户端</div>
              <div className="hint">在上面下载并登录后，设备会出现在这里，可以单独移除</div>
            </div>
          </div>
        ) : (
          state.devices.map((d) => (
            <div className="setting-row" key={d.id}>
              <div>
                <div className="setting-title">
                  {d.name}
                  <em className="badge">{d.platform === "android" ? "手机" : "电脑"}</em>
                  {d.isPrimary && (
                    <em className="badge high device-primary-badge">主设备</em>
                  )}
                </div>
                <div className="hint">{d.lastSeenAt ? `最后活跃 ${new Date(d.lastSeenAt).toLocaleString("zh-CN")}` : "从未同步"}</div>
              </div>
              <div className="device-actions">
                {!d.isPrimary && (
                  <button className="ghost sm" onClick={() => void setPrimaryDevice(d.id)}>
                    设为主设备
                  </button>
                )}
                <button className="ghost sm danger" onClick={() => void removeDevice(d.id)}>
                  移除
                </button>
              </div>
            </div>
          ))
        )}
          </section>

          <section>
            <h3>同步</h3>
            <div className="setting-row">
              <div>
                <div className="setting-title">重新同步</div>
                <div className="hint">从服务器重新拉一遍项目、任务和实例</div>
              </div>
              <button className="ghost sm" onClick={() => void reload()}>
                同步
              </button>
            </div>
          </section>
          <ReminderDiagnosticsPanel refreshKey={settingsSavedAt} />
        </>
      )}

      {settingsTab === "automation" && (
        <>
          <TokenPanel />
          <AiPanel />
          <WebhookPanel />
          <CalendarSubscriptionPanel />
          <ExternalCalendarPanel />
        </>
      )}

      {settingsTab === "account" && (
      <section>
        <h3>账号</h3>
        <div className="setting-row">
          <div>
            <div className="setting-title">
              {me?.username}
              <em className={`badge${me?.role === "admin" ? " high" : ""}`}>
                {me?.role === "admin" ? "管理员" : "成员"}
              </em>
            </div>
            <div className="hint">用户名就是登录名，改名后下次用新名字登录</div>
          </div>
          <RenameUser />
        </div>
        <div className="setting-row">
          <div>
            <div className="setting-title">密码</div>
            <div className="hint">修改后除当前设备外的其他登录会失效</div>
          </div>
          <ChangePassword />
        </div>
        <div className="setting-row">
          <div>
            <div className="setting-title">
              两步验证
              <em className={`badge${me?.totpEnabled ? " ok" : ""}`}>{me?.totpEnabled ? "已开启" : "未开启"}</em>
            </div>
            <div className="hint">
              开启后所有登录（网页 / Windows / Android）都需要输入身份验证器 App 的 6 位动态码；管理员重置密码会同时清除两步验证，用于丢失验证器时兜底恢复
            </div>
          </div>
          <TotpSettings enabled={!!me?.totpEnabled} />
        </div>
        <PasskeyPanel />
        <div className="setting-row">
          <div>
            <div className="setting-title">退出登录</div>
            <div className="hint">退出后需要重新输入密码；当前设备令牌会失效</div>
          </div>
          <button className="ghost sm danger" onClick={() => void logout()}>
            退出登录
          </button>
        </div>
      </section>
      )}

      {settingsTab === "appearance" && (
        <section>
          <h3>外观</h3>
          <div className="setting-row">
            <div>
              <div className="setting-title">主题</div>
              <div className="hint">
                选择浅色、深色或跟随系统；优先于系统设置并保存在本机浏览器，与 Android 外观选项保持一致的暖白/墨绿与深色语义色。
              </div>
            </div>
            <div className="chips">
              {(
                [
                  { v: "system", label: "跟随系统" },
                  { v: "light", label: "浅色" },
                  { v: "dark", label: "深色" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.v}
                  className={`chip${themePref === opt.v ? " on" : ""}`}
                  onClick={() => {
                    setThemePref(opt.v);
                    setThemePrefState(opt.v);
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </section>
      )}

      {settingsTab === "data" && (
        <>
      <section>
        <h3>危险操作</h3>
        <div className="setting-row">
          <div>
            <div className="setting-title">清空回收站任务</div>
            <div className="hint">彻底删除回收站里的任务和记录，项目和未删除任务不受影响；其它类型请到回收站清空</div>
          </div>
          <button className="ghost sm danger" onClick={() => setClearScope("archived")}>
            清空
          </button>
        </div>
        <div className="setting-row">
          <div>
            <div className="setting-title">清空全部任务与项目</div>
            <div className="hint">账号、设置、设备保留，其他全部删除，不可恢复</div>
          </div>
          <button className="ghost sm danger" onClick={() => setClearScope("tasks")}>
            清空
          </button>
        </div>
      </section>

      <section>
        <h3>数据</h3>
        <div className="setting-row">
          <div>
            <div className="setting-title">自动备份</div>
            <div className={`hint${backupStatus && !backupStatus.ok ? " field-warn" : ""}`}>
              {backupError
                ? "读取备份状态失败"
                : !backupStatus
                  ? "读取中…"
                  : backupStatus.ok
                    ? `最近备份 ${new Date(backupStatus.latestAt!).toLocaleString("zh-CN", { hour12: false, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}（${backupStatus.ageHours?.toFixed(1)} 小时前），共 ${backupStatus.count} 份`
                    : backupStatus.count === 0
                      ? "⚠ 没有找到备份，请检查服务器定时备份任务"
                      : `⚠ 最近备份已超过 12 小时（${backupStatus.ageHours?.toFixed(1)} 小时前），请检查服务器备份任务`}
            </div>
          </div>
          <em className={`badge${backupStatus?.ok ? " ok" : backupStatus ? " high" : ""}`}>
            {backupStatus ? (backupStatus.ok ? "正常" : "异常") : "…"}
          </em>
        </div>
        <div className="setting-row">
          <div>
            <div className="setting-title">回收站自动清理</div>
            <div className="hint">
              超过保留天数的回收站内容（任务 / 项目 / 目标 / 时间块 / 速记）会被后台每小时自动彻底删除；默认关闭，开启前请确认不再需要恢复。
            </div>
          </div>
          <div className="chips">
            {[
              { days: 0, label: "关闭" },
              { days: 7, label: "7 天" },
              { days: 30, label: "30 天" },
              { days: 90, label: "90 天" },
              { days: 180, label: "180 天" },
            ].map((opt) => (
              <button
                key={opt.days}
                className={`chip${(state.settings.trashRetentionDays ?? 0) === opt.days ? " on" : ""}`}
                onClick={() => updateSettings({ trashRetentionDays: opt.days })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        <div className="setting-row">
          <div>
            <div className="setting-title">导出</div>
            <div className="hint">JSON 全量导出，备份用；恢复备份前可在管理员页校验最新备份</div>
          </div>
          <button className="ghost sm" onClick={exportJson}>
            导出 JSON
          </button>
        </div>
        <div className="setting-row">
          <div>
            <div className="setting-title">导入恢复</div>
            <div className="hint">
              从导出的 JSON 备份恢复：覆盖当前账号的项目、任务、历史记录与设置（保留账号、设备与登录状态）
            </div>
          </div>
          <input
            ref={importRef}
            type="file"
            accept=".json,application/json"
            style={{ display: "none" }}
            onChange={(e) => void onImportFile(e)}
          />
          <button className="ghost sm danger" onClick={() => importRef.current?.click()}>
            选择 JSON
          </button>
        </div>
        <div className="setting-row">
          <div>
            <div className="setting-title">日历订阅</div>
            <div className="hint">下载 .ics 导入日历，任务会变成带重复规则的日程</div>
          </div>
          <button className="ghost sm" onClick={() => void exportIcs()}>
            导出 ICS
          </button>
        </div>
      </section>
        </>
      )}

      <p className="foot-note">
        已连接 <code>/api/v1</code>，数据存在服务器的 SQLite 里。计划版本 {state.planVersion} · eToe 以 GPL-3.0-only 许可开源（见项目根目录 LICENSE）。
      </p>

      {clearScope && <ClearDialog scope={clearScope} onClose={() => setClearScope(null)} />}
      {pendingImport !== null && (
        <ImportDialog file={pendingImport} onClose={() => setPendingImport(null)} />
      )}
    </div>
  );
}

function ImportDialog({ file, onClose }: { file: unknown; onClose: () => void }) {
  const { notify, me, reload } = useStore();
  const [mode, setMode] = useState<"merge" | "replace">("merge");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const word = me?.username ?? "";
  const ok = mode === "merge" || typed.trim() === word;
  const obj = (file ?? {}) as { projects?: unknown[]; tasks?: unknown[]; instances?: unknown[] };

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const r = await api.importData(mode, mode === "replace" ? typed.trim() : "", file);
      notify(
        `${mode === "merge" ? "已合并" : "已导入"} ${r.imported.projects} 个项目、${r.imported.tasks} 个任务、${r.imported.instances} 条记录${r.imported.inbox ? `、${r.imported.inbox} 条速记` : ""}${r.imported.goals ? `、${r.imported.goals} 个目标` : ""}${r.imported.focusSessions ? `、${r.imported.focusSessions} 条专注记录` : ""}${r.imported.timeBlocks ? `、${r.imported.timeBlocks} 个时间块` : ""}${r.imported.savedViews ? `、${r.imported.savedViews} 个保存视图` : ""}${r.imported.dailyPlans ? `、${r.imported.dailyPlans} 条每日规划` : ""}${r.imported.taskTemplates ? `、${r.imported.taskTemplates} 个模板` : ""}`,
      );
      await reload();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "导入失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div className="proj-card" onMouseDown={(e) => e.stopPropagation()}>
        <h3>导入数据</h3>
        <p className="hint">
          文件包含 {obj.projects?.length ?? 0} 个项目、{obj.tasks?.length ?? 0} 个任务、
          {obj.instances?.length ?? 0} 条实例记录。
        </p>
        <div className="seg" style={{ marginBottom: 10 }}>
          <button className={mode === "merge" ? "on" : ""} onClick={() => setMode("merge")}>
            合并追加
          </button>
          <button className={mode === "replace" ? "on" : ""} onClick={() => setMode("replace")}>
            覆盖恢复
          </button>
        </div>
        {mode === "merge" ? (
          <p className="hint">
            保留当前全部数据，追加导入文件里的任务与历史记录；同名项目会自动归并到已有项目；不覆盖现有设置。
          </p>
        ) : (
          <>
            <p className="hint">
              会<strong>覆盖当前账号的全部项目、任务、历史记录与设置</strong>，账号、设备与登录状态保留。
              <strong>不可恢复</strong>，建议先导出当前数据备份。
            </p>
            <label className="auth-label">
              输入用户名 <strong>{word}</strong> 确认
            </label>
            <input
              className="control"
              autoFocus
              value={typed}
              placeholder={word}
              onChange={(e) => setTyped(e.target.value)}
            />
          </>
        )}
        {error && <div className="field-error">{error}</div>}
        <div className="proj-foot">
          <span />
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              取消
            </button>
            <button
              className={`ghost sm${mode === "replace" ? " danger" : ""}`}
              disabled={!ok || busy}
              onClick={() => void submit()}
            >
              {mode === "merge" ? "确认合并导入" : "确认覆盖导入"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
