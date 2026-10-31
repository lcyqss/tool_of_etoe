import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";
import { LocalNotifications } from "@capacitor/local-notifications";
import { getBase, getToken, setSession } from "./lib/api";

/** 只在真机壳里为 true；浏览器里所有函数都是 no-op */
export const isNative = (): boolean => Capacitor.isNativePlatform();

export interface PlanItem {
  instanceId: number;
  taskId: number;
  dueAt: string;
  title: string;
  projectName: string | null;
  repeatLabel: string;
  remindOffsets: number[];
  remindMax: number;
  snoozeUntil: string | null;
}

const ACTION_DONE = "done";
const ACTION_SNOOZE = "snooze";

function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function apiJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const base = getBase();
  const res = await fetch(`${base}/api/v1${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...authHeaders(), ...(init.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** 设备登录：拿长期令牌，之后所有请求走 Bearer */
export async function nativeLogin(server: string, username: string, password: string): Promise<void> {
  const base = server.replace(/\/+$/, "");
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username,
      password,
      device: { name: deviceName(), platform: "android" },
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message ?? "登录失败");
  setSession(base, data.device.token as string);
}

function deviceName(): string {
  // Capacitor 没给机型 API，先用固定名字，后面可以接 @capacitor/device
  return "我的手机";
}

export async function nativeLogout(): Promise<void> {
  try {
    await LocalNotifications.removeAllListeners();
    const pending = await LocalNotifications.getPending();
    if (pending.notifications.length) await LocalNotifications.cancel({ notifications: pending.notifications });
  } catch {
    /* 忽略 */
  }
  setSession("", null);
}

export interface NativeStatus {
  notification: "granted" | "denied" | "unknown";
  exactAlarm: "granted" | "denied" | "unknown";
  scheduled: number;
  lastSyncAt: string | null;
  lastError: string | null;
}

const status: NativeStatus = {
  notification: "unknown",
  exactAlarm: "unknown",
  scheduled: 0,
  lastSyncAt: null,
  lastError: null,
};

export function getNativeStatus(): NativeStatus {
  return { ...status };
}

export async function refreshPermissions(): Promise<NativeStatus> {
  try {
    const perm = await LocalNotifications.checkPermissions();
    status.notification = perm.display === "granted" ? "granted" : "denied";
  } catch {
    status.notification = "unknown";
  }
  try {
    const exact = await LocalNotifications.checkExactNotificationSetting();
    status.exactAlarm = exact.exact_alarm === "granted" ? "granted" : "denied";
  } catch {
    status.exactAlarm = "unknown";
  }
  return getNativeStatus();
}

export async function ensurePermissions(): Promise<NativeStatus> {
  const perm = await LocalNotifications.checkPermissions();
  if (perm.display !== "granted") await LocalNotifications.requestPermissions();
  return refreshPermissions();
}

export async function requestExactPermission(): Promise<void> {
  await LocalNotifications.changeExactNotificationSetting();
  await refreshPermissions();
}

/** 10 秒后弹一条，用来验证通知链路本身通不通 */
export async function testNotification(): Promise<string> {
  try {
    await LocalNotifications.schedule({
      notifications: [
        {
          id: 990001,
          title: "提醒测试成功",
          body: "看到这条说明通知本身没问题，问题在排程",
          schedule: { at: new Date(Date.now() + 10_000), allowWhileIdle: true },
        },
      ],
    });
    return "已排：10 秒后应该弹出一条测试通知";
  } catch (err) {
    return `失败：${err instanceof Error ? err.message : String(err)}`;
  }
}

/** 注册通知上的按钮：完成 / 10 分钟后 */
export async function registerActions(): Promise<void> {
  await LocalNotifications.registerActionTypes({
    types: [
      {
        id: "ETOE_TASK",
        actions: [
          { id: ACTION_DONE, title: "完成" },
          { id: ACTION_SNOOZE, title: "10 分钟后" },
        ],
      },
    ],
  });
}

/** 把服务端的提醒计划排成本地闹钟，只排未来 3 天 */
export async function syncPlan(): Promise<number> {
  try {
    const plan = await apiJson<{ items: PlanItem[] }>("/plan");
    const pending = await LocalNotifications.getPending();
    if (pending.notifications.length) {
      await LocalNotifications.cancel({ notifications: pending.notifications });
    }

    const now = Date.now();
    const horizon = now + 3 * 24 * 3600_000;
    const out: {
      id: number;
      title: string;
      body: string;
      schedule: { at: Date; allowWhileIdle: boolean };
      actionTypeId: string;
      extra: Record<string, unknown>;
    }[] = [];

    for (const item of plan.items) {
      if (item.snoozeUntil) continue;
      const due = new Date(item.dueAt).getTime();
      for (const offset of item.remindOffsets) {
        const at = due + offset * 60_000;
        if (at <= now + 5_000 || at > horizon) continue;
        out.push({
          id: notificationId(item.instanceId, offset),
          title: offset === 0 ? item.title : `${-offset} 分钟后：${item.title}`,
          body: [item.projectName, item.repeatLabel].filter(Boolean).join(" · "),
          schedule: { at: new Date(at), allowWhileIdle: true },
          actionTypeId: "ETOE_TASK",
          extra: { instanceId: item.instanceId, offset },
        });
      }
    }

    if (out.length) {
      await LocalNotifications.schedule({ notifications: out });
    }
    status.scheduled = out.length;
    status.lastSyncAt = new Date().toISOString();
    status.lastError = null;
    await refreshPermissions();
    return out.length;
  } catch (err) {
    status.lastError = err instanceof Error ? err.message : String(err);
    return -1;
  }
}

/** Android 通知 id 必须是 32 位正整数 */
function notificationId(instanceId: number, offset: number): number {
  const mixed = (instanceId * 131 + (offset + 1440)) % 2_000_000_000;
  return mixed + 1;
}

/** 处理通知上的按钮 */
export async function handleAction(actionId: string, instanceId: number | undefined): Promise<void> {
  if (!instanceId) return;
  if (actionId === ACTION_DONE) {
    await apiJson(`/instances/${instanceId}/done`, { method: "POST", body: JSON.stringify({ by: "android" }) });
  } else if (actionId === ACTION_SNOOZE) {
    await apiJson(`/instances/${instanceId}/snooze`, {
      method: "POST",
      body: JSON.stringify({ minutes: 10 }),
    });
  }
  await syncPlan();
}

let started = false;

/** App 启动时调一次：注册按钮、监听通知、前台恢复时重新排闹钟 */
export async function startNativeBridge(onChange?: () => void): Promise<void> {
  if (!isNative() || started) return;
  started = true;

  await registerActions();

  await LocalNotifications.addListener("localNotificationActionPerformed", async (event) => {
    const instanceId = Number(event.notification.extra?.instanceId ?? 0);
    try {
      await handleAction(event.actionId, instanceId);
    } catch {
      /* 离线时先不管，下次同步会对齐 */
    }
    onChange?.();
  });

  await App.addListener("appStateChange", async ({ isActive }) => {
    if (!isActive) return;
    try {
      await syncPlan();
    } catch {
      /* 断网就等下次 */
    }
    onChange?.();
  });

  try {
    await syncPlan();
  } catch {
    /* 首次可能没网 */
  }
}
