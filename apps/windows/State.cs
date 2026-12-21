using System;
using System.Collections.Generic;
using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace EtEToe;

public sealed class PlanItem
{
    [JsonPropertyName("instanceId")]
    public long InstanceId { get; set; }

    /// <summary>所属任务模板 ID（/plan 已下发），用于编辑/删除任务</summary>
    [JsonPropertyName("taskId")]
    public long TaskId { get; set; }

    [JsonPropertyName("dueAt")]
    public DateTimeOffset DueAt { get; set; }

    [JsonPropertyName("title")]
    public string Title { get; set; } = "";

    [JsonPropertyName("projectName")]
    public string? ProjectName { get; set; }

    [JsonPropertyName("repeatLabel")]
    public string? RepeatLabel { get; set; }

    [JsonPropertyName("remindOffsets")]
    public List<int> RemindOffsets { get; set; } = new();

    /// <summary>每天最多响几次</summary>
    [JsonPropertyName("remindMax")]
    public int RemindMax { get; set; } = 3;

    /// <summary>今天已经响过几次</summary>
    [JsonPropertyName("remindCount")]
    public int RemindCount { get; set; }

    [JsonPropertyName("snoozeCount")]
    public int SnoozeCount { get; set; }

    [JsonPropertyName("snoozeUntil")]
    public DateTimeOffset? SnoozeUntil { get; set; }

    /// <summary>今天真正响过几次（含推迟提醒和逾期催促）</summary>
    [JsonPropertyName("fireCount")]
    public int FireCount { get; set; }

    /// <summary>今天不再提醒的截止时刻（实例级静音）</summary>
    [JsonPropertyName("muteUntil")]
    public DateTimeOffset? MuteUntil { get; set; }
}

public sealed class PlanResponse
{
    [JsonPropertyName("planVersion")]
    public long PlanVersion { get; set; }

    /// <summary>服务端建议的同步间隔（分钟）</summary>
    [JsonPropertyName("client")]
    public PlanClient? Client { get; set; }

    [JsonPropertyName("items")]
    public List<PlanItem> Items { get; set; } = new();
}

public sealed class PlanClient
{
    [JsonPropertyName("syncMinutes")]
    public int SyncMinutes { get; set; } = 15;

    /// <summary>通知上「N 分钟后」的默认档，由服务端 snoozeOptions 第一项决定</summary>
    [JsonPropertyName("snoozeMinutes")]
    public int SnoozeMinutes { get; set; }

    /// <summary>全部可选推迟时长（最多 3 档）</summary>
    [JsonPropertyName("snoozeOptions")]
    public List<int>? SnoozeOptions { get; set; }

    /// <summary>逾期催促规则（服务端下发）：默认开启，+30 / +90 分钟</summary>
    [JsonPropertyName("overdueNudge")]
    public NudgeRule? OverdueNudge { get; set; }

    /// <summary>服务端（网页设置里）的免打扰时段</summary>
    [JsonPropertyName("quietHours")]
    public QuietHours? QuietHours { get; set; }

    /// <summary>全局静默截止时刻（所有设备期间不响提醒）</summary>
    [JsonPropertyName("muteUntil")]
    public DateTimeOffset? MuteUntil { get; set; }

    /// <summary>早间汇总：客户端本地生成通知</summary>
    [JsonPropertyName("digestMorning")]
    public DigestRule? DigestMorning { get; set; }

    /// <summary>晚间复盘：客户端本地生成通知</summary>
    [JsonPropertyName("digestEvening")]
    public DigestRule? DigestEvening { get; set; }
}

public sealed class ProjectBrief
{
    [JsonPropertyName("id")]
    public long Id { get; set; }

    [JsonPropertyName("name")]
    public string Name { get; set; } = "";
}

public sealed class DigestRule
{
    [JsonPropertyName("enabled")]
    public bool Enabled { get; set; } = true;

    /// <summary>HH:mm（本地时间）</summary>
    [JsonPropertyName("time")]
    public string Time { get; set; } = "07:30";
}

/// <summary>/instances 里生成本地汇总只需要的最小字段</summary>
public sealed class InstanceBrief
{
    [JsonPropertyName("dueDate")]
    public string DueDate { get; set; } = "";

    [JsonPropertyName("status")]
    public string Status { get; set; } = "";

    [JsonPropertyName("title")]
    public string Title { get; set; } = "";
}

public sealed class NudgeRule
{
    [JsonPropertyName("enabled")]
    public bool Enabled { get; set; } = true;

    /// <summary>过点后再追几次，默认 [30, 90] 分钟</summary>
    [JsonPropertyName("offsets")]
    public List<int> Offsets { get; set; } = new() { 30, 90 };
}

public sealed class InboxItemBrief
{
    [JsonPropertyName("id")]
    public long Id { get; set; }

    [JsonPropertyName("content")]
    public string Content { get; set; } = "";

    [JsonPropertyName("createdAt")]
    public string CreatedAt { get; set; } = "";

    [JsonPropertyName("updatedAt")]
    public string UpdatedAt { get; set; } = "";
}

public sealed class TaskDetail
{
    [JsonPropertyName("id")]
    public long Id { get; set; }

    [JsonPropertyName("projectId")]
    public long? ProjectId { get; set; }

    [JsonPropertyName("title")]
    public string Title { get; set; } = "";

    [JsonPropertyName("notes")]
    public string Notes { get; set; } = "";

    [JsonPropertyName("priority")]
    public int Priority { get; set; } = 1;

    [JsonPropertyName("tags")]
    public List<string> Tags { get; set; } = new();

    [JsonPropertyName("checklist")]
    public List<TaskChecklistItem> Checklist { get; set; } = new();

    [JsonPropertyName("kind")]
    public string Kind { get; set; } = "once";

    [JsonPropertyName("rrule")]
    public TaskRrule? Rrule { get; set; }

    [JsonPropertyName("startDate")]
    public string StartDate { get; set; } = "";

    [JsonPropertyName("dueTime")]
    public string? DueTime { get; set; }

    [JsonPropertyName("remindAt")]
    public string? RemindAt { get; set; }

    [JsonPropertyName("remindOffsets")]
    public List<int> RemindOffsets { get; set; } = new() { 0 };

    [JsonPropertyName("remindMax")]
    public int RemindMax { get; set; } = 3;

    [JsonPropertyName("version")]
    public int Version { get; set; } = 1;
}

public sealed class TaskChecklistItem
{
    [JsonPropertyName("text")]
    public string Text { get; set; } = "";

    [JsonPropertyName("done")]
    public bool Done { get; set; }
}

public sealed class TaskRrule
{
    [JsonPropertyName("type")]
    public string Type { get; set; } = "daily";

    [JsonPropertyName("interval")]
    public int? Interval { get; set; }

    [JsonPropertyName("days")]
    public List<int>? Days { get; set; }

    [JsonPropertyName("day")]
    public int? Day { get; set; }

    [JsonPropertyName("until")]
    public string? Until { get; set; }
}

/// <summary>账号级提醒设置（/api/v1/settings）</summary>
public sealed class AccountSettings
{
    [JsonPropertyName("quietHours")]
    public QuietHours QuietHours { get; set; } = new();

    [JsonPropertyName("digestMorning")]
    public DigestRule DigestMorning { get; set; } = new() { Time = "07:30" };

    [JsonPropertyName("digestEvening")]
    public DigestRule DigestEvening { get; set; } = new() { Time = "21:30" };

    [JsonPropertyName("allDayRemindAt")]
    public string AllDayRemindAt { get; set; } = "09:00";

    [JsonPropertyName("muteUntil")]
    public DateTimeOffset? MuteUntil { get; set; }

    [JsonPropertyName("snoozeOptions")]
    public List<int> SnoozeOptions { get; set; } = new() { 10, 30, 60 };

    [JsonPropertyName("overduePromptDays")]
    public int OverduePromptDays { get; set; } = 7;

    [JsonPropertyName("overdueNudge")]
    public NudgeRule OverdueNudge { get; set; } = new();

    [JsonPropertyName("reminderRouting")]
    public string ReminderRouting { get; set; } = "all";
}

public sealed class QuietHours
{
    [JsonPropertyName("enabled")]
    public bool Enabled { get; set; } = true;

    [JsonPropertyName("from")]
    public string From { get; set; } = "23:00";

    [JsonPropertyName("to")]
    public string To { get; set; } = "07:30";
}

/// <summary>本地状态：登录信息 + 提醒计划 + 已经弹过的提醒</summary>
public sealed class AppState
{
    public string Server { get; set; } = "https://etoe.pidexe.eu.org";
    public string? Token { get; set; }
    public long PlanVersion { get; set; }
    public List<PlanItem> Items { get; set; } = new();
    /// <summary>最近一次 /instances 的简要快照，用于本地生成早间汇总/晚间复盘（离线也能发）</summary>
    public List<InstanceBrief> DigestItems { get; set; } = new();
    /// <summary>最近一次 /inbox 的缓存，用于托盘面板「收集箱」标签页</summary>
    public List<InboxItemBrief> InboxItems { get; set; } = new();
    public HashSet<string> Fired { get; set; } = new();
    public DateTimeOffset LastSync { get; set; }

    /// <summary>鼠标悬停是否弹出面板（关掉后只能左键点开）</summary>
    public bool HoverPanel { get; set; } = true;

    /// <summary>每几分钟拉一次 /plan（用户自定义时生效）</summary>
    public int SyncMinutes { get; set; } = 15;

    /// <summary>是否跟随服务端下发的同步间隔（默认跟）</summary>
    public bool UseServerSync { get; set; } = true;

    /// <summary>服务端最近一次下发的间隔，仅用于显示</summary>
    public int ServerSyncMinutes { get; set; } = 15;

    /// <summary>通知上「N 分钟后」的默认档（服务端设置 snoozeOptions 第一项）</summary>
    public int SnoozeMinutes { get; set; } = 10;

    /// <summary>可选推迟时长列表（服务端设置 snoozeOptions，最多 3 档）</summary>
    public List<int> SnoozeOptions { get; set; } = new() { 10, 30, 60 };

    /// <summary>是否弹 Toast</summary>
    public bool Notify { get; set; } = true;

    /// <summary>免打扰：默认跟随网页设置，下面三个字段是本地缓存或自定义值</summary>
    public bool UseServerQuiet { get; set; } = true;
    public bool QuietEnabled { get; set; } = true;
    public string QuietFrom { get; set; } = "23:00";
    public string QuietTo { get; set; } = "07:30";

    /// <summary>登录用户名，仅用于设置页显示</summary>
    public string? Username { get; set; }
    public string? Role { get; set; }

    /// <summary>实际生效的同步间隔：跟服务端还是听自己的</summary>
    public int EffectiveSyncMinutes => UseServerSync
        ? Math.Max(5, ServerSyncMinutes > 0 ? ServerSyncMinutes : 15)
        : Math.Max(1, SyncMinutes);

    private static readonly string Dir = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "eToe");
    private static readonly string FilePath = Path.Combine(Dir, "state.json");

    public static AppState Load()
    {
        try
        {
            if (File.Exists(FilePath))
            {
                var json = File.ReadAllText(FilePath);
                var s = JsonSerializer.Deserialize<AppState>(json);
                if (s != null) return s;
            }
        }
        catch
        {
            // 坏了就当第一次运行
        }
        return new AppState();
    }

    public void Save()
    {
        try
        {
            Directory.CreateDirectory(Dir);
            // 只留最近 7 天的已弹记录，避免无限增长
            var cutoff = DateTimeOffset.Now.AddDays(-7);
            var keep = new HashSet<string>();
            foreach (var k in Fired)
            {
                var parts = k.Split(':');
                if (parts.Length == 3 &&
                    long.TryParse(parts[0], out var inst) &&
                    int.TryParse(parts[1], out var off))
                {
                    var item = Items.Find(i => i.InstanceId == inst);
                    if (item != default && item.DueAt > cutoff) keep.Add(k);
                }
                else keep.Add(k);
            }
            Fired = keep;
            File.WriteAllText(FilePath, JsonSerializer.Serialize(this, new JsonSerializerOptions { WriteIndented = true }));
        }
        catch
        {
            // 写不进去也不影响提醒
        }
    }
}
