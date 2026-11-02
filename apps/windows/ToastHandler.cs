using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.Toolkit.Uwp.Notifications;

namespace EtEToe;

/// <summary>Toast 上的「完成 / 10 分钟后」：在被激活的进程里直接调接口</summary>
public static class ToastHandler
{
    public static async Task HandleAsync(string argument)
    {
        var args = Parse(argument);
        if (!args.TryGetValue("action", out var action)) return;

        var state = AppState.Load();
        if (string.IsNullOrEmpty(state.Token)) return;

        var api = new Api();
        try
        {
            if (args.TryGetValue("id", out var idText) && long.TryParse(idText, out var id))
            {
                // 处理完把它从通知中心里抹掉，避免用户以为没生效又点一次
                try
                {
                    ToastNotificationManagerCompat.History.Remove(ToastTag(id));
                }
                catch
                {
                    // 取不到就算了
                }

                if (action == "done")
                    await api.PostAsync(state.Server, state.Token, $"/instances/{id}/done", "{\"by\":\"windows\",\"via\":\"notification\"}");
                else if (action == "snooze")
                    await api.PostAsync(state.Server, state.Token, $"/instances/{id}/snooze",
                        $"{{\"minutes\":{Math.Max(1, state.SnoozeMinutes)},\"via\":\"notification\"}}");
                else if (action == "mute")
                    // 今天不再提醒：任务还在，只是今天不弹
                    await api.PostAsync(state.Server, state.Token, $"/instances/{id}/mute", "{\"via\":\"notification\"}");
                else if (action == "tomorrow")
                {
                    // 最后一次提醒后不再提供"10 分钟后"，直接顺延到明天
                    var tomorrow = DateTime.Today.AddDays(1).ToString("yyyy-MM-dd");
                    await api.PatchAsync(state.Server, state.Token, $"/instances/{id}", $"{{\"dueDate\":\"{tomorrow}\"}}");
                }
            }
            else if (action == "open")
            {
                OpenToday(state.Server);
            }
        }
        catch
        {
            // 失败就静默，用户下次打开 App 会看到真实状态
        }
    }

    /// <summary>每条提醒用实例 id 做 toast tag，方便点击后精确移除</summary>
    public static string ToastTag(long instanceId) => $"etoe-{instanceId}";

    public static void OpenToday(string server)
    {
        try
        {
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
            {
                FileName = server.TrimEnd('/') + "/",
                UseShellExecute = true,
            });
        }
        catch
        {
            // 没浏览器也不影响
        }
    }

    private static Dictionary<string, string> Parse(string argument)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var pair in argument.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var idx = pair.IndexOf('=');
            if (idx <= 0) continue;
            result[Uri.UnescapeDataString(pair[..idx])] = Uri.UnescapeDataString(pair[(idx + 1)..]);
        }
        return result;
    }
}
