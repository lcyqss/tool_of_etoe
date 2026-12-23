package app.etoe.mobile;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.text.TextUtils;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * 闹钟到点：
 * 1. 先问一次服务端，别的设备可能已经完成/推迟/静音了 —— 那就不弹
 * 2. 还在待办就弹通知，并把「已响过一次」告诉服务端
 */
public class EtFireReceiver extends BroadcastReceiver {
    /** 核对状态的超时：网络慢就不等了，照常响，宁多响不漏响 */
    private static final int CHECK_TIMEOUT_MS = 3000;

    @Override
    public void onReceive(Context context, Intent intent) {
        final long instanceId = intent.getLongExtra("instanceId", 0);
        final String title = firstNonEmpty(intent.getStringExtra("title"), "提醒");
        final String body = firstNonEmpty(intent.getStringExtra("body"), "");
        final boolean last = intent.getBooleanExtra("last", false);
        final boolean canSnooze = intent.getBooleanExtra("canSnooze", true);
        final boolean report = intent.getBooleanExtra("report", true);
        // kind 为空表示"这次不算数"（比如免打扰压后的重排）
        final String kind = intent.getStringExtra("kind");
        final String slot = intent.getStringExtra("slot");

        final PendingResult pending = goAsync();
        final Context app = context.getApplicationContext();
        new Thread(() -> {
            try {
                // 本机提醒开关（每设备独立偏好）：关闭后本机不弹任何通知
                if (!EtStore.remindEnabled(app)) return;
                // 静默结束汇总：不受当前静默拦截（会自己检查静默是否已结束）
                if ("mute_end".equals(kind)) {
                    showMuteEnd(app);
                    return;
                }
                long nowMs = System.currentTimeMillis();
                // 全局静默期间一条都不响
                if (EtStore.muteUntil(app) > nowMs) return;
                // 早间汇总 / 晚间复盘：到点读本地缓存的实例快照生成文案
                if ("digest_morning".equals(kind) || "digest_evening".equals(kind)) {
                    showDigest(app, kind);
                    return;
                }
                // 离线队列里还有这条的待补交操作：旧的本地提醒先别响
                if (instanceId > 0 && EtPendingActions.blocksFire(app, instanceId, nowMs)) return;
                // 状态核对 + 多端认领：完成/跳过/已被推迟/今天不再，或被其它设备认领了，都不应该再弹
                if (instanceId > 0 && !stillWorthFiring(app, instanceId, slot)) return;
                showIt(app, instanceId, title, body, last, canSnooze, kind);
            } finally {
                pending.finish();
            }
        }).start();
    }

    /** 网络失败时返回 true：宁可多响一次，也不要因为没网漏掉提醒 */
    private static boolean stillWorthFiring(Context app, long instanceId, String slot) {
        String safeSlot = (slot == null || slot.isEmpty()) ? "default" : slot;
        String encoded;
        try {
            encoded = java.net.URLEncoder.encode(safeSlot, "UTF-8");
        } catch (Exception e) {
            encoded = "default";
        }
        for (int attempt = 0; attempt < 2; attempt++) {
            try {
                String path = "/instances/" + instanceId + "/state?claim=1&slot=" + encoded
                    + (attempt > 0 ? "&deferred=1" : "");
                JSONObject st = new JSONObject(EtApi.getQuick(app, path, CHECK_TIMEOUT_MS));
                if (!"pending".equals(st.optString("status", "pending"))) return false;
                if (st.optBoolean("snoozed", false) || st.optBoolean("muted", false)) return false;
                if (st.has("allowed") && !st.optBoolean("allowed", true)) {
                    String reason = st.optString("reason", "");
                    if ("wait_primary".equals(reason) && attempt == 0) {
                        // 主设备优先：先等一小会儿让主设备认领；主设备离线时自己延迟补位
                        long deferMs = Math.max(300L, st.optLong("deferMs", 1500L));
                        try {
                            Thread.sleep(deferMs);
                        } catch (InterruptedException ignored) {
                            return false;
                        }
                        continue;
                    }
                    return false;
                }
                return true;
            } catch (Exception e) {
                return true;
            }
        }
        return true;
    }

    /** 静默结束时给一条汇总，不逐条补发夜间错过的提醒 */
    private static void showMuteEnd(Context context) {
        try {
            long nowMs = System.currentTimeMillis();
            if (EtStore.muteUntil(context) > nowMs) return; // 静默被延长或还没结束
            String raw = EtStore.today(context);
            if (raw == null || raw.isEmpty()) return;
            JSONObject root = new JSONObject(raw);
            JSONArray items = root.optJSONArray("items");
            if (items == null) return;
            String today = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
            int count = 0;
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.optJSONObject(i);
                if (it == null) continue;
                if ("pending".equals(it.optString("status", "")) && today.equals(it.optString("dueDate", ""))) count++;
            }
            if (count == 0) return;
            EtNotify.showDigest(context, EtScheduler.MUTE_END_ID, "静默结束", "今天还有 " + count + " 件待办");
        } catch (Exception ignored) {
        }
    }

    /** 汇总文案模板（docs/spec/02 §3）：内容来自本地缓存的 /instances，断网也能发 */
    private static void showDigest(Context context, String kind) {
        try {
            long nowMs = System.currentTimeMillis();
            // 汇总时刻落在免打扰区间内：当天不发
            if (EtStore.inQuiet(context, nowMs)) return;

            String raw = EtStore.today(context);
            if (raw == null || raw.isEmpty()) return;
            JSONObject root = new JSONObject(raw);
            JSONArray items = root.optJSONArray("items");
            if (items == null) return;

            String today = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
            int todayCount = 0;
            int overdueCount = 0;
            List<String> todayTitles = new ArrayList<>();
            List<String> overdueTitles = new ArrayList<>();
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.optJSONObject(i);
                if (it == null) continue;
                if (!"pending".equals(it.optString("status", ""))) continue;
                String due = it.optString("dueDate", "");
                String itemTitle = it.optString("title", "");
                if (today.equals(due)) {
                    todayCount++;
                    if (!itemTitle.isEmpty() && todayTitles.size() < 2) todayTitles.add(itemTitle);
                } else if (due.compareTo(today) < 0) {
                    overdueCount++;
                    if (!itemTitle.isEmpty() && overdueTitles.size() < 2) overdueTitles.add(itemTitle);
                }
            }

            String title;
            String body;
            if ("digest_morning".equals(kind)) {
                if (todayCount == 0 && overdueCount == 0) return;
                title = "今天 " + todayCount + " 件事";
                List<String> parts = new ArrayList<>();
                boolean useToday = todayCount > 0;
                List<String> shown = useToday ? todayTitles : overdueTitles;
                int shownCount = useToday ? todayCount : overdueCount;
                if (!shown.isEmpty()) {
                    String joined = TextUtils.join("、", shown);
                    parts.add(shownCount > 2 ? joined + " 等" : joined);
                }
                if (overdueCount > 0) parts.add("逾期 " + overdueCount + " 件");
                body = TextUtils.join(" · ", parts);
            } else {
                if (todayCount == 0) return;
                title = "还有 " + todayCount + " 件没完成";
                String joined = TextUtils.join("、", todayTitles);
                body = todayCount > 2 && !joined.isEmpty() ? joined + " 等" : joined;
            }

            int id = "digest_morning".equals(kind) ? EtScheduler.DIGEST_MORNING_ID : EtScheduler.DIGEST_EVENING_ID;
            EtNotify.showDigest(context, id, title, body);
        } catch (Exception ignored) {
            // 缓存损坏/解析失败：安静跳过，不打断其他提醒
        }
    }

    private static void showIt(
        Context context, long instanceId, String title, String body,
        boolean last, boolean canSnooze, String kind
    ) {
        String text = body;
        if (last) text = text.isEmpty() ? "今天是最后一次提醒" : text + " · 今天是最后一次提醒";
        if (!canSnooze) text = text.isEmpty() ? "推迟次数已用完" : text + " · 推迟次数已用完";

        int id = (int) ((instanceId * 131 + 1440) % 2_000_000_000L) + 1;

        // 免打扰时段：不弹，压后到解除那一刻再响（和电脑端行为一致）
        long nowMs = System.currentTimeMillis();
        if (EtStore.inQuiet(context, nowMs)) {
            long until = EtStore.quietEndMs(context, nowMs);
            EtScheduler.scheduleRaw(context, id, until, instanceId, title,
                (text.isEmpty() ? "" : text + " · ") + "免打扰期间压后的提醒", last, canSnooze);
            return;
        }

        EtNotify.show(context, id, instanceId, title, text, last, canSnooze);

        // 记一次「响过了」。kind 决定算不算每日额度：
        // auto = 自动提醒（占额度），snooze / nudge = 只计入"已提醒次数"
        if (instanceId > 0 && kind != null && !kind.isEmpty()) {
            final Context app = context.getApplicationContext();
            final String payload = "{\"kind\":\"" + kind + "\"}";
            new Thread(() -> {
                try {
                    EtApi.post(app, "/instances/" + instanceId + "/reminded", payload);
                } catch (Exception ignored) {
                    // 记不上也没关系，下次同步会重新对齐
                }
            }).start();
        }
    }

    private static String firstNonEmpty(String v, String fallback) {
        return v == null || v.isEmpty() ? fallback : v;
    }
}
