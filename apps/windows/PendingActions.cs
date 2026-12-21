using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;

namespace EtEToe;

public sealed class PendingAction
{
    public string Kind { get; set; } = ""; // done / snooze / mute / tomorrow
    public long InstanceId { get; set; }
    public int Minutes { get; set; }
    public string? DueDate { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>
/// 离线通知操作队列：点通知按钮时没网也不丢，先存到独立文件（Toast 激活进程和托盘进程都会读写），
/// 下次同步成功前自动补交；托盘文字会显示还有几条待同步。
/// </summary>
public static class PendingActions
{
    private static readonly object Gate = new();
    private static readonly string Dir = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "eToe");
    private static readonly string FilePath = Path.Combine(Dir, "pending-actions.json");

    public static List<PendingAction> Snapshot()
    {
        lock (Gate) return LoadCore();
    }

    public static int Count()
    {
        lock (Gate) return LoadCore().Count;
    }

    private static List<PendingAction> LoadCore()
    {
        try
        {
            if (File.Exists(FilePath))
                return JsonSerializer.Deserialize<List<PendingAction>>(File.ReadAllText(FilePath)) ?? new();
        }
        catch
        {
            // 文件损坏就当没有待补交操作
        }
        return new();
    }

    private static void SaveCore(List<PendingAction> list)
    {
        try
        {
            Directory.CreateDirectory(Dir);
            File.WriteAllText(FilePath, JsonSerializer.Serialize(list, new JsonSerializerOptions { WriteIndented = true }));
        }
        catch
        {
            // 写不进去也不影响当前提醒
        }
    }

    public static void Enqueue(PendingAction action)
    {
        lock (Gate)
        {
            var list = LoadCore();
            list.Add(action);
            SaveCore(list);
        }
    }

    private static void Remove(PendingAction action)
    {
        lock (Gate)
        {
            var list = LoadCore();
            list.Remove(action);
            SaveCore(list);
        }
    }

    /// <summary>这条实例还有待补交的操作时，先别让旧的本地提醒继续响</summary>
    public static bool Blocks(long instanceId, DateTimeOffset now)
    {
        foreach (var a in Snapshot())
        {
            if (a.InstanceId != instanceId) continue;
            if (a.Kind == "snooze")
            {
                if (a.CreatedAt.AddMinutes(Math.Max(1, a.Minutes)) > now) return true;
            }
            else
            {
                return true; // done / mute / tomorrow
            }
        }
        return false;
    }

    public static async Task ExecuteAsync(Api api, AppState state, PendingAction a)
    {
        if (string.IsNullOrEmpty(state.Token)) throw new InvalidOperationException("未登录");
        switch (a.Kind)
        {
            case "done":
                await api.PostAsync(state.Server, state.Token, $"/instances/{a.InstanceId}/done",
                    "{\"by\":\"windows\",\"via\":\"notification\"}");
                break;
            case "snooze":
                await api.PostAsync(state.Server, state.Token, $"/instances/{a.InstanceId}/snooze",
                    $"{{\"minutes\":{Math.Max(1, a.Minutes)},\"via\":\"notification\"}}");
                break;
            case "mute":
                await api.PostAsync(state.Server, state.Token, $"/instances/{a.InstanceId}/mute",
                    "{\"via\":\"notification\"}");
                break;
            case "tomorrow":
                await api.PatchAsync(state.Server, state.Token, $"/instances/{a.InstanceId}",
                    $"{{\"dueDate\":\"{a.DueDate}\",\"via\":\"notification\"}}");
                break;
        }
    }

    /// <summary>按顺序补交离线操作；网络错误留下次重试，4xx 永久冲突的直接丢弃。返回是否全部清空</summary>
    public static async Task<bool> FlushAsync(Api api, AppState state)
    {
        if (string.IsNullOrEmpty(state.Token)) return true;
        var list = Snapshot();
        if (list.Count == 0) return true;
        foreach (var a in list)
        {
            try
            {
                await ExecuteAsync(api, state, a);
                Remove(a);
            }
            catch (ApiException ex)
            {
                // 401（令牌失效）/408/429 留着稍后再试；其它 4xx 是已处理/不存在，补交也没用
                if (ex.StatusCode >= 400 && ex.StatusCode < 500 &&
                    ex.StatusCode != 401 && ex.StatusCode != 408 && ex.StatusCode != 429)
                {
                    Remove(a);
                }
                else
                {
                    return false;
                }
            }
            catch
            {
                return false;
            }
        }
        return Count() == 0;
    }

    /// <summary>Toast 激活进程里执行操作；失败就落盘排队等托盘进程下次同步补交</summary>
    public static async Task RunOrQueueAsync(Api api, AppState state, PendingAction action)
    {
        action.CreatedAt = DateTimeOffset.Now;
        try
        {
            await ExecuteAsync(api, state, action);
        }
        catch
        {
            Enqueue(action);
        }
    }
}
