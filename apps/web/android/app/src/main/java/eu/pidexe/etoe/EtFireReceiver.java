package eu.pidexe.etoe;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 闹钟到点：弹通知 */
public class EtFireReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        long instanceId = intent.getLongExtra("instanceId", 0);
        String title = intent.getStringExtra("title");
        String body = intent.getStringExtra("body");
        if (title == null || title.isEmpty()) title = "提醒";
        int id = (int) ((instanceId * 131 + 1440) % 2_000_000_000L) + 1;
        EtNotify.show(context, id, instanceId, title, body == null ? "" : body);
    }
}
