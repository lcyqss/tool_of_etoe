package eu.pidexe.etoe;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.RemoteViews;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 今日清单小部件。
 * - 行数跟着小部件高度走（4×2 三行，4×4 六行，再大八行）
 * - 条数超出一页时，底部出现 ‹ 1/3 › 翻页
 * - 只有左侧圆圈会「完成」，点其它地方打开 App
 */
public class EtWidgetProvider extends AppWidgetProvider {
    private static final int MAX_ROWS = 8;

    private static final int[] ROW_IDS = {
        R.id.widget_row1, R.id.widget_row2, R.id.widget_row3, R.id.widget_row4,
        R.id.widget_row5, R.id.widget_row6, R.id.widget_row7, R.id.widget_row8,
    };
    private static final int[] CHECK_IDS = {
        R.id.widget_check1, R.id.widget_check2, R.id.widget_check3, R.id.widget_check4,
        R.id.widget_check5, R.id.widget_check6, R.id.widget_check7, R.id.widget_check8,
    };
    private static final int[] TITLE_IDS = {
        R.id.widget_t1, R.id.widget_t2, R.id.widget_t3, R.id.widget_t4,
        R.id.widget_t5, R.id.widget_t6, R.id.widget_t7, R.id.widget_t8,
    };
    private static final int[] TIME_IDS = {
        R.id.widget_time1, R.id.widget_time2, R.id.widget_time3, R.id.widget_time4,
        R.id.widget_time5, R.id.widget_time6, R.id.widget_time7, R.id.widget_time8,
    };

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] appWidgetIds) {
        for (int id : appWidgetIds) manager.updateAppWidget(id, build(context, id));
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int widgetId, Bundle newOptions) {
        // 用户拉大小部件 → 行数变了，重绘
        manager.updateAppWidget(widgetId, build(context, widgetId));
    }

    public static void refresh(Context c) {
        AppWidgetManager manager = AppWidgetManager.getInstance(c);
        for (int id : manager.getAppWidgetIds(new ComponentName(c, EtWidgetProvider.class))) {
            manager.updateAppWidget(id, build(c, id));
        }
        // 进度小部件和清单共用一份数据，一起刷
        EtProgressWidgetProvider.refresh(c);
    }

    public static void updateOne(Context c, int widgetId) {
        AppWidgetManager manager = AppWidgetManager.getInstance(c);
        manager.updateAppWidget(widgetId, build(c, widgetId));
    }

    /** 小部件高度决定能放几行（宁少勿多，多了会把底部裁掉） */
    private static int rowsFor(AppWidgetManager manager, int widgetId) {
        int h;
        try {
            h = manager.getAppWidgetOptions(widgetId).getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 110);
        } catch (Exception e) {
            h = 110;
        }
        if (h >= 320) return MAX_ROWS;
        if (h >= 260) return 6;
        if (h >= 200) return 4;
        if (h >= 130) return 3;
        return 2;
    }

    private static RemoteViews build(Context c, int widgetId) {
        RemoteViews rv = new RemoteViews(c.getPackageName(), R.layout.etoe_widget);
        AppWidgetManager manager = AppWidgetManager.getInstance(c);

        List<JSONObject> rows = new ArrayList<>();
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
                        if ("donelocal".equals(st)) doneCount++;
                        rows.add(it);
                    }
                }
                dateText = today;
            }
        } catch (Exception ignored) {}

        // 只按时间排，不要因为"刚完成"就沉到末尾——分页后沉下去等于消失
        Collections.sort(
            rows,
            new Comparator<JSONObject>() {
                @Override
                public int compare(JSONObject a, JSONObject b) {
                    return a.optString("dueAt", "").compareTo(b.optString("dueAt", ""));
                }
            }
        );

        int perPage = rowsFor(manager, widgetId);
        int pages = Math.max(1, (rows.size() + perPage - 1) / perPage);
        int page = EtStore.page(c, widgetId);
        if (page > pages - 1) {
            page = pages - 1;
            EtStore.savePage(c, widgetId, page);
        }
        if (page < 0) page = 0;

        int pendingCount = 0;
        for (JSONObject it : rows) if (!"donelocal".equals(it.optString("status"))) pendingCount++;

        Intent open = new Intent(c, NativeHomeActivity.class);
        PendingIntent openPi = PendingIntent.getActivity(
            c, 7001, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        rv.setTextViewText(R.id.widget_title, "今天 · " + pendingCount + " 件");
        rv.setTextViewText(R.id.widget_date, dateText.isEmpty() ? "" : dateText.substring(5).replace("-", "/"));
        rv.setOnClickPendingIntent(R.id.widget_root, openPi);

        // ---- 行 ----
        if (rows.isEmpty()) {
            rv.setViewVisibility(ROW_IDS[0], View.VISIBLE);
            rv.setViewVisibility(CHECK_IDS[0], View.INVISIBLE);
            rv.setTextViewText(TITLE_IDS[0], "今天空着");
            rv.setTextViewText(TIME_IDS[0], "");
            rv.setInt(TITLE_IDS[0], "setPaintFlags", 0);
            rv.setTextColor(TITLE_IDS[0], android.graphics.Color.parseColor("#1C1B18"));
            rv.setOnClickPendingIntent(ROW_IDS[0], openPi);
            for (int i = 1; i < MAX_ROWS; i++) rv.setViewVisibility(ROW_IDS[i], View.GONE);
        } else {
            int start = page * perPage;
            for (int i = 0; i < MAX_ROWS; i++) {
                int idx = start + i;
                if (i >= perPage || idx >= rows.size()) {
                    rv.setViewVisibility(ROW_IDS[i], View.GONE);
                    continue;
                }
                JSONObject it = rows.get(idx);
                boolean done = "donelocal".equals(it.optString("status"));

                rv.setViewVisibility(ROW_IDS[i], View.VISIBLE);
                rv.setViewVisibility(CHECK_IDS[i], View.VISIBLE);
                rv.setTextViewText(TITLE_IDS[i], it.optString("title", ""));
                rv.setTextViewText(TIME_IDS[i], shortTime(it.optString("dueAt", "")));

                if (done) {
                    rv.setInt(CHECK_IDS[i], "setBackgroundResource", R.drawable.widget_check_bg_done);
                    rv.setTextViewText(CHECK_IDS[i], "✓");
                    rv.setInt(TITLE_IDS[i], "setPaintFlags", android.graphics.Paint.STRIKE_THRU_TEXT_FLAG);
                    rv.setTextColor(TITLE_IDS[i], android.graphics.Color.parseColor("#9A978E"));
                    // 刚点完的行在原地亮一下，别让它跑到别的页去
                    rv.setInt(ROW_IDS[i], "setBackgroundResource", R.drawable.widget_row_done_bg);
                    rv.setOnClickPendingIntent(ROW_IDS[i], openPi);
                    rv.setOnClickPendingIntent(CHECK_IDS[i], openPi);
                } else {
                    rv.setInt(CHECK_IDS[i], "setBackgroundResource", R.drawable.widget_check_bg);
                    // 未完成时不画勾，空圆圈就是"点我完成"的按钮
                    rv.setTextViewText(CHECK_IDS[i], "");
                    rv.setInt(TITLE_IDS[i], "setPaintFlags", 0);
                    rv.setTextColor(TITLE_IDS[i], android.graphics.Color.parseColor("#1C1B18"));
                    rv.setInt(ROW_IDS[i], "setBackgroundResource", R.drawable.widget_row_bg);
                    rv.setOnClickPendingIntent(ROW_IDS[i], openPi);

                    Intent doneIntent = new Intent(c, EtActionReceiver.class)
                        .setAction(EtActionReceiver.ACTION_DONE)
                        .putExtra("instanceId", it.optLong("id", 0));
                    PendingIntent donePi = PendingIntent.getBroadcast(
                        c, 7000 + i, doneIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                    );
                    rv.setOnClickPendingIntent(CHECK_IDS[i], donePi);
                }
            }
        }

        // ---- 分页 ----
        boolean many = pages > 1;
        rv.setViewVisibility(R.id.widget_prev, many ? View.VISIBLE : View.INVISIBLE);
        rv.setViewVisibility(R.id.widget_next, many ? View.VISIBLE : View.INVISIBLE);
        rv.setViewVisibility(R.id.widget_page, many ? View.VISIBLE : View.INVISIBLE);
        if (many) {
            rv.setTextViewText(R.id.widget_page, (page + 1) + "/" + pages);
            rv.setTextColor(R.id.widget_prev, page > 0 ? android.graphics.Color.parseColor("#57544C") : android.graphics.Color.parseColor("#D9D6CD"));
            rv.setTextColor(R.id.widget_next, page < pages - 1 ? android.graphics.Color.parseColor("#57544C") : android.graphics.Color.parseColor("#D9D6CD"));

            rv.setOnClickPendingIntent(R.id.widget_prev, pagePi(c, widgetId, -1));
            rv.setOnClickPendingIntent(R.id.widget_next, pagePi(c, widgetId, +1));
        }

        // ---- 底部：带上「上次同步时间」，一眼能看出数据是不是新的 ----
        long lastSync = EtStore.lastSync(c);
        String syncLabel;
        if (lastSync > 0) {
            syncLabel = new java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault())
                .format(new java.util.Date(lastSync)) + " 同步";
        } else {
            syncLabel = "未同步";
        }
        if (!EtStore.lastError(c).isEmpty()) syncLabel = "同步失败";
        rv.setTextViewText(R.id.widget_foot, (doneCount > 0 ? "完成 " + doneCount + " · " : "") + syncLabel);
        rv.setOnClickPendingIntent(R.id.widget_foot, openPi);
        rv.setOnClickPendingIntent(R.id.widget_title, openPi);

        return rv;
    }

    private static PendingIntent pagePi(Context c, int widgetId, int delta) {
        Intent i = new Intent(c, EtPageReceiver.class)
            .setAction(EtPageReceiver.ACTION_PAGE)
            .putExtra("widgetId", widgetId)
            .putExtra("delta", delta);
        // widgetId 可能很大，直接 *10 会溢出 int
        int req = (widgetId % 100000) * 10 + (delta > 0 ? 2 : 1);
        return PendingIntent.getBroadcast(c, req, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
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
