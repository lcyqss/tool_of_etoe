package app.etoe.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.os.Bundle;

import java.util.List;

/** 点通知上的「稍后…」时弹出的临时推迟时长选择框（不打开主界面） */
public class SnoozeActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        final long instanceId = getIntent().getLongExtra("instanceId", 0);
        final int notifyId = getIntent().getIntExtra("notifyId", 0);
        final List<Integer> options = EtStore.snoozeOptions(this);
        String[] labels = new String[options.size() + 1];
        for (int i = 0; i < options.size(); i++) labels[i] = format(options.get(i));
        labels[options.size()] = "改到明天";

        new AlertDialog.Builder(this)
            .setTitle("推迟提醒")
            .setItems(labels, (dialog, which) -> {
                Intent i = new Intent(this, EtActionReceiver.class);
                if (which < options.size()) {
                    i.setAction(EtActionReceiver.ACTION_SNOOZE)
                        .putExtra("instanceId", instanceId)
                        .putExtra("notifyId", notifyId)
                        .putExtra("minutes", options.get(which));
                } else {
                    i.setAction(EtActionReceiver.ACTION_TOMORROW)
                        .putExtra("instanceId", instanceId)
                        .putExtra("notifyId", notifyId);
                }
                sendBroadcast(i);
                finish();
            })
            .setNegativeButton("取消", (dialog, which) -> finish())
            .setOnCancelListener(dialog -> finish())
            .show();
    }

    private static String format(int minutes) {
        if (minutes < 60) return minutes + " 分钟后";
        if (minutes % 60 == 0) return (minutes / 60) + " 小时后";
        return minutes + " 分钟后";
    }
}
