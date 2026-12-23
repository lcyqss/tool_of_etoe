package app.etoe.mobile;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;

/** 原生界面离线队列：任务完成/跳过/改期、收集箱、任务新建/编辑与专注记录。 */
public final class EtNativeOutbox {
    private static final String KEY = "native_outbox";
    private static final Object LOCK = new Object();

    private EtNativeOutbox() {}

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

    public static void clear(Context c) {
        synchronized (LOCK) {
            save(c, new JSONArray());
        }
    }

    public static JSONObject action(String type) {
        JSONObject o = new JSONObject();
        try {
            o.put("type", type);
        } catch (Exception ignored) {}
        return o;
    }

    /** 离线新建的任务之后被勾选完成/跳过时，把意图记在 task-create 动作里，联网补交时一并执行 */
    public static void markTempTaskIntent(Context c, long tempId, String field) {
        synchronized (LOCK) {
            JSONArray arr = load(c);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                if (!"task-create".equals(o.optString("type")) || o.optLong("tempId", 0) != tempId) continue;
                try {
                    o.put("intentDone", "done".equals(field));
                    o.put("intentSkip", "skip".equals(field));
                } catch (Exception ignored) {}
            }
            save(c, arr);
        }
    }

    public static void updateTaskCreatePayload(Context c, long tempId, JSONObject payload) {
        synchronized (LOCK) {
            JSONArray arr = load(c);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                if (!"task-create".equals(o.optString("type")) || o.optLong("tempId", 0) != tempId) continue;
                try {
                    o.put("payload", payload);
                } catch (Exception ignored) {}
            }
            save(c, arr);
        }
    }

    public static void removeTempAction(Context c, String type, long tempId) {
        synchronized (LOCK) {
            JSONArray arr = load(c);
            JSONArray next = new JSONArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.optJSONObject(i);
                if (o == null) continue;
                if (type.equals(o.optString("type")) && o.optLong("tempId", 0) == tempId) continue;
                next.put(o);
            }
            save(c, next);
        }
    }

    public static void execute(Context c, JSONObject a) throws Exception {
        String type = a.optString("type", "");
        long instanceId = a.optLong("instanceId", 0);
        long taskId = a.optLong("taskId", 0);
        if ("instance-done".equals(type) && instanceId > 0) {
            EtApi.post(c, "/instances/" + instanceId + "/done", "{\"by\":\"android\"}");
        } else if ("instance-undone".equals(type) && instanceId > 0) {
            EtApi.post(c, "/instances/" + instanceId + "/undone", "{}");
        } else if ("instance-skip".equals(type) && instanceId > 0) {
            EtApi.post(c, "/instances/" + instanceId + "/skip", "{\"reason\":\"user\"}");
        } else if ("instance-postpone".equals(type) && instanceId > 0) {
            JSONObject body = new JSONObject();
            body.put("dueDate", a.optString("dueDate", EtNative.todayKey(c)));
            EtApi.patch(c, "/instances/" + instanceId, body.toString());
        } else if ("instance-mute".equals(type) && instanceId > 0) {
            EtApi.post(c, "/instances/" + instanceId + "/mute", "{\"via\":\"native\"}");
        } else if ("inbox-create".equals(type)) {
            JSONObject body = new JSONObject();
            body.put("content", a.optString("content", ""));
            EtApi.post(c, "/inbox", body.toString());
        } else if ("inbox-delete".equals(type)) {
            long inboxId = a.optLong("inboxId", 0);
            if (inboxId > 0) EtApi.delete(c, "/inbox/" + inboxId + (a.optBoolean("hard", true) ? "?hard=1" : ""));
        } else if ("task-create".equals(type)) {
            JSONObject payload = a.optJSONObject("payload");
            if (payload == null) return;
            if (!payload.has("clientKey")) {
                long tempId = a.optLong("tempId", 0);
                if (tempId != 0) payload.put("clientKey", "android-" + Math.abs(tempId));
            }
            String createdRaw = EtApi.postForString(c, "/tasks", payload.toString());
            JSONObject created = new JSONObject(createdRaw);
            long newId = created.optLong("id", 0);
            if (newId > 0 && (a.optBoolean("intentDone", false) || a.optBoolean("intentSkip", false))) {
                String date = payload.optString("startDate", EtNative.todayKey(c));
                try {
                    JSONObject cal = new JSONObject(EtApi.get(c, "/calendar?from=" + date + "&to=" + date));
                    JSONArray items = cal.optJSONArray("items");
                    if (items != null) {
                        for (int i = 0; i < items.length(); i++) {
                            JSONObject it = items.optJSONObject(i);
                            if (it == null || it.optLong("taskId", 0) != newId) continue;
                            long iid = it.optLong("id", 0);
                            if (iid <= 0) continue;
                            if (a.optBoolean("intentDone", false)) {
                                EtApi.post(c, "/instances/" + iid + "/done", "{\"by\":\"android\"}");
                            } else {
                                EtApi.post(c, "/instances/" + iid + "/skip", "{\"reason\":\"user\"}");
                            }
                            break;
                        }
                    }
                } catch (Exception ignored) {}
            }
        } else if ("task-patch".equals(type) && taskId > 0) {
            JSONObject body = a.optJSONObject("body");
            if (body != null) EtApi.patch(c, "/tasks/" + taskId, body.toString());
        } else if ("task-pause".equals(type) && taskId > 0) {
            JSONObject body = new JSONObject();
            String until = a.optString("until", "");
            if (!until.isEmpty()) body.put("until", until);
            EtApi.post(c, "/tasks/" + taskId + "/pause", body.toString());
        } else if ("task-resume".equals(type) && taskId > 0) {
            EtApi.post(c, "/tasks/" + taskId + "/resume", "{}");
        } else if ("focus-session".equals(type)) {
            JSONObject body = a.optJSONObject("body");
            if (body != null) EtApi.post(c, "/focus/sessions", body.toString());
        } else if ("daily-plan".equals(type)) {
            String date = a.optString("date", "");
            JSONObject patch = a.optJSONObject("patch");
            if (!date.isEmpty() && patch != null) {
                EtApi.request(c, "PUT", "/daily-plans/" + date, patch.toString(), null);
            }
        } else if ("block-create".equals(type)) {
            JSONObject payload = a.optJSONObject("payload");
            if (payload == null) return;
            String date = payload.optString("date", "");
            if (!date.isEmpty()) {
                JSONObject existing = new JSONObject(EtApi.get(c, "/blocks?from=" + date + "&to=" + date));
                JSONArray arr = existing.optJSONArray("blocks");
                if (arr != null) {
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject b = arr.optJSONObject(i);
                        if (b == null) continue;
                        if (payload.optString("title", "").equals(b.optString("title", ""))
                            && payload.optString("startTime", "").equals(b.optString("startTime", ""))
                            && payload.optString("endTime", "").equals(b.optString("endTime", ""))
                            && date.equals(b.optString("date", ""))) {
                            // 上次服务端已创建成功但响应超时，避免重复创建
                            return;
                        }
                    }
                }
            }
            EtApi.post(c, "/blocks", payload.toString());
        } else if ("block-patch".equals(type)) {
            long blockId = a.optLong("blockId", 0);
            JSONObject body = a.optJSONObject("body");
            if (blockId > 0 && body != null) EtApi.patch(c, "/blocks/" + blockId, body.toString());
        } else if ("block-delete".equals(type)) {
            long blockId = a.optLong("blockId", 0);
            if (blockId > 0) EtApi.delete(c, "/blocks/" + blockId);
        }
    }

    public static void flush(Context c) {
        JSONArray list;
        synchronized (LOCK) {
            list = load(c);
        }
        if (list.length() == 0) return;
        JSONArray remain = new JSONArray();
        for (int i = 0; i < list.length(); i++) {
            JSONObject a = list.optJSONObject(i);
            if (a == null) continue;
            try {
                execute(c, a);
            } catch (Exception e) {
                if (!EtPendingActions.isPermanentFailure(e)) {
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
}
