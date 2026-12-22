using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>Windows 完整主窗口：今日 / 日程 / 收集箱 / 目标 / 专注 / 复盘 / 回收站 / 设置。</summary>
public sealed partial class MainForm : Form
{
    private const int CardW = 876;
    private readonly AppState _state;
    private readonly Api _api;
    private readonly Action _syncNow;
    private readonly Panel _main;
    private readonly FlowLayoutPanel _stack;
    private readonly Label _titleLabel;
    private readonly Label _subtitleLabel;
    private readonly Label _toast;
    private readonly System.Windows.Forms.Timer _toastTimer;
    private readonly FlowLayoutPanel _navHost;
    private readonly Dictionary<string, UiButton> _navButtons = new();
    private readonly List<UiButton> _navAll = new();
    private string _page = "today";
    private readonly bool _preview;
    private int _navSeq;
    private JsonNode? _boot;
    public string LastPageError { get; private set; } = "";

    public async Task GotoPageForSmokeAsync(string page)
    {
        await NavigateAsync(page);
        await Task.Delay(120);
        Application.DoEvents();
    }
    private string _selectedDate = Jx.Today;
    private JsonNode? _calendarCache;
    private string _calendarFrom = "";

    public MainForm(AppState state, Api api, Action syncNow, bool preview = false)
    {
        _state = state;
        _api = api;
        _syncNow = syncNow;
        _preview = preview;

        Text = "eToe · 自托管个人执行与时间管理";
        Ui.ApplyForm(this);
        AutoScaleMode = AutoScaleMode.None;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(1160, 790);
        MinimumSize = new Size(1160, 790);
        BackColor = Ui.Bg;
        DoubleBuffered = true;
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

        // ---------- 侧栏 ----------
        var sidebar = new Panel { Dock = DockStyle.Left, Width = 224, BackColor = Ui.Sidebar };
        sidebar.Paint += (_, e) =>
        {
            using var pen = new Pen(Ui.LineSoft);
            e.Graphics.DrawLine(pen, sidebar.Width - 1, 0, sidebar.Width - 1, sidebar.Height);
        };
        var brand = new Panel { BackColor = Ui.Sidebar };
        brand.Paint += (_, e) =>
        {
            var g = e.Graphics;
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            Ui.FillRounded(g, Ui.Accent, new Rectangle(18, 21, 34, 34), 10);
            TextRenderer.DrawText(g, "e", Ui.F(16f, true), new Rectangle(18, 21, 34, 34), Color.White,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            TextRenderer.DrawText(g, "eToe", Ui.F(14f, true), new Point(62, 22), Ui.Ink);
            TextRenderer.DrawText(g, "自托管时间管理", Ui.F(8.5f), new Point(62, 44), Ui.Muted);
        };
        sidebar.Controls.Add(brand);

        var foot = new Panel { BackColor = Ui.Sidebar };
        var webBtn = new UiButton("打开网页版", UiButtonKind.Ghost) { LeftAlign = true, Location = new Point(14, 18), Width = 196, Height = 36 };
        webBtn.Click += (_, _) => ToastHandler.OpenToday(_state.Server);
        var version = typeof(MainForm).Assembly.GetName().Version?.ToString(3) ?? "0.1.0";
        var verLabel = new Label { Text = "Windows 客户端 v" + version, AutoSize = true, Font = Ui.F(8f), ForeColor = Ui.Faint, BackColor = Ui.Sidebar, Location = new Point(20, 70) };
        foot.Controls.Add(webBtn);
        foot.Controls.Add(verLabel);

        _navHost = new FlowLayoutPanel
        {
            FlowDirection = FlowDirection.TopDown,
            WrapContents = false,
            AutoScroll = false,
            BackColor = Ui.Sidebar,
            Padding = new Padding(14, 4, 14, 8),
        };
        AddNavGroup("工作台");
        AddNav("today", "今日");
        AddNav("schedule", "日程");
        AddNav("inbox", "收集箱");
        AddNavGroup("组织");
        AddNav("views", "保存视图");
        AddNav("templates", "模板");
        AddNav("projects", "项目与标签");
        AddNavGroup("回顾");
        AddNav("goals", "目标");
        AddNav("focus", "专注");
        AddNav("review", "统计与复盘");
        AddNavGroup("数据");
        AddNav("trash", "回收站");
        AddNav("settings", "设置");
        brand.SetBounds(0, 0, 224, 78);
        foot.SetBounds(0, 680, 224, 110);
        _navHost.SetBounds(0, 78, 224, 602);
        sidebar.Resize += (_, _) =>
        {
            foot.SetBounds(0, Math.Max(78, sidebar.Height - 110), sidebar.Width, 110);
            _navHost.SetBounds(0, 78, sidebar.Width, Math.Max(40, sidebar.Height - 188));
        };
        sidebar.Controls.Add(brand);
        sidebar.Controls.Add(_navHost);
        sidebar.Controls.Add(foot);
        Controls.Add(sidebar);

        // ---------- 主区域 ----------
        _main = new Panel { Dock = DockStyle.Fill, BackColor = Ui.Bg };
        var topbar = new Panel { Location = new Point(0, 0), Size = new Size(936, 72), BackColor = Ui.Bg, Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right };
        topbar.Paint += (_, e) =>
        {
            using var pen = new Pen(Ui.LineSoft);
            e.Graphics.DrawLine(pen, 0, topbar.Height - 1, topbar.Width, topbar.Height - 1);
        };
        _titleLabel = Ui.Label("今日", 15.5f, Ui.Ink, true);
        _titleLabel.Location = new Point(22, 14);
        _subtitleLabel = Ui.Label("", 8.5f, Ui.Muted);
        _subtitleLabel.Location = new Point(22, 42);
        topbar.Controls.Add(_titleLabel);
        topbar.Controls.Add(_subtitleLabel);

        var actions = new FlowLayoutPanel
        {
            Dock = DockStyle.Right,
            Width = 344,
            FlowDirection = FlowDirection.RightToLeft,
            WrapContents = false,
            BackColor = Ui.Bg,
            Padding = new Padding(0, 17, 18, 0),
        };
        var quickBtn = new UiButton("＋ 快速记一条", UiButtonKind.Primary) { Width = 128, Height = 38, Margin = new Padding(8, 0, 0, 0) };
        quickBtn.Click += async (_, _) => await OpenQuickAddAsync();
        var newBtn = new UiButton("新建任务", UiButtonKind.Secondary) { Width = 96, Height = 38, Margin = new Padding(8, 0, 0, 0) };
        newBtn.Click += async (_, _) => await OpenTaskEditorAsync(null);
        var refreshBtn = new UiButton("刷新", UiButtonKind.Ghost) { Width = 70, Height = 38, Margin = new Padding(4, 0, 0, 0) };
        refreshBtn.Click += async (_, _) => await RefreshPageAsync();
        actions.Controls.Add(quickBtn);
        actions.Controls.Add(newBtn);
        actions.Controls.Add(refreshBtn);
        topbar.Controls.Add(actions);

        _searchBox = new UiTextBox("搜索任务、实例…   Enter") { Location = new Point(330, 17), Width = 248, Height = 38 };
        _searchBox.Inner.KeyDown += async (_, e) =>
        {
            if (e.KeyCode != Keys.Enter) return;
            e.SuppressKeyPress = true;
            _searchQuery = _searchBox.Value.Trim();
            if (_searchQuery.Length == 0) return;
            await NavigateAsync("search");
        };
        topbar.Controls.Add(_searchBox);
        _main.Controls.Add(topbar);

        _stack = new FlowLayoutPanel
        {
            Location = new Point(0, 72),
            Width = 936,
            AutoScroll = true,
            FlowDirection = FlowDirection.TopDown,
            WrapContents = false,
            BackColor = Ui.Bg,
            Padding = new Padding(16, 10, 16, 24),
            Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right,
        };
        _stack.Size = new Size(_main.ClientSize.Width, _main.ClientSize.Height - 72);
        _main.Resize += (_, _) => _stack.Size = new Size(_main.ClientSize.Width, Math.Max(120, _main.ClientSize.Height - 72));
        _main.Controls.Add(topbar);
        _main.Controls.Add(_stack);
        Controls.Add(_main);
        _main.BringToFront();
        topbar.BringToFront();

        _toast = new Label
        {
            AutoSize = true,
            Visible = false,
            BackColor = Color.FromArgb(0x24, 0x23, 0x1F),
            ForeColor = Color.White,
            Font = Ui.F(9.5f),
            Padding = new Padding(16, 9, 16, 9),
        };
        _main.Controls.Add(_toast);
        _toast.BringToFront();
        _toastTimer = new System.Windows.Forms.Timer { Interval = 2600 };
        _toastTimer.Tick += (_, _) => { _toastTimer.Stop(); _toast.Visible = false; };

        if (_preview) Shown += async (_, _) => { _titleLabel.Text = "今日"; MarkNav(); await RefreshPageAsync(); };
        else Shown += async (_, _) => await NavigateAsync("today");
        FormClosed += (_, _) => _toastTimer.Dispose();
    }

    private void EnsurePreviewBoot()
    {
        var today = Jx.Today;
        var j = $$"""
        {
          "today": "{{today}}",
          "user": { "username": "etoe", "role": "admin", "timezone": "Asia/Shanghai" },
          "settings": {},
          "projects": [ { "id": 1, "name": "产品设计", "color": "#3B6FD4" }, { "id": 2, "name": "个人成长", "color": "#7C5CD6" } ],
          "tasks": [
            { "id": 1, "title": "完成发布说明", "projectId": 1, "priority": 2, "kind": "once", "status": "active", "dueTime": "14:00", "estimateMinutes": 45 },
            { "id": 2, "title": "预约牙医复诊", "projectId": 2, "priority": 1, "kind": "once", "status": "active", "remindAt": "09:00" },
            { "id": 3, "title": "背 20 个单词", "projectId": 2, "priority": 1, "kind": "recurring", "status": "active", "dueTime": "08:00", "rrule": { "type": "daily", "interval": 1 } },
            { "id": 4, "title": "整理上周复盘", "projectId": 1, "priority": 1, "kind": "once", "status": "active", "dueTime": "10:00" }
          ],
          "instances": { "today": "{{today}}", "items": [
            { "id": 11, "taskId": 4, "title": "整理上周复盘", "dueDate": "{{Jx.DateKey(DateTime.Today.AddDays(-1))}}", "dueAt": "{{Jx.DateKey(DateTime.Today.AddDays(-1))}}T02:00:00.000Z", "status": "pending" },
            { "id": 12, "taskId": 1, "title": "完成发布说明", "dueDate": "{{today}}", "dueAt": "{{today}}T06:00:00.000Z", "status": "pending" },
            { "id": 13, "taskId": 2, "title": "预约牙医复诊", "dueDate": "{{today}}", "dueAt": "{{today}}T01:00:00.000Z", "status": "pending" },
            { "id": 14, "taskId": 3, "title": "背 20 个单词", "dueDate": "{{today}}", "dueAt": "{{today}}T00:00:00.000Z", "status": "done" }
          ] },
          "inbox": [], "goals": [], "trashCount": 2
        }
        """;
        _boot = JsonNode.Parse(j);
    }

    private void AddNavGroup(string title)
    {
        var lbl = new Label
        {
            Text = title,
            AutoSize = false,
            Width = 196,
            Height = 26,
            Font = Ui.F(8.5f, true),
            ForeColor = Ui.Faint,
            BackColor = Ui.Sidebar,
            Padding = new Padding(8, 8, 0, 0),
            Margin = new Padding(0, 8, 0, 2),
        };
        _navHost.Controls.Add(lbl);
    }

    private void AddNav(string key, string label)
    {
        var btn = new UiButton(label, UiButtonKind.Ghost)
        {
            Width = 196,
            Height = 38,
            LeftAlign = true,
            Margin = new Padding(0, 1, 0, 1),
            Radius = 10,
            Font = Ui.F(10f),
        };
        btn.Click += async (_, _) => await NavigateAsync(key);
        _navButtons[key] = btn;
        _navAll.Add(btn);
        _navHost.Controls.Add(btn);
    }

    private void MarkNav()
    {
        var navKey = _page == "view" ? "views" : _page;
        foreach (var (key, btn) in _navButtons)
        {
            var on = key == navKey;
            btn.Selected = on;
            btn.Font = Ui.F(10f, on);
            btn.Invalidate();
        }
    }

    private void Toast(string text, bool error = false)
    {
        _toast.Text = text;
        _toast.BackColor = error ? Color.FromArgb(0x8E, 0x24, 0x1B) : Color.FromArgb(0x24, 0x23, 0x1F);
        _toast.Location = new Point(Math.Max(12, (_main.ClientSize.Width - _toast.PreferredWidth) / 2), _main.ClientSize.Height - 48);
        _toast.Visible = true;
        _toast.BringToFront();
        _toastTimer.Stop();
        _toastTimer.Start();
    }

    private async Task NavigateAsync(string page)
    {
        _page = page;
        MarkNav();
        var titles = new Dictionary<string, (string, string)>
        {
            ["today"] = ("今日", "今天最重要的事，先完成一件"),
            ["schedule"] = ("日程", "时间块与每日安排"),
            ["inbox"] = ("收集箱", "先记下，再整理"),
            ["goals"] = ("目标", "追踪进度与截止日期"),
            ["focus"] = ("专注", "番茄钟与正计时"),
            ["review"] = ("统计与复盘", "趋势、投入与周期回顾"),
            ["trash"] = ("回收站", "恢复误删内容或彻底清理"),
            ["settings"] = ("设置", "账号、通知、备份与高级管理"),
            ["projects"] = ("项目与标签", "整理项目与标签"),
            ["views"] = ("保存视图", "把常用筛选保存为视图"),
            ["templates"] = ("模板", "复用常用任务"),
            ["search"] = ("搜索", "搜索任务与历史实例"),
        };
        if (page == "view" && _activeView != null)
        {
            _titleLabel.Text = "视图 · " + Jx.S(_activeView, "name", "保存视图");
            _subtitleLabel.Text = "按保存的筛选条件匹配任务";
        }
        else if (titles.TryGetValue(page, out var t))
        {
            _titleLabel.Text = t.Item1;
            _subtitleLabel.Text = t.Item2;
        }
        await RefreshPageAsync();
    }

    private async Task RefreshPageAsync()
    {
        var seq = ++_navSeq;
        LastPageError = "";
        _stack.SuspendLayout();
        _focusTimeLabel = null;
        _focusStatusLabel = null;
        _focusTaskCombo = null;
        _focusTargetCombo = null;
        foreach (Control c in _stack.Controls.Cast<Control>().ToList())
        {
            _stack.Controls.Remove(c);
            c.Dispose();
        }
        _stack.ResumeLayout();
        if (string.IsNullOrEmpty(_state.Token) && !_preview)
        {
            AddInfoCard("还没有登录", "请先在托盘图标右键菜单中重新登录。");
            return;
        }
        var loading = new Label { Text = "加载中…", AutoSize = true, Font = Ui.F(9.5f), ForeColor = Ui.Faint, Margin = new Padding(12, 24, 0, 0) };
        _stack.Controls.Add(loading);
        try
        {
            switch (_page)
            {
                case "today": await LoadTodayAsync(seq); break;
                case "schedule": await LoadScheduleAsync(seq); break;
                case "inbox": await LoadInboxAsync(seq); break;
                case "goals": await LoadGoalsAsync(seq); break;
                case "focus": await LoadFocusAsync(seq); break;
                case "review": await LoadReviewAsync(seq); break;
                case "trash": await LoadTrashAsync(seq); break;
                case "settings": await LoadSettingsAsync(seq); break;
                case "projects": await LoadProjectsAsync(seq); break;
                case "views": await LoadViewsAsync(seq); break;
                case "view": await LoadViewDetailAsync(seq); break;
                case "templates": await LoadTemplatesAsync(seq); break;
                case "search": await LoadSearchAsync(seq); break;
            }
        }
        catch (Exception ex)
        {
            if (seq != _navSeq || IsDisposed) return;
            LastPageError = ex.ToString();
            _stack.Controls.Clear();
            var card = NewCard(104);
            var msg = Ui.Label("加载失败：" + ex.Message, 9.5f, Ui.Danger);
            msg.Location = new Point(18, 20);
            msg.MaximumSize = new Size(CardW - 40, 0);
            var retry = new UiButton("重试", UiButtonKind.Soft) { Location = new Point(18, 58), Width = 76, Height = 32 };
            retry.Click += async (_, _) => await RefreshPageAsync();
            card.Controls.Add(msg);
            card.Controls.Add(retry);
            _stack.Controls.Add(card);
        }
    }

    private async Task ReloadTodayDataAsync()
    {
        _boot = await _api.GetNodeAsync(_state.Server, _state.Token ?? "", "/bootstrap");
    }

    private UiCard NewCard(int height = 0, int marginBottom = 12)
    {
        var card = new UiCard
        {
            Width = CardW,
            Margin = new Padding(0, 0, 0, marginBottom),
            Padding = new Padding(0),
            Radius = 18,
        };
        if (height > 0) card.Height = height;
        return card;
    }

    private void AddInfoCard(string title, string body)
    {
        var card = NewCard(92);
        var t = Ui.Label(title, 10.5f, Ui.Ink, true);
        t.Location = new Point(18, 16);
        var b = Ui.Label(body, 9f, Ui.Muted);
        b.Location = new Point(18, 44);
        b.MaximumSize = new Size(CardW - 40, 0);
        card.Controls.Add(t);
        card.Controls.Add(b);
        _stack.Controls.Add(card);
    }

    private Label SectionLabel(string title, Color? color = null)
        => new()
        {
            Text = title,
            AutoSize = true,
            Font = Ui.F(9f, true),
            ForeColor = color ?? Ui.Muted,
            BackColor = Ui.Bg,
            Margin = new Padding(6, 8, 0, 6),
        };

    private UiCard RowsCard(IEnumerable<Control> rows, int rowHeight = 58)
    {
        var list = rows.ToList();
        const int inset = 3;
        var card = NewCard(list.Count * rowHeight + inset * 2 + 2);
        for (var i = 0; i < list.Count; i++)
        {
            var row = list[i];
            var last = i == list.Count - 1;
            switch (row)
            {
                case UiItem item: item.ShowSeparator = !last; break;
                case ScheduleBlockRow block: block.ShowSeparator = !last; break;
                case InboxRowControl inbox: inbox.ShowSeparator = !last; break;
                case TrashRowControl trash: trash.ShowSeparator = !last; break;
                case ExternalEventRow ext: ext.ShowSeparator = !last; break;
            }
            row.Location = new Point(inset, inset + i * rowHeight);
            row.Width = CardW - inset * 2;
            row.Height = rowHeight;
            row.Anchor = AnchorStyles.Top | AnchorStyles.Left | AnchorStyles.Right;
            card.Controls.Add(row);
        }
        return card;
    }

    private UiCard EmptyCard(string text)
    {
        var card = NewCard(78);
        var lbl = Ui.Label(text, 9f, Ui.Faint);
        lbl.AutoSize = false;
        lbl.Dock = DockStyle.Fill;
        lbl.TextAlign = ContentAlignment.MiddleCenter;
        card.Controls.Add(lbl);
        return card;
    }

    private List<ProjectBrief> ProjectsFromBoot()
    {
        var list = new List<ProjectBrief>();
        foreach (var p in Jx.A(_boot, "projects"))
        {
            if (p == null) continue;
            list.Add(new ProjectBrief { Id = Jx.L(p, "id"), Name = Jx.S(p, "name", "项目") });
        }
        return list;
    }

    private async Task OpenTaskEditorAsync(long? taskId)
    {
        if (string.IsNullOrEmpty(_state.Token)) return;
        if (_boot == null)
        {
            try { await ReloadTodayDataAsync(); } catch { }
        }
        using var form = new TaskEditorForm(_api, _state, taskId, ProjectsFromBoot());
        if (form.ShowDialog(this) == DialogResult.OK)
        {
            Toast(taskId == null ? "已创建任务" : "已保存任务");
            _syncNow();
            await RefreshPageAsync();
        }
    }

    private async Task OpenQuickAddAsync()
    {
        if (string.IsNullOrEmpty(_state.Token)) return;
        var projectNames = new List<string>();
        try
        {
            if (_boot != null) projectNames = ProjectsFromBoot().Select(p => p.Name).ToList();
            else projectNames = (await _api.GetProjectsAsync(_state.Server, _state.Token)).Select(p => p.Name).ToList();
        }
        catch { }
        using var form = new QuickAddForm(projectNames, AddQuickTaskAsync, async content => await _api.CreateInboxAsync(_state.Server, _state.Token!, content));
        if (form.ShowDialog(this) == DialogResult.OK)
        {
            Toast(form.CapturedInbox ? "已记到收集箱" : "已添加任务");
            _syncNow();
            await RefreshPageAsync();
        }
    }

    private async Task AddQuickTaskAsync(QuickAddInput input)
    {
        long? projectId = null;
        if (!string.IsNullOrWhiteSpace(input.ProjectName))
        {
            var projects = await _api.GetProjectsAsync(_state.Server, _state.Token ?? "");
            projectId = projects.FirstOrDefault(p => string.Equals(p.Name, input.ProjectName, StringComparison.OrdinalIgnoreCase))?.Id;
        }
        var today = Jx.Today;
        var recurring = input.Repeat != null && input.Repeat.Kind != "once";
        var payload = new Dictionary<string, object?>
        {
            ["title"] = input.Title,
            ["projectId"] = projectId,
            ["notes"] = "",
            ["priority"] = input.Priority,
            ["tags"] = input.Tags,
            ["checklist"] = Array.Empty<object>(),
            ["subtasks"] = Array.Empty<object>(),
            ["kind"] = recurring ? "recurring" : "once",
            ["startDate"] = input.Date ?? today,
            ["dueTime"] = input.Time,
            ["remindAt"] = "09:00",
            ["rrule"] = recurring ? input.Repeat!.ToRrule() : null,
            ["remindOffsets"] = input.RemindOffsets ?? new List<int> { 0 },
            ["remindMax"] = 3,
        };
        await _api.PostNodeAsync(_state.Server, _state.Token ?? "", "/tasks", payload);
    }

    // ================= 今日 =================
    private async Task LoadTodayAsync(int seq)
    {
        if (_preview)
        {
            EnsurePreviewBoot();
            RenderToday();
            return;
        }
        await ReloadTodayDataAsync();
        if (seq != _navSeq || IsDisposed || _boot == null) return;
        RenderToday();
    }

    private void RenderToday()
    {
        if (_boot == null) return;
        var today = Jx.S(_boot, "today", Jx.Today);
        _selectedDate = string.IsNullOrEmpty(_selectedDate) ? today : _selectedDate;
        _subtitleLabel.Text = $"{Jx.ShortDate(today)} · 上次同步 {_state.LastSync.ToLocalTime():HH:mm}";
        _stack.Controls.Clear();

        var instances = Jx.O(_boot, "instances");
        var items = Jx.A(instances, "items");
        var overdue = new List<JsonNode>();
        var pending = new List<JsonNode>();
        var done = new List<JsonNode>();
        foreach (var node in items)
        {
            if (node == null) continue;
            var status = Jx.S(node, "status", "pending");
            var due = Jx.S(node, "dueDate");
            if (status == "pending")
            {
                if (string.CompareOrdinal(due, today) < 0) overdue.Add(node);
                else if (due == today) pending.Add(node);
            }
            else if (due == today || (status == "done" && Jx.LocalTime(Jx.S(node, "doneAt"), "yyyy-MM-dd") == today))
                done.Add(node);
        }
        var total = pending.Count + overdue.Count + done.Count;

        // 标题卡（日期 + 概览 + 快捷入口）
        var hero = NewCard(132);
        var dateLbl = Ui.Label(DateTime.Today.ToString("M月d日 dddd", new System.Globalization.CultureInfo("zh-CN")), 20f, Ui.Ink, true);
        dateLbl.Location = new Point(20, 18);
        var stat = Ui.Label($"今天 {pending.Count} 件 · 逾期 {overdue.Count} 件 · 已完成 {done.Count} 件", 9.5f, Ui.Muted);
        stat.Location = new Point(20, 56);
        var bar = new UiBar { Location = new Point(20, 86), Width = 320, Height = 7 };
        bar.SetValue(total > 0 ? (double)done.Count / total : 0);
        var focusBtn = new UiButton("开始专注", UiButtonKind.Soft) { Location = new Point(CardW - 242, 26), Width = 106, Height = 34 };
        focusBtn.Click += async (_, _) => await NavigateAsync("focus");
        var reviewBtn = new UiButton("统计与复盘", UiButtonKind.Ghost) { Location = new Point(CardW - 126, 26), Width = 104, Height = 34 };
        reviewBtn.Click += async (_, _) => await NavigateAsync("review");
        hero.Controls.Add(dateLbl);
        hero.Controls.Add(stat);
        hero.Controls.Add(bar);
        hero.Controls.Add(focusBtn);
        hero.Controls.Add(reviewBtn);
        _stack.Controls.Add(hero);

        if (overdue.Count > 0)
        {
            _stack.Controls.Add(SectionLabel($"逾期 · {overdue.Count}", Ui.Warn));
            _stack.Controls.Add(RowsCard(overdue.Select(n => BuildInstanceRow(n, today, true))));
        }
        _stack.Controls.Add(SectionLabel($"今天 · {pending.Count}"));
        if (pending.Count == 0)
            _stack.Controls.Add(EmptyCard(overdue.Count > 0 ? "今天没有待办了。" : "今天空着。点右上角「快速记一条」或按 Ctrl+Alt+N。"));
        else
            _stack.Controls.Add(RowsCard(pending.Select(n => BuildInstanceRow(n, today, false))));
        if (done.Count > 0)
        {
            _stack.Controls.Add(SectionLabel($"已完成 / 跳过 · {done.Count}", Ui.Faint));
            _stack.Controls.Add(RowsCard(done.Select(n => BuildInstanceRow(n, today, false)), 54));
        }
    }

    private UiItem BuildInstanceRow(JsonNode inst, string today, bool overdue)
    {
        var instId = Jx.L(inst, "id");
        var taskId = Jx.L(inst, "taskId");
        var status = Jx.S(inst, "status", "pending");
        var isDone = status == "done";
        var isSkipped = status == "skipped";
        var title = Jx.S(inst, "title", "未命名任务");
        var task = FindTask(taskId);
        if (task != null && !string.IsNullOrEmpty(Jx.S(task, "title"))) title = Jx.S(task, "title");
        var dueDate = Jx.S(inst, "dueDate", today);
        var dueAt = Jx.S(inst, "dueAt");
        var time = !string.IsNullOrEmpty(Jx.S(task, "dueTime"))
            ? Jx.S(task, "dueTime")
            : (!string.IsNullOrEmpty(Jx.LocalTime(dueAt, "HH:mm")) ? Jx.LocalTime(dueAt, "HH:mm") : Jx.S(task, "remindAt"));
        var parts = new List<string>();
        if (task != null)
        {
            var pn = ProjectName(task);
            if (!string.IsNullOrEmpty(pn)) parts.Add(pn);
        }
        if (dueDate != today && !isDone && !isSkipped) parts.Add(Jx.RelativeDay(dueDate));
        if (!string.IsNullOrEmpty(time)) parts.Add(time);
        if (task != null)
        {
            var est = Jx.I(task, "estimateMinutes", 0);
            if (est > 0) parts.Add("预计 " + Jx.Duration(est));
            var rep = Jx.RepeatLabel(task);
            if (!string.IsNullOrEmpty(rep)) parts.Add(rep);
            if (Jx.S(task, "status", "active") == "paused") parts.Add("已暂停");
        }
        if (isSkipped) parts.Add("已跳过");
        var row = new UiItem
        {
            Title = title,
            Meta = string.Join(" · ", parts),
            Done = isDone,
            Skipped = isSkipped,
            Warn = overdue || (isDone && false),
            RightText = overdue && !string.IsNullOrEmpty(dueDate) ? "已逾期" : "",
            RightColor = Ui.Warn,
            StrongRight = overdue,
            OnToggle = async () => await ToggleInstanceAsync(instId, isDone),
            OnOpen = async () => await OpenTaskEditorAsync(taskId > 0 ? taskId : null),
            OnMenu = () =>
            {
                if (taskId <= 0) return;
                var menu = new ContextMenuStrip();
                menu.Items.Add("编辑任务…", null, async (_, _) => await OpenTaskEditorAsync(taskId));
                menu.Items.Add("打开收集箱", null, async (_, _) => await NavigateAsync("inbox"));
                menu.Items.Add("在浏览器打开网页版", null, (_, _) => ToastHandler.OpenToday(_state.Server));
                menu.Show(Cursor.Position);
            },
        };
        return row;
    }

    private JsonNode? FindTask(long taskId)
    {
        if (_boot == null || taskId <= 0) return null;
        foreach (var t in Jx.A(_boot, "tasks"))
            if (t != null && Jx.L(t, "id") == taskId) return t;
        return null;
    }

    private string ProjectName(JsonNode task)
    {
        var pid = Jx.L(task, "projectId");
        if (pid <= 0) return "";
        foreach (var p in Jx.A(_boot, "projects"))
            if (p != null && Jx.L(p, "id") == pid) return Jx.S(p, "name");
        return "";
    }

    private async Task ToggleInstanceAsync(long instId, bool wasDone)
    {
        try
        {
            if (instId <= 0) return;
            if (wasDone)
                await _api.PostNodeAsync(_state.Server, _state.Token ?? "", $"/instances/{instId}/undone");
            else
                await _api.PostNodeAsync(_state.Server, _state.Token ?? "", $"/instances/{instId}/done", new { by = "windows" });
            Toast(wasDone ? "已恢复为待办" : "已完成一件");
            _syncNow();
            await RefreshPageAsync();
        }
        catch (Exception ex)
        {
            Toast("操作失败：" + ex.Message, true);
        }
    }

    // ================= 日程 =================
    private async Task LoadScheduleAsync(int seq)
    {
        var today = Jx.Today;
        if (string.IsNullOrEmpty(_selectedDate)) _selectedDate = today;
        var from = today;
        var to = Jx.DateKey(DateTime.Today.AddDays(6));
        var path = $"/calendar?from={from}&to={to}";
        if (_calendarCache == null || _calendarFrom != from + to)
        {
            _calendarCache = await _api.GetNodeAsync(_state.Server, _state.Token ?? "", path);
            _calendarFrom = from + to;
        }
        if (seq != _navSeq || IsDisposed) return;
        if (_boot == null)
        {
            try { _boot = await _api.GetNodeAsync(_state.Server, _state.Token ?? "", "/bootstrap"); }
            catch { }
            if (seq != _navSeq || IsDisposed) return;
        }
        _stack.Controls.Clear();
        var cal = _calendarCache;
        if (_selectedDate.CompareTo(from) < 0 || _selectedDate.CompareTo(to) > 0) _selectedDate = today;

        // 日期条：7 天 + 新建时间块按钮，固定位于卡片内不重叠
        var strip = NewCard(78);
        strip.Padding = new Padding(0);
        var zh = new System.Globalization.CultureInfo("zh-CN");
        for (var i = 0; i < 7; i++)
        {
            var d = DateTime.Today.AddDays(i);
            var key = Jx.DateKey(d);
            var on = key == _selectedDate;
            var btn = new UiButton((i == 0 ? "今天" : i == 1 ? "明天" : d.ToString("M/d", zh)) + "\n" + d.ToString("ddd", zh), on ? UiButtonKind.Primary : UiButtonKind.Ghost)
            {
                Location = new Point(10 + i * 106, 12),
                Width = 100,
                Height = 54,
                Radius = 13,
                Font = Ui.F(9.5f, on),
            };
            var k = key;
            btn.Click += async (_, _) =>
            {
                _selectedDate = k;
                await RefreshPageAsync();
            };
            strip.Controls.Add(btn);
        }
        var addBlock = new UiButton("＋ 时间块", UiButtonKind.Soft) { Location = new Point(756, 22), Width = 100, Height = 34 };
        addBlock.Click += async (_, _) => await OpenBlockEditorAsync(null);
        strip.Controls.Add(addBlock);
        _stack.Controls.Add(strip);

        var blocks = new List<JsonNode>();
        foreach (var b in Jx.A(cal, "blocks"))
        {
            if (b != null && Jx.S(b, "date") == _selectedDate) blocks.Add(b);
        }
        _stack.Controls.Add(SectionLabel($"时间块 · {blocks.Count}"));
        if (blocks.Count == 0)
            _stack.Controls.Add(EmptyCard("这一天还没有时间块。点右上角「＋ 时间块」或给待安排任务点「安排」。"));
        else
        {
            var rows = new List<Control>();
            foreach (var b in blocks)
            {
                var bid = Jx.L(b, "id");
                var row = new ScheduleBlockRow(b, async () => await OpenBlockEditorAsync(b));
                rows.Add(row);
            }
            _stack.Controls.Add(RowsCard(rows, 62));
        }

        var dayInsts = new List<JsonNode>();
        foreach (var it in Jx.A(cal, "items"))
        {
            if (it != null && Jx.S(it, "dueDate") == _selectedDate && Jx.S(it, "status", "pending") != "skipped") dayInsts.Add(it);
        }
        _stack.Controls.Add(SectionLabel($"任务 · {dayInsts.Count}"));
        if (dayInsts.Count == 0)
            _stack.Controls.Add(EmptyCard("这一天没有安排任务。"));
        else
        {
            if (_boot == null) _boot = await _api.GetNodeAsync(_state.Server, _state.Token ?? "", "/bootstrap");
            _stack.Controls.Add(RowsCard(dayInsts.Select(n => BuildInstanceRow(n, today, false))));
        }

        // 外部日历只读事件
        var extEvents = new List<JsonNode>();
        foreach (var ev in Jx.A(cal, "externalEvents"))
        {
            if (ev != null && Jx.S(ev, "date") == _selectedDate) extEvents.Add(ev);
        }
        if (extEvents.Count > 0)
        {
            _stack.Controls.Add(SectionLabel($"外部日历 · {extEvents.Count}"));
            var eventRows = extEvents.Select(ev => (Control)new ExternalEventRow(ev, ev2 => ShowExternalEventDetail(ev2))).ToList();
            _stack.Controls.Add(RowsCard(eventRows, 58));
        }

        // 待安排任务
        var linked = new HashSet<long>();
        foreach (var b in Jx.A(cal, "blocks"))
            if (b != null && Jx.L(b, "taskId") > 0) linked.Add(Jx.L(b, "taskId"));
        var unplanned = new List<JsonNode>();
        foreach (var t in Jx.A(_boot, "tasks"))
        {
            if (t == null || Jx.S(t, "status", "active") != "active" || linked.Contains(Jx.L(t, "id"))) continue;
            unplanned.Add(t);
        }
        _stack.Controls.Add(SectionLabel($"待安排任务 · {unplanned.Count}"));
        if (unplanned.Count == 0) _stack.Controls.Add(EmptyCard("任务都已排进日程，或暂无进行中的任务。"));
        else
        {
            var rows = new List<Control>();
            foreach (var t in unplanned.Take(20))
            {
                var tid = Jx.L(t, "id");
                var parts = new List<string>();
                var pn = ProjectName(t);
                if (!string.IsNullOrEmpty(pn)) parts.Add(pn);
                var est = Jx.I(t, "estimateMinutes", 0);
                parts.Add("预计 " + Jx.Duration(est > 0 ? est : 60));
                if (Jx.I(t, "priority", 1) == 2) parts.Add("高优先级");
                var row = new UiItem
                {
                    Title = Jx.S(t, "title", "任务"),
                    Meta = string.Join(" · ", parts),
                    ShowCircle = false,
                    ShowMenu = false,
                    RightText = "安排",
                    RightColor = Ui.Accent,
                    StrongRight = true,
                    Height = 56,
                    OnOpen = async () => await OpenBlockEditorAsync(null, t),
                };
                rows.Add(row);
            }
            _stack.Controls.Add(RowsCard(rows, 56));
        }
    }

    private sealed class ScheduleBlockRow : Control
    {
        private readonly string _time;
        private readonly string _title;
        private readonly string _meta;
        private readonly Action _onEdit;
        private readonly Action? _onToggleDrag;
        private bool _hover;

        public bool ShowSeparator { get; set; } = true;

        public ScheduleBlockRow(JsonNode block, Action onEdit, Action? onToggleDrag = null)
        {
            _time = Jx.S(block, "startTime") + "–" + Jx.S(block, "endTime");
            _title = Jx.S(block, "title", "时间块");
            var linked = Jx.L(block, "taskId");
            _meta = linked > 0 ? "关联任务 #" + linked : (Jx.S(block, "notes") ?? "");
            _onEdit = onEdit;
            _onToggleDrag = onToggleDrag;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.SupportsTransparentBackColor, true);
            Height = 62;
            Cursor = Cursors.Hand;
            BackColor = Color.Transparent;
        }

        protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseClick(MouseEventArgs e) { base.OnMouseClick(e); if (e.Button == MouseButtons.Left) _onEdit(); }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            using (var bg = new SolidBrush(_hover ? Color.FromArgb(0xFA, 0xF9, 0xF6) : Ui.Card)) g.FillRectangle(bg, ClientRectangle);
            Ui.FillRounded(g, Ui.AccentWeak, new Rectangle(14, 13, 112, 36), 10);
            TextRenderer.DrawText(g, _time, Ui.F(9.5f, true), new Rectangle(14, 13, 112, 36), Ui.Accent, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            TextRenderer.DrawText(g, _title, Ui.F(10.5f), new Rectangle(142, 10, Width - 170, 24), Ui.Ink, TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
            if (!string.IsNullOrEmpty(_meta))
                TextRenderer.DrawText(g, _meta, Ui.F(8.5f), new Rectangle(142, 32, Width - 170, 20), Ui.Muted, TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
            TextRenderer.DrawText(g, "›", Ui.F(13f), new Rectangle(Width - 32, 0, 24, Height), Ui.Faint, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            if (ShowSeparator)
            {
                using var sep = new Pen(Ui.LineSoft);
                g.DrawLine(sep, 14, Height - 1, Width - 14, Height - 1);
            }
        }
    }

    private async Task OpenBlockEditorAsync(JsonNode? block, JsonNode? task = null)
    {
        using var form = new BlockEditorForm(_api, _state, _selectedDate, block, task);
        if (form.ShowDialog(this) == DialogResult.OK)
        {
            _calendarCache = null;
            Toast("已保存时间块");
            _syncNow();
            await RefreshPageAsync();
        }
    }

    // ================= 收集箱 =================
    private async Task LoadInboxAsync(int seq)
    {
        if (_boot == null) await ReloadTodayDataAsync();
        var inbox = await _api.GetNodeAsync(_state.Server, _state.Token ?? "", "/inbox");
        if (seq != _navSeq || IsDisposed) return;
        _stack.Controls.Clear();
        var items = Jx.A(inbox, "items");

        var capture = NewCard(154);
        var input = new UiTextBox("随手记下想法、待办或安排…（可直接写「明天 9点 交周报 @工作 #汇报」）", multiline: true)
        {
            Location = new Point(18, 16),
            Width = CardW - 36,
            Height = 84,
            BackColor = Ui.Card,
        };
        var tip = Ui.Label("Ctrl+Enter 保存 · 转为任务时自动识别日期、项目与标签", 8.5f, Ui.Faint);
        tip.Location = new Point(20, 116);
        var save = new UiButton("记下", UiButtonKind.Primary) { Location = new Point(CardW - 108, 104), Width = 88, Height = 36 };
        save.Click += async (_, _) =>
        {
            var content = input.Value.Trim();
            if (content.Length == 0) { Toast("先写点内容", true); return; }
            try
            {
                await _api.CreateInboxAsync(_state.Server, _state.Token ?? "", content);
                Toast("已记下");
                _syncNow();
                await RefreshPageAsync();
            }
            catch (Exception ex) { Toast("保存失败：" + ex.Message, true); }
        };
        input.Inner.KeyDown += (_, e) =>
        {
            if (e.Control && e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; save.PerformClick(); }
        };
        capture.Controls.Add(input);
        capture.Controls.Add(tip);
        capture.Controls.Add(save);
        _stack.Controls.Add(capture);

        _stack.Controls.Add(SectionLabel($"速记 · {items.Count}"));
        if (items.Count == 0)
        {
            _stack.Controls.Add(EmptyCard("还没有速记。想到什么先记下，稍后再整理。"));
            return;
        }
        var rows = new List<Control>();
        foreach (var it in items)
        {
            if (it == null) continue;
            var id = Jx.L(it, "id");
            var content = Jx.S(it, "content");
            var row = new InboxRowControl(id, content, Jx.ShortDateTime(Jx.S(it, "createdAt")),
                async () => await OpenInboxEditAsync(id, content),
                async () => await ConvertInboxAsync(id, content),
                async () => await DeleteInboxAsync(id));
            rows.Add(row);
        }
        _stack.Controls.Add(RowsCard(rows, 68));
    }

    private sealed class InboxRowControl : Control
    {
        private readonly string _content;
        private readonly string _meta;
        private readonly Action _edit;
        private readonly Action _convert;
        private readonly Action _delete;
        private int _hoverAction = -1;
        private bool _hover;

        public bool ShowSeparator { get; set; } = true;

        public InboxRowControl(long id, string content, string meta, Action edit, Action convert, Action delete)
        {
            _content = content;
            _meta = meta;
            _edit = edit;
            _convert = convert;
            _delete = delete;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.SupportsTransparentBackColor, true);
            Height = 68;
            BackColor = Color.Transparent;
        }

        private Rectangle ActionRect(int index) => index switch
        {
            0 => new Rectangle(Width - 248, 18, 74, 30),
            1 => new Rectangle(Width - 168, 18, 84, 30),
            _ => new Rectangle(Width - 78, 18, 62, 30),
        };

        protected override void OnMouseMove(MouseEventArgs e)
        {
            var hover = -1;
            for (var i = 0; i < 3; i++) if (ActionRect(i).Contains(e.Location)) hover = i;
            if (hover != _hoverAction) { _hoverAction = hover; Invalidate(); }
            Cursor = hover >= 0 ? Cursors.Hand : Cursors.Default;
            base.OnMouseMove(e);
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            _hover = false;
            _hoverAction = -1;
            Invalidate();
            base.OnMouseLeave(e);
        }

        protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }

        protected override void OnMouseClick(MouseEventArgs e)
        {
            base.OnMouseClick(e);
            if (e.Button != MouseButtons.Left) return;
            for (var i = 0; i < 3; i++)
            {
                if (!ActionRect(i).Contains(e.Location)) continue;
                if (i == 0) _edit();
                else if (i == 1) _convert();
                else _delete();
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            using var bg = new SolidBrush(_hover ? Color.FromArgb(0xFA, 0xF9, 0xF6) : Ui.Card);
            g.FillRectangle(bg, ClientRectangle);
            TextRenderer.DrawText(g, _content, Ui.F(10.5f), new Rectangle(18, 10, Width - 280, 26), Ui.Ink, TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
            TextRenderer.DrawText(g, _meta, Ui.F(8.5f), new Rectangle(18, 36, Width - 280, 20), Ui.Faint, TextFormatFlags.Left | TextFormatFlags.VerticalCenter);
            var labels = new[] { "编辑", "转为任务", "删除" };
            var kinds = new[] { 0, 1, 2 };
            for (var i = 0; i < 3; i++)
            {
                var r = ActionRect(i);
                var isHover = _hoverAction == i;
                if (i == 2)
                    Ui.DrawRounded(g, isHover ? Color.FromArgb(0xF7, 0xDF, 0xDB) : Color.Transparent, null, r, 9);
                else if (isHover || i == 1)
                    Ui.DrawRounded(g, i == 1 ? Ui.AccentWeak : Ui.Chip, null, r, 9);
                TextRenderer.DrawText(g, labels[i], Ui.F(8.5f, i == 1), r,
                    i == 2 ? Ui.Danger : (i == 1 ? Ui.Accent : Ui.Ink2),
                    TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            }
            if (ShowSeparator)
            {
                using var sep = new Pen(Ui.LineSoft);
                g.DrawLine(sep, 18, Height - 1, Width - 18, Height - 1);
            }
        }
    }

    private async Task OpenInboxEditAsync(long id, string content)
    {
        var form = new Form
        {
            Text = "编辑速记",
            FormBorderStyle = FormBorderStyle.FixedDialog,
            StartPosition = FormStartPosition.CenterParent,
            MaximizeBox = false,
            MinimizeBox = false,
            ShowInTaskbar = false,
            ClientSize = new Size(480, 250),
            BackColor = Ui.Bg,
            Font = Ui.F(9.5f),
        };
        var input = new UiTextBox("速记内容", multiline: true) { Location = new Point(16, 16), Width = 448, Height = 130, Value = content };
        var ok = new UiButton("保存", UiButtonKind.Primary) { Location = new Point(370, 186), Width = 94, Height = 36, DialogResult = DialogResult.OK };
        var cancel = new UiButton("取消", UiButtonKind.Secondary) { Location = new Point(268, 186), Width = 90, Height = 36, DialogResult = DialogResult.Cancel };
        form.Controls.AddRange(new Control[] { input, ok, cancel });
        form.AcceptButton = ok;
        form.CancelButton = cancel;
        if (form.ShowDialog(this) == DialogResult.OK)
        {
            var next = input.Value.Trim();
            if (next.Length == 0) { Toast("内容不能为空", true); return; }
            try
            {
                await _api.UpdateInboxAsync(_state.Server, _state.Token ?? "", id, next);
                Toast("已保存速记");
                await RefreshPageAsync();
            }
            catch (Exception ex) { Toast("保存失败：" + ex.Message, true); }
        }
    }

    private async Task ConvertInboxAsync(long id, string content)
    {
        try
        {
            var projects = ProjectsFromBoot();
            var parsed = QuickParser.Parse(content, DateTime.Today, projects.Select(p => p.Name).ToList());
            if (string.IsNullOrWhiteSpace(parsed.Title)) { Toast("这条速记里没有可用的任务标题，请先编辑一下", true); return; }
            var project = !string.IsNullOrWhiteSpace(parsed.ProjectName)
                ? projects.FirstOrDefault(p => string.Equals(p.Name, parsed.ProjectName, StringComparison.OrdinalIgnoreCase))
                : null;
            var recurring = parsed.Repeat != null && parsed.Repeat.Kind != "once";
            var payload = new Dictionary<string, object?>
            {
                ["title"] = parsed.Title,
                ["projectId"] = project?.Id,
                ["notes"] = "",
                ["priority"] = parsed.Priority,
                ["tags"] = parsed.Tags,
                ["checklist"] = Array.Empty<object>(),
                ["subtasks"] = Array.Empty<object>(),
                ["kind"] = recurring ? "recurring" : "once",
                ["startDate"] = parsed.Date ?? Jx.Today,
                ["dueTime"] = parsed.Time,
                ["remindAt"] = "09:00",
                ["rrule"] = recurring ? parsed.Repeat!.ToRrule() : null,
                ["remindOffsets"] = parsed.RemindOffsets ?? new List<int> { 0 },
                ["remindMax"] = 3,
            };
            await _api.PostNodeAsync(_state.Server, _state.Token ?? "", "/tasks", payload);
            await _api.DeleteInboxAsync(_state.Server, _state.Token ?? "", id, hard: true);
            Toast("已转为任务：" + parsed.Title);
            _syncNow();
            await RefreshPageAsync();
        }
        catch (Exception ex) { Toast("转换失败：" + ex.Message, true); }
    }

    private async Task DeleteInboxAsync(long id)
    {
        try
        {
            await _api.DeleteInboxAsync(_state.Server, _state.Token ?? "", id);
            Toast("已删除速记（可到回收站恢复）");
            await RefreshPageAsync();
        }
        catch (Exception ex) { Toast("删除失败：" + ex.Message, true); }
    }
}
