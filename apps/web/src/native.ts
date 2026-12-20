import { Capacitor, registerPlugin } from "@capacitor/core";
import { App } from "@capacitor/app";
import { getBase, getToken, setSession } from "./lib/api";

/** 只在真机壳里为 true；浏览器里所有函数都是 no-op */
export const isNative = (): boolean => Capacitor.isNativePlatform();

interface EtAlarmPlugin {
  saveCredentials(o: { server: string; token: string }): Promise<{ ok: boolean }>;
  syncNow(): Promise<{ count: number }>;
  status(): Promise<{
    scheduled: number;
    canExact: boolean;
    canNotify: boolean;
    lastSync: number;
    lastError: string;
    /** 常驻实时连接是否连着 */
    realtime?: boolean;
    /** 本机提醒开关（每设备偏好） */
    remindEnabled?: boolean;
  }>;
  setRemindEnabled(o: { enabled: boolean }): Promise<{ ok: boolean }>;
  requestNotifications(): Promise<void>;
  openExactAlarmSettings(): Promise<void>;
  test(): Promise<{ ok: boolean }>;
  refreshWidget(): Promise<void>;
  saveToday(o: { json: string }): Promise<void>;
  /** JS 成功启动后的心跳：确认当前热更新界面包可运行 */
  webUiReady(): Promise<void>;
  webUpdateStatus(): Promise<WebUpdateStatus>;
  checkWebUpdate(): Promise<{ updated: boolean; activeVersion: string; lastResult: string }>;
}

export interface WebUpdateStatus {
  activeVersion: string;
  bootPending: string;
  lastCheck: number;
  lastResult: string;
  lastError: string;
}

const EtAlarm = registerPlugin<EtAlarmPlugin>("EtAlarm");

export interface NativeStatus {
  scheduled: number;
  canExact: boolean;
  canNotify: boolean;
  lastSync: number;
  lastError: string;
  /** 常驻实时连接是否连着 */
  realtime?: boolean;
  /** 本机提醒开关（每设备偏好） */
  remindEnabled?: boolean;
}

const emptyStatus: NativeStatus = {
  scheduled: 0,
  canExact: false,
  canNotify: false,
  lastSync: 0,
  lastError: "",
};

let last: NativeStatus = { ...emptyStatus };

async function apiPost<T>(path: string, body: string): Promise<T> {
  const res = await fetch(`${getBase()}/api/v1${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);
  return data as T;
}

/** 设备登录：拿长期令牌，之后所有请求走 Bearer */
export async function nativeLogin(
  server: string,
  username: string,
  password: string,
  totp?: string,
): Promise<void> {
  // 归一化：用户可能把 ".../api/v1" 整段粘进来，直接拼会 404
  const base = server
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/api\/v1$/i, "")
    .replace(/\/api$/i, "");
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username,
      password,
      ...(totp ? { totp } : {}),
      device: { name: "我的手机", platform: "android" },
    }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error?.message ?? "登录失败") as Error & { code?: string };
    err.code = data?.error?.code;
    throw err;
  }
  setSession(base, data.device.token as string);
  await EtAlarm.saveCredentials({ server: base, token: data.device.token as string });
  await EtAlarm.requestNotifications();
}

export async function nativeLogout(): Promise<void> {
  // 先把原生侧清干净：撤闹钟、清缓存，否则退出后还会继续弹提醒
  try {
    await EtAlarm.saveCredentials({ server: "", token: "" });
  } catch {
    /* 浏览器里没有插件 */
  }
  setSession("", null);
}

export async function syncPlan(): Promise<number> {
  try {
    const r = await EtAlarm.syncNow();
    last = { ...last, scheduled: r.count };
    await refreshStatus();
    return r.count;
  } catch (e) {
    await refreshStatus();
    last = { ...last, lastError: e instanceof Error ? e.message : String(e) };
    return -1;
  }
}

export async function refreshStatus(): Promise<NativeStatus> {
  try {
    const s = await EtAlarm.status();
    last = {
      scheduled: s.scheduled,
      canExact: s.canExact,
      canNotify: s.canNotify,
      lastSync: s.lastSync,
      lastError: s.lastError ?? "",
      realtime: s.realtime ?? false,
      remindEnabled: s.remindEnabled ?? true,
    };
  } catch {
    /* 插件没注册（比如在浏览器里） */
  }
  return { ...last };
}

/** 每设备独立的「本机弹提醒」开关（手机关掉后电脑照常提醒） */
export async function setNativeRemindEnabled(enabled: boolean): Promise<void> {
  await EtAlarm.setRemindEnabled({ enabled });
  last = { ...last, remindEnabled: enabled };
}

export function getNativeStatus(): NativeStatus {
  return { ...last };
}

/** 通知原生侧当前 Web 界面已成功启动（取消热更新包启动失败自动回退的看门狗） */
export async function notifyWebUiReady(): Promise<void> {
  if (!isNative()) return;
  try {
    await EtAlarm.webUiReady();
  } catch {
    /* 旧原生端没有该方法时忽略 */
  }
}

export async function getWebUpdateStatus(): Promise<WebUpdateStatus | null> {
  if (!isNative()) return null;
  try {
    return await EtAlarm.webUpdateStatus();
  } catch {
    return null;
  }
}

export async function checkWebUpdate(): Promise<{ updated: boolean; activeVersion: string; lastResult: string }> {
  return await EtAlarm.checkWebUpdate();
}

export async function requestExactPermission(): Promise<void> {
  await EtAlarm.openExactAlarmSettings();
}

export async function testNotification(): Promise<string> {
  try {
    await EtAlarm.test();
    return "已排：10 秒后应该弹出一条测试提醒（会亮屏、响铃）";
  } catch (e) {
    return `失败：${e instanceof Error ? e.message : String(e)}`;
  }
}

let started = false;

/** 把 App 刚拉到的今日清单推给原生，小部件立刻更新，不用等下一次后台同步 */
export async function pushToday(payload: unknown): Promise<void> {
  if (!isNative()) return;
  try {
    await EtAlarm.saveToday({ json: JSON.stringify(payload) });
  } catch {
    /* 忽略 */
  }
}

/** App 启动时调一次：回到前台就重新同步一遍 */
export async function startNativeBridge(onChange?: () => void): Promise<void> {
  if (!isNative() || started) return;
  started = true;

  // 老版本升级上来时原生侧还没有令牌，这里补一次（否则后台同步会报「还没登录」）
  const token = getToken();
  const base = getBase();
  if (token && base) {
    try {
      await EtAlarm.saveCredentials({ server: base, token });
    } catch {
      /* 忽略 */
    }
  }

  await App.addListener("appStateChange", async ({ isActive }) => {
    if (!isActive) return;
    await syncPlan();
    onChange?.();
  });

  await syncPlan();
}
