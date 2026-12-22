using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;

namespace EtEToe;

/// <summary>Windows 端自检（eToe.exe --self-test）：解析器与共用助手回归，CI 自动执行。</summary>
internal static class SelfTest
{
    private static int _passed;

    public static void Run()
    {
        try
        {
            TestQuickParser();
            TestJxHelpers();
            Console.WriteLine($"self-test ok ({_passed} assertions)");
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("self-test failed: " + ex.Message);
            Environment.ExitCode = 1;
            Environment.Exit(1);
        }
    }

    private static void Expect(bool cond, string message)
    {
        _passed++;
        if (!cond) throw new Exception(message);
    }

    private static void TestQuickParser()
    {
        var today = new DateTime(2026, 12, 23, 8, 0, 0);
        var projects = new[] { "工作", "学习" };

        var p1 = QuickParser.Parse("明天 9点 交周报 @工作 #汇报 提前1小时", today, projects);
        Expect(p1.Title == "交周报", "标题应为「交周报」，实际：" + p1.Title);
        Expect(p1.Date == "2026-12-24", "明天应为 2026-12-24");
        Expect(p1.Time == "09:00", "9点应为 09:00");
        Expect(p1.ProjectName == "工作", "@工作 应匹配项目");
        Expect(p1.Tags.SequenceEqual(new[] { "汇报" }), "#汇报 应解析为标签");
        Expect(p1.RemindOffsets != null && p1.RemindOffsets.SequenceEqual(new[] { -60 }), "提前1小时应为 -60");
        Expect(p1.Priority == 1, "默认优先级应为普通");
        Expect(!p1.Title.Contains("明天") && !p1.Title.Contains("@"), "已解析部分应从标题移除");

        var p2 = QuickParser.Parse("每周一 晚上8点 健身 不提醒", today, projects);
        Expect(p2.Repeat != null && p2.Repeat.Kind == "weekly", "每周一应为每周循环");
        Expect(p2.Repeat!.Days != null && p2.Repeat.Days.SequenceEqual(new[] { 1 }), "每周一应为周一");
        Expect(p2.Time == "20:00", "晚上8点应为 20:00");
        Expect(p2.RemindOffsets != null && p2.RemindOffsets.Count == 0, "不提醒应为空数组");
        Expect(p2.Title == "健身", "标题应为健身，实际：" + p2.Title);

        var p2b = QuickParser.Parse("下周一 9点 开周会", today, projects);
        Expect(p2b.Date == "2026-12-28", "下周一应为 2026-12-28，实际：" + p2b.Date);

        var p3 = QuickParser.Parse("3天后 10:30 预约复诊 !高", today, projects);
        Expect(p3.Date == "2026-12-26", "3天后应为 2026-12-26");
        Expect(p3.Time == "10:30", "10:30 应保留");
        Expect(p3.Priority == 2, "!高 应为高优先级");
        Expect(p3.Title == "预约复诊", "标题应为预约复诊，实际：" + p3.Title);

        var p4 = QuickParser.Parse("每月 5号 交房租 !低", today, projects);
        Expect(p4.Repeat != null && p4.Repeat.Kind == "monthly" && p4.Repeat.Day == 5, "每月5号应解析");
        Expect(p4.Priority == 0, "!低 应为低优先级");
        Expect(p4.Title == "交房租", "标题应为交房租，实际：" + p4.Title);

        var preview = QuickParser.PreviewLabel(p1, today);
        Expect(preview.Contains("明天") && preview.Contains("09:00") && preview.Contains("@工作"), "预览应包含日期/时间/项目");
    }

    private static void TestJxHelpers()
    {
        Expect(Jx.DateKey(new DateTime(2026, 1, 2)) == "2026-01-02", "DateKey 格式错误");
        Expect(Jx.Duration(60) == "1 小时", "Duration(60) 应为 1 小时");
        Expect(Jx.Duration(90) == "1 小时 30 分", "Duration(90) 格式错误");
        Expect(Jx.DurationSeconds(1500) == "25 分钟", "DurationSeconds 格式错误");
        Expect(Jx.RelativeDay(DateTime.Today.AddDays(1).ToString("yyyy-MM-dd")) == "明天", "RelativeDay 明天错误");
        Expect(Jx.RelativeDay("2026-12-23") == "今天" || Jx.RelativeDay("2026-12-23").Length > 0, "RelativeDay 恒有返回");

        var recurring = JsonNode.Parse("{\"kind\":\"recurring\",\"rrule\":{\"type\":\"weekly\",\"days\":[1,3,5]}}");
        var label = Jx.RepeatLabel(recurring);
        Expect(label.StartsWith("每周") && label.Contains("一") && label.Contains("五"), "Weekly RepeatLabel 错误：" + label);
        var daily = JsonNode.Parse("{\"kind\":\"recurring\",\"rrule\":{\"type\":\"daily\",\"interval\":2}}");
        Expect(Jx.RepeatLabel(daily) == "每 2 天", "每 2 天 RepeatLabel 错误：" + Jx.RepeatLabel(daily));
        Expect(Jx.RepeatLabel(JsonNode.Parse("{\"kind\":\"once\"}")) == "", "一次性任务不应有循环标签");

        var arr = Jx.A(JsonNode.Parse("{\"items\":[{\"id\":1},{\"id\":2}]}"), "items");
        Expect(arr.Count == 2 && Jx.L(arr[1], "id") == 2, "Jx.A / Jx.L 读取错误");
        var list = Jx.List(JsonNode.Parse("[{\"name\":\"a\"}]"));
        Expect(list.Count == 1 && Jx.S(list[0], "name") == "a", "Jx.List 数组读取错误");

        Expect(Jx.ParseDateOrNull("2026-12-23") != null, "合法日期解析失败");
        Expect(Jx.ParseDateOrNull("2026-13-40") == null, "非法日期应返回 null");
        Expect(Jx.LocalTime("2026-12-23T01:30:00.000Z", "HH:mm").Length == 5, "LocalTime 格式错误");

        Expect(!string.IsNullOrWhiteSpace(Api.LocalIanaTimeZone()), "本地 IANA 时区不应为空");
    }
}
