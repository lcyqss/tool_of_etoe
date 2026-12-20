using System.Globalization;
using System.Text.RegularExpressions;

namespace EtEToe;

public sealed class QuickRepeat
{
    public string Kind { get; set; } = "once"; // once / daily / weekly / monthly
    public int? Interval { get; set; }
    public List<int>? Days { get; set; }
    public int? Day { get; set; }

    public Dictionary<string, object?>? ToRrule()
    {
        if (Kind == "daily") return new() { ["type"] = "daily", ["interval"] = Math.Max(1, Interval ?? 1) };
        if (Kind == "weekly") return new() { ["type"] = "weekly", ["days"] = (Days ?? new List<int> { 1 }) };
        if (Kind == "monthly") return new() { ["type"] = "monthly", ["day"] = Math.Clamp(Day ?? 1, 1, 31) };
        return null;
    }
}

public sealed class QuickAddInput
{
    public string Title { get; set; } = "";
    public string? Date { get; set; } // yyyy-MM-dd
    public string? Time { get; set; } // HH:mm
    public List<string> Tags { get; set; } = new();
    public int Priority { get; set; } = 1;
    public string? ProjectName { get; set; }
    public List<int>? RemindOffsets { get; set; }
    public QuickRepeat? Repeat { get; set; }
}

/// <summary>Windows 快速添加小窗的自然语言解析，语法与网页/Android 保持一致</summary>
public static class QuickParser
{
    private static readonly Dictionary<string, int> CnNum = new()
    {
        ["一"] = 1, ["二"] = 2, ["两"] = 2, ["三"] = 3, ["四"] = 4, ["五"] = 5,
        ["六"] = 6, ["七"] = 7, ["八"] = 8, ["九"] = 9, ["十"] = 10,
    };
    private static readonly Dictionary<char, int> WeekDay = new()
    {
        ['一'] = 1, ['二'] = 2, ['三'] = 3, ['四'] = 4, ['五'] = 5, ['六'] = 6, ['日'] = 7, ['天'] = 7,
    };

    private static int? CnToNumber(string raw)
    {
        if (int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var n)) return n;
        if (CnNum.TryGetValue(raw, out var v)) return v;
        if (raw.Length == 2 && raw[0] == '十' && CnNum.TryGetValue(raw[1].ToString(), out var b)) return 10 + b;
        if (raw.Length == 2 && raw[1] == '十' && CnNum.TryGetValue(raw[0].ToString(), out var a)) return a * 10;
        return null;
    }

    private static bool ValidYmd(int y, int m, int d)
    {
        if (m < 1 || m > 12 || d < 1 || d > 31) return false;
        try
        {
            var dt = new DateTime(y, m, d);
            return dt.Year == y && dt.Month == m && dt.Day == d;
        }
        catch
        {
            return false;
        }
    }

    public static QuickAddInput Parse(string raw, DateTime today, IEnumerable<string> projectNames)
    {
        var s = " " + raw + " ";
        var result = new QuickAddInput();
        var todayKey = today.ToString("yyyy-MM-dd");

        Match? Cut(string pattern)
        {
            var m = Regex.Match(s, pattern);
            if (m.Success)
            {
                s = s.Remove(m.Index, m.Length).Insert(m.Index, " ");
                return m;
            }
            return null;
        }

        // 标签
        s = Regex.Replace(s, @"#([^\s#!！]+)", m =>
        {
            var tag = m.Groups[1].Value.Trim();
            if (tag.Length > 12) tag = tag[..12];
            if (tag.Length > 0 && !result.Tags.Contains(tag) && result.Tags.Count < 5) result.Tags.Add(tag);
            return " ";
        });

        // 项目：只匹配已有项目，未知的留在标题里
        var list = projectNames.ToList();
        if (list.Count > 0)
        {
            s = Regex.Replace(s, @"@([^\s@#]+)", m =>
            {
                var name = m.Groups[1].Value.Trim();
                var found = list.FirstOrDefault(n => string.Equals(n, name, StringComparison.OrdinalIgnoreCase));
                if (found != null && result.ProjectName == null)
                {
                    result.ProjectName = found;
                    return " ";
                }
                return m.Value;
            });
        }

        // 循环
        Match? m;
        if ((m = Cut(@"(?:每|每隔)\s*(\d+|[一二两三四五六七八九十]+)\s*天")) != null)
        {
            var n = CnToNumber(m.Groups[1].Value) ?? 1;
            result.Repeat = new QuickRepeat { Kind = "daily", Interval = Math.Clamp(n, 1, 30) };
        }
        else if (Cut("工作日") != null)
        {
            result.Repeat = new QuickRepeat { Kind = "weekly", Days = new List<int> { 1, 2, 3, 4, 5 } };
        }
        else if ((m = Cut(@"每(?:周|星期|礼拜)([一二三四五六日天]+)")) != null)
        {
            var days = m.Groups[1].Value.Select(ch => WeekDay.TryGetValue(ch, out var d) ? d : 0)
                .Where(d => d > 0).Distinct().OrderBy(d => d).ToList();
            result.Repeat = new QuickRepeat { Kind = "weekly", Days = days.Count > 0 ? days : new List<int> { 1 } };
        }
        else if ((m = Cut(@"每月\s*(\d{1,2})\s*(?:号|日)?")) != null)
        {
            result.Repeat = new QuickRepeat { Kind = "monthly", Day = Math.Clamp(int.Parse(m.Groups[1].Value), 1, 31) };
        }
        else if (Cut("每天|每日|天天") != null)
        {
            result.Repeat = new QuickRepeat { Kind = "daily", Interval = 1 };
        }

        // 提醒提前量
        if (Cut("不提醒") != null)
        {
            result.RemindOffsets = new List<int>();
        }
        else if (Cut("提前\\s*半小时") != null)
        {
            result.RemindOffsets = new List<int> { -30 };
        }
        else if ((m = Cut(@"提前\s*(\d+|[一二两三四五六七八九十]+)\s*(分钟|分|小时|钟头)")) != null)
        {
            var n = CnToNumber(m.Groups[1].Value);
            if (n is > 0)
            {
                var minutes = Regex.IsMatch(m.Groups[2].Value, "小时|钟头") ? n.Value * 60 : n.Value;
                result.RemindOffsets = new List<int> { -Math.Clamp(minutes, 1, 1440) };
            }
        }

        int HourMod(string? mod, int h)
        {
            if (string.IsNullOrEmpty(mod)) return h;
            if (Regex.IsMatch(mod, "下午|傍晚|晚上|夜里") && h < 12) return h + 12;
            if (mod.Contains("中午") && h < 11) return h + 12;
            return h;
        }

        // 时间
        if ((m = Cut(@"(上午|早上|早晨|中午|下午|傍晚|晚上|夜里)?\s*(\d{1,2})\s*[:：]\s*(\d{1,2})")) != null)
        {
            var h = HourMod(m.Groups[1].Value, int.Parse(m.Groups[2].Value));
            var mi = int.Parse(m.Groups[3].Value);
            result.Time = $"{Math.Clamp(h, 0, 23):00}:{Math.Clamp(mi, 0, 59):00}";
        }
        else if ((m = Cut(@"(上午|早上|早晨|中午|下午|傍晚|晚上|夜里)?\s*(\d{1,2})\s*[点时](半|\d{1,2})?")) != null)
        {
            var h = HourMod(m.Groups[1].Value, int.Parse(m.Groups[2].Value));
            var minText = m.Groups[3].Value;
            var mi = string.IsNullOrEmpty(minText) ? 0 : minText == "半" ? 30 : int.Parse(minText);
            result.Time = $"{Math.Clamp(h, 0, 23):00}:{Math.Clamp(mi, 0, 59):00}";
        }

        // 日期
        if (Cut("大后天") != null) result.Date = today.AddDays(3).ToString("yyyy-MM-dd");
        else if (Cut("后天") != null) result.Date = today.AddDays(2).ToString("yyyy-MM-dd");
        else if (Cut("明天|明日") != null) result.Date = today.AddDays(1).ToString("yyyy-MM-dd");
        else if (Cut("今天|今日") != null) result.Date = todayKey;
        else if ((m = Cut(@"过?\s*(\d+|[一二两三四五六七八九十]+)\s*天后")) != null)
        {
            var n = CnToNumber(m.Groups[1].Value);
            if (n is > 0) result.Date = today.AddDays(n.Value).ToString("yyyy-MM-dd");
        }
        else if ((m = Cut(@"过?\s*(\d+|[一二两三四五六七八九十]+)\s*周后")) != null)
        {
            var n = CnToNumber(m.Groups[1].Value);
            if (n is > 0) result.Date = today.AddDays(n.Value * 7).ToString("yyyy-MM-dd");
        }
        else if ((m = Cut(@"(下下|下|本|这)?\s*(?:周|星期|礼拜)([一二三四五六日天])")) != null)
        {
            var target = WeekDay[m.Groups[2].Value[0]];
            var cur = IsoWeekday(today);
            var delta = target - cur;
            var prefix = m.Groups[1].Value;
            if (prefix == "下") delta += 7;
            else if (prefix == "下下") delta += 14;
            if (prefix == "本" || prefix == "这")
            {
                if (delta < 0) delta += 7;
            }
            else if (delta <= 0)
            {
                delta += 7;
            }
            result.Date = today.AddDays(delta).ToString("yyyy-MM-dd");
        }
        else if ((m = Cut(@"(?:(下个?月|本月|这个月|这月|本|这))?\s*月?底")) != null)
        {
            var shift = m.Groups[1].Value.StartsWith("下") ? 1 : 0;
            var firstOfNext = new DateTime(today.Year, today.Month, 1).AddMonths(shift + 1);
            result.Date = firstOfNext.AddDays(-1).ToString("yyyy-MM-dd");
        }
        else if ((m = Cut(@"(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)?")) != null)
        {
            var y = today.Year;
            var mo = int.Parse(m.Groups[1].Value);
            var da = int.Parse(m.Groups[2].Value);
            if (ValidYmd(y, mo, da))
            {
                var candidate = new DateTime(y, mo, da);
                if (candidate.Date < today.Date && ValidYmd(y + 1, mo, da)) candidate = new DateTime(y + 1, mo, da);
                result.Date = candidate.ToString("yyyy-MM-dd");
            }
        }

        if (Cut(@"!(?:高|重要|紧急)|！！") != null) result.Priority = 2;
        else if (Cut(@"!(?:低|随便)") != null) result.Priority = 0;

        result.Title = Regex.Replace(s.Trim(), @"\s+", " ");
        return result;
    }

    public static int IsoWeekday(DateTime date)
    {
        var w = (int)date.DayOfWeek;
        return w == 0 ? 7 : w;
    }

    public static string PreviewLabel(QuickAddInput p, DateTime today)
    {
        var parts = new List<string>();
        if (p.Date != null)
        {
            if (DateTime.TryParseExact(p.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d))
            {
                var delta = (d.Date - today.Date).Days;
                parts.Add(delta == 0 ? "今天" : delta == 1 ? "明天" : delta == 2 ? "后天" : d.ToString("M月d日"));
            }
        }
        if (p.Time != null) parts.Add(p.Time);
        if (p.ProjectName != null) parts.Add("@" + p.ProjectName);
        if (p.Repeat != null)
        {
            parts.Add(p.Repeat.Kind switch
            {
                "daily" => (p.Repeat.Interval ?? 1) == 1 ? "每天" : $"每 {p.Repeat.Interval} 天",
                "weekly" => "每周" + string.Join("、", (p.Repeat.Days ?? new List<int>()).Select(d => "日一二三四五六"[d % 7])),
                "monthly" => $"每月 {p.Repeat.Day} 号",
                _ => "不循环",
            });
        }
        foreach (var t in p.Tags) parts.Add("#" + t);
        if (p.RemindOffsets != null)
        {
            if (p.RemindOffsets.Count == 0) parts.Add("不提醒");
            else parts.Add("提前 " + string.Join("、", p.RemindOffsets.Select(o => Math.Abs(o) + " 分钟")));
        }
        if (p.Priority == 2) parts.Add("高优先级");
        else if (p.Priority == 0) parts.Add("低优先级");
        return parts.Count > 0 ? string.Join("  ", parts) : "可以写「明天 9点 交周报 @工作 #汇报 提前1小时」";
    }
}
