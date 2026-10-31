package eu.pidexe.etoe;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 重启 / 升级后闹钟会丢，用缓存里的计划重新排一遍 */
public class EtBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        final Context app = context.getApplicationContext();
        new Thread(
            () -> {
                EtScheduler.rescheduleFromCache(app);
                try {
                    EtScheduler.sync(app);
                } catch (Exception ignored) {}
            }
        ).start();
    }
}
