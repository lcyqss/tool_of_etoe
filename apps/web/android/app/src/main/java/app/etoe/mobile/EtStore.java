package app.etoe.mobile;

import android.content.Context;
import android.content.SharedPreferences;

/** 原生侧的最小持久化：服务器地址、设备令牌、最近一次 /plan 的原文 */
public final class EtStore {
    private static final String PREF = "etoe";
    private static final String KEY_SERVER = "server";
    private static final String KEY_TOKEN = "token";
    private static final String KEY_PLAN = "plan";
    private static final String KEY_IDS = "alarm_ids";
    private static final String KEY_LAST_SYNC = "last_sync";
    private static final String KEY_LAST_ERROR = "last_error";

    private EtStore() {}

    public static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    public static String server(Context c) {
        return prefs(c).getString(KEY_SERVER, "");
    }

    public static String token(Context c) {
        return prefs(c).getString(KEY_TOKEN, "");
    }

    /** 当前登录对应的设备 id，用于在设备列表里标记「本机」 */
    public static long deviceId(Context c) {
        return prefs(c).getLong("device_id", 0L);
    }

    public static void saveDeviceId(Context c, long id) {
        prefs(c).edit().putLong("device_id", Math.max(0L, id)).apply();
    }

    public static String plan(Context c) {
        return prefs(c).getString(KEY_PLAN, "");
    }

    public static void saveCredentials(Context c, String server, String token) {
        prefs(c).edit().putString(KEY_SERVER, server).putString(KEY_TOKEN, token).apply();
    }

    public static void savePlan(Context c, String plan) {
        prefs(c).edit().putString(KEY_PLAN, plan).apply();
    }

    public static String today(Context c) {
        return prefs(c).getString("today", "");
    }

    public static void saveToday(Context c, String json) {
        prefs(c).edit().putString("today", json).apply();
    }

    /** 原生主界面缓存：/bootstrap 全量（任务、实例、收件箱、项目、设置、模板等） */
    public static String bootstrap(Context c) {
        return prefs(c).getString("native_bootstrap", "");
    }

    public static void saveBootstrap(Context c, String json) {
        prefs(c).edit().putString("native_bootstrap", json == null ? "" : json).apply();
    }

    /** 原生日程页缓存：未来 7 天时间块 */
    public static String blocks(Context c) {
        return prefs(c).getString("native_blocks", "");
    }

    public static void saveBlocks(Context c, String json) {
        prefs(c).edit().putString("native_blocks", json == null ? "" : json).apply();
    }

    /** 原生界面登录用户名（仅用于「更多」展示） */
    public static String username(Context c) {
        return prefs(c).getString("native_username", "");
    }

    public static void saveUsername(Context c, String username) {
        prefs(c).edit().putString("native_username", username == null ? "" : username).apply();
    }

    /** 原生专注计时状态：重启 Activity 后可恢复 */
    public static String focusRun(Context c) {
        return prefs(c).getString("native_focus_run", "");
    }

    public static void saveFocusRun(Context c, String json) {
        prefs(c).edit().putString("native_focus_run", json == null ? "" : json).apply();
    }

    /** 原生日历月视图缓存：当前查看月份的 /calendar 响应 */
    public static String monthKey(Context c) {
        return prefs(c).getString("native_month_key", "");
    }

    public static String monthData(Context c) {
        return prefs(c).getString("native_month_data", "");
    }

    public static long monthFetchedAt(Context c) {
        return prefs(c).getLong("native_month_fetched_at", 0L);
    }

    public static void saveMonth(Context c, String key, String json) {
        prefs(c).edit()
            .putString("native_month_key", key == null ? "" : key)
            .putString("native_month_data", json == null ? "" : json)
            .putLong("native_month_fetched_at", System.currentTimeMillis())
            .apply();
    }

    public static void clearNativeCache(Context c) {
        prefs(c).edit()
            .remove("native_bootstrap")
            .remove("native_blocks")
            .remove("native_month_key")
            .remove("native_month_data")
            .remove("native_month_fetched_at")
            .remove("native_username")
            .remove("native_focus_run")
            .remove("native_outbox")
            .remove("pending_actions")
            .remove("device_id")
            .apply();
    }

    /**
     * 本地先标成完成（status = donelocal），让小部件立刻有反馈，
     * 真正的服务器状态等后台同步回来再覆盖。
     */
    public static void markDoneLocal(Context c, long instanceId) {
        String raw = today(c);
        if (raw == null || raw.isEmpty()) return;
        try {
            org.json.JSONObject root = new org.json.JSONObject(raw);
            org.json.JSONArray items = root.optJSONArray("items");
            if (items == null) return;
            for (int i = 0; i < items.length(); i++) {
                org.json.JSONObject it = items.getJSONObject(i);
                if (it.optLong("id", 0) == instanceId) {
                    it.put("status", "donelocal");
                    break;
                }
            }
            saveToday(c, root.toString());
        } catch (Exception ignored) {}
    }

    public static java.util.Set<String> alarmIds(Context c) {
        java.util.Set<String> def = new java.util.HashSet<>();
        return new java.util.HashSet<>(prefs(c).getStringSet(KEY_IDS, def));
    }

    public static void saveAlarmIds(Context c, java.util.Set<String> ids) {
        prefs(c).edit().putStringSet(KEY_IDS, new java.util.HashSet<>(ids)).apply();
    }

    public static void markSync(Context c, boolean ok, String error) {
        prefs(c)
            .edit()
            .putString(KEY_LAST_SYNC, String.valueOf(System.currentTimeMillis()))
            .putString(KEY_LAST_ERROR, ok ? "" : (error == null ? "unknown" : error))
            .apply();
    }

    public static long lastSync(Context c) {
        try {
            return Long.parseLong(prefs(c).getString(KEY_LAST_SYNC, "0"));
        } catch (Exception e) {
            return 0;
        }
    }

    public static String lastError(Context c) {
        return prefs(c).getString(KEY_LAST_ERROR, "");
    }

    /** 每块小部件各记各的页码 */
    public static int page(Context c, int widgetId) {
        return prefs(c).getInt("page_" + widgetId, 0);
    }
    public static void savePage(Context c, int widgetId, int page) {
        prefs(c).edit().putInt("page_" + widgetId, Math.max(0, page)).apply();
    }

    /** 服务端下发的同步间隔（分钟），默认 15 */
    public static int syncMinutes(Context c) {
        return prefs(c).getInt("sync_minutes", 15);
    }

    public static void saveSyncMinutes(Context c, int minutes) {
        prefs(c).edit().putInt("sync_minutes", minutes).apply();
    }

    /** 常驻实时连接当前是否连着（给界面上显示状态用） */
    public static boolean realtimeOn(Context c) {
        return prefs(c).getBoolean("realtime_on", false);
    }

    public static void saveRealtimeOn(Context c, boolean on) {
        prefs(c).edit().putBoolean("realtime_on", on).apply();
    }
    /** 是否已经问过"加入电池优化白名单"（只问一次） */
    public static boolean batteryAsked(Context c) {
        return prefs(c).getBoolean("battery_asked", false);
    }

    public static void saveBatteryAsked(Context c, boolean asked) {
        prefs(c).edit().putBoolean("battery_asked", asked).apply();
    }
    /** 兜底周期同步是否已经注册过（WorkManager 只需注册一次） */
    public static boolean workerScheduled(Context c) {
        return prefs(c).getBoolean("worker_scheduled", false);
    }

    public static void saveWorkerScheduled(Context c, boolean ok) {
        prefs(c).edit().putBoolean("worker_scheduled", ok).apply();
    }
    /** 通知上「N 分钟后」的 N，由服务端 snoozeOptions 的第一项决定 */
    public static int snoozeMinutes(Context c) {
        return prefs(c).getInt("snooze_minutes", 10);
    }

    public static void saveSnoozeMinutes(Context c, int minutes) {
        if (minutes >= 1 && minutes <= 1440) prefs(c).edit().putInt("snooze_minutes", minutes).apply();
    }

    /** 可选推迟时长（1–3 档）：点通知上的「稍后…」弹出临时选择 */
    public static void saveSnoozeOptions(Context c, int[] options) {
        org.json.JSONArray arr = new org.json.JSONArray();
        if (options != null) {
            for (int i = 0; i < options.length && arr.length() < 3; i++) {
                if (options[i] >= 1 && options[i] <= 1440) arr.put(options[i]);
            }
        }
        if (arr.length() > 0) prefs(c).edit().putString("snooze_options", arr.toString()).apply();
    }

    public static java.util.List<Integer> snoozeOptions(Context c) {
        java.util.List<Integer> out = new java.util.ArrayList<>();
        String raw = prefs(c).getString("snooze_options", "");
        if (raw != null && !raw.isEmpty()) {
            try {
                org.json.JSONArray arr = new org.json.JSONArray(raw);
                for (int i = 0; i < arr.length() && out.size() < 3; i++) {
                    int m = arr.optInt(i, 0);
                    if (m >= 1 && m <= 1440 && !out.contains(m)) out.add(m);
                }
            } catch (Exception ignored) {}
        }
        if (out.isEmpty()) out.add(snoozeMinutes(c));
        java.util.Collections.sort(out);
        return out;
    }

    /** 本机是否弹出提醒（每设备独立偏好；关闭后不影响其他设备） */
    public static boolean remindEnabled(Context c) {
        return prefs(c).getBoolean("remind_enabled", true);
    }

    public static void saveRemindEnabled(Context c, boolean enabled) {
        prefs(c).edit().putBoolean("remind_enabled", enabled).apply();
    }

    /** 全局静默截止时刻（毫秒）：期间所有提醒/汇总都不响 */
    public static long muteUntil(Context c) {
        return prefs(c).getLong("mute_until", 0L);
    }

    public static void saveMuteUntil(Context c, long ms) {
        prefs(c).edit().putLong("mute_until", Math.max(0L, ms)).apply();
    }

    /** 免打扰：存成 "1|23:00|07:30"（启用|开始|结束），和网页设置同源 */
    public static void saveQuiet(Context c, boolean enabled, String from, String to) {
        prefs(c).edit().putString("quiet", (enabled ? "1" : "0") + "|" + from + "|" + to).apply();
    }

    /** 现在是否在免打扰时段内 */
    public static boolean inQuiet(Context c, long nowMs) {
        String raw = prefs(c).getString("quiet", "");
        if (raw == null || raw.isEmpty()) return false;
        String[] parts = raw.split("\\|");
        if (parts.length < 3 || !"1".equals(parts[0])) return false;
        int from = minutesOf(parts[1]);
        int to = minutesOf(parts[2]);
        if (from < 0 || to < 0 || from == to) return false;
        java.util.Calendar cal = java.util.Calendar.getInstance();
        cal.setTimeInMillis(nowMs);
        int now = cal.get(java.util.Calendar.HOUR_OF_DAY) * 60 + cal.get(java.util.Calendar.MINUTE);
        return from < to ? (now >= from && now < to) : (now >= from || now < to);
    }

    /** 免打扰结束时刻（毫秒），用来把提醒压后到解除时 */
    public static long quietEndMs(Context c, long nowMs) {
        String raw = prefs(c).getString("quiet", "");
        if (raw == null) return nowMs;
        String[] parts = raw.split("\\|");
        if (parts.length < 3) return nowMs;
        int to = minutesOf(parts[2]);
        if (to < 0) return nowMs;
        java.util.Calendar cal = java.util.Calendar.getInstance();
        cal.setTimeInMillis(nowMs);
        int now = cal.get(java.util.Calendar.HOUR_OF_DAY) * 60 + cal.get(java.util.Calendar.MINUTE);
        cal.set(java.util.Calendar.HOUR_OF_DAY, to / 60);
        cal.set(java.util.Calendar.MINUTE, to % 60);
        cal.set(java.util.Calendar.SECOND, 0);
        cal.set(java.util.Calendar.MILLISECOND, 0);
        if (to <= now) cal.add(java.util.Calendar.DAY_OF_MONTH, 1);
        return cal.getTimeInMillis();
    }

    private static int minutesOf(String hhmm) {
        try {
            String[] hm = hhmm.split(":");
            return Integer.parseInt(hm[0]) * 60 + Integer.parseInt(hm[1]);
        } catch (Exception e) {
            return -1;
        }
    }

    public static void clear(Context c) {
        prefs(c).edit().clear().apply();
    }
}
