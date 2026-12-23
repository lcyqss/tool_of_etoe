package app.etoe.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import androidx.core.app.NotificationCompat;

/** 通知渠道 + 通知构建。渠道必须是 HIGH，否则锁屏不亮、没声音。 */
public final class EtNotify {
    public static final String CHANNEL = "etoe_due";
    public static final String CHANNEL_DIGEST = "etoe_digest";

    private EtNotify() {}

    /** 汇总通知用低打扰渠道：只显示在通知栏，不震动不响铃 */
    public static void ensureDigestChannel(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        if (nm.getNotificationChannel(CHANNEL_DIGEST) != null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_DIGEST, "每日汇总", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("早间汇总与晚间复盘");
        ch.setShowBadge(false);
        ch.setSound(null, null);
        nm.createNotificationChannel(ch);
    }

    /** 早间汇总 / 晚间复盘通知：没有「完成/推迟/今天不再」按钮，点击打开今日页 */
    public static void showDigest(Context c, int id, String title, String body) {
        ensureDigestChannel(c);
        Intent open = new Intent(c, NativeHomeActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
            c, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        Notification n = new NotificationCompat.Builder(c, CHANNEL_DIGEST)
            .setSmallIcon(R.drawable.ic_stat_etoe)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setAutoCancel(true)
            .setContentIntent(openPi)
            .build();
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(id, n);
    }

    public static void ensureChannel(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel ch = nm.getNotificationChannel(CHANNEL);
        if (ch == null) {
            ch = new NotificationChannel(CHANNEL, "任务提醒", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("到点提醒、逾期催办");
            ch.enableVibration(true);
            ch.setVibrationPattern(new long[] { 0, 250, 150, 250 });
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            ch.setSound(
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM),
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            );
            ch.setBypassDnd(false);
            ch.setShowBadge(true);
            nm.createNotificationChannel(ch);
        }
    }

    public static void show(Context c, int id, long instanceId, String title, String body) {
        show(c, id, instanceId, title, body, false);
    }

    /** last = 今天最后一次提醒：把「10 分钟后」换成「改到明天」 */
    public static void show(Context c, int id, long instanceId, String title, String body, boolean last) {
        show(c, id, instanceId, title, body, last, true);
    }

    /**
     * last = 今天最后一次自动提醒；canSnooze = 推迟次数还没用完。
     * 两者任一不满足，第二个按钮都换成「改到明天」。
     */
    public static void show(Context c, int id, long instanceId, String title, String body, boolean last, boolean canSnooze) {
        ensureChannel(c);
        // 只有推迟次数用完才换按钮；"今天最后一次自动提醒"不影响
        boolean tomorrow = !canSnooze;

        Intent open = new Intent(c, NativeHomeActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
            c, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent done = new Intent(c, EtActionReceiver.class)
            .setAction(EtActionReceiver.ACTION_DONE)
            .putExtra("instanceId", instanceId)
            .putExtra("notifyId", id);
        PendingIntent donePi = PendingIntent.getBroadcast(
            c, id * 10 + 1, done, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        PendingIntent snoozePi;
        String snoozeLabel;
        if (tomorrow) {
            Intent snooze = new Intent(c, EtActionReceiver.class)
                .setAction(EtActionReceiver.ACTION_TOMORROW)
                .putExtra("instanceId", instanceId)
                .putExtra("notifyId", id);
            snoozePi = PendingIntent.getBroadcast(
                c, id * 10 + 2, snooze, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            snoozeLabel = "改到明天";
        } else if (EtStore.snoozeOptions(c).size() > 1) {
            // 多档时长：点「稍后…」弹出选择框（10 分钟后 / 1 小时后 / 改到明天…）
            Intent choose = new Intent(c, SnoozeActivity.class)
                .putExtra("instanceId", instanceId)
                .putExtra("notifyId", id);
            snoozePi = PendingIntent.getActivity(
                c, id * 10 + 2, choose, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            snoozeLabel = "稍后…";
        } else {
            Intent snooze = new Intent(c, EtActionReceiver.class)
                .setAction(EtActionReceiver.ACTION_SNOOZE)
                .putExtra("instanceId", instanceId)
                .putExtra("notifyId", id);
            snoozePi = PendingIntent.getBroadcast(
                c, id * 10 + 2, snooze, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            snoozeLabel = EtStore.snoozeMinutes(c) + " 分钟后";
        }

        Intent mute = new Intent(c, EtActionReceiver.class)
            .setAction(EtActionReceiver.ACTION_MUTE)
            .putExtra("instanceId", instanceId)
            .putExtra("notifyId", id);
        PendingIntent mutePi = PendingIntent.getBroadcast(
            c, id * 10 + 3, mute, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification n = new NotificationCompat.Builder(c, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_etoe)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setContentIntent(openPi)
            .addAction(0, "完成", donePi)
            .addAction(0, snoozeLabel, snoozePi)
            .addAction(0, "今天不再", mutePi)
            .build();

        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.notify(id, n);
    }
}
