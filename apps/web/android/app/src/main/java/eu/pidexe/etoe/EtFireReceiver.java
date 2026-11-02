package eu.pidexe.etoe;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import org.json.JSONObject;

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

        final PendingResult pending = goAsync();
        final Context app = context.getApplicationContext();
        new Thread(() -> {
            try {
                // 状态核对：完成/跳过/已被推迟/今天不再，都不应该再弹
                if (instanceId > 0 && !stillWorthFiring(app, instanceId)) return;
                showIt(app, instanceId, title, body, last, canSnooze, kind);
            } finally {
                pending.finish();
            }
        }).start();
    }

    /** 网络失败时返回 true：宁可多响一次，也不要因为没网漏掉提醒 */
    private static boolean stillWorthFiring(Context app, long instanceId) {
        try {
            JSONObject st = new JSONObject(
                EtApi.getQuick(app, "/instances/" + instanceId + "/state", CHECK_TIMEOUT_MS)
            );
            if (!"pending".equals(st.optString("status", "pending"))) return false;
            if (st.optBoolean("snoozed", false) || st.optBoolean("muted", false)) return false;
            return true;
        } catch (Exception e) {
            return true;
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
