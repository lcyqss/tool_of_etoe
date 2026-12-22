using System;
using System.Globalization;
using System.Text.Json.Nodes;

namespace EtEToe;

/// <summary>对 JsonNode 的轻量读取与日期格式化助手（Windows 主窗口各页面共用）。</summary>
public static class Jx
{
    public static string S(JsonNode? n, string key, string fallback = "")
    {
        if (n is not JsonObject o || !o.TryGetPropertyValue(key, out var v) || v is null) return fallback;
        if (v is JsonValue jv)
        {
            if (jv.TryGetValue<string>(out var s)) return s ?? fallback;
            if (jv.TryGetValue<bool>(out var b)) return b ? "true" : "false";
            if (jv.TryGetValue<long>(out var l)) return l.ToString(CultureInfo.InvariantCulture);
            if (jv.TryGetValue<double>(out var d)) return d.ToString(CultureInfo.InvariantCulture);
        }
        var t = v.ToString();
        return string.IsNullOrEmpty(t) ? fallback : t;
    }

    public static int I(JsonNode? n, string key, int fallback = 0)
    {
        if (n is not JsonObject o || !o.TryGetPropertyValue(key, out var v) || v is null) return fallback;
        if (v is JsonValue jv)
        {
            if (jv.TryGetValue<int>(out var i)) return i;
            if (jv.TryGetValue<long>(out var l)) return (int)l;
            if (jv.TryGetValue<double>(out var d)) return (int)d;
            if (jv.TryGetValue<string>(out var s) && int.TryParse(s, out var p)) return p;
        }
        return int.TryParse(v.ToString(), out var x) ? x : fallback;
    }

    public static long L(JsonNode? n, string key, long fallback = 0)
    {
        if (n is not JsonObject o || !o.TryGetPropertyValue(key, out var v) || v is null) return fallback;
        if (v is JsonValue jv)
        {
            if (jv.TryGetValue<long>(out var l)) return l;
            if (jv.TryGetValue<int>(out var i)) return i;
            if (jv.TryGetValue<double>(out var d)) return (long)d;
            if (jv.TryGetValue<string>(out var s) && long.TryParse(s, out var p)) return p;
        }
        return long.TryParse(v.ToString(), out var x) ? x : fallback;
    }

    public static double D(JsonNode? n, string key, double fallback = 0)
    {
        if (n is not JsonObject o || !o.TryGetPropertyValue(key, out var v) || v is null) return fallback;
        if (v is JsonValue jv)
        {
            if (jv.TryGetValue<double>(out var d)) return d;
            if (jv.TryGetValue<long>(out var l)) return l;
        }
        return double.TryParse(v.ToString(), NumberStyles.Any, CultureInfo.InvariantCulture, out var x) ? x : fallback;
    }

    public static bool B(JsonNode? n, string key, bool fallback = false)
    {
        if (n is not JsonObject o || !o.TryGetPropertyValue(key, out var v) || v is null) return fallback;
        if (v is JsonValue jv)
        {
            if (jv.TryGetValue<bool>(out var b)) return b;
            if (jv.TryGetValue<string>(out var s)) return bool.TryParse(s, out var p) && p;
            if (jv.TryGetValue<long>(out var l)) return l != 0;
        }
        return false;
    }

    public static bool Null(JsonNode? n, string key)
    {
        if (n is not JsonObject o || !o.TryGetPropertyValue(key, out var v)) return true;
        return v is null;
    }

    public static JsonArray A(JsonNode? n, string key)
    {
        if (n is JsonObject o && o.TryGetPropertyValue(key, out var v) && v is JsonArray a) return a;
        return new JsonArray();
    }

    public static JsonArray List(JsonNode? root, string key = "items")
    {
        if (root is JsonArray arr) return arr;
        return A(root, key);
    }

    public static string PriorityLabel(int priority) => priority >= 2 ? "高优先级" : priority == 1 ? "普通" : "低";

    public static JsonObject? O(JsonNode? n, string key)
    {
        if (n is JsonObject o && o.TryGetPropertyValue(key, out var v) && v is JsonObject jo) return jo;
        return null;
    }

    public static string Today => DateTime.Today.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    public static string DateKey(DateTime d) => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    public static DateTime ParseDate(string? key, DateTime fallback)
    {
        if (!string.IsNullOrWhiteSpace(key) &&
            DateTime.TryParseExact(key.Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d))
            return d;
        return fallback;
    }

    public static DateTime? ParseDateOrNull(string? key)
    {
        if (!string.IsNullOrWhiteSpace(key) &&
            DateTime.TryParseExact(key.Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d))
            return d;
        return null;
    }

    public static string ShortDate(string? key)
    {
        var d = ParseDateOrNull(key);
        return d is { } v ? v.ToString("M月d日", CultureInfo.InvariantCulture) : "";
    }

    public static string ShortDateTime(string? iso)
    {
        if (string.IsNullOrWhiteSpace(iso)) return "";
        if (DateTimeOffset.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var dt))
            return dt.ToLocalTime().ToString("M月d日 HH:mm", CultureInfo.InvariantCulture);
        return iso;
    }

    public static string LocalTime(string? iso, string format = "HH:mm")
    {
        if (string.IsNullOrWhiteSpace(iso)) return "";
        if (DateTimeOffset.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var dt))
            return dt.ToLocalTime().ToString(format, CultureInfo.InvariantCulture);
        return "";
    }

    public static string Duration(int minutes)
    {
        if (minutes <= 0) return "";
        if (minutes < 60) return minutes + " 分钟";
        var h = minutes / 60;
        var m = minutes % 60;
        return m == 0 ? h + " 小时" : h + " 小时 " + m + " 分";
    }

    public static string DurationSeconds(int seconds)
    {
        if (seconds <= 0) return "0 分钟";
        if (seconds < 60) return seconds + " 秒";
        var m = seconds / 60;
        return m < 60 ? m + " 分钟" : (m / 60) + " 小时 " + (m % 60) + " 分钟";
    }

    public static string RelativeDay(string? dueDate)
    {
        if (ParseDateOrNull(dueDate) is not { } d) return "";
        var diff = (d.Date - DateTime.Today).Days;
        return diff switch
        {
            0 => "今天",
            1 => "明天",
            -1 => "昨天",
            _ => d.ToString("M/d", CultureInfo.InvariantCulture),
        };
    }

    public static string RepeatLabel(JsonNode? task)
    {
        if (task == null || S(task, "kind", "once") != "recurring") return "";
        var r = O(task, "rrule");
        if (r == null) return "循环";
        var type = S(r, "type", "");
        var until = S(r, "until", "");
        if (until == "null") until = "";
        var suffix = string.IsNullOrEmpty(until) ? "" : $"（至 {until}）";
        if (type == "daily")
        {
            var n = I(r, "interval", 1);
            return (n <= 1 ? "每天" : $"每 {n} 天") + suffix;
        }
        if (type == "weekly")
        {
            var days = A(r, "days");
            var names = new[] { "日", "一", "二", "三", "四", "五", "六" };
            var sb = new System.Text.StringBuilder("每周");
            for (var i = 0; i < days.Count; i++)
            {
                var d = 1;
                if (days[i] is JsonValue jv && jv.TryGetValue<int>(out var p)) d = p;
                else if (days[i] is JsonValue jv2 && jv2.TryGetValue<long>(out var pl)) d = (int)pl;
                if (i > 0) sb.Append("、");
                sb.Append(names[((d % 7) + 7) % 7]);
            }
            return sb + suffix;
        }
        if (type == "monthly") return $"每月 {I(r, "day", 1)} 号" + suffix;
        return "循环";
    }
}
