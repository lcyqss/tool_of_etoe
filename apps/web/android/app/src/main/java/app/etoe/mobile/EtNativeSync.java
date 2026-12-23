package app.etoe.mobile;

import android.content.Context;
import org.json.JSONObject;

/** 原生主界面的同步：补交离线队列 → 闹钟/计划 → /bootstrap → 时间块。 */
public final class EtNativeSync {
    private EtNativeSync() {}

    public static JSONObject syncNow(Context c) throws Exception {
        EtPendingActions.flush(c);
        EtNativeOutbox.flush(c);
        try {
            EtScheduler.sync(c);
        } catch (Exception ignored) {
            // 闹钟/计划同步尽力而为，主界面缓存仍尽量刷新
        }
        JSONObject boot = new JSONObject(EtApi.get(c, "/bootstrap"));
        EtStore.saveBootstrap(c, boot.toString());
        JSONObject instances = boot.optJSONObject("instances");
        if (instances != null) EtStore.saveToday(c, instances.toString());
        String today = boot.optString("today", EtNative.todayKey(c));
        String to = EtNative.addDays(today, 30);
        try {
            String blocks = EtApi.get(c, "/blocks?from=" + today + "&to=" + to);
            EtStore.saveBlocks(c, blocks);
        } catch (Exception ignored) {
            // 时间块只是日程页增强，失败不影响主数据
        }
        EtStore.markSync(c, true, null);
        try {
            EtWidgetProvider.refresh(c);
        } catch (Exception ignored) {}
        return boot;
    }
}
