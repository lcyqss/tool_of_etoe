package app.etoe.mobile;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import org.json.JSONObject;

/** 通知上的「完成 / N 分钟后 / 今天不再」，直接打接口再重排，不需要打开 App */
public class EtActionReceiver extends BroadcastReceiver {
    public static final String ACTION_DONE = "app.etoe.mobile.action.DONE";
    public static final String ACTION_SNOOZE = "app.etoe.mobile.action.SNOOZE";
    /** 今天最后一次提醒后，第二个按钮变成「改到明天」 */
    public static final String ACTION_TOMORROW = "app.etoe.mobile.action.TOMORROW";
    /** 今天不再提醒：任务还是待办，只是今天不再弹 */
    public static final String ACTION_MUTE = "app.etoe.mobile.action.MUTE";

    @Override
    public void onReceive(Context context, Intent intent) {
        final PendingResult pending = goAsync();
        final String action = intent.getAction();
        final long instanceId = intent.getLongExtra("instanceId", 0);
        final int notifyId = intent.getIntExtra("notifyId", 0);
        final Context app = context.getApplicationContext();

        // 点了按钮立刻把这条通知收掉：
        // 否则它留在通知栏里，用户会以为没生效、反复点，同一条被操作多次
        if (notifyId != 0) {
            try {
                NotificationManager nm =
                    (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) nm.cancel(notifyId);
            } catch (Exception ignored) {
            }
        }

        // 先本地改状态并重绘：点下去马上能看到「已完成」，不用等网络
        if (ACTION_DONE.equals(action) && instanceId > 0) {
            EtStore.markDoneLocal(app, instanceId);
            EtWidgetProvider.refresh(app);
        }

        new Thread(
            () -> {
                try {
                    if (instanceId > 0) {
                        String kind = null;
                        int minutes = 0;
                        String dueDate = "";
                        if (ACTION_DONE.equals(action)) {
                            kind = "done";
                        } else if (ACTION_SNOOZE.equals(action)) {
                            kind = "snooze";
                            int chosen = intent.getIntExtra("minutes", 0);
                            minutes = chosen > 0 ? Math.min(1440, Math.max(1, chosen)) : Math.max(1, EtStore.snoozeMinutes(app));
                        } else if (ACTION_MUTE.equals(action)) {
                            kind = "mute";
                        } else if (ACTION_TOMORROW.equals(action)) {
                            kind = "tomorrow";
                            java.util.Calendar cal = java.util.Calendar.getInstance();
                            cal.add(java.util.Calendar.DAY_OF_MONTH, 1);
                            dueDate = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US).format(cal.getTime());
                        }
                        if (kind != null) {
                            JSONObject act = EtPendingActions.build(kind, instanceId, minutes, dueDate);
                            try {
                                EtPendingActions.execute(app, act);
                            } catch (Exception e) {
                                // 没网也不丢：入队，下次同步自动补交；离线推迟顺手补本地闹钟
                                if (!EtPendingActions.isPermanentFailure(e)) {
                                    EtPendingActions.enqueue(app, act);
                                    if ("snooze".equals(kind)) {
                                        EtScheduler.scheduleLocalSnooze(app, instanceId, minutes);
                                    }
                                }
                                EtStore.markSync(app, false, e.getMessage());
                            }
                        }
                    }
                    EtScheduler.sync(app);
                } catch (Exception e) {
                    EtStore.markSync(app, false, e.getMessage());
                } finally {
                    pending.finish();
                }
            }
        ).start();
    }
}
