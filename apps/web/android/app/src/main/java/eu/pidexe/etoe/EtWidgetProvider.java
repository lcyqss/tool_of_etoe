package eu.pidexe.etoe;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.view.View;
import android.widget.RemoteViews;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 今日清单小部件。4×2 显示 3 行，4×4 显示 5 行。
 * 交互：只有左侧圆圈会「完成」任务，点其它地方打开 App（避免整行误触）。
 */
public class EtWidgetProvider extends AppWidgetProvider {
    private static final int[] ROW_IDS = {
        R.id.widget_row1, R.id.widget_row2, R.id.widget_row3, R.id.widget_row4, R.id.widget_row5,
    };
    private static final int[] CHECK_IDS = {
        R.id.widget_check1, R.id.widget_check2, R.id.widget_check3, R.id.widget_check4, R.id.widget_check5,
    };
    private static final int[] TITLE_IDS = {
        R.id.widget_t1, R.id.widget_t2, R.id.widget_t3, R.id.widget_t4, R.id.widget_t5,
    };
    private static final int[] TIME_IDS = {
        R.id.widget_time1, R.id.widget_time2, R.id.widget_time3, R.id.widget_time4, R.id.widget_time5,
    };

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] appWidgetIds) {
        for (int id : appWidgetIds) manager.updateAppWidget(id, build(context, id));
    }

    public static void refresh(Context c) {
        AppWidgetManager manager = AppWidgetManager.getInstance(c);
        int[] ids = manager.getAppWidgetIds(new ComponentName(c, EtWidgetProvider.class));
        for (int id : ids) manager.updateAppWidget(id, build(c, id));
    }

    private static RemoteViews build(Context c, int widgetId) {
        RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.etoe_widget);

        List<JSONObject> pending = new ArrayList<>();
        int doneCount = 0;
        String dateText = "";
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
                        String st = it.optString("status");
                        if ("done".equals(st) || "skipped".equals(st)) {
                            doneCount++;
                            continue;
                        }
                        pending.add(it);
                    }
                }
                dateText = today;
            }
        } catch (Exception ignored) {}

        Collections.sort(
            pending,
            new Comparator<JSONObject>() {
                @Override
                public int compare(JSONObject a, JSONObject b) {
                    return a.optString("dueAt", "").compareTo(b.optString("dueAt", ""));
                }
            }
        );

        Intent open = new Intent(c, MainActivity.class);
        PendingIntent openPi = PendingIntent.getActivity(
            c, 7001, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        rv.setTextViewText(R.id.widget_title, "今天 · " + pending.size() + " 件");
        rv.setTextViewText(R.id.widget_date, dateText.isEmpty() ? "" : dateText.substring(5).replace("-", "/"));
        rv.setTextViewText(R.id.widget_foot, doneCount > 0 ? "已完成 " + doneCount + " 件 · 打开" : "打开 eToe");

        if (pending.isEmpty()) {
            rv.setViewVisibility(ROW_IDS[0], View.VISIBLE);
            rv.setViewVisibility(CHECK_IDS[0], View.INVISIBLE);
            rv.setTextViewText(TITLE_IDS[0], "今天空着");
            rv.setTextViewText(TIME_IDS[0], "");
            rv.setOnClickPendingIntent(ROW_IDS[0], openPi);
            for (int i = 1; i < ROW_IDS.length; i++) rv.setViewVisibility(ROW_IDS[i], View.GONE);
        } else {
            for (int i = 0; i < ROW_IDS.length; i++) {
                if (i >= pending.size()) {
                    rv.setViewVisibility(ROW_IDS[i], View.GONE);
                    continue;
                }
                JSONObject it = pending.get(i);
                rv.setViewVisibility(ROW_IDS[i], View.VISIBLE);
                rv.setViewVisibility(CHECK_IDS[i], View.VISIBLE);
                rv.setTextViewText(TITLE_IDS[i], it.optString("title", ""));
                rv.setTextViewText(TIME_IDS[i], shortTime(it.optString("dueAt", "")));

                // 整行 → 打开 App（不会误标完成）
                rv.setOnClickPendingIntent(ROW_IDS[i], openPi);

                // 只有这个圆圈 → 完成
                Intent done = new Intent(c, EtActionReceiver.class)
                    .setAction(EtActionReceiver.ACTION_DONE)
                    .putExtra("instanceId", it.optLong("id", 0));
                PendingIntent donePi = PendingIntent.getBroadcast(
                    c, 7000 + i, done, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                );
                rv.setOnClickPendingIntent(CHECK_IDS[i], donePi);
            }
        }

        rv.setOnClickPendingIntent(R.id.widget_foot, openPi);
        rv.setOnClickPendingIntent(R.id.widget_title, openPi);
        return rv;
    }

    /** 2026-11-01T00:30:00.000Z → 08:30（按设备时区） */
    private static String shortTime(String iso) {
        try {
            java.text.SimpleDateFormat in = new java.text.SimpleDateFormat(
                "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
                java.util.Locale.US
            );
            in.setTimeZone(java.util.TimeZone.getTimeZone("UTC"));
            java.util.Date d = in.parse(iso);
            if (d == null) return "";
            java.text.SimpleDateFormat out = new java.text.SimpleDateFormat("HH:mm", java.util.Locale.US);
            return out.format(d);
        } catch (Exception e) {
            return "";
        }
    }
}
