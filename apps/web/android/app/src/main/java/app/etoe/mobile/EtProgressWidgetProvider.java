package app.etoe.mobile;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;
import org.json.JSONArray;
import org.json.JSONObject;

/** 2×2 进度小部件：今天做了几件 / 还剩几件 */
public class EtProgressWidgetProvider extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] appWidgetIds) {
        for (int id : appWidgetIds) manager.updateAppWidget(id, build(context));
    }

    public static void refresh(Context c) {
        AppWidgetManager manager = AppWidgetManager.getInstance(c);
        int[] ids = manager.getAppWidgetIds(new ComponentName(c, EtProgressWidgetProvider.class));
        if (ids == null || ids.length == 0) return;
        RemoteViews rv = build(c);
        for (int id : ids) manager.updateAppWidget(id, rv);
    }

    static RemoteViews build(Context c) {
        EtNative.applySystemTheme(c);
        RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.etoe_progress_widget);

        int total = 0;
        int done = 0;
        try {
            String raw = EtStore.today(c);
            if (raw != null && !raw.isEmpty()) {
                JSONObject root = new JSONObject(raw);
                String today = root.optString("today", "");
                JSONArray items = root.optJSONArray("items");
                if (items != null) {
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject it = items.getJSONObject(i);
                        if (!today.equals(it.optString("dueDate", ""))) continue;
                        total++;
                        String st = it.optString("status");
                        if ("done".equals(st) || "skipped".equals(st) || "donelocal".equals(st)) done++;
                    }
                }
            }
        } catch (Exception ignored) {}

        int left = Math.max(0, total - done);
        rv.setTextViewText(R.id.progress_value, done + "/" + total);
        rv.setTextViewText(R.id.progress_left, total == 0 ? "今天空着" : (left == 0 ? "全部完成" : "还剩 " + left + " 件"));
        rv.setTextColor(R.id.progress_title, EtNative.MUTED);
        rv.setTextColor(R.id.progress_value, EtNative.INK);
        rv.setTextColor(R.id.progress_left, EtNative.MUTED);
        rv.setProgressBar(R.id.progress_bar, Math.max(1, total), done, false);

        Intent open = new Intent(c, NativeHomeActivity.class);
        PendingIntent openPi = PendingIntent.getActivity(
            c, 8001, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        rv.setOnClickPendingIntent(R.id.progress_root, openPi);
        return rv;
    }
}
