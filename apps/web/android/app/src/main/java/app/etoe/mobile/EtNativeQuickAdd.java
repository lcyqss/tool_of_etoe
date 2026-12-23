package app.etoe.mobile;

import java.util.Calendar;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/** 原生快记解析：日期、时间、标签、项目、优先级、预计时长与简单循环。 */
public final class EtNativeQuickAdd {
    public static class Parsed {
        public String title = "";
        public String date = null;
        public String time = null;
        public JSONArray tags = new JSONArray();
        public int priority = 1;
        public String repeatType = null; // daily / weekly / monthly
        public int interval = 1;
        public JSONArray repeatDays = null;
        public int repeatDay = 1;
        public int estimateMinutes = 0;
        public String project = null;
    }

    private EtNativeQuickAdd() {}

    private static String cut(String src, Pattern re, java.util.List<String> groups) {
        Matcher m = re.matcher(src);
        if (!m.find()) return src;
        if (groups != null) {
            for (int i = 1; i <= m.groupCount(); i++) groups.add(m.group(i) == null ? "" : m.group(i));
        }
        return src.substring(0, m.start()) + " " + src.substring(m.end());
    }

    private static boolean cutIf(String src, Pattern re, java.util.List<String> groups) {
        Matcher m = re.matcher(src);
        if (!m.find()) return false;
        if (groups != null) {
            for (int i = 1; i <= m.groupCount(); i++) groups.add(m.group(i) == null ? "" : m.group(i));
        }
        return true;
    }

    private static String cutFirst(String src, Pattern re, java.util.List<String> groups, boolean[] matched) {
        Matcher m = re.matcher(src);
        if (!m.find()) return src;
        if (groups != null) {
            for (int i = 1; i <= m.groupCount(); i++) groups.add(m.group(i) == null ? "" : m.group(i));
        }
        if (matched != null && matched.length > 0) matched[0] = true;
        return src.substring(0, m.start()) + " " + src.substring(m.end());
    }

    private static int cnNumber(String raw) {
        if (raw == null) return -1;
        if (raw.matches("\\d+")) {
            try {
                return Integer.parseInt(raw);
            } catch (Exception ignored) {
                return -1;
            }
        }
        String digits = "零一二两三四五六七八九十";
        if (raw.length() == 1) {
            int i = digits.indexOf(raw.charAt(0));
            if (raw.charAt(0) == '两') return 2;
            if (raw.charAt(0) == '十') return 10;
            return i >= 0 ? i : -1;
        }
        if (raw.length() == 2) {
            if (raw.charAt(0) == '十') {
                int n = digits.indexOf(raw.charAt(1));
                return n >= 0 ? 10 + n : -1;
            }
            if (raw.charAt(1) == '十') {
                int n = digits.indexOf(raw.charAt(0));
                return n >= 0 ? n * 10 : -1;
            }
        }
        return -1;
    }

    private static int cnWeekday(String ch) {
        switch (ch) {
            case "一":
                return 1;
            case "二":
                return 2;
            case "三":
                return 3;
            case "四":
                return 4;
            case "五":
                return 5;
            case "六":
                return 6;
            case "日":
            case "天":
                return 7;
            default:
                return -1;
        }
    }

    private static int isoWeekday(String date) {
        try {
            java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("yyyy-MM-dd", Locale.US);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
            cal.setTime(f.parse(date));
            int dow = cal.get(Calendar.DAY_OF_WEEK); // 1=Sun..7=Sat
            return dow == Calendar.SUNDAY ? 7 : dow - 1;
        } catch (Exception e) {
            return 1;
        }
    }

    private static String lastDayOfMonth(String today) {
        try {
            int y = Integer.parseInt(today.substring(0, 4));
            int m = Integer.parseInt(today.substring(5, 7));
            Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
            cal.set(y, m, 0);
            return new java.text.SimpleDateFormat("yyyy-MM-dd", Locale.US).format(cal.getTime());
        } catch (Exception e) {
            return today;
        }
    }

    public static Parsed parse(String raw, String today, JSONArray projects) {
        Parsed out = new Parsed();
        String s = " " + (raw == null ? "" : raw.trim()) + " ";

        // #标签
        Matcher tm = Pattern.compile("#([^\\s#!@]+)").matcher(s);
        StringBuffer tb = new StringBuffer();
        while (tm.find()) {
            String tag = tm.group(1).trim();
            if (tag.length() > 12) tag = tag.substring(0, 12);
            boolean exists = false;
            for (int i = 0; i < out.tags.length(); i++) {
                if (tag.equals(out.tags.optString(i))) exists = true;
            }
            if (!tag.isEmpty() && !exists && out.tags.length() < 5) out.tags.put(tag);
            tm.appendReplacement(tb, " ");
        }
        tm.appendTail(tb);
        s = tb.toString();

        // @项目：只匹配已有项目名，未知 @ 保留在标题里
        if (projects != null && projects.length() > 0) {
            Matcher pm = Pattern.compile("@([^\\s@#]+)").matcher(s);
            StringBuffer pb = new StringBuffer();
            while (pm.find()) {
                String needle = pm.group(1).trim().toLowerCase(Locale.ROOT);
                String found = null;
                for (int i = 0; i < projects.length(); i++) {
                    JSONObject p = projects.optJSONObject(i);
                    if (p == null) continue;
                    String name = p.optString("name", "");
                    if (name.toLowerCase(Locale.ROOT).equals(needle)) {
                        found = name;
                        break;
                    }
                }
                if (found != null && out.project == null) {
                    out.project = found;
                    pm.appendReplacement(pb, " ");
                } else {
                    pm.appendReplacement(pb, Matcher.quoteReplacement(pm.group()));
                }
            }
            pm.appendTail(pb);
            s = pb.toString();
        }

        java.util.List<String> g = new java.util.ArrayList<>();
        boolean[] matched = { false };

        // 循环
        if (cutIf(s, Pattern.compile("每天|每日"), null)) {
            out.repeatType = "daily";
            out.interval = 1;
            s = Pattern.compile("每天|每日").matcher(s).replaceFirst(" ");
        } else if (cutIf(s, Pattern.compile("工作日"), null)) {
            out.repeatType = "weekly";
            out.repeatDays = new JSONArray();
            for (int i = 1; i <= 5; i++) out.repeatDays.put(i);
            s = Pattern.compile("工作日").matcher(s).replaceFirst(" ");
        } else {
            g.clear();
            String next = cutFirst(s, Pattern.compile("每\\s*(\\d+|[一二两三四五六七八九十]+)\\s*天"), g, matched);
            if (matched[0]) {
                out.repeatType = "daily";
                int n = cnNumber(g.get(0));
                out.interval = Math.max(1, Math.min(30, n < 0 ? 1 : n));
                s = next;
            } else {
                g.clear();
                matched[0] = false;
                next = cutFirst(s, Pattern.compile("每(?:周|星期)([一二三四五六日天])"), g, matched);
                if (matched[0]) {
                    out.repeatType = "weekly";
                    out.repeatDays = new JSONArray();
                    int w = cnWeekday(g.get(0));
                    if (w > 0) out.repeatDays.put(w);
                    s = next;
                } else {
                    g.clear();
                    matched[0] = false;
                    next = cutFirst(s, Pattern.compile("每月\\s*(\\d{1,2})\\s*(?:号|日)?"), g, matched);
                    if (matched[0]) {
                        out.repeatType = "monthly";
                        out.repeatDay = Math.max(1, Math.min(31, cnNumber(g.get(0))));
                        s = next;
                    }
                }
            }
        }

        // 提醒词不属于预计时长：先清掉
        s = Pattern.compile("不提醒|提前\\s*\\d+\\s*(?:分钟|小时|钟头)").matcher(s).replaceAll(" ");

        // 预计时长：90分钟 / 1.5小时 / 2钟头
        g.clear();
        matched[0] = false;
        String next = cutFirst(s, Pattern.compile("(\\d+(?:\\.\\d+)?)\\s*(分钟|小时|钟头)"), g, matched);
        if (matched[0]) {
            try {
                double n = Double.parseDouble(g.get(0));
                boolean hour = g.get(1).contains("小时") || g.get(1).contains("钟头");
                out.estimateMinutes = Math.max(1, Math.min(1440, (int) Math.round(n * (hour ? 60 : 1))));
            } catch (Exception ignored) {}
            s = next;
        }

        // 时间：下午3点半 / 15:30 / 9点
        g.clear();
        matched[0] = false;
        next = cutFirst(
            s,
            Pattern.compile("(上午|下午|早上|早晨|中午|晚上|傍晚|凌晨|夜里)?\\s*(\\d{1,2})\\s*[:：点时]\\s*(\\d{1,2}|半)?\\s*分?"),
            g,
            matched
        );
        if (matched[0]) {
            int h = cnNumber(g.get(1));
            String mod = g.get(0);
            if (mod.contains("下午") || mod.contains("晚上") || mod.contains("傍晚") || mod.contains("夜")) {
                if (h < 12) h += 12;
            } else if (mod.contains("中午") && h < 11) {
                h += 12;
            }
            int min = 0;
            if (g.get(2).equals("半")) min = 30;
            else if (!g.get(2).isEmpty()) min = cnNumber(g.get(2));
            if (h >= 0 && h <= 23 && min >= 0 && min <= 59) {
                out.time = String.format(Locale.US, "%02d:%02d", h, min);
                s = next;
            }
        }

        // 日期
        if (cutIf(s, Pattern.compile("大后天"), null)) {
            out.date = EtNative.addDays(today, 3);
            s = Pattern.compile("大后天").matcher(s).replaceFirst(" ");
        } else if (cutIf(s, Pattern.compile("后天"), null)) {
            out.date = EtNative.addDays(today, 2);
            s = Pattern.compile("后天").matcher(s).replaceFirst(" ");
        } else if (cutIf(s, Pattern.compile("明天|明日"), null)) {
            out.date = EtNative.addDays(today, 1);
            s = Pattern.compile("明天|明日").matcher(s).replaceFirst(" ");
        } else if (cutIf(s, Pattern.compile("今天|今日"), null)) {
            out.date = today;
            s = Pattern.compile("今天|今日").matcher(s).replaceFirst(" ");
        } else {
            g.clear();
            matched[0] = false;
            next = cutFirst(s, Pattern.compile("(\\d+|[一二两三四五六七八九十]+)\\s*天后"), g, matched);
            if (matched[0]) {
                int n = cnNumber(g.get(0));
                if (n > 0) out.date = EtNative.addDays(today, n);
                s = next;
            } else {
                g.clear();
                matched[0] = false;
                next = cutFirst(s, Pattern.compile("(下|本|这)?\\s*周([一二三四五六日天])"), g, matched);
                if (matched[0]) {
                    int target = cnWeekday(g.get(1));
                    int cur = isoWeekday(today);
                    int delta = target - cur;
                    String prefix = g.get(0);
                    if ("下".equals(prefix)) delta += 7;
                    else if (delta <= 0) delta += 7;
                    out.date = EtNative.addDays(today, delta);
                    s = next;
                } else {
                    g.clear();
                    matched[0] = false;
                    next = cutFirst(s, Pattern.compile("(\\d{1,2})\\s*月\\s*(\\d{1,2})\\s*(?:日|号)?"), g, matched);
                    if (matched[0]) {
                        int y = Integer.parseInt(today.substring(0, 4));
                        int mo = cnNumber(g.get(0));
                        int da = cnNumber(g.get(1));
                        if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
                            String key = String.format(Locale.US, "%04d-%02d-%02d", y, mo, da);
                            if (key.compareTo(today) < 0) key = String.format(Locale.US, "%04d-%02d-%02d", y + 1, mo, da);
                            out.date = key;
                        }
                        s = next;
                    } else if (cutIf(s, Pattern.compile("月底"), null)) {
                        out.date = lastDayOfMonth(today);
                        s = Pattern.compile("月底").matcher(s).replaceFirst(" ");
                    }
                }
            }
        }

        // 优先级
        if (cutIf(s, Pattern.compile("重要|!高|!!"), null)) {
            out.priority = 2;
            s = Pattern.compile("重要|!高|!!").matcher(s).replaceFirst(" ");
        } else if (cutIf(s, Pattern.compile("!低"), null)) {
            out.priority = 0;
            s = Pattern.compile("!低").matcher(s).replaceFirst(" ");
        }

        out.title = s.replaceAll("\\s+", " ").trim();
        return out;
    }

    /** 把解析结果组装成 POST /tasks 的请求体 */
    public static JSONObject toTaskBody(Parsed p, String today, JSONArray projects) {
        JSONObject body = new JSONObject();
        try {
            body.put("title", p.title);
            body.put("startDate", p.date == null || p.date.isEmpty() ? today : p.date);
            body.put("priority", p.priority);
            body.put("tags", p.tags);
            if (p.time != null && !p.time.isEmpty()) body.put("dueTime", p.time);
            if (p.estimateMinutes > 0) body.put("estimateMinutes", p.estimateMinutes);
            if (p.project != null && projects != null) {
                for (int i = 0; i < projects.length(); i++) {
                    JSONObject proj = projects.optJSONObject(i);
                    if (proj != null && p.project.equals(proj.optString("name", ""))) {
                        body.put("projectId", proj.optInt("id", 0));
                        break;
                    }
                }
            }
            if (p.repeatType != null) {
                JSONObject rrule = new JSONObject();
                rrule.put("type", p.repeatType);
                if ("daily".equals(p.repeatType)) {
                    rrule.put("interval", Math.max(1, p.interval));
                } else if ("weekly".equals(p.repeatType)) {
                    rrule.put("days", p.repeatDays == null ? new JSONArray() : p.repeatDays);
                } else if ("monthly".equals(p.repeatType)) {
                    int day = Math.max(1, Math.min(31, p.repeatDay));
                    if (p.date != null && p.date.length() >= 10) {
                        day = EtNative.parseInt(p.date.substring(8, 10), day);
                    }
                    rrule.put("day", day);
                }
                body.put("kind", "recurring");
                body.put("rrule", rrule);
            }
        } catch (Exception ignored) {}
        return body;
    }
}
