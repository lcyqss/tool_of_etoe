package app.etoe.mobile;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 把 /plan 变成系统闹钟。
 * 用 setAlarmClock：Doze 下也准点，锁屏会亮屏（普通 setExact 会被压低优先级）。
 */
public final class EtScheduler {
    public static final String ACTION_FIRE = "app.etoe.mobile.action.FIRE";
    private static final long HORIZON_MS = 3L * 24 * 3600 * 1000;
    /** 推迟提醒用的通知 id 槽位，避开 offsets（分钟数） */
    private static final int SNOOZE_SLOT = 9000;
    /** 早间汇总 / 晚间复盘的通知 id & PendingIntent requestCode（大于任务通知取值范围，避免冲突） */
    public static final int DIGEST_MORNING_ID = 2_000_100_001;
    public static final int DIGEST_EVENING_ID = 2_000_100_002;
    /** 静默结束汇总通知 */
    public static final int MUTE_END_ID = 2_000_100_003;

    private EtScheduler() {}

    /** 拉一次 /plan 并重排；失败抛出，由调用方决定怎么提示 */
    public static int sync(Context c) throws Exception {
        // 先把离线时点过的通知操作补交，再拉最新计划
        try {
            EtPendingActions.flush(c);
        } catch (Exception ignored) {
        }
        String json = EtApi.get(c, "/plan");
        EtStore.savePlan(c, json);
        int n = scheduleFromJson(c, json);
        applyServerSyncInterval(c, json);
        // 顺带缓存今日清单给小部件用；这个失败不影响闹钟
        try {
            EtStore.saveToday(c, EtApi.get(c, "/instances"));
        } catch (Exception ignored) {}
        EtStore.markSync(c, true, null);
        // 每次同步成功都确保常驻实时连接在跑（幂等，重复调用无副作用）
        try {
            EtRealtimeService.start(c);
        } catch (Exception ignored) {}
        // 兜底周期任务必须存在：以前只在"间隔变了"时才注册，
        // 而默认间隔本来就是 15，等于从来没注册过，App 关着就再也不会同步
        if (!EtStore.workerScheduled(c)) {
            try {
                EtSyncWorker.schedule(c, EtStore.syncMinutes(c));
                EtStore.saveWorkerScheduled(c, true);
            } catch (Exception ignored) {}
        }
        try {
            EtWidgetProvider.refresh(c);
        } catch (Exception ignored) {}
        return n;
    }

    /** 服务端下发的客户端策略：同步间隔 + 免打扰时段 */
    private static void applyServerSyncInterval(Context c, String json) {
        try {
            JSONObject client = new JSONObject(json).optJSONObject("client");
            if (client == null) return;
            JSONObject quiet = client.optJSONObject("quietHours");
            if (quiet != null) {
                EtStore.saveQuiet(
                    c,
                    quiet.optBoolean("enabled", true),
                    quiet.optString("from", "23:00"),
                    quiet.optString("to", "07:30")
                );
            }
            int minutes = client.optInt("syncMinutes", 0);
            if (minutes > 0) {
                if (minutes != EtStore.syncMinutes(c)) {
                    EtStore.saveSyncMinutes(c, minutes);
                    EtSyncWorker.schedule(c, minutes);
                }
            }
            // 通知上「N 分钟后」的 N，跟着服务端设置走
            int snooze = client.optInt("snoozeMinutes", 0);
            if (snooze > 0) EtStore.saveSnoozeMinutes(c, snooze);
            JSONArray snoozeOpts = client.optJSONArray("snoozeOptions");
            if (snoozeOpts != null && snoozeOpts.length() > 0) {
                int[] opts = new int[Math.min(3, snoozeOpts.length())];
                for (int k = 0; k < opts.length; k++) opts[k] = snoozeOpts.optInt(k, 10);
                EtStore.saveSnoozeOptions(c, opts);
            }
            // 全局静默截止时刻
            if (client.has("muteUntil") && !client.isNull("muteUntil")) {
                EtStore.saveMuteUntil(c, parseIso(client.optString("muteUntil", "")));
            } else {
                EtStore.saveMuteUntil(c, 0L);
            }
        } catch (Exception ignored) {
            // 解析失败就保持原样
        }
    }

    /** 撤掉所有已排的闹钟（退出登录、清空数据时用） */
    public static void cancelAll(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        for (String s : EtStore.alarmIds(c)) {
            try {
                am.cancel(fireIntent(c, Integer.parseInt(s), 0, "", "", false, "", true, ""));
            } catch (Exception ignored) {}
        }
        EtStore.saveAlarmIds(c, new HashSet<String>());
    }

    /** 断网/重启后用缓存的计划重排 */
    public static int rescheduleFromCache(Context c) {
        String json = EtStore.plan(c);
        if (json == null || json.isEmpty()) return 0;
        try {
            return scheduleFromJson(c, json);
        } catch (Exception e) {
            EtStore.markSync(c, false, e.getMessage());
            return 0;
        }
    }

    private static int scheduleFromJson(Context c, String json) throws Exception {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return 0;

        cancelAll(c);

        long now = System.currentTimeMillis();
        long horizon = now + HORIZON_MS;
        Set<String> ids = new HashSet<>();
        int count = 0;

        JSONArray items = new JSONObject(json).optJSONArray("items");
        if (items == null) items = new JSONArray();

        // 逾期催促的规则由服务端下发（默认开启，+30 / +90 分钟）
        boolean nudgeEnabled = true;
        java.util.List<Integer> nudgeOffsets = new java.util.ArrayList<>();
        nudgeOffsets.add(30);
        nudgeOffsets.add(90);
        try {
            JSONObject nudge = new JSONObject(json).optJSONObject("client");
            JSONObject rule = nudge == null ? null : nudge.optJSONObject("overdueNudge");
            if (rule != null) {
                nudgeEnabled = rule.optBoolean("enabled", true);
                JSONArray arr = rule.optJSONArray("offsets");
                if (arr != null && arr.length() > 0) {
                    nudgeOffsets.clear();
                    for (int k = 0; k < arr.length() && k < 3; k++) nudgeOffsets.add(arr.optInt(k, 30));
                }
            }
        } catch (Exception ignored) {
            // 解析失败就用默认
        }

        // 早间汇总 / 晚间复盘：按服务端下发的开关和时间在本地排闹钟，内容到点再从缓存实例生成
        try {
            JSONObject client = new JSONObject(json).optJSONObject("client");
            if (client != null) {
                count += scheduleDigest(c, am, client.optJSONObject("digestMorning"),
                        DIGEST_MORNING_ID, "digest_morning", "07:30", ids, now);
                count += scheduleDigest(c, am, client.optJSONObject("digestEvening"),
                        DIGEST_EVENING_ID, "digest_evening", "21:30", ids, now);
            }
        } catch (Exception ignored) {
        }

        // 静默结束汇总：静默截止时刻排一个闹钟，到点发「静默结束，今天还有 N 件待办」
        try {
            JSONObject muteClient = new JSONObject(json).optJSONObject("client");
            if (muteClient != null && muteClient.has("muteUntil") && !muteClient.isNull("muteUntil")) {
                long until = parseIso(muteClient.optString("muteUntil", ""));
                if (until > now) {
                    scheduleOne(am, c, MUTE_END_ID, until, 0, "", "", false, "mute_end", false, "");
                    ids.add(String.valueOf(MUTE_END_ID));
                    count++;
                }
            }
        } catch (Exception ignored) {
        }

        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.getJSONObject(i);
            long due = parseIso(item.optString("dueAt", ""));
            long instanceId = item.optLong("instanceId", 0);
            String title = item.optString("title", "提醒");
            String project = item.optString("projectName", "");
            String repeat = item.optString("repeatLabel", "");
            String body = project.isEmpty() ? repeat : (repeat.isEmpty() ? project : project + " · " + repeat);

            // 今天不再提醒：这条今天不排任何闹钟
            String muteRaw = item.optString("muteUntil", "");
            if (!muteRaw.isEmpty() && parseIso(muteRaw) > System.currentTimeMillis()) continue;

            // 被推迟过的条目：推迟时刻再响一次
            boolean canSnooze = item.optInt("snoozeCount", 0) < 3;
            long snoozeAt = 0;
            if (!item.isNull("snoozeUntil")) {
                snoozeAt = parseIso(item.optString("snoozeUntil", ""));
                if (snoozeAt > now + 5_000 && snoozeAt <= horizon) {
                    // 用和 offsets 不同的通知 id，免得两个闹钟互相覆盖
                    int id = notificationId(instanceId, SNOOZE_SLOT);
                    ids.add(String.valueOf(id));
                    // 推迟是用户主动要的，不占「每天最多响 N 次」的额度
                    scheduleOne(am, c, id, snoozeAt, instanceId, title, body.isEmpty() ? "推迟后的提醒" : body, false, "snooze", canSnooze,
                        "snooze:" + (snoozeAt / 60000L));
                    count++;
                }
            }
            if (due <= 0) continue;

            JSONArray offsets = item.optJSONArray("remindOffsets");
            if (offsets == null) continue;

            // 「每天最多响 N 次」在这里生效：已经响过几次就少排几个，
            // 否则这个设置只是个摆设
            int remindMax = item.optInt("remindMax", 3);
            int remindCount = item.optInt("remindCount", 0);
            int remaining = Math.max(0, remindMax - remindCount);
            java.util.List<Integer> sorted = new java.util.ArrayList<>();
            for (int j = 0; j < offsets.length(); j++) sorted.add(offsets.optInt(j, 0));
            java.util.Collections.sort(sorted);

            // 先过滤掉已经过去/超出窗口/被推迟取代的档位，再取剩余额度内的前 N 个。
            // 旧写法用 j < remaining 判断，已过期的档位占掉下标后会导致后面的未来提醒漏排。
            java.util.List<long[]> upcoming = new java.util.ArrayList<>();
            for (int j = 0; j < sorted.size(); j++) {
                int offset = sorted.get(j);
                long at = due + offset * 60_000L;
                if (at <= now + 5_000 || at > horizon) continue;
                // 比推迟时刻还早的那些已经被这次推迟取代了
                if (snoozeAt > 0 && at <= snoozeAt) continue;
                upcoming.add(new long[]{at, offset});
            }
            for (int k = 0; k < upcoming.size() && k < remaining; k++) {
                long at = upcoming.get(k)[0];
                int offset = (int) upcoming.get(k)[1];
                int id = notificationId(instanceId, offset);
                String text = offset == 0 ? title : (-offset) + " 分钟后：" + title;
                ids.add(String.valueOf(id));
                // 「最后一次」按每日提醒额度算，不是按提前量个数
                boolean isLast = (remindCount + k + 1) >= remindMax;
                scheduleOne(am, c, id, at, instanceId, text, body, isLast, "auto", canSnooze,
                    "auto:" + offset);
                count++;
            }

            // 逾期催促：过点没做再追两次（默认 +30 / +90 分钟）。
            // 不占每日提醒额度，23:00 之后不再催
            if (nudgeEnabled) {
                long cutoff = endOfDayCutoff(c, 23, 0);
                for (int k = 0; k < nudgeOffsets.size(); k++) {
                    long at = due + nudgeOffsets.get(k) * 60_000L;
                    if (at <= now + 5_000 || at > horizon) continue;
                    if (cutoff > 0 && at >= cutoff) continue;
                    if (snoozeAt > 0 && at <= snoozeAt) continue;
                    int id = notificationId(instanceId, 8000 + k);
                    ids.add(String.valueOf(id));
                    scheduleOne(
                        am, c, id, at, instanceId,
                        "还没完成：" + title,
                        body.isEmpty() ? "已经过了 " + nudgeOffsets.get(k) + " 分钟" : body,
                        false, "nudge", canSnooze,
                        "nudge:" + (8000 + k)
                    );
                    count++;
                }
            }
        }

        EtStore.saveAlarmIds(c, ids);
        return count;
    }

    /** 本地当天某个时刻的时间戳（用于"23:00 之后不再催促"） */
    private static long endOfDayCutoff(android.content.Context c, int hour, int minute) {
        java.util.Calendar cal = java.util.Calendar.getInstance();
        cal.set(java.util.Calendar.HOUR_OF_DAY, hour);
        cal.set(java.util.Calendar.MINUTE, minute);
        cal.set(java.util.Calendar.SECOND, 0);
        cal.set(java.util.Calendar.MILLISECOND, 0);
        return cal.getTimeInMillis();
    }
    /** 离线点了「推迟」时本地先补一个闹钟，等联网后再由服务端计划接管 */
    public static void scheduleLocalSnooze(Context c, long instanceId, int minutes) {
        try {
            AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            String title = "提醒";
            String raw = EtStore.today(c);
            if (raw != null && !raw.isEmpty()) {
                JSONObject root = new JSONObject(raw);
                JSONArray items = root.optJSONArray("items");
                if (items != null) {
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject it = items.optJSONObject(i);
                        if (it != null && it.optLong("id", 0) == instanceId) {
                            String t = it.optString("title", "");
                            if (!t.isEmpty()) title = t;
                            break;
                        }
                    }
                }
            }
            long at = System.currentTimeMillis() + Math.max(1, minutes) * 60_000L;
            int id = notificationId(instanceId, SNOOZE_SLOT);
            Set<String> ids = EtStore.alarmIds(c);
            ids.add(String.valueOf(id));
            EtStore.saveAlarmIds(c, ids);
            scheduleOne(am, c, id, at, instanceId, title, "推迟后的提醒", false, "snooze", true,
                "snooze:" + (at / 60000L));
        } catch (Exception ignored) {
        }
    }

    /** 排下一次汇总闹钟（今天还没到点就排今天，已过点则排明天）；返回排程数量 */
    private static int scheduleDigest(
        Context c, AlarmManager am, JSONObject rule, int id, String kind, String defaultTime,
        Set<String> ids, long now
    ) {
        if (rule == null || !rule.optBoolean("enabled", true)) return 0;
        String time = rule.optString("time", defaultTime);
        String[] parts = time == null ? new String[0] : time.split(":");
        if (parts.length != 2) parts = defaultTime.split(":");
        int hour;
        int minute;
        try {
            hour = Integer.parseInt(parts[0].trim());
            minute = Integer.parseInt(parts[1].trim());
        } catch (Exception e) {
            return 0;
        }
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return 0;
        java.util.Calendar cal = java.util.Calendar.getInstance();
        cal.set(java.util.Calendar.HOUR_OF_DAY, hour);
        cal.set(java.util.Calendar.MINUTE, minute);
        cal.set(java.util.Calendar.SECOND, 0);
        cal.set(java.util.Calendar.MILLISECOND, 0);
        if (cal.getTimeInMillis() <= now) cal.add(java.util.Calendar.DAY_OF_MONTH, 1);
        long at = cal.getTimeInMillis();
        scheduleOne(am, c, id, at, 0, "", "", false, kind, false, "");
        ids.add(String.valueOf(id));
        return 1;
    }

    private static void scheduleOne(
        AlarmManager am, Context c, int id, long at, long instanceId, String title, String body, boolean last
    ) {
        scheduleOne(am, c, id, at, instanceId, title, body, last, "auto", true, "");
    }

    private static void scheduleOne(
        AlarmManager am, Context c, int id, long at, long instanceId, String title, String body, boolean last, String kind, boolean canSnooze, String slot
    ) {
        PendingIntent pi = fireIntent(c, id, instanceId, title, body, last, kind, canSnooze, slot);
        Intent showIntent = new Intent(c, NativeHomeActivity.class);
        PendingIntent showPi = PendingIntent.getActivity(
            c, id, showIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, showPi), pi);
                return;
            }
        } catch (SecurityException e) {
            EtStore.markSync(c, false, "没有「闹钟和提醒」权限，已退回不精确闹钟");
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else {
                am.setExact(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (SecurityException e) {
            am.set(AlarmManager.RTC_WAKEUP, at, pi);
        }
    }

    /** 从别的组件直接排一个一次性提醒（免打扰压后用） */
    public static void scheduleRaw(Context c, int id, long at, long instanceId, String title, String body, boolean last, boolean canSnooze) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null || at <= System.currentTimeMillis()) return;
        scheduleOne(am, c, id, at, instanceId, title, body, last, "", canSnooze, "");
    }

    /** 10 秒后弹一条，用来验证「闹钟 + 通知」整条链路 */
    public static void scheduleTest(Context c, int seconds) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long at = System.currentTimeMillis() + seconds * 1000L;
        PendingIntent pi = fireIntent(c, 990001, 0, "提醒测试成功", "这条能弹，说明闹钟和通知都通", false, "", true, "");
        try {
            am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, null), pi);
        } catch (SecurityException e) {
            am.set(AlarmManager.RTC_WAKEUP, at, pi);
        }
    }

    private static PendingIntent fireIntent(Context c, int id, long instanceId, String title, String body, boolean last, String kind, boolean canSnooze, String slot) {
        Intent i = new Intent(c, EtFireReceiver.class).setAction(ACTION_FIRE);
        i.putExtra("instanceId", instanceId);
        i.putExtra("title", title);
        i.putExtra("body", body);
        i.putExtra("last", last);
        i.putExtra("kind", kind);
        i.putExtra("canSnooze", canSnooze);
        i.putExtra("slot", slot);
        return PendingIntent.getBroadcast(
            c, id, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private static int notificationId(long instanceId, int offset) {
        long mixed = (instanceId * 131 + offset + 1440) % 2_000_000_000L;
        return (int) (mixed + 1);
    }

    private static long parseIso(String s) {
        if (s == null || s.isEmpty()) return 0;
        try {
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date d = f.parse(s);
            return d == null ? 0 : d.getTime();
        } catch (Exception e) {
            try {
                SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
                f.setTimeZone(TimeZone.getTimeZone("UTC"));
                Date d = f.parse(s);
                return d == null ? 0 : d.getTime();
            } catch (Exception e2) {
                return 0;
            }
        }
    }
}
