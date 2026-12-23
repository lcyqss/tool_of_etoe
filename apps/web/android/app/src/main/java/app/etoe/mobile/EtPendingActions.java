package app.etoe.mobile;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 离线通知操作队列：点通知上的完成/推迟/静音/改到明天时没网也不丢，
 * 先持久化到 SharedPreferences，下次同步成功前自动补交。
 */
public final class EtPendingActions {
    private static final String KEY = "pending_actions";
    private static final Object LOCK = new Object();

    private EtPendingActions() {}

    private static JSONArray load(Context c) {
        String raw = EtStore.prefs(c).getString(KEY, "[]");
        try {
            return new JSONArray(raw == null || raw.isEmpty() ? "[]" : raw);
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private static void save(Context c, JSONArray arr) {
        EtStore.prefs(c).edit().putString(KEY, arr.toString()).apply();
    }

    public static JSONObject build(String kind, long instanceId, int minutes, String dueDate) {
        JSONObject o = new JSONObject();
        try {
            o.put("kind", kind);
            o.put("instanceId", instanceId);
            o.put("minutes", minutes);
            o.put("dueDate", dueDate == null ? "" : dueDate);
            o.put("createdAt", System.currentTimeMillis());
        } catch (Exception ignored) {}
        return o;
    }

    public static void enqueue(Context c, JSONObject action) {
        synchronized (LOCK) {
            JSONArray arr = load(c);
            arr.put(action);
            save(c, arr);
        }
    }

    public static int count(Context c) {
        synchronized (LOCK) {
            return load(c).length();
        }
    }

    public static JSONArray snapshot(Context c) {
        synchronized (LOCK) {
            JSONArray arr = load(c);
            JSONArray copy = new JSONArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o != null) copy.put(o);
            }
            return copy;
        }
    }

    public static void execute(Context c, JSONObject a) throws Exception {
        String kind = a.optString("kind", "");
        long id = a.optLong("instanceId", 0);
        if (id <= 0) return;
        if ("done".equals(kind)) {
            EtApi.post(c, "/instances/" + id + "/done", "{\"by\":\"android\",\"via\":\"notification\"}");
        } else if ("snooze".equals(kind)) {
            int minutes = Math.max(1, a.optInt("minutes", EtStore.snoozeMinutes(c)));
            EtApi.post(c, "/instances/" + id + "/snooze",
                    "{\"minutes\":" + minutes + ",\"via\":\"notification\"}");
        } else if ("mute".equals(kind)) {
            EtApi.post(c, "/instances/" + id + "/mute", "{\"via\":\"notification\"}");
        } else if ("tomorrow".equals(kind)) {
            String due = a.optString("dueDate", "");
            if (due.isEmpty()) {
                java.util.Calendar cal = java.util.Calendar.getInstance();
                cal.add(java.util.Calendar.DAY_OF_MONTH, 1);
                due = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(cal.getTime());
            }
            EtApi.patch(c, "/instances/" + id, "{\"dueDate\":\"" + due + "\"}");
        }
    }

    /** 4xx（除 401/408/429）是已处理/不存在等永久结果，补交也没用，直接丢弃 */
    public static boolean isPermanentFailure(Exception e) {
        String msg = e.getMessage();
        if (msg == null || !msg.startsWith("HTTP ")) return false;
        try {
            int code = Integer.parseInt(msg.substring(5, 8));
            return code >= 400 && code < 500 && code != 401 && code != 408 && code != 429;
        } catch (Exception ignored) {
            return false;
        }
    }

    public static void executeOrQueue(Context c, JSONObject action) {
        try {
            execute(c, action);
        } catch (Exception e) {
            if (!isPermanentFailure(e)) enqueue(c, action);
        }
    }

    /** 按顺序补交离线队列；遇到网络错误保留本次及之后的，等下次同步再试 */
    public static void flush(Context c) {
        JSONArray list = snapshot(c);
        if (list.length() == 0) return;
        JSONArray remain = new JSONArray();
        for (int i = 0; i < list.length(); i++) {
            JSONObject a = list.optJSONObject(i);
            if (a == null) continue;
            try {
                execute(c, a);
            } catch (Exception e) {
                if (!isPermanentFailure(e)) {
                    remain.put(a);
                    for (int j = i + 1; j < list.length(); j++) {
                        JSONObject rest = list.optJSONObject(j);
                        if (rest != null) remain.put(rest);
                    }
                    break;
                }
            }
        }
        synchronized (LOCK) {
            save(c, remain);
        }
    }

    /** 这条实例还有待补交操作时，旧的本地提醒先别响 */
    public static boolean blocksFire(Context c, long instanceId, long nowMs) {
        JSONArray list = snapshot(c);
        for (int i = 0; i < list.length(); i++) {
            JSONObject a = list.optJSONObject(i);
            if (a == null || a.optLong("instanceId", 0) != instanceId) continue;
            String kind = a.optString("kind", "");
            if ("snooze".equals(kind)) {
                long until = a.optLong("createdAt", 0) + Math.max(1, a.optInt("minutes", 10)) * 60_000L;
                if (until > nowMs) return true;
            } else {
                return true; // done / mute / tomorrow
            }
        }
        return false;
    }
}
