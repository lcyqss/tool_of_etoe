package eu.pidexe.etoe;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 闹钟到点：弹通知，并把这个「已响过一次」告诉服务端 */
public class EtFireReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        final long instanceId = intent.getLongExtra("instanceId", 0);
        String title = intent.getStringExtra("title");
        String body = intent.getStringExtra("body");
        final boolean last = intent.getBooleanExtra("last", false);
        final boolean canSnooze = intent.getBooleanExtra("canSnooze", true);
        if (title == null || title.isEmpty()) title = "提醒";
        if (body == null) body = "";
        if (last) body = body.isEmpty() ? "今天是最后一次提醒" : body + " · 今天是最后一次提醒";
        if (!canSnooze) body = body.isEmpty() ? "推迟次数已用完" : body + " · 推迟次数已用完";

        int id = (int) ((instanceId * 131 + 1440) % 2_000_000_000L) + 1;

        // 免打扰时段：不弹，压后到解除那一刻再响（和电脑端行为一致）
        long nowMs = System.currentTimeMillis();
        if (EtStore.inQuiet(context, nowMs)) {
            long until = EtStore.quietEndMs(context, nowMs);
            EtScheduler.scheduleRaw(context, id, until, instanceId, title,
                (body.isEmpty() ? "" : body + " · ") + "免打扰期间压后的提醒", last, canSnooze);
            return;
        }

        EtNotify.show(context, id, instanceId, title, body, last, canSnooze);

        // 记一次"已提醒"，服务端据此判断今天还剩几次。
        // 推迟后的那次提醒是用户主动要的，不走这个额度
        final boolean report = intent.getBooleanExtra("report", true);
        if (instanceId > 0 && report) {
            final Context app = context.getApplicationContext();
            new Thread(
                () -> {
                    try {
                        EtApi.post(app, "/instances/" + instanceId + "/reminded", "{}");
                    } catch (Exception ignored) {
                        // 记不上也没关系，下次同步会重新对齐
                    }
                }
            ).start();
        }
    }
}
