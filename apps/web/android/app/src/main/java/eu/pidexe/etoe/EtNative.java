package eu.pidexe.etoe;

import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.view.View;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONObject;

/** 原生界面共用的小工具：颜色、dp、日期与 JSON 读取。 */
public final class EtNative {
    public static final int BG = Color.parseColor("#F6F5F2");
    public static final int CARD = Color.parseColor("#FFFFFF");
    public static final int INK = Color.parseColor("#1C1B18");
    public static final int MUTED = Color.parseColor("#7A776F");
    public static final int LINE = Color.parseColor("#E6E3DC");
    public static final int ACCENT = Color.parseColor("#1F6F5C");
    public static final int ACCENT_WEAK = Color.parseColor("#E9F1EE");
    public static final int WARN = Color.parseColor("#B45309");
    public static final int WARN_WEAK = Color.parseColor("#FDF4E8");
    public static final int DANGER = Color.parseColor("#B42318");

    private EtNative() {}

    public static int dp(Context c, float v) {
        return Math.round(v * c.getResources().getDisplayMetrics().density);
    }

    public static TextView text(Context c, String s, float sp, int color, boolean bold) {
        TextView tv = new TextView(c);
        tv.setText(s);
        tv.setTextSize(sp);
        tv.setTextColor(color);
        tv.setIncludeFontPadding(false);
        if (bold) tv.setTypeface(Typeface.DEFAULT_BOLD);
        return tv;
    }

    public static LinearLayout.LayoutParams lp(int w, int h) {
        return new LinearLayout.LayoutParams(w, h);
    }

    public static LinearLayout.LayoutParams lp(int w, int h, float weight) {
        return new LinearLayout.LayoutParams(w, h, weight);
    }

    public static void margins(View v, int l, int t, int r, int b) {
        ViewGroup.LayoutParams raw = v.getLayoutParams();
        if (raw instanceof ViewGroup.MarginLayoutParams) {
            ViewGroup.MarginLayoutParams lp = (ViewGroup.MarginLayoutParams) raw;
            lp.setMargins(l, t, r, b);
            v.setLayoutParams(lp);
        }
    }

    public static GradientDrawable rounded(int fill, int stroke, float radiusDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        g.setCornerRadius(radiusDp);
        if (stroke != 0) g.setStroke(1, stroke);
        return g;
    }

    public static int parseInt(Object o, int fallback) {
        if (o instanceof Number) return ((Number) o).intValue();
        if (o instanceof String) {
            try {
                return Integer.parseInt(((String) o).trim());
            } catch (Exception ignored) {}
        }
        return fallback;
    }

    public static long parseLong(Object o, long fallback) {
        if (o instanceof Number) return ((Number) o).longValue();
        if (o instanceof String) {
            try {
                return Long.parseLong(((String) o).trim());
            } catch (Exception ignored) {}
        }
        return fallback;
    }

    public static String str(JSONObject o, String key, String fallback) {
        if (o == null) return fallback;
        if (o.isNull(key)) return fallback;
        Object v = o.opt(key);
        if (v == null || v == JSONObject.NULL) return fallback;
        return String.valueOf(v);
    }

    public static JSONObject obj(JSONObject o, String key) {
        return o == null ? null : o.optJSONObject(key);
    }

    public static JSONArray arr(JSONObject o, String key) {
        JSONArray a = o == null ? null : o.optJSONArray(key);
        return a == null ? new JSONArray() : a;
    }

    public static String todayKey(Context c) {
        String tz = null;
        try {
            JSONObject boot = new JSONObject(EtStore.bootstrap(c));
            JSONObject user = boot.optJSONObject("user");
            if (user != null) tz = user.optString("timezone", "");
        } catch (Exception ignored) {}
        if (tz == null || tz.isEmpty()) tz = TimeZone.getDefault().getID();
        return todayKey(tz);
    }

    public static String todayKey(String tz) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        try {
            f.setTimeZone(TimeZone.getTimeZone(tz));
        } catch (Exception ignored) {}
        return f.format(new Date());
    }

    public static String addDays(String key, int n) {
        try {
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            f.setLenient(false);
            Date d = f.parse(key);
            Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
            cal.setTime(d == null ? new Date() : d);
            cal.add(Calendar.DAY_OF_MONTH, n);
            return f.format(cal.getTime());
        } catch (Exception e) {
            return key;
        }
    }

    /** ISO 星期：周一=1 ... 周日=7 */
    public static int isoWeekday(String key) {
        try {
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date d = f.parse(key);
            Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
            cal.setTime(d == null ? new Date() : d);
            int dow = cal.get(Calendar.DAY_OF_WEEK);
            return dow == Calendar.SUNDAY ? 7 : dow - 1;
        } catch (Exception e) {
            return 1;
        }
    }

    public static int daysInMonth(String ym) {
        try {
            int y = Integer.parseInt(ym.substring(0, 4));
            int m = Integer.parseInt(ym.substring(5, 7));
            Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
            cal.set(y, m, 0);
            return cal.get(Calendar.DAY_OF_MONTH);
        } catch (Exception e) {
            return 30;
        }
    }

    public static String monthStart(String ym) {
        return ym + "-01";
    }

    public static String monthEnd(String ym) {
        return String.format(Locale.US, "%s-%02d", ym, daysInMonth(ym));
    }

    public static String monthLabel(String ym) {
        try {
            int y = Integer.parseInt(ym.substring(0, 4));
            int m = Integer.parseInt(ym.substring(5, 7));
            return y + "年" + m + "月";
        } catch (Exception e) {
            return ym;
        }
    }

    public static String shiftMonth(String ym, int delta) {
        try {
            int y = Integer.parseInt(ym.substring(0, 4));
            int m = Integer.parseInt(ym.substring(5, 7)) - 1;
            Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
            cal.set(y, m, 1);
            cal.add(Calendar.MONTH, delta);
            return String.format(Locale.US, "%04d-%02d", cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1);
        } catch (Exception e) {
            return ym;
        }
    }

    public static int diffDays(String from, String to) {
        try {
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date a = f.parse(from);
            Date b = f.parse(to);
            if (a == null || b == null) return 0;
            return Math.round((b.getTime() - a.getTime()) / 86400000f);
        } catch (Exception e) {
            return 0;
        }
    }

    public static String dateLabel(String key, String today) {
        if (key == null || key.isEmpty()) return "";
        if (key.equals(today)) return "今天";
        if (key.equals(addDays(today, 1))) return "明天";
        if (key.equals(addDays(today, -1))) return "昨天";
        try {
            SimpleDateFormat in = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            in.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date d = in.parse(key);
            if (d == null) return key;
            SimpleDateFormat out = new SimpleDateFormat("M月d日 EEE", Locale.CHINA);
            out.setTimeZone(TimeZone.getTimeZone("UTC"));
            return out.format(d);
        } catch (Exception e) {
            return key;
        }
    }

    public static String dateShort(String key, String today) {
        if (key == null || key.isEmpty()) return "";
        if (key.equals(today)) return "今天";
        if (key.equals(addDays(today, 1))) return "明天";
        try {
            SimpleDateFormat in = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
            in.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date d = in.parse(key);
            if (d == null) return key;
            SimpleDateFormat out = new SimpleDateFormat("M/d", Locale.US);
            out.setTimeZone(TimeZone.getTimeZone("UTC"));
            return out.format(d);
        } catch (Exception e) {
            return key;
        }
    }

    public static String isoNow() {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date());
    }

    /** 把用户时区里的日期 + 墙钟时间转成 UTC ISO；服务器按用户时区解释 dueDate/dueTime。 */
    public static String atTimeIso(Context c, String date, String time) {
        String tz = TimeZone.getDefault().getID();
        try {
            JSONObject boot = new JSONObject(EtStore.bootstrap(c));
            JSONObject user = boot.optJSONObject("user");
            if (user != null && !user.optString("timezone", "").isEmpty()) tz = user.optString("timezone");
        } catch (Exception ignored) {}
        try {
            SimpleDateFormat in = new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.US);
            in.setTimeZone(TimeZone.getTimeZone(tz));
            Date d = in.parse(date + " " + (time == null || time.isEmpty() ? "09:00" : time));
            SimpleDateFormat out = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
            out.setTimeZone(TimeZone.getTimeZone("UTC"));
            return out.format(d == null ? new Date() : d);
        } catch (Exception e) {
            return isoNow();
        }
    }

    public static String isoToLocalTime(String iso, String pattern) {
        if (iso == null || iso.isEmpty()) return "";
        try {
            SimpleDateFormat in = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
            in.setTimeZone(TimeZone.getTimeZone("UTC"));
            Date d = in.parse(iso);
            if (d == null) return "";
            SimpleDateFormat out = new SimpleDateFormat(pattern, Locale.US);
            out.setTimeZone(TimeZone.getDefault());
            return out.format(d);
        } catch (Exception e) {
            return "";
        }
    }

    public static String repeatLabel(JSONObject task) {
        if (task == null) return "";
        String kind = task.optString("kind", "once");
        if (!"recurring".equals(kind)) return "";
        JSONObject r = task.optJSONObject("rrule");
        if (r == null) return "循环";
        String type = r.optString("type", "");
        String until = str(r, "until", "");
        if (until.equals("null")) until = "";
        String suffix = until.isEmpty() ? "" : "（至 " + until + "）";
        if ("daily".equals(type)) {
            int n = r.optInt("interval", 1);
            return (n <= 1 ? "每天" : "每 " + n + " 天") + suffix;
        }
        if ("weekly".equals(type)) {
            JSONArray days = r.optJSONArray("days");
            if (days == null) return "每周" + suffix;
            String[] names = { "日", "一", "二", "三", "四", "五", "六" };
            StringBuilder sb = new StringBuilder("每周");
            for (int i = 0; i < days.length(); i++) {
                int d = days.optInt(i, 1) % 7;
                if (i > 0) sb.append("、");
                sb.append(names[d]);
            }
            return sb + suffix;
        }
        if ("monthly".equals(type)) return "每月 " + r.optInt("day", 1) + " 号" + suffix;
        return "循环";
    }

    public static String durationLabel(int minutes) {
        if (minutes <= 0) return "0 分钟";
        if (minutes < 60) return minutes + " 分钟";
        int h = minutes / 60;
        int m = minutes % 60;
        return m == 0 ? h + " 小时" : h + " 小时 " + m + " 分钟";
    }

    public static String messageOf(Throwable e) {
        if (e == null) return "操作失败";
        String m = e.getMessage();
        if (m == null || m.trim().isEmpty()) return e.toString();
        int idx = m.indexOf("HTTP ");
        if (idx == 0) {
            // EtApi 已把错误体里的 message 拼在 HTTP 状态之后
            int sp = m.indexOf(' ');
            if (sp > 0) {
                int sp2 = m.indexOf(' ', sp + 1);
                if (sp2 > 0 && sp2 + 1 < m.length()) {
                    String tail = m.substring(sp2 + 1).trim();
                    if (!tail.isEmpty() && !tail.startsWith("{")) return tail;
                }
            }
        }
        return m;
    }
}
