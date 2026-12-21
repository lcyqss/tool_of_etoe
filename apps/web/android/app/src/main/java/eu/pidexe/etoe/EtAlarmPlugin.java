package eu.pidexe.etoe;

import android.Manifest;
import android.app.AlarmManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "EtAlarm")
public class EtAlarmPlugin extends Plugin {
    private static final int REQ_NOTIFY = 9001;

    @PluginMethod
    public void saveCredentials(PluginCall call) {
        String server = call.getString("server", "");
        String token = call.getString("token", "");
        EtStore.saveCredentials(getContext(), server, token);

        if (token == null || token.isEmpty()) {
            // 退出登录：撤闹钟、清缓存、停掉常驻连接，别在人已经退出后还弹提醒
            try {
                EtRealtimeService.stop(getContext());
                EtScheduler.cancelAll(getContext());
                EtStore.savePlan(getContext(), "");
                EtStore.saveToday(getContext(), "{}");
                EtStore.clearNativeCache(getContext());
                EtWidgetProvider.refresh(getContext());
            } catch (Exception ignored) {}
        } else {
            EtNotify.ensureChannel(getContext());
            // 登录成功后立刻拉起常驻实时连接：
            // 之前只在 MainActivity.onCreate 里启动，而那时还没登录（没有令牌）→ 直接返回，
            // 结果整场会话都没有长连接
            try {
                EtRealtimeService.start(getContext());
            } catch (Exception ignored) {}
            // 登录拿到服务器地址后，后台检查一次 Web 界面包更新（有 6 小时节流）
            try {
                EtWebUpdater.checkInBackground(getContext(), false);
            } catch (Exception ignored) {}
        }

        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    /** Web 界面 JS 成功启动后的心跳：确认当前热更新包可用，取消启动看门狗回退 */
    @PluginMethod
    public void webUiReady(PluginCall call) {
        EtWebBundle.markBootReady(getContext());
        call.resolve();
    }

    @PluginMethod
    public void webUpdateStatus(PluginCall call) {
        Context c = getContext();
        JSObject ret = new JSObject();
        ret.put("activeVersion", EtWebBundle.activeVersion(c));
        ret.put("bootPending", EtWebBundle.bootPending(c));
        ret.put("lastCheck", EtWebBundle.lastCheck(c));
        ret.put("lastResult", EtWebBundle.lastResult(c));
        ret.put("lastError", EtWebBundle.lastError(c));
        call.resolve(ret);
    }

    /** 设置页「检查更新」按钮：立即检查并下载新界面包（下载完成后下次打开 App 生效） */
    @PluginMethod
    public void checkWebUpdate(PluginCall call) {
        final Context ctx = getContext().getApplicationContext();
        new Thread(
            () -> {
                try {
                    boolean updated = EtWebUpdater.checkNow(ctx);
                    JSObject ret = new JSObject();
                    ret.put("updated", updated);
                    ret.put("activeVersion", EtWebBundle.activeVersion(ctx));
                    ret.put("lastResult", EtWebBundle.lastResult(ctx));
                    call.resolve(ret);
                } catch (Exception e) {
                    call.reject(EtWebUpdater.messageOf(e));
                }
            },
            "etoe-web-check-manual"
        ).start();
    }

    @PluginMethod
    public void syncNow(PluginCall call) {
        try {
            int n = EtScheduler.sync(getContext());
            JSObject ret = new JSObject();
            ret.put("count", n);
            call.resolve(ret);
        } catch (Exception e) {
            String msg = e.getMessage() == null ? e.toString() : e.getMessage();
            call.reject(msg);
        }
    }

    @PluginMethod
    public void status(PluginCall call) {
        Context c = getContext();
        JSObject ret = new JSObject();
        ret.put("scheduled", EtStore.alarmIds(c).size());
        ret.put("canExact", canExact(c));
        ret.put("canNotify", canNotify(c));
        ret.put("lastSync", EtStore.lastSync(c));
        ret.put("lastError", EtStore.lastError(c));
        // 常驻实时连接状态：连着说明后台改动会在几秒内到手机
        ret.put("realtime", EtStore.realtimeOn(c));
        // 本机提醒开关（每设备偏好）
        ret.put("remindEnabled", EtStore.remindEnabled(c));
        call.resolve(ret);
    }

    @PluginMethod
    public void setRemindEnabled(PluginCall call) {
        Boolean enabled = call.getBoolean("enabled", true);
        EtStore.saveRemindEnabled(getContext(), enabled == null || enabled);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestNotifications(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && !canNotify(getContext())) {
            ActivityCompat.requestPermissions(
                getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFY
            );
        }
        call.resolve();
    }

    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 31) {
            Intent i = new Intent(
                Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                Uri.parse("package:" + getContext().getPackageName())
            );
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        }
        call.resolve();
    }

    @PluginMethod
    public void test(PluginCall call) {
        EtScheduler.scheduleTest(getContext(), 10);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    /** App 里改了数据（新建/删除/勾选）之后，让小部件立刻跟上 */
    @PluginMethod
    public void refreshWidget(PluginCall call) {
        final Context ctx = getContext().getApplicationContext();
        new Thread(
            () -> {
                try {
                    EtStore.saveToday(ctx, EtApi.get(ctx, "/instances"));
                } catch (Exception ignored) {}
                EtWidgetProvider.refresh(ctx);
                call.resolve();
            }
        ).start();
    }

    /** JS 已经把 /instances 的原始 JSON 拿到了，直接存，省一次请求 */
    @PluginMethod
    public void saveToday(PluginCall call) {
        String json = call.getString("json", "");
        if (json != null && !json.isEmpty()) {
            EtStore.saveToday(getContext(), json);
            EtWidgetProvider.refresh(getContext());
        }
        call.resolve();
    }

    private boolean canNotify(Context c) {
        if (Build.VERSION.SDK_INT < 33) return true;
        return ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean canExact(Context c) {
        if (Build.VERSION.SDK_INT < 31) return true;
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        return am != null && am.canScheduleExactAlarms();
    }
}
