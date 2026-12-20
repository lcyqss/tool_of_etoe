import { useEffect, useState } from "react";
import {
  checkWebUpdate,
  getNativeStatus,
  getWebUpdateStatus,
  refreshStatus,
  requestExactPermission,
  setNativeRemindEnabled,
  syncPlan,
  testNotification,
  type NativeStatus,
  type WebUpdateStatus,
} from "../native";

/** 只在 App 里显示：把「为什么没响」的原因摆到桌面上 */
export function NativePanel() {
  const [st, setSt] = useState<NativeStatus>(getNativeStatus());
  const [web, setWeb] = useState<WebUpdateStatus | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [remindOn, setRemindOn] = useState(true);

  useEffect(() => {
    void refreshStatus().then((s) => {
      setSt(s);
      setRemindOn(s.remindEnabled ?? true);
    });
    void getWebUpdateStatus().then(setWeb);
  }, []);

  async function toggleRemind(enabled: boolean) {
    setRemindOn(enabled);
    try {
      await setNativeRemindEnabled(enabled);
      setSt(await refreshStatus());
    } catch (e) {
      setRemindOn(!enabled);
      setMsg(`切换失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function doSync() {
    setBusy(true);
    const n = await syncPlan();
    const next = await refreshStatus();
    setSt(next);
    setMsg(n >= 0 ? `已排 ${n} 条提醒` : `同步失败：${next.lastError || "未知错误"}`);
    setBusy(false);
  }

  async function doTest() {
    setBusy(true);
    setMsg(await testNotification());
    setBusy(false);
  }

  async function askExact() {
    await requestExactPermission();
    setMsg("去系统里允许「闹钟和提醒」，回来点「重新检查」");
  }

  async function doCheckWeb() {
    setBusy(true);
    try {
      const r = await checkWebUpdate();
      const next = await getWebUpdateStatus();
      setWeb(next);
      setMsg(
        r.updated
          ? `已下载新界面包 ${r.activeVersion.slice(0, 8)}，下次打开 App 生效`
          : next?.lastResult === "skipped_failed"
            ? "服务器上的界面包此前启动失败，已跳过"
            : "界面已是最新",
      );
    } catch (e) {
      setWeb(await getWebUpdateStatus());
      setMsg(`检查界面更新失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  function webUpdateHint(w: WebUpdateStatus | null): string {
    if (!w) return "读取中…";
    const current = w.activeVersion
      ? `缓存版本 ${w.activeVersion.slice(0, 8)}${w.bootPending === w.activeVersion ? "（本次启动验证中）" : ""}`
      : "当前使用 APK 内置界面";
    let state = "尚未检查过更新";
    if (w.lastResult === "downloaded") state = "新版本已下载，下次打开生效";
    else if (w.lastResult === "latest") state = "已是最新";
    else if (w.lastResult === "rolled_back") state = w.lastError || "上次更新启动失败，已回退内置版本";
    else if (w.lastResult === "skipped_failed") state = "服务器版本曾启动失败，已跳过";
    else if (w.lastResult === "error") state = `上次检查失败：${w.lastError || "网络错误"}`;
    const checked = w.lastCheck ? ` · 上次检查 ${new Date(w.lastCheck).toLocaleString("zh-CN", { hour12: false })}` : "";
    return `${current} · ${state}${checked}。界面包离线可用，检查更新需联网`;
  }

  const dot = (ok: boolean) => <i className={`dot-stat ${ok ? "ok" : "bad"}`} />;

  const syncText = st.lastSync
    ? new Date(st.lastSync).toLocaleTimeString("zh-CN", { hour12: false })
    : "还没成功同步过";

  return (
    <section>
      <h3>提醒可靠性</h3>

      <div className="setting-row">
        <div>
          <div className="setting-title">{dot(st.canNotify)}通知权限</div>
          <div className="hint">{st.canNotify ? "已允许" : "被拒绝了，系统通知栏不会出现任何东西"}</div>
        </div>
        {!st.canNotify && (
          <button
            className="ghost sm"
            onClick={async () => {
              setSt(await refreshStatus());
            }}
          >
            重新检查
          </button>
        )}
      </div>

      <div className="setting-row">
        <div>
          <div className="setting-title">{dot(st.canExact)}精确闹钟</div>
          <div className="hint">
            {st.canExact
              ? "已允许，到点会准"
              : "未允许：闹钟会被系统推迟到十几分钟后，锁屏也可能不亮"}
          </div>
        </div>
        {!st.canExact && (
          <button className="ghost sm" onClick={askExact}>
            去开启
          </button>
        )}
      </div>

      <div className="setting-row">
        <div>
          <div className="setting-title">本机弹提醒</div>
          <div className="hint">
            {remindOn
              ? "每设备独立偏好：本机正常接收提醒与汇总；其他设备不受影响"
              : "已关闭本机提醒：手机不弹任何通知，电脑等其他设备照常提醒"}
          </div>
        </div>
        <label className="switch">
          <input type="checkbox" checked={remindOn} onChange={(e) => void toggleRemind(e.target.checked)} />
          <span>开启</span>
        </label>
      </div>

      <div className="setting-row">
        <div>
          <div className="setting-title">已排提醒</div>
          <div className="hint">
            {st.scheduled} 条 · 最后同步 {syncText}
          </div>
        </div>
        <div className="inline">
          <button className="ghost sm" onClick={doTest} disabled={busy}>
            测试提醒
          </button>
          <button className="ghost sm" onClick={doSync} disabled={busy}>
            立即同步
          </button>
        </div>
      </div>

      <div className="setting-row">
        <div>
          <div className="setting-title">
            {dot(st.realtime ?? false)}
            实时连接
          </div>
          <div className="hint">
            {st.realtime
              ? "已连上，其他设备的改动几秒内同步过来"
              : "未连上：只靠定时同步（最长 15 分钟）。检查通知栏有没有「eToe 实时同步中」"}
          </div>
        </div>
      </div>

      <div className="setting-row">
        <div>
          <div className="setting-title">界面包</div>
          <div className="hint">{webUpdateHint(web)}</div>
        </div>
        <button className="ghost sm" onClick={() => void doCheckWeb()} disabled={busy}>
          检查更新
        </button>
      </div>

      {st.lastError && <div className="field-error">{st.lastError}</div>}
      {msg && <div className="hint mt8">{msg}</div>}

      <p className="hint mt8" style={{ lineHeight: 1.8 }}>
        测试提醒走的是和真实任务完全一样的路径（系统闹钟 → 通知）。这条能亮屏响铃、任务不响，
        问题就在排程数据；这条也不响，就是权限或省电策略。
      </p>
    </section>
  );
}
