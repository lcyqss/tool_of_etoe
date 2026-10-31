package eu.pidexe.etoe;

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

    public static void clear(Context c) {
        prefs(c).edit().clear().apply();
    }
}
