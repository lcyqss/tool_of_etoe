import { useEffect, useState } from "react";
import {
  getNativeStatus,
  refreshPermissions,
  requestExactPermission,
  syncPlan,
  testNotification,
  type NativeStatus,
} from "../native";

/** 只在 App 里显示：把「为什么没响」的原因摆到桌面上 */
export function NativePanel() {
  const [st, setSt] = useState<NativeStatus>(getNativeStatus());
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void refreshPermissions().then(setSt);
  }, []);

  async function doSync() {
    setBusy(true);
    const n = await syncPlan();
    const next = getNativeStatus();
    setSt(next);
    setMsg(n >= 0 ? `已排 ${n} 条提醒` : `同步失败：${next.lastError ?? "未知错误"}`);
    setBusy(false);
  }

  async function doTest() {
    setBusy(true);
    setMsg(await testNotification());
    setBusy(false);
  }

  async function askExact() {
    await requestExactPermission();
    setSt(getNativeStatus());
    setMsg("回到 App 后点「立即同步」重排一次");
  }

  const dot = (ok: boolean) => <i className={`dot-stat ${ok ? "ok" : "bad"}`} />;

  return (
    <section>
      <h3>提醒可靠性</h3>

      <div className="setting-row">
        <div>
          <div className="setting-title">{dot(st.notification === "granted")}通知权限</div>
          <div className="hint">
            {st.notification === "granted" ? "已允许" : "被拒绝：系统通知栏不会出现任何东西"}
          </div>
        </div>
        {st.notification !== "granted" && (
          <button
            className="ghost sm"
            onClick={async () => {
              await refreshPermissions();
              setSt(getNativeStatus());
            }}
          >
            重新检查
          </button>
        )}
      </div>

      <div className="setting-row">
        <div>
          <div className="setting-title">{dot(st.exactAlarm === "granted")}精确闹钟</div>
          <div className="hint">
            {st.exactAlarm === "granted"
              ? "已允许，到点能准"
              : "未允许：系统会把提醒推迟到十几分钟后，或者干脆不排"}
          </div>
        </div>
        {st.exactAlarm !== "granted" && (
          <button className="ghost sm" onClick={askExact}>
            去开启
          </button>
        )}
      </div>

      <div className="setting-row">
        <div>
          <div className="setting-title">已排提醒</div>
          <div className="hint">
            {st.scheduled} 条
            {st.lastSyncAt
              ? ` · 最后同步 ${new Date(st.lastSyncAt).toLocaleTimeString("zh-CN", { hour12: false })}`
              : " · 还没成功同步过"}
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

      {st.lastError && <div className="field-error">{st.lastError}</div>}
      {msg && <div className="hint mt8">{msg}</div>}

      <p className="hint mt8" style={{ lineHeight: 1.8 }}>
        测试提醒会在 10 秒后弹一条。如果这条能弹、但任务到点不弹，问题就在「排程」那一侧；
        如果这条也不弹，说明通知权限被系统或省电策略拦了。
      </p>
    </section>
  );
}
