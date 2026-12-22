using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Toolkit.Uwp.Notifications;
using Microsoft.Win32;

namespace EtEToe;

public sealed class TrayApp : ApplicationContext
{
    private readonly NotifyIcon _tray;
    private readonly System.Windows.Forms.Timer _timer;
    private readonly System.Windows.Forms.Timer _hoverTimer;
    private readonly System.Windows.Forms.Timer _retryTimer;
    private int _retryCount;
    private readonly Api _api = new();
    private readonly AppState _state;
    private readonly Realtime _realtime;
    private Task? _syncDebounce;
    // 逾期催促规则（服务端下发，默认 +30 / +90 分钟，23:00 后不催）
    private NudgeRule _nudgeRule = new();
    // 早间汇总 / 晚间复盘（服务端下发开关与时间，内容本地根据缓存的实例快照生成）
    private DigestRule _digestMorning = new() { Time = "07:30" };
    private DigestRule _digestEvening = new() { Time = "21:30" };
    // 全局静默（专注模式）截止时刻；期间所有提醒与汇总都不弹，解除后发一条汇总
    private DateTimeOffset? _muteUntil;
    private bool _wasMuted;
    /// <summary>提醒队列里 offset >= NudgeBase 表示「逾期催促」，不是正常提前量</summary>
    private const int NudgeBase = 8000;
    private readonly TaskPanel _panel;
    private bool _syncing;
    private int _ticks;
    private Point _hoverAt;
    private DateTime _suppressUntil = DateTime.MinValue;
    private ToolStripMenuItem? _hoverItem;
    /// <summary>后台线程回调切回 UI 线程用的消息泵锚点（NotifyIcon 不是 Control，没法直接 BeginInvoke）；也用来接收全局热键消息</summary>
    private readonly HotkeyControl _invoker = new();
    private bool _quickAddOpen;
    private const int HotkeyQuickAddId = 0xE70E;
    private const uint MOD_ALT = 0x0001;
    private const uint MOD_CONTROL = 0x0002;
    private const uint MOD_NOREPEAT = 0x4000;
    private const uint VK_N = 0x4E;

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    public TrayApp()
    {
        _state = AppState.Load();
        _ = _invoker.Handle; // 在 UI 线程强制创建句柄，之后后台线程才能 BeginInvoke
        _invoker.HotkeyPressed += () => OpenQuickAdd();
        RegisterHotKey(_invoker.Handle, HotkeyQuickAddId, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_N);

        // 实时通道：别的设备改了就立刻同步，不用等下一个定时周期
        _realtime = new Realtime(() =>
        {            // null = 还没有正在跑的同步，直接放行；只有"正在跑"才跳过
            if (_syncDebounce is { IsCompleted: false }) return;
            _syncDebounce = Task.Run(async () =>
            {
                await Task.Delay(300);
                // 面板如果正开着，同步完要立刻重画，否则看到的还是旧数据
                await SyncThenRefreshPanelAsync();
            });
        });

        // 先建面板：菜单项的回调里会用到它
        _panel = new TaskPanel(
            GetPanelItems,
            GetInboxItems,
            CompleteFromPanel,
            DeleteInboxFromPanel,
            ConvertInboxFromPanel,
            EditInboxFromPanel,
            EditTaskFromPanel,
            EditInstanceFromPanel,
            SkipInstanceFromPanel,
            DeleteTaskFromPanel,
            OpenQuickAdd,
            () => ToastHandler.OpenToday(_state.Server));
        _panel.Hidden += (_, _) => _suppressUntil = DateTime.Now.AddMilliseconds(1500);

        var menu = new ContextMenuStrip();
        menu.Items.Add("打开主窗口", null, (_, _) => OpenMainWindow());
        menu.Items.Add("在浏览器打开今日", null, (_, _) => ToastHandler.OpenToday(_state.Server));
        menu.Items.Add("快速添加…  Ctrl+Alt+N", null, (_, _) => OpenQuickAdd());
        var muteMenu = new ToolStripMenuItem("静默模式");
        muteMenu.DropDownItems.Add("30 分钟", null, async (_, _) => await SetMuteAsync(DateTimeOffset.Now.AddMinutes(30)));
        muteMenu.DropDownItems.Add("1 小时", null, async (_, _) => await SetMuteAsync(DateTimeOffset.Now.AddHours(1)));
        muteMenu.DropDownItems.Add("到明早 08:00", null, async (_, _) => await SetMuteAsync(NextMorning8()));
        muteMenu.DropDownItems.Add(new ToolStripSeparator());
        muteMenu.DropDownItems.Add("取消静默", null, async (_, _) => await SetMuteAsync(null));
        menu.Items.Add(muteMenu);
        menu.Items.Add("立即同步", null, async (_, _) => await SyncAsync());
        menu.Items.Add("设置…", null, (_, _) => OpenSettings());
        menu.Items.Add("重新登录", null, (_, _) => BeginLogin());
        menu.Items.Add(new ToolStripSeparator());
        var auto = new ToolStripMenuItem("开机自启") { CheckOnClick = true, Checked = Autostart.IsEnabled() };
        auto.CheckedChanged += (_, _) => Autostart.Set(auto.Checked);
        menu.Items.Add(auto);

        var hoverItem = new ToolStripMenuItem("悬停显示面板") { CheckOnClick = true, Checked = _state.HoverPanel };
        hoverItem.CheckedChanged += (_, _) =>
        {
            _state.HoverPanel = hoverItem.Checked;
            _state.Save();
            if (!hoverItem.Checked) _panel.HidePanel();
        };
        menu.Items.Add(hoverItem);
        _hoverItem = hoverItem;
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出", null, (_, _) => Quit());

        _tray = new NotifyIcon
        {
            Icon = LoadTrayIcon(),
            Visible = true,
            Text = "eToe · 正在启动",
            ContextMenuStrip = menu,
        };
        _tray.DoubleClick += (_, _) => OpenMainWindow();

        // 悬浮小面板：停在图标上 500ms 才弹，左键点击立刻弹

        _hoverTimer = new System.Windows.Forms.Timer { Interval = 500 };
        _hoverTimer.Tick += (_, _) =>
        {
            _hoverTimer.Stop();
            if (!_state.HoverPanel) return;
            if (DateTime.Now < _suppressUntil) return;
            // 鼠标必须还停在原处、且还在托盘区域，否则视为"只是路过"
            if (Cursor.Position != _hoverAt) return;
            if (!InTrayArea(Cursor.Position)) return;
            if (!_panel.Visible) ShowPanel();
        };
        _tray.MouseMove += (_, _) =>
        {
            if (_panel.Visible || !_state.HoverPanel) return;
            _hoverAt = Cursor.Position;
            if (!_hoverTimer.Enabled) _hoverTimer.Start();
        };
        _tray.MouseClick += (_, e) =>
        {
            if (e.Button != MouseButtons.Left)
            {
                _panel.HidePanel();
                return;
            }
            if (_panel.Visible) _panel.HidePanel();
            else ShowPanel();
        };

        _timer = new System.Windows.Forms.Timer { Interval = 30_000 };
        _timer.Tick += (_, _) => Tick();
        _timer.Start();

        // 连接状态变了要刷新托盘文字（"实时"/"轮询"）。
        // StatusChanged 来自后台线程，必须 BeginInvoke 切回 UI 线程再改控件。
        _realtime.StatusChanged += (_, _) =>
        {
            try
            {
                if (_invoker.IsHandleCreated) _invoker.BeginInvoke(new Action(UpdateTrayText));
            }
            catch
            {
                // 退出过程中控件可能已释放，忽略
            }
        };

        // 同步失败时 1 分钟后重试，最多 3 次，别让一次网络抖动白等一刻钟
        _retryTimer = new System.Windows.Forms.Timer { Interval = 60_000 };
        _retryTimer.Tick += async (_, _) =>
        {
            _retryTimer.Stop();
            await SyncAsync();
        };

        SystemEvents.PowerModeChanged += OnPowerModeChanged;
        ToastNotificationManagerCompat.OnActivated += OnToastActivated;

        if (string.IsNullOrEmpty(_state.Token)) BeginLogin();
        else _ = SyncAsync();
    }

    private MainForm? _mainForm;

    private void OpenMainWindow()
    {
        if (string.IsNullOrEmpty(_state.Token))
        {
            BeginLogin();
            if (string.IsNullOrEmpty(_state.Token)) return;
        }
        if (_mainForm != null && !_mainForm.IsDisposed)
        {
            if (_mainForm.WindowState == FormWindowState.Minimized) _mainForm.WindowState = FormWindowState.Normal;
            _mainForm.Activate();
            _mainForm.BringToFront();
            return;
        }
        _mainForm = new MainForm(_state, _api, () =>
        {
            _ = SyncAsync();
            if (_panel.Visible) _panel.RefreshContent();
        });
        _mainForm.FormClosed += (_, _) => _mainForm = null;
        _mainForm.Show();
        _mainForm.Activate();
    }

    // ---------- 全局热键快速添加 ----------

    private async void OpenQuickAdd()
    {
        if (string.IsNullOrEmpty(_state.Token) || _quickAddOpen) return;
        _quickAddOpen = true;
        try
        {
            var projectNames = new List<string>();
            try
            {
                var projects = await _api.GetProjectsAsync(_state.Server, _state.Token!);
                projectNames = projects.Select(p => p.Name).ToList();
            }
            catch
            {
                // 网络异常时仍可快速添加，只是 @项目 会留在标题里
            }
            using var form = new QuickAddForm(projectNames, AddQuickTaskAsync, AddQuickInboxAsync);
            if (form.ShowDialog() == DialogResult.OK)
            {
                _tray.ShowBalloonTip(
                    1500,
                    "eToe",
                    form.CapturedInbox ? "已记到收集箱" : "已快速添加一件待办",
                    ToolTipIcon.Info);
                await SyncThenRefreshPanelAsync();
            }
        }
        finally
        {
            _quickAddOpen = false;
        }
    }

    private async Task AddQuickTaskAsync(QuickAddInput input)
    {
        long? projectId = null;
        if (!string.IsNullOrWhiteSpace(input.ProjectName))
        {
            try
            {
                var projects = await _api.GetProjectsAsync(_state.Server, _state.Token!);
                projectId = projects.FirstOrDefault(p => string.Equals(p.Name, input.ProjectName, StringComparison.OrdinalIgnoreCase))?.Id;
            }
            catch
            {
                // 匹配不到项目就放收件箱
            }
        }
        var today = DateTime.Today.ToString("yyyy-MM-dd");
        var recurring = input.Repeat != null && input.Repeat.Kind != "once";
        var payload = new Dictionary<string, object?>
        {
            ["title"] = input.Title,
            ["projectId"] = projectId,
            ["notes"] = "",
            ["priority"] = input.Priority,
            ["tags"] = input.Tags,
            ["checklist"] = Array.Empty<object>(),
            ["kind"] = recurring ? "recurring" : "once",
            ["startDate"] = input.Date ?? today,
            ["dueTime"] = input.Time,
            ["remindAt"] = "09:00",
            ["rrule"] = recurring ? input.Repeat!.ToRrule() : null,
            ["remindOffsets"] = input.RemindOffsets ?? new List<int> { 0 },
            ["remindMax"] = 3,
        };
        await _api.CreateTaskAsync(_state.Server, _state.Token!, payload);
    }

    private async Task AddQuickInboxAsync(string content)
    {
        await _api.CreateInboxAsync(_state.Server, _state.Token!, content);
    }

    private bool _loggingIn;

    /// <summary>托盘图标：从程序集里读内嵌的 app.ico，读不到就退回系统图标</summary>
    private static Icon LoadTrayIcon()
    {
        try
        {
            using var stream = typeof(TrayApp).Assembly.GetManifestResourceStream("eToe.app.ico");
            if (stream != null) return new Icon(stream, SystemInformation.SmallIconSize);
        }
        catch
        {
            // 忽略，用系统图标兜底
        }
        return SystemIcons.Application;
    }

    private void BeginLogin()
    {
        if (_loggingIn) return;
        _loggingIn = true;
        try
        {
            using var form = new LoginForm(_state.Server);
            if (form.ShowDialog() == DialogResult.OK && form.Token != null)
            {
                _state.Server = form.Server;
                _state.Token = form.Token;
                _state.Save();
                _ = SyncAsync();
            }
            else
            {
                Quit();
            }
        }
        finally
        {
            _loggingIn = false;
        }
    }

    private async Task SyncAsync()
    {
        if (_syncing || string.IsNullOrEmpty(_state.Token)) return;
        _syncing = true;
        try
        {
            // 离线时点过的通知操作先补交，再拉最新计划，避免旧状态又弹一遍
            await PendingActions.FlushAsync(_api, _state);
            var plan = await _api.GetPlanAsync(_state.Server, _state.Token!);
            _state.Items = plan.Items;
            _state.PlanVersion = plan.PlanVersion;
            _muteUntil = plan.Client?.MuteUntil;
            if (plan.Client is { SyncMinutes: > 0 })
            {
                _state.ServerSyncMinutes = plan.Client.SyncMinutes;
            }
            if (plan.Client is { SnoozeMinutes: > 0 })
            {
                _state.SnoozeMinutes = plan.Client.SnoozeMinutes;
            }
            if (plan.Client?.SnoozeOptions is { Count: > 0 } snoozeOptions)
            {
                var cleaned = snoozeOptions.Where(m => m >= 1 && m <= 1440).Distinct().OrderBy(m => m).Take(3).ToList();
                if (cleaned.Count > 0) _state.SnoozeOptions = cleaned;
            }
            // 逾期催促规则：服务端说了算
            _nudgeRule = plan.Client?.OverdueNudge ?? new NudgeRule();
            _digestMorning = plan.Client?.DigestMorning ?? new DigestRule { Time = "07:30" };
            _digestEvening = plan.Client?.DigestEvening ?? new DigestRule { Time = "21:30" };
            // 网页端设的免打扰是"用户设置"，默认以它为准；本地勾了自定义才不管
            if (_state.UseServerQuiet && plan.Client?.QuietHours is { } quiet)
            {
                _state.QuietEnabled = quiet.Enabled;
                _state.QuietFrom = quiet.From;
                _state.QuietTo = quiet.To;
            }
            // 汇总用的实例快照：失败时保留上次缓存，离线也能按旧数据生成
            try
            {
                _state.DigestItems = await _api.GetInstancesAsync(_state.Server, _state.Token!);
            }
            catch
            {
                // 保留旧缓存
            }
            // 收集箱缓存：失败时保留上次缓存，断网也能在面板查看
            try
            {
                _state.InboxItems = await _api.GetInboxAsync(_state.Server, _state.Token!);
            }
            catch
            {
                // 保留旧缓存
            }
            _state.LastSync = DateTimeOffset.Now;
            _state.Save();
            _retryCount = 0;
            _retryTimer.Stop();
            // 每次同步成功都确保实时通道连着（地址/令牌变了会自动重连）
            _realtime.Start(_state.Server, _state.Token ?? "");
            UpdateTrayText();
        }
        catch (Exception ex)
        {
            _tray.Text = "eToe · 同步失败（稍后重试）";
            if (_retryCount < 3)
            {
                _retryCount += 1;
                _retryTimer.Start();
            }
            if (ex.Message.Contains("401"))
            {
                _realtime.Stop();
                _state.Token = null;
                _state.Items.Clear();
                _state.DigestItems.Clear();
                _state.InboxItems.Clear();
                _muteUntil = null;
                _wasMuted = false;
                _state.Save();
                _tray.Text = "eToe · 登录已过期";
                _tray.BalloonTipTitle = "需要重新登录";
                _tray.BalloonTipText = "登录已过期，正在打开登录框";
                _tray.ShowBalloonTip(3000);
                // 直接弹登录框，别让人自己去找入口
                if (!_loggingIn) BeginLogin();
            }
        }
        finally
        {
            _syncing = false;
        }
    }

    private int PendingToday()
    {
        var today = DateTimeOffset.Now.Date;
        return _state.Items.Count(i => i.DueAt.LocalDateTime.Date <= today);
    }

    private void Tick()
    {
        var now = DateTimeOffset.Now;
        var muted = IsMuted(now);
        if (_wasMuted && !muted) ShowMuteEndToast();
        _wasMuted = muted;
        if (!muted)
        {
            CheckDue();
            CheckDigests();
        }
        // 30 秒一跳；间隔按生效值换算成跳数
        var every = Math.Max(1, _state.EffectiveSyncMinutes * 2);
        if (++_ticks % every == 0) _ = SyncAsync();
    }

    // ---------- 静默模式（专注模式） ----------

    private bool IsMuted(DateTimeOffset now) => _muteUntil is DateTimeOffset mu && mu > now;

    private static DateTimeOffset NextMorning8()
    {
        var now = DateTimeOffset.Now;
        var t = new DateTimeOffset(now.Year, now.Month, now.Day, 8, 0, 0, now.Offset);
        return t <= now ? t.AddDays(1) : t;
    }

    private async Task SetMuteAsync(DateTimeOffset? until)
    {
        if (string.IsNullOrEmpty(_state.Token)) return;
        try
        {
            var body = until.HasValue
                ? $"{{\"muteUntil\":\"{until.Value.UtcDateTime:yyyy-MM-ddTHH:mm:ss.fffZ}\"}}"
                : "{\"muteUntil\":null}";
            await _api.PatchAsync(_state.Server, _state.Token, "/settings", body);
            _muteUntil = until;
            _wasMuted = IsMuted(DateTimeOffset.Now);
            UpdateTrayText();
            _tray.ShowBalloonTip(1500, "eToe", until.HasValue ? "已开启静默" : "已取消静默", ToolTipIcon.Info);
            _ = SyncAsync();
        }
        catch (Exception ex)
        {
            _tray.ShowBalloonTip(2000, "eToe", "静默设置失败：" + ex.Message, ToolTipIcon.Warning);
        }
    }

    private void ShowMuteEndToast()
    {
        var todayKey = DateTime.Now.ToString("yyyy-MM-dd");
        var remaining = _state.DigestItems.Count(i => i.Status == "pending" && i.DueDate == todayKey);
        if (remaining == 0) return;
        var content = new ToastContentBuilder()
            .AddArgument("action", "open")
            .AddText("静默结束")
            .AddText($"今天还有 {remaining} 件待办")
            .AddButton(new ToastButton().SetContent("打开今日").AddArgument("action", "open"))
            .GetToastContent();
        var toast = new Windows.UI.Notifications.ToastNotification(content.GetXml())
        {
            Tag = "etoe-mute-end-" + DateTime.Now.ToString("yyyyMMddHHmm"),
            Group = "etoe",
        };
        ToastNotificationManagerCompat.CreateToastNotifier().Show(toast);
    }

    // ---------- 早间汇总 / 晚间复盘（本地生成，不占 plan 条目） ----------

    private void CheckDigests()
    {
        if (string.IsNullOrEmpty(_state.Token) || !_state.Notify) return;
        var now = DateTimeOffset.Now;
        if (IsMuted(now)) return;
        CheckOneDigest(_digestMorning, "morning", now);
        CheckOneDigest(_digestEvening, "evening", now);
    }

    private void CheckOneDigest(DigestRule rule, string which, DateTimeOffset now)
    {
        if (!rule.Enabled) return;
        if (!TimeSpan.TryParse(rule.Time, out var time)) return;

        var localNow = now.ToLocalTime();
        var nowLocal = localNow.DateTime;
        var scheduled = nowLocal.Date + time;
        if (nowLocal < scheduled) return;
        // 睡醒/启动时只补发一个窗口内的汇总，太晚就不补了
        if (nowLocal > scheduled.AddHours(CatchupHours())) return;
        // 汇总时刻落在免打扰区间内（或当前正处于免打扰）：当天不发
        if (InQuietAt(time) || InQuiet(now)) return;

        var key = $"digest:{which}:{nowLocal:yyyyMMdd}";
        if (_state.Fired.Contains(key)) return;
        _state.Fired.Add(key);

        var todayKey = nowLocal.ToString("yyyy-MM-dd");
        var todayPending = _state.DigestItems
            .Where(i => i.Status == "pending" && i.DueDate == todayKey)
            .ToList();
        var overduePending = _state.DigestItems
            .Where(i => i.Status == "pending" && string.CompareOrdinal(i.DueDate, todayKey) < 0)
            .ToList();

        string title;
        string body;
        if (which == "morning")
        {
            if (todayPending.Count == 0 && overduePending.Count == 0)
            {
                _state.Save();
                return;
            }
            title = $"今天 {todayPending.Count} 件事";
            var parts = new List<string>();
            var shown = todayPending.Count > 0 ? todayPending : overduePending;
            var shownCount = todayPending.Count > 0 ? todayPending.Count : overduePending.Count;
            var titles = shown.Select(i => i.Title).Where(t => !string.IsNullOrWhiteSpace(t)).Take(2).ToList();
            if (titles.Count > 0)
                parts.Add(string.Join("、", titles) + (shownCount > 2 ? " 等" : ""));
            if (overduePending.Count > 0)
                parts.Add($"逾期 {overduePending.Count} 件");
            body = string.Join(" · ", parts);
        }
        else
        {
            if (todayPending.Count == 0)
            {
                _state.Save();
                return;
            }
            title = $"还有 {todayPending.Count} 件没完成";
            var titles = todayPending.Select(i => i.Title).Where(t => !string.IsNullOrWhiteSpace(t)).Take(2).ToList();
            body = string.Join("、", titles) + (todayPending.Count > 2 ? " 等" : "");
        }

        _state.Save();
        ShowDigestToast(title, body, key);
    }

    private void ShowDigestToast(string title, string body, string key)
    {
        var content = new ToastContentBuilder()
            .AddArgument("action", "open")
            .AddText(title)
            .AddText(body)
            .AddButton(new ToastButton().SetContent("打开今日").AddArgument("action", "open"))
            .GetToastContent();
        var toast = new Windows.UI.Notifications.ToastNotification(content.GetXml())
        {
            Tag = "etoe-" + key.Replace(':', '-'),
            Group = "etoe",
        };
        ToastNotificationManagerCompat.CreateToastNotifier().Show(toast);
    }

    private void OpenSettings()
    {
        using var form = new SettingsForm(_state, _api, () => _ = SyncAsync());
        var result = form.ShowDialog();
        if (result == DialogResult.OK)
        {
            form.Apply();
            _ticks = 0;
            _ = SyncThenRefreshPanelAsync();
        }
        else if (result == DialogResult.Retry)
        {
            Logout();
            return;
        }
        RefreshTrayText();
    }

    private void Logout()
    {
        _realtime.Stop();
        _state.Token = null;
        _state.Username = null;
        _state.Role = null;
        _state.Items.Clear();
        _state.InboxItems.Clear();
        _state.Save();
        _panel.HidePanel();
        _tray.Text = "eToe · 未登录";
        BeginLogin();
    }

    /// <summary>
    /// 托盘文字。实时通道连着就显示「实时」，断线显示「轮询」——
    /// 这样一眼能看出推送到底通没通，不用猜。
    /// </summary>
    private void UpdateTrayText()
    {
        _tray.Text = BuildTrayText();
    }

    private string BuildTrayText()
    {
        if (string.IsNullOrEmpty(_state.Token)) return "eToe · 未登录";
        var sync = _state.LastSync == default ? "未同步" : $"{_state.LastSync.ToLocalTime():HH:mm} 同步";
        var quiet = InQuiet(DateTimeOffset.Now) ? " · 免打扰" : "";
        var mute = IsMuted(DateTimeOffset.Now) ? " · 静默" : "";
        var pendingCount = PendingActions.Count();
        var pendingText = pendingCount > 0 ? $" · 待同步 {pendingCount}" : "";
        var link = _realtime.Connected ? "实时" : "轮询";
        return $"eToe · {PendingToday()} 件待办 · {sync} · {link}{quiet}{mute}{pendingText}";
    }

    private void RefreshTrayText()
    {
        UpdateTrayText();
    }

    /// <summary>现在是否在免打扰时段内</summary>
    private bool InQuiet(DateTimeOffset now) => InQuietAt(now.ToLocalTime().TimeOfDay);

    /// <summary>指定的本地时刻是否落在免打扰区间内（跨零点也能判断）</summary>
    private bool InQuietAt(TimeSpan t)
    {
        if (!_state.QuietEnabled) return false;
        if (!TimeSpan.TryParse(_state.QuietFrom, out var from)) return false;
        if (!TimeSpan.TryParse(_state.QuietTo, out var to)) return false;
        if (from == to) return false;
        return from < to ? t >= from && t < to : t >= from || t < to;
    }

    /// <summary>光标是否还在托盘的条状区域里（只处理底部任务栏；其它布局放行）</summary>
    private static bool InTrayArea(Point p)
    {
        var scr = Screen.FromPoint(p);
        var b = scr.Bounds;
        var wa = scr.WorkingArea;
        if (wa.Bottom >= b.Bottom) return true;
        return p.Y >= wa.Bottom - 6 && p.X >= b.Right - 320;
    }

    // ---------- 悬浮面板 ----------

    private void ShowPanel()
    {
        if (string.IsNullOrEmpty(_state.Token)) return;
        _panel.LastSync = _state.LastSync;
        _panel.ShowNearTray();
        // 打开时才同步，避免长时间挂着面板看到旧数据
        if (DateTimeOffset.Now - _state.LastSync > TimeSpan.FromSeconds(60))
        {
            _ = SyncThenRefreshPanelAsync();
        }
    }

    private async Task SyncThenRefreshPanelAsync()
    {
        await SyncAsync();
        if (_panel.Visible) _panel.RefreshContent();
    }

    private IReadOnlyList<PlanItem> GetPanelItems()
    {
        var today = DateTimeOffset.Now.Date;
        // 推迟过的任务照样是今天的任务，不能从列表里消失（只在行上标「推迟 HH:mm」）
        return _state.Items
            .Where(i => i.DueAt.ToLocalTime().Date <= today)
            .OrderBy(i => i.DueAt)
            .ToList();
    }

    private async Task CompleteFromPanel(long instanceId)
    {
        if (string.IsNullOrEmpty(_state.Token)) return;
        await _api.PostAsync(_state.Server, _state.Token, $"/instances/{instanceId}/done", "{\"by\":\"windows\"}");
        var item = _state.Items.FirstOrDefault(i => i.InstanceId == instanceId);
        if (item != null)
        {
            _state.Items.Remove(item);
            _state.Save();
        }
        UpdateTrayText();
    }

    private IReadOnlyList<InboxItemBrief> GetInboxItems() => _state.InboxItems;

    private async Task DeleteInboxFromPanel(InboxItemBrief item)
    {
        if (string.IsNullOrEmpty(_state.Token)) return;
        await _api.DeleteInboxAsync(_state.Server, _state.Token, item.Id);
        _state.InboxItems.RemoveAll(x => x.Id == item.Id);
        _state.Save();
        UpdateTrayText();
    }

    private async Task EditInboxFromPanel(InboxItemBrief item)
    {
        if (string.IsNullOrEmpty(_state.Token) || item.Id <= 0) return;
        _panel.HidePanel();
        using var form = new InboxEditForm(item.Content);
        if (form.ShowDialog() != DialogResult.OK) return;
        await _api.UpdateInboxAsync(_state.Server, _state.Token, item.Id, form.ContentValue);
        item.Content = form.ContentValue;
        item.UpdatedAt = DateTimeOffset.UtcNow.ToString("o");
        _state.Save();
        _tray.ShowBalloonTip(1500, "eToe", "已保存速记", ToolTipIcon.Info);
    }

    private async Task ConvertInboxFromPanel(InboxItemBrief item)
    {
        if (string.IsNullOrEmpty(_state.Token)) return;
        var projectNames = new List<string>();
        try
        {
            var projects = await _api.GetProjectsAsync(_state.Server, _state.Token);
            projectNames = projects.Select(p => p.Name).ToList();
        }
        catch
        {
            // 网络异常时仍按无项目解析
        }
        var parsed = QuickParser.Parse(item.Content, DateTime.Today, projectNames);
        if (string.IsNullOrWhiteSpace(parsed.Title))
        {
            throw new Exception("速记内容为空，无法转为任务");
        }
        await AddQuickTaskAsync(parsed);
        await _api.DeleteInboxAsync(_state.Server, _state.Token, item.Id, hard: true);
        _state.InboxItems.RemoveAll(x => x.Id == item.Id);
        _state.Save();
        UpdateTrayText();
        _tray.ShowBalloonTip(1500, "eToe", $"已转为任务：{parsed.Title}", ToolTipIcon.Info);
    }

    private async Task EditTaskFromPanel(PlanItem item)
    {
        if (string.IsNullOrEmpty(_state.Token) || item.TaskId <= 0) return;
        _panel.HidePanel();
        var projects = new List<ProjectBrief>();
        try
        {
            projects = await _api.GetProjectsAsync(_state.Server, _state.Token);
        }
        catch
        {
            // 项目列表拉取失败时仍可编辑其余字段
        }
        using var form = new TaskEditorForm(_api, _state, item.TaskId, projects);
        if (form.ShowDialog() != DialogResult.OK) return;
        _tray.ShowBalloonTip(1500, "eToe", "已保存任务", ToolTipIcon.Info);
        await SyncThenRefreshPanelAsync();
    }

    private async Task EditInstanceFromPanel(PlanItem item)
    {
        if (string.IsNullOrEmpty(_state.Token) || item.InstanceId <= 0) return;
        _panel.HidePanel();
        using var form = new InstanceEditForm(item);
        var result = form.ShowDialog();
        if (form.SkipRequested || result == DialogResult.Abort)
        {
            await SkipInstanceFromPanel(item);
            return;
        }
        if (result != DialogResult.OK) return;
        if (!DateTime.TryParseExact(
                $"{form.DateValue} {form.TimeValue}",
                "yyyy-MM-dd HH:mm",
                CultureInfo.InvariantCulture,
                DateTimeStyles.None,
                out var local))
        {
            throw new Exception("日期或时间格式不对");
        }
        var offset = TimeZoneInfo.Local.GetUtcOffset(local);
        var dueAt = new DateTimeOffset(local, offset).ToUniversalTime();
        await _api.PatchInstanceAsync(
            _state.Server,
            _state.Token,
            item.InstanceId,
            form.DateValue,
            dueAt.ToString("o"));
        item.DueAt = dueAt;
        item.SnoozeUntil = null;
        item.MuteUntil = null;
        _state.Save();
        _tray.ShowBalloonTip(1500, "eToe", $"已改到 {form.DateValue} {form.TimeValue}", ToolTipIcon.Info);
        await SyncThenRefreshPanelAsync();
    }

    private async Task SkipInstanceFromPanel(PlanItem item)
    {
        if (string.IsNullOrEmpty(_state.Token) || item.InstanceId <= 0) return;
        await _api.SkipInstanceAsync(_state.Server, _state.Token, item.InstanceId);
        _state.Items.Remove(item);
        _state.Save();
        UpdateTrayText();
        _tray.ShowBalloonTip(1500, "eToe", "已跳过这次", ToolTipIcon.Info);
        await SyncThenRefreshPanelAsync();
    }

    private async Task DeleteTaskFromPanel(PlanItem item)
    {
        if (string.IsNullOrEmpty(_state.Token) || item.TaskId <= 0) return;
        var confirm = MessageBox.Show(
            $"删除任务「{item.Title}」？\n任务会进入回收站，可在网页回收站恢复。",
            "删除任务",
            MessageBoxButtons.OKCancel,
            MessageBoxIcon.Question,
            MessageBoxDefaultButton.Button2);
        if (confirm != DialogResult.OK) return;
        await _api.DeleteTaskAsync(_state.Server, _state.Token, item.TaskId);
        _state.Items.RemoveAll(x => x.TaskId == item.TaskId);
        _state.Save();
        UpdateTrayText();
        _tray.ShowBalloonTip(1500, "eToe", "已移到回收站", ToolTipIcon.Info);
        await SyncThenRefreshPanelAsync();
    }

    /// <summary>告诉服务端"刚响了一次"，否则它不知道今天还剩几次</summary>
    private async Task ReportRemindedAsync(long instanceId, string kind = "auto")
    {
        if (string.IsNullOrEmpty(_state.Token)) return;
        try
        {
            await _api.PostAsync(_state.Server, _state.Token, $"/instances/{instanceId}/reminded",
                $"{{\"kind\":\"{kind}\"}}");
            var item = _state.Items.FirstOrDefault(i => i.InstanceId == instanceId);
            if (item != null)
            {
                // 只有自动提醒占每日额度；推迟和催促只增加"已提醒次数"
                if (kind == "auto") item.RemindCount = Math.Min(item.RemindMax, item.RemindCount + 1);
                item.FireCount += 1;
            }
        }
        catch
        {
            // 记不上不影响本次提醒
        }
    }

    /// <summary>
    /// 补发窗口。刚过免打扰时要覆盖整个免打扰时段，
    /// 否则 23:00 的任务到 07:30 已经超过 6 小时，会被当成"太旧"直接丢掉。
    /// </summary>
    private int CatchupHours()
    {
        if (!_state.QuietEnabled) return 6;
        if (!TimeSpan.TryParse(_state.QuietTo, out var to)) return 6;
        var now = DateTimeOffset.Now;
        var since = now.TimeOfDay - to;
        var quietLen = TimeoutQuiet();
        if (since >= TimeSpan.Zero && since <= TimeSpan.FromHours(2))
        {
            return Math.Max(6, (int)Math.Ceiling(quietLen.TotalHours) + 1);
        }
        return 6;
    }

    private TimeSpan TimeoutQuiet()
    {
        if (!TimeSpan.TryParse(_state.QuietFrom, out var from)) return TimeSpan.FromHours(8);
        if (!TimeSpan.TryParse(_state.QuietTo, out var to)) return TimeSpan.FromHours(8);
        var len = to - from;
        return len > TimeSpan.Zero ? len : len + TimeSpan.FromDays(1);
    }
    private void CheckDue()    {
        if (string.IsNullOrEmpty(_state.Token)) return;
        if (!_state.Notify) return;
        var now = DateTimeOffset.Now;
        if (IsMuted(now)) return;
        if (InQuiet(now)) return;

        var due = new List<(PlanItem item, int offset, bool last, string slot, string kind)>();
        var pendingActions = PendingActions.Snapshot();

        foreach (var item in _state.Items)
        {
            // 离线队列里还有这条实例的操作：先按用户意图压住本地旧提醒
            var acts = pendingActions.Where(a => a.InstanceId == item.InstanceId).ToList();
            if (acts.Any(a => a.Kind != "snooze")) continue;
            var pendingSnoozes = acts.Where(a => a.Kind == "snooze").ToList();
            if (pendingSnoozes.Count > 0)
            {
                foreach (var sn in pendingSnoozes)
                {
                    var localUntil = sn.CreatedAt.AddMinutes(Math.Max(1, sn.Minutes));
                    if (localUntil > now) continue;
                    var localKey = $"localsnooze:{item.InstanceId}:{localUntil:yyyyMMddHHmm}";
                    if (_state.Fired.Contains(localKey)) continue;
                    _state.Fired.Add(localKey);
                    due.Add((item, 0, false, $"snooze:{localUntil.ToUnixTimeSeconds() / 60}", "snooze"));
                }
                continue; // 离线推迟生效前不跑旧的提前量/催促
            }
            // 今天不再提醒：这条今天不弹
            if (item.MuteUntil is DateTimeOffset mute && mute > now) continue;
            // 被推迟过的：推迟时刻再响一次（用户主动要的，不占提醒额度）
            var snoozeAt = DateTimeOffset.MinValue;
            if (item.SnoozeUntil is DateTimeOffset until)
            {
                snoozeAt = until;
                if (until <= now && until >= now.AddHours(-CatchupHours()))
                {
                    var snoozeKey = $"snooze:{item.InstanceId}:{until:yyyyMMddHHmm}";
                    if (!_state.Fired.Contains(snoozeKey))
                    {
                        _state.Fired.Add(snoozeKey);
                        due.Add((item, 0, false, $"snooze:{until.ToUnixTimeSeconds() / 60}", "snooze"));
                    }
                }
            }
            // 「每天最多响 N 次」在这里生效：按顺序最多触发 remaining 个尚未响过的档位。
            // 不能先 Take(remaining) 再过滤——已经响过的档位会占掉名额，导致后面的档位永远漏掉。
            var remaining = Math.Max(0, item.RemindMax - item.RemindCount);
            var firedNow = 0;
            var sortedOffsets = item.RemindOffsets.OrderBy(o => o).ToList();
            for (var idx = 0; idx < sortedOffsets.Count && firedNow < remaining; idx++)
            {
                var offset = sortedOffsets[idx];
                var at = item.DueAt.AddMinutes(offset);
                // 比推迟时刻还早的提醒已经被这次推迟取代了
                if (snoozeAt != DateTimeOffset.MinValue && at <= snoozeAt) continue;
                if (at > now) continue;
                if (at < now.AddHours(-CatchupHours())) continue; // 太旧的不补发
                var key = $"{item.InstanceId}:{offset}:{at:yyyyMMddHHmm}";
                if (_state.Fired.Contains(key)) continue;
                _state.Fired.Add(key);
                firedNow++;
                // 「最后一次」看的是每日提醒额度，不是提前量个数：只设了「到点」时额度还剩 2 次，不该标成最后一次
                var isLastAllowed = item.RemindCount + firedNow >= item.RemindMax;
                due.Add((item, offset, isLastAllowed, $"auto:{offset}", "auto"));
            }

            // 逾期催促：过点没做再追两次（默认 +30 / +90 分钟）。
            // 不占每日提醒额度，23:00 之后不再催
            if (_nudgeRule.Enabled)
            {
                var cutoff = DateTime.Today.AddHours(23);
                for (var k = 0; k < _nudgeRule.Offsets.Count; k++)
                {
                    var minutes = _nudgeRule.Offsets[k];
                    var at = item.DueAt.AddMinutes(minutes);
                    if (at > now) continue;
                    if (at < now.AddHours(-CatchupHours())) continue;
                    if (at >= cutoff) continue;
                    if (snoozeAt != DateTimeOffset.MinValue && at <= snoozeAt) continue;
                    var key = $"nudge:{item.InstanceId}:{minutes}:{at:yyyyMMddHHmm}";
                    if (_state.Fired.Contains(key)) continue;
                    _state.Fired.Add(key);
                    due.Add((item, NudgeBase + k, false, $"nudge:{NudgeBase + k}", "nudge"));
                }
            }
        }

        if (due.Count == 0) return;
        _state.Save();

        if (due.Count == 1)
        {
            ShowToast(due[0].item, due[0].offset, due[0].last, due[0].slot, due[0].kind);
        }
        else
        {
            // 睡眠/离线期间错过一堆：合并成一条，别连弹
            foreach (var d in due) _ = ReportRemindedAsync(d.item.InstanceId, d.kind);
            var first = due[0].item;
            new ToastContentBuilder()
                .AddArgument("action", "open")
                .AddText($"错过了 {due.Count} 条提醒")
                .AddText($"最近一条：{first.Title}")
                .AddButton(new ToastButton().SetContent("打开今日").AddArgument("action", "open"))
                .Show();
        }
    }

    private async void ShowToast(PlanItem item, int offset, bool last, string slot, string kind)
    {
        // 弹之前先核对并认领：别的设备可能已经完成/推迟/静音，或主设备已先响铃。
        // 网络不通时按原来的来（内部吞掉异常返回 true）
        if (!await _api.ClaimAndStillPendingAsync(_state.Server, _state.Token ?? "", item.InstanceId, slot))
        {
            // 调用方已经记过 Fired，这里直接跳过即可
            return;
        }
        // 确认要响之后才上报「已提醒一次」，避免被抑制时也记到服务端
        _ = ReportRemindedAsync(item.InstanceId, kind);
        var isNudge = offset >= NudgeBase;
        var nudgeMinutes = isNudge ? _nudgeRule.Offsets.ElementAtOrDefault(offset - NudgeBase) : 0;
        var title = isNudge
            ? $"还没完成：{item.Title}"
            : offset == 0
                ? item.Title
                : $"{Math.Abs(offset)} 分钟后：{item.Title}";
        var body = string.Join(
            " · ",
            new[] { item.ProjectName, item.RepeatLabel }.Where(s => !string.IsNullOrWhiteSpace(s))
        );
        if (isNudge)
        {
            body = $"已经过了 {nudgeMinutes} 分钟" + (string.IsNullOrWhiteSpace(body) ? "" : " · " + body);
        }
        if (last)
        {
            body = string.IsNullOrWhiteSpace(body) ? "今天是最后一次提醒" : body + " · 今天是最后一次提醒";
        }

        var builder = new ToastContentBuilder()
            .AddArgument("action", "open")
            .AddText(title)
            .AddText(body)
            .AddButton(
                new ToastButton()
                    .SetContent("完成")
                    .AddArgument("action", "done")
                    .AddArgument("id", item.InstanceId.ToString())
            );
        if (item.SnoozeCount >= 3)
        {
            // 推迟次数用完：第二个按钮直接改到明天
            builder.AddButton(
                new ToastButton()
                    .SetContent("改到明天")
                    .AddArgument("action", "tomorrow")
                    .AddArgument("id", item.InstanceId.ToString())
            );
        }
        else
        {
            // 直接列出多档推迟时长（最多 3 个）：点哪个就临时用哪个，不用改全局设置
            var options = _state.SnoozeOptions is { Count: > 0 }
                ? _state.SnoozeOptions
                : new List<int> { Math.Max(1, _state.SnoozeMinutes) };
            foreach (var minutes in options.Take(3))
            {
                builder.AddButton(
                    new ToastButton()
                        .SetContent($"{minutes} 分钟后")
                        .AddArgument("action", "snooze")
                        .AddArgument("id", item.InstanceId.ToString())
                        .AddArgument("minutes", minutes.ToString())
                );
            }
        }
        builder.AddButton(
            new ToastButton()
                .SetContent("今天不再")
                .AddArgument("action", "mute")
                .AddArgument("id", item.InstanceId.ToString())
        );
        var content = builder.GetToastContent();

        // 打上 tag：点完可以从通知中心精确移除这一条
        var toast = new Windows.UI.Notifications.ToastNotification(content.GetXml())
        {
            Tag = ToastHandler.ToastTag(item.InstanceId),
            Group = "etoe",
        };
        ToastNotificationManagerCompat.CreateToastNotifier().Show(toast);
    }

    private void OnToastActivated(ToastNotificationActivatedEventArgsCompat e)
    {
        _ = Task.Run(async () =>
        {
            await ToastHandler.HandleAsync(e.Argument);
            await SyncAsync();
        });
    }

    private void OnPowerModeChanged(object sender, PowerModeChangedEventArgs e)
    {
        if (e.Mode != PowerModes.Resume) return;
        _ = Task.Run(async () =>
        {
            await Task.Delay(3000); // 等网络恢复
            await SyncAsync();
            CheckDue();
        });
    }

    private void Quit()
    {
        _realtime.Stop();
        try { UnregisterHotKey(_invoker.Handle, HotkeyQuickAddId); } catch { }
        _timer.Stop();
        _hoverTimer.Stop();
        SystemEvents.PowerModeChanged -= OnPowerModeChanged;
        _panel.HidePanel();
        _panel.Dispose();
        _tray.Visible = false;
        _tray.Dispose();
        _invoker.Dispose();
        ExitThread();
    }
}

/// <summary>隐藏消息窗口：转发全局热键 WM_HOTKEY，同时当后台线程 BeginInvoke 的锚点</summary>
internal sealed class HotkeyControl : Control
{
    public event Action? HotkeyPressed;

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x0312)
        {
            HotkeyPressed?.Invoke();
            return;
        }
        base.WndProc(ref m);
    }
}

internal static class Autostart
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string Name = "eToe";

    public static bool IsEnabled()
    {
        using var key = Registry.CurrentUser.OpenSubKey(RunKey);
        return key?.GetValue(Name) != null;
    }

    public static void Set(bool on)
    {
        using var key = Registry.CurrentUser.OpenSubKey(RunKey, true);
        if (key == null) return;
        if (on) key.SetValue(Name, $"\"{Application.ExecutablePath}\"");
        else key.DeleteValue(Name, false);
    }
}
