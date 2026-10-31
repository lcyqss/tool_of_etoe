package eu.pidexe.etoe;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 通知上的「完成 / 10 分钟后」，直接打接口再重排，不需要打开 App */
public class EtActionReceiver extends BroadcastReceiver {
    public static final String ACTION_DONE = "eu.pidexe.etoe.action.DONE";
    public static final String ACTION_SNOOZE = "eu.pidexe.etoe.action.SNOOZE";

    @Override
    public void onReceive(Context context, Intent intent) {
        final PendingResult pending = goAsync();
        final String action = intent.getAction();
        final long instanceId = intent.getLongExtra("instanceId", 0);
        final Context app = context.getApplicationContext();

        // 先本地改状态并重绘：点下去马上能看到「已完成」，不用等网络
        if (ACTION_DONE.equals(action) && instanceId > 0) {
            EtStore.markDoneLocal(app, instanceId);
            EtWidgetProvider.refresh(app);
        }

        new Thread(
            () -> {
                try {
                    if (instanceId > 0) {
                        if (ACTION_DONE.equals(action)) {
                            EtApi.post(app, "/instances/" + instanceId + "/done", "{\"by\":\"android\"}");
                        } else if (ACTION_SNOOZE.equals(action)) {
                            EtApi.post(app, "/instances/" + instanceId + "/snooze", "{\"minutes\":10}");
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
