package app.etoe.mobile;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 小部件底部的 ‹ › 翻页 */
public class EtPageReceiver extends BroadcastReceiver {
    public static final String ACTION_PAGE = "app.etoe.mobile.action.PAGE";

    @Override
    public void onReceive(Context context, Intent intent) {
        int widgetId = intent.getIntExtra("widgetId", 0);
        int delta = intent.getIntExtra("delta", 0);
        if (widgetId == 0 || delta == 0) return;

        Context app = context.getApplicationContext();
        int next = Math.max(0, EtStore.page(app, widgetId) + delta);
        EtStore.savePage(app, widgetId, next);
        EtWidgetProvider.updateOne(app, widgetId);
    }
}
