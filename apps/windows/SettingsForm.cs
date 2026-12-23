using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

namespace EtEToe;

/// <summary>托盘 → 设置。</summary>
public sealed class SettingsForm : Form
{
    private readonly AppState _state;
    private readonly Api _api;
    private readonly Action _syncNow;

    private readonly Label _userValue = new() { AutoSize = true, Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold) };
    private readonly Label _serverValue = new() { AutoSize = true, ForeColor = Color.FromArgb(0x6B, 0x68, 0x60) };
    private readonly Label _lastSync = new() { AutoSize = true, ForeColor = Color.FromArgb(0x8B, 0x87, 0x7D) };

    private readonly CheckBox _notify = new() { Text = "弹窗提醒", AutoSize = true, Checked = true };
    private readonly CheckBox _quiet = new() { Text = "免打扰", AutoSize = true, Checked = true };
    private readonly CheckBox _quietFollow = new() { Text = "跟随网页设置", AutoSize = true, Checked = true };
    private readonly DateTimePicker _quietFrom = TimePicker();
    private readonly DateTimePicker _quietTo = TimePicker();

    private readonly Label _serverHint = new() { AutoSize = true, ForeColor = Color.FromArgb(0xA0, 0x9C, 0x92) };
    private readonly CheckBox _autostart = new() { Text = "开机自启", AutoSize = true };

    // 账号级提醒策略（与网页 / Android 同步，通过 /settings 读写）
    private readonly ComboBox _routing = new() { DropDownStyle = ComboBoxStyle.DropDownList, Width = 300 };
    private readonly FlowLayoutPanel _snoozePanel = new()
    {
        AutoSize = true,
        WrapContents = true,
        MaximumSize = new Size(350, 0),
        Margin = new Padding(0),
    };
    private readonly Dictionary<int, CheckBox> _snoozeBoxes = new();
    private readonly CheckBox _overdueNudge = new() { Text = "逾期催促（+30 / +90 分钟，23:00 后不催）", AutoSize = true };
    private readonly Label _policyStatus = new() { AutoSize = true, ForeColor = Color.FromArgb(0xA0, 0x9C, 0x92) };
    private AccountSettings? _accountSettings;

    public SettingsForm(AppState state, Api api, Action syncNow)
    {
        _state = state;
        _api = api;
        _syncNow = syncNow;

        Text = "eToe 设置";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        MinimizeBox = false;
        ClientSize = new Size(490, 680);
        Font = Ui.F(9f);
        BackColor = Ui.Bg;

        _serverValue.Text = state.Server;
        _userValue.Text = state.Username ?? "读取中…";
        _lastSync.Text = state.LastSync == default ? "还没同步过" : $"上次同步 {state.LastSync.ToLocalTime():MM-dd HH:mm}";

        _notify.Checked = state.Notify;
        _quiet.Checked = state.QuietEnabled;
        _quietFrom.Value = ParseTime(state.QuietFrom);
        _quietTo.Value = ParseTime(state.QuietTo);
        _quietFollow.Checked = state.UseServerQuiet;

        void SyncQuietEnabled()
        {
            // 跟随网页设置时，修改会保存到账号级免打扰；取消勾选则只在本机覆盖
            _quiet.Enabled = true;
            _quietFrom.Enabled = _quiet.Checked;
            _quietTo.Enabled = _quiet.Checked;
        }

        _quiet.CheckedChanged += (_, _) => SyncQuietEnabled();
        _quietFollow.CheckedChanged += (_, _) => SyncQuietEnabled();
        SyncQuietEnabled();

        // 同步周期统一由网页端决定，客户端不再暴露开关
        UpdateServerHint();
        _autostart.Checked = Autostart.IsEnabled();

        TableLayoutPanel MakeTable()
        {
            var t = new TableLayoutPanel
            {
                Location = new Point(0, 46),
                Size = new Size(ClientSize.Width, ClientSize.Height - 92),
                Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right | AnchorStyles.Bottom,
                ColumnCount = 2,
                AutoScroll = true,
                Padding = new Padding(18, 4, 12, 0),
                Visible = false,
            };
            t.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 92));
            t.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            return t;
        }
        var reminderTable = MakeTable();
        var accountTable = MakeTable();
        var connectionTable = MakeTable();
        var helpTable = MakeTable();
        var tableList = new[] { reminderTable, accountTable, connectionTable, helpTable };

        var tabBar = new FlowLayoutPanel
        {
            Location = new Point(0, 0),
            Size = new Size(ClientSize.Width, 44),
            Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right,
            FlowDirection = FlowDirection.LeftToRight,
            Padding = new Padding(14, 8, 12, 4),
            BackColor = Ui.Bg,
        };
        var tabButtons = new List<Button>();
        void ShowTab(int index)
        {
            for (var i = 0; i < tableList.Length; i++) tableList[i].Visible = i == index;
            for (var i = 0; i < tabButtons.Count; i++)
            {
                tabButtons[i].BackColor = i == index ? Ui.AccentWeak : Ui.Card;
                tabButtons[i].ForeColor = i == index ? Ui.Accent : Ui.Muted;
                tabButtons[i].Font = Ui.F(9f, i == index);
            }
        }
        foreach (var (label, idx) in new[] { ("提醒", 0), ("账号与提醒策略", 1), ("连接与启动", 2), ("帮助与更新", 3) })
        {
            var idxLocal = idx;
            var tab = new Button
            {
                Text = label,
                AutoSize = true,
                Height = 32,
                FlatStyle = FlatStyle.Flat,
                Margin = new Padding(0, 0, 6, 0),
                Padding = new Padding(8, 0, 8, 0),
                Cursor = Cursors.Hand,
                BackColor = Ui.Card,
                ForeColor = Ui.Muted,
                Font = Ui.F(9f),
            };
            tab.FlatAppearance.BorderSize = 0;
            tab.Click += (_, _) => ShowTab(idxLocal);
            tabButtons.Add(tab);
            tabBar.Controls.Add(tab);
        }

        var buttons = new FlowLayoutPanel
        {
            Location = new Point(0, ClientSize.Height - 46),
            Size = new Size(ClientSize.Width, 46),
            Anchor = AnchorStyles.Left | AnchorStyles.Right | AnchorStyles.Bottom,
            FlowDirection = FlowDirection.RightToLeft,
            Padding = new Padding(0, 8, 18, 0),
            BackColor = Ui.Bg,
        };
        var save = new UiButton("保存", UiButtonKind.Primary) { Width = 94, Height = 34 };
        var cancel = new UiButton("取消", UiButtonKind.Secondary) { Width = 88, Height = 34, DialogResult = DialogResult.Cancel };
        save.Click += async (_, _) => await SaveAsync(save);
        buttons.Controls.Add(save);
        buttons.Controls.Add(cancel);
        Controls.Add(tabBar);
        foreach (var t in tableList) Controls.Add(t);
        Controls.Add(buttons);
        ShowTab(0);

        AcceptButton = save;
        CancelButton = cancel;

        // ---------- 账号 ----------
        Section(accountTable, "账号");
        Row(accountTable, "用户名", _userValue);
        Row(accountTable, "服务器", _serverValue);
        var logout = new Button { Text = "退出登录", AutoSize = true, Height = 28 };
        logout.Click += (_, _) =>
        {
            if (MessageBox.Show(this, "退出后需要重新输入密码才能收提醒。", "退出登录", MessageBoxButtons.OKCancel, MessageBoxIcon.Question)
                != DialogResult.OK) return;
            DialogResult = DialogResult.Retry; // Retry 约定为"退出登录"
            Close();
        };
        Row(accountTable, "", logout);

        // ---------- 提醒 ----------
        Section(reminderTable, "提醒");
        Row(reminderTable, "", _notify);

        Row(reminderTable, "", _quietFollow);
        Hint(reminderTable, "勾选时，下面的免打扰修改会保存到账号（与网页同步）；取消勾选只在本机覆盖，不改账号设置");

        var quietRow = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = new Padding(0, 3, 0, 3) };
        quietRow.Controls.Add(_quiet);
        quietRow.Controls.Add(new Label { Text = "", Width = 6, AutoSize = false, Height = 20 });
        quietRow.Controls.Add(_quietFrom);
        quietRow.Controls.Add(new Label { Text = "至", AutoSize = true, Margin = new Padding(8, 6, 8, 0) });
        quietRow.Controls.Add(_quietTo);
        Row(reminderTable, "", quietRow);
        Hint(reminderTable, "免打扰期间到点的提醒会压后，解除后合并成一条");

        // ---------- 账号提醒策略 ----------
        Section(accountTable, "账号提醒策略");
        Hint(accountTable, "以下设置保存到账号，网页 / Android / Windows 都会按它执行（需要联网）");
        _routing.Items.AddRange(new object[] { "全部设备都响", "主设备优先（主设备离线自动补位）" });
        _routing.SelectedIndex = 0;
        Row(accountTable, "多端提醒路由", _routing);
        Hint(accountTable, "主设备优先需先在网页「设置 → 设备」里指定主设备；未指定时等同全部设备");
        foreach (var minutes in new[] { 5, 10, 30, 60, 120 })
        {
            var cb = new CheckBox
            {
                Text = $"{minutes} 分钟",
                AutoSize = true,
                Tag = minutes,
                Margin = new Padding(0, 0, 10, 3),
            };
            _snoozeBoxes[minutes] = cb;
            _snoozePanel.Controls.Add(cb);
        }
        Row(accountTable, "推迟档位", _snoozePanel);
        Hint(accountTable, "最多勾选 3 档，最短的一档为默认推迟时长；Windows Toast 会直接列出各档按钮");
        Row(accountTable, "", _overdueNudge);
        Row(accountTable, "", _policyStatus);

        // ---------- 同步 ----------
        Section(connectionTable, "同步");
        Hint(connectionTable, "平时靠长连接实时更新（改动基本立刻可见），下面只是断线时的兜底周期。");
        Row(connectionTable, "", _serverHint);
        Row(connectionTable, "", _lastSync);
        var syncNowBtn = new Button { Text = "立即同步", AutoSize = true, Height = 28 };
        syncNowBtn.Click += (_, _) =>
        {
            _syncNow();
            _lastSync.Text = "同步中…";
        };
        Row(connectionTable, "", syncNowBtn);

        // ---------- 启动 ----------
        Section(connectionTable, "启动");
        Row(connectionTable, "", _autostart);

        // ---------- 关于 ----------
        Section(helpTable, "关于");
        Hint(helpTable, "eToe Windows 客户端 · 提醒在本地触发，断网也能响");
        Hint(helpTable, "开源许可：GPL-3.0-only（GNU GPL v3），完整文本见项目根目录 LICENSE");
        Row(helpTable, "", new Label
        {
            Text = $"版本 {typeof(SettingsForm).Assembly.GetName().Version?.ToString(3) ?? "0.1.0"}",
            AutoSize = true,
            ForeColor = Color.FromArgb(0xA0, 0x9C, 0x92),
        });
        Section(helpTable, "完整功能");
        Hint(helpTable, "主窗口已支持今日、日程/时间块、收集箱、目标、专注、统计与复盘、回收站、导出导入备份、API 令牌与出站 Webhook。");
        Hint(helpTable, "外部日历订阅、CalDAV、管理员后台等高级功能仍可在网页版管理。");
        var openWeb = new Button { Text = "打开网页版", AutoSize = true, Height = 28 };
        openWeb.Click += (_, _) => ToastHandler.OpenToday(_state.Server);
        Row(helpTable, "", openWeb);
        Hint(helpTable, "托盘悬浮面板支持今日清单、快记、收集箱速记编辑与转任务；双击托盘图标打开完整主窗口。");

        Load += async (_, _) =>
        {
            await LoadUserAsync();
            await LoadAccountSettingsAsync();
        };
    }

    private async Task LoadAccountSettingsAsync()
    {
        if (string.IsNullOrEmpty(_state.Token))
        {
            _routing.SelectedIndex = 0;
            _snoozeBoxes[10].Checked = true;
            _overdueNudge.Checked = true;
            _policyStatus.Text = "登录后读取账号提醒设置";
            return;
        }
        try
        {
            var settings = await _api.GetSettingsAsync(_state.Server, _state.Token);
            _accountSettings = settings;
            _routing.SelectedIndex = settings.ReminderRouting == "primary" ? 1 : 0;
            var options = settings.SnoozeOptions is { Count: > 0 } ? settings.SnoozeOptions : new List<int> { 10, 30, 60 };
            foreach (var pair in _snoozeBoxes) pair.Value.Checked = options.Contains(pair.Key);
            if (!_snoozeBoxes.Values.Any(cb => cb.Checked)) _snoozeBoxes[10].Checked = true;
            _overdueNudge.Checked = settings.OverdueNudge?.Enabled ?? true;
            if (_quietFollow.Checked && settings.QuietHours != null)
            {
                _quiet.Checked = settings.QuietHours.Enabled;
                _quietFrom.Value = ParseTime(settings.QuietHours.From);
                _quietTo.Value = ParseTime(settings.QuietHours.To);
            }
            _policyStatus.Text = "已读取账号提醒设置";
        }
        catch (Exception ex)
        {
            _policyStatus.Text = "读取账号设置失败：" + ex.Message;
            if (!_snoozeBoxes.Values.Any(cb => cb.Checked)) _snoozeBoxes[10].Checked = true;
        }
    }

    private async Task SaveAsync(Button saveButton)
    {
        var selected = _snoozeBoxes.Where(pair => pair.Value.Checked).Select(pair => pair.Key).OrderBy(x => x).ToList();
        if (selected.Count == 0)
        {
            MessageBox.Show(this, "至少保留一档推迟时长", "设置", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        if (selected.Count > 3)
        {
            MessageBox.Show(this, "推迟档位最多选择 3 档", "设置", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        saveButton.Enabled = false;
        try
        {
            if (!string.IsNullOrEmpty(_state.Token))
            {
                _policyStatus.Text = "正在保存账号设置…";
                var payload = new Dictionary<string, object?>
                {
                    ["reminderRouting"] = _routing.SelectedIndex == 1 ? "primary" : "all",
                    ["snoozeOptions"] = selected,
                    ["overdueNudge"] = new Dictionary<string, object?>
                    {
                        ["enabled"] = _overdueNudge.Checked,
                        ["offsets"] = new[] { 30, 90 },
                    },
                };
                if (_quietFollow.Checked)
                {
                    payload["quietHours"] = new Dictionary<string, object?>
                    {
                        ["enabled"] = _quiet.Checked,
                        ["from"] = _quietFrom.Value.ToString("HH:mm"),
                        ["to"] = _quietTo.Value.ToString("HH:mm"),
                    };
                }
                var saved = await _api.PatchSettingsAsync(_state.Server, _state.Token, payload);
                _accountSettings = saved;
                if (_quietFollow.Checked && saved.QuietHours != null)
                {
                    _state.QuietEnabled = saved.QuietHours.Enabled;
                    _state.QuietFrom = saved.QuietHours.From;
                    _state.QuietTo = saved.QuietHours.To;
                }
                if (saved.SnoozeOptions is { Count: > 0 })
                {
                    _state.SnoozeOptions = saved.SnoozeOptions.OrderBy(x => x).Take(3).ToList();
                    _state.SnoozeMinutes = _state.SnoozeOptions[0];
                }
                _policyStatus.Text = "账号设置已保存";
            }
            Apply();
            DialogResult = DialogResult.OK;
            Close();
        }
        catch (Exception ex)
        {
            _policyStatus.Text = "";
            MessageBox.Show(this, "保存账号设置失败：" + ex.Message, "设置", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        finally
        {
            saveButton.Enabled = true;
        }
    }

    private async Task LoadUserAsync()
    {
        if (string.IsNullOrEmpty(_state.Token)) return;
        try
        {
            var (name, role) = await _api.MeAsync(_state.Server, _state.Token!);
            _userValue.Text = role == "admin" ? $"{name}（管理员）" : name;
            _state.Username = name;
            _state.Role = role;
            _state.Save();
        }
        catch
        {
            _userValue.Text = _state.Username ?? "（读取失败）";
        }
    }

    private void UpdateServerHint()
    {
        _serverHint.Text = $"断线兜底：每 {_state.ServerSyncMinutes} 分钟拉一次（网页端统一设置）";
    }

    /// <summary>把界面上的选择写回 state</summary>
    public void Apply()
    {
        _state.Notify = _notify.Checked;
        _state.UseServerQuiet = _quietFollow.Checked;
        // 跟随服务端时不写回本地时段，免得下次同步前用旧值判断
        if (!_quietFollow.Checked)
        {
            _state.QuietEnabled = _quiet.Checked;
            _state.QuietFrom = _quietFrom.Value.ToString("HH:mm");
            _state.QuietTo = _quietTo.Value.ToString("HH:mm");
        }
        // 同步周期统一跟网页端走，客户端不再保留自定义
        _state.UseServerSync = true;
        _state.Save();

        Autostart.Set(_autostart.Checked);
    }

    private static void Section(TableLayoutPanel table, string text)
    {
        int r = table.RowCount++;
        table.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        var label = new Label
        {
            Text = text,
            AutoSize = true,
            Font = Ui.F(8.5f, true),
            ForeColor = Ui.Muted,
            Margin = new Padding(0, 16, 0, 6),
        };
        table.Controls.Add(label, 0, r);
        table.SetColumnSpan(label, 2);
    }

    private static void Row(TableLayoutPanel table, string label, Control control)
    {
        int r = table.RowCount++;
        table.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        table.Controls.Add(new Label
        {
            Text = label,
            AutoSize = true,
            Margin = new Padding(0, 7, 8, 4),
            ForeColor = Color.FromArgb(0x57, 0x54, 0x4C),
        }, 0, r);
        control.Margin = new Padding(0, 5, 0, 4);
        table.Controls.Add(control, 1, r);
    }

    private static void Hint(TableLayoutPanel table, string text)
    {
        int r = table.RowCount++;
        table.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        var label = new Label
        {
            Text = text,
            AutoSize = true,
            ForeColor = Ui.Faint,
            Margin = new Padding(0, 0, 0, 6),
        };
        table.Controls.Add(label, 0, r);
        table.SetColumnSpan(label, 2);
    }

    private static DateTimePicker TimePicker() => new()
    {
        Format = DateTimePickerFormat.Custom,
        CustomFormat = "HH:mm",
        ShowUpDown = true,
        Width = 78,
        Value = DateTime.Today.AddHours(8),
    };

    private static DateTime ParseTime(string hhmm) =>
        TimeSpan.TryParse(hhmm, out var t) ? DateTime.Today.Add(t) : DateTime.Today.AddHours(8);
}
