using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

internal static class ColorChoices
{
    public static readonly (string Name, string Hex)[] All =
    {
        ("海蓝", "#3B6FD4"), ("墨绿", "#1F6F5C"), ("暖橙", "#D97706"), ("紫", "#7C5CD6"),
        ("红", "#DC2626"), ("青", "#0EA5E9"), ("灰", "#64748B"),
    };

    public static List<string> Labels => All.Select(c => c.Name).ToList();

    public static int IndexOfHex(string? hex)
    {
        if (string.IsNullOrWhiteSpace(hex)) return 0;
        for (var i = 0; i < All.Length; i++)
            if (string.Equals(All[i].Hex, hex.Trim(), StringComparison.OrdinalIgnoreCase)) return i;
        return 0;
    }
}

/// <summary>项目新建 / 编辑弹窗。</summary>
public sealed class ProjectEditorForm : Form
{
    private readonly Api _api;
    private readonly AppState _state;
    private readonly long _id;
    private readonly UiTextBox _name = new("项目名称（必填，最多 20 字）");
    private readonly UiSelect _color = new();
    private readonly Label _error = Ui.Label("", 8.5f, Ui.Danger);

    public ProjectEditorForm(Api api, AppState state, JsonNode? project)
    {
        _api = api;
        _state = state;
        _id = project == null ? 0 : Jx.L(project, "id");
        Text = _id > 0 ? "编辑项目 · eToe" : "新建项目 · eToe";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterParent;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ClientSize = new Size(440, 268);
        Ui.ApplyForm(this);
        AutoScaleMode = AutoScaleMode.None;

        var nameLabel = Ui.Label("项目名称", 8.5f, Ui.Muted);
        nameLabel.Location = new Point(20, 18);
        _name.Location = new Point(20, 40);
        _name.Width = 400;
        _name.Height = 40;
        var colorLabel = Ui.Label("颜色", 8.5f, Ui.Muted);
        colorLabel.Location = new Point(20, 98);
        _color.Location = new Point(20, 120);
        _color.Width = 180;
        _color.Height = 38;
        _color.Items.AddRange(ColorChoices.Labels);
        _color.SelectedIndex = 0;
        var colorHint = Ui.Label("用于项目标记、图表与共享日历色块。", 8.5f, Ui.Faint);
        colorHint.Location = new Point(216, 130);
        _error.Location = new Point(20, 174);
        _error.AutoSize = false;
        _error.Size = new Size(400, 22);

        var cancel = new UiButton("取消", UiButtonKind.Secondary) { Location = new Point(232, 210), Width = 88, Height = 36, DialogResult = DialogResult.Cancel };
        var save = new UiButton(_id > 0 ? "保存修改" : "创建项目", UiButtonKind.Primary) { Location = new Point(328, 210), Width = 92, Height = 36 };
        save.Click += async (_, _) => await SaveAsync();
        Controls.AddRange(new Control[] { nameLabel, _name, colorLabel, _color, colorHint, _error, cancel, save });
        AcceptButton = save;
        CancelButton = cancel;

        if (project != null)
        {
            _name.Value = Jx.S(project, "name");
            _color.SelectedIndex = ColorChoices.IndexOfHex(Jx.S(project, "color"));
        }
    }

    private async Task SaveAsync()
    {
        var name = _name.Value.Trim();
        if (name.Length == 0) { _error.Text = "请填写项目名称"; return; }
        if (name.Length > 20) { _error.Text = "项目名称最多 20 个字"; return; }
        var hex = ColorChoices.All[Math.Max(0, _color.SelectedIndex)].Hex;
        var payload = new Dictionary<string, object?> { ["name"] = name, ["color"] = hex };
        try
        {
            if (_id > 0) await _api.PatchNodeAsync(_state.Server ?? "", _state.Token ?? "", $"/projects/{_id}", payload);
            else await _api.PostNodeAsync(_state.Server ?? "", _state.Token ?? "", "/projects", payload);
            DialogResult = DialogResult.OK;
            Close();
        }
        catch (Exception ex) { _error.Text = ex.Message; }
    }
}

/// <summary>保存视图新建 / 编辑弹窗（筛选条件与网页版一致）。</summary>
public sealed class ViewEditorForm : Form
{
    private readonly Api _api;
    private readonly AppState _state;
    private readonly long _id;
    private readonly List<ProjectBrief> _projects;
    private readonly UiTextBox _name = new("视图名称（必填，最多 30 字）");
    private readonly UiTextBox _icon = new("图标（可选）");
    private readonly UiTextBox _q = new("关键词（可选）");
    private readonly UiSelect _project = new();
    private readonly UiTextBox _tag = new("标签（可选，如 工作）");
    private readonly UiSelect _priority = new();
    private readonly UiSelect _status = new();
    private readonly UiSelect _due = new();
    private readonly UiSelect _sort = new();
    private readonly CheckBox _desc = new() { Text = "降序排列", AutoSize = true, Font = Ui.F(9.5f), BackColor = Ui.Bg, ForeColor = Ui.Ink };
    private readonly Label _error = Ui.Label("", 8.5f, Ui.Danger);

    public ViewEditorForm(Api api, AppState state, JsonNode? view, List<ProjectBrief> projects)
    {
        _api = api;
        _state = state;
        _id = view == null ? 0 : Jx.L(view, "id");
        _projects = projects;
        Text = _id > 0 ? "编辑保存视图 · eToe" : "新建保存视图 · eToe";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterParent;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ClientSize = new Size(500, 520);
        Ui.ApplyForm(this);
        AutoScaleMode = AutoScaleMode.None;

        AddLabel("视图名称", 20, 18);
        _name.Location = new Point(20, 38); _name.Width = 460; Controls.Add(_name);
        AddLabel("图标", 20, 86); _icon.Location = new Point(20, 106); _icon.Width = 140; Controls.Add(_icon);
        AddLabel("关键词", 176, 86); _q.Location = new Point(176, 106); _q.Width = 304; Controls.Add(_q);

        AddLabel("项目", 20, 154);
        _project.Location = new Point(20, 174); _project.Width = 220;
        _project.Items.Add("不限项目");
        _project.Items.Add("收件箱");
        foreach (var p in _projects) _project.Items.Add(p.Name);
        _project.SelectedIndex = 0;
        Controls.Add(_project);
        AddLabel("标签", 256, 154); _tag.Location = new Point(256, 174); _tag.Width = 224; Controls.Add(_tag);

        AddLabel("最低优先级", 20, 222);
        _priority.Location = new Point(20, 242); _priority.Width = 220;
        _priority.Items.AddRange(new[] { "不限", "低及以上", "普通及以上", "高" });
        _priority.SelectedIndex = 0;
        Controls.Add(_priority);
        AddLabel("状态", 256, 222);
        _status.Location = new Point(256, 242); _status.Width = 224;
        _status.Items.AddRange(new[] { "仅进行中", "已暂停", "进行中 + 已暂停" });
        _status.SelectedIndex = 0;
        Controls.Add(_status);

        AddLabel("截止日期", 20, 290);
        _due.Location = new Point(20, 310); _due.Width = 220;
        _due.Items.AddRange(new[] { "不限", "有截止日期", "无截止日期", "已逾期", "今天截止", "7 天内截止" });
        _due.SelectedIndex = 0;
        Controls.Add(_due);
        AddLabel("排序", 256, 290);
        _sort.Location = new Point(256, 310); _sort.Width = 224;
        _sort.Items.AddRange(new[] { "按计划日期", "按截止日期", "按优先级", "按创建时间" });
        _sort.SelectedIndex = 0;
        Controls.Add(_sort);

        _desc.Location = new Point(20, 362);
        Controls.Add(_desc);
        _error.Location = new Point(20, 400);
        _error.AutoSize = false;
        _error.Size = new Size(460, 22);
        Controls.Add(_error);

        var cancel = new UiButton("取消", UiButtonKind.Secondary) { Location = new Point(286, 460), Width = 88, Height = 38, DialogResult = DialogResult.Cancel };
        var save = new UiButton(_id > 0 ? "保存修改" : "创建视图", UiButtonKind.Primary) { Location = new Point(382, 460), Width = 98, Height = 38 };
        save.Click += async (_, _) => await SaveAsync();
        Controls.AddRange(new Control[] { cancel, save });
        AcceptButton = save;
        CancelButton = cancel;

        if (view != null)
        {
            _name.Value = Jx.S(view, "name");
            _icon.Value = Jx.S(view, "icon");
            var f = Jx.O(view, "filters");
            if (f != null)
            {
                _q.Value = Jx.S(f, "q");
                var pid = Jx.S(f, "projectId");
                if (pid == "none") _project.SelectedIndex = 1;
                else if (long.TryParse(pid, out var pidNum))
                {
                    var idx = _projects.FindIndex(p => p.Id == pidNum);
                    _project.SelectedIndex = idx >= 0 ? idx + 2 : 0;
                }
                _tag.Value = Jx.S(f, "tag");
                var mp = Jx.I(f, "minPriority", -1);
                _priority.SelectedIndex = mp >= 0 ? Math.Min(3, mp + 1) : 0;
                _status.SelectedIndex = Jx.S(f, "status", "active") switch { "paused" => 1, "all" => 2, _ => 0 };
                _due.SelectedIndex = Jx.S(f, "due", "any") switch
                {
                    "has" => 1, "none" => 2, "overdue" => 3, "today" => 4, "week" => 5, _ => 0,
                };
                _sort.SelectedIndex = Jx.S(f, "sort", "planned") switch
                {
                    "due" => 1, "priority" => 2, "created" => 3, _ => 0,
                };
                _desc.Checked = Jx.B(f, "desc");
            }
        }
    }

    private void AddLabel(string text, int x, int y)
    {
        var l = Ui.Label(text, 8.5f, Ui.Muted);
        l.Location = new Point(x, y);
        Controls.Add(l);
    }

    private async Task SaveAsync()
    {
        var name = _name.Value.Trim();
        if (name.Length == 0) { _error.Text = "请填写视图名称"; return; }
        if (name.Length > 30) { _error.Text = "视图名称最多 30 个字"; return; }
        var icon = _icon.Value.Trim();
        if (icon.Length > 8) { _error.Text = "图标最多 8 个字符"; return; }
        object? projectId = _project.SelectedIndex switch
        {
            1 => "none",
            >= 2 when _project.SelectedIndex - 2 < _projects.Count => _projects[_project.SelectedIndex - 2].Id,
            _ => null,
        };
        object? minPriority = _priority.SelectedIndex <= 0 ? null : _priority.SelectedIndex - 1;
        var status = _status.SelectedIndex switch { 1 => "paused", 2 => "all", _ => "active" };
        var due = _due.SelectedIndex switch
        {
            1 => "has", 2 => "none", 3 => "overdue", 4 => "today", 5 => "week", _ => "any",
        };
        var sort = _sort.SelectedIndex switch { 1 => "due", 2 => "priority", 3 => "created", _ => "planned" };
        var filters = new Dictionary<string, object?>
        {
            ["q"] = _q.Value.Trim(),
            ["projectId"] = projectId,
            ["tag"] = _tag.Value.Trim().TrimStart('#'),
            ["minPriority"] = minPriority,
            ["status"] = status,
            ["due"] = due,
            ["sort"] = sort,
            ["desc"] = _desc.Checked,
        };
        var payload = new Dictionary<string, object?>
        {
            ["name"] = name,
            ["icon"] = icon.Length > 0 ? icon : null,
            ["filters"] = filters,
        };
        try
        {
            if (_id > 0) await _api.PatchNodeAsync(_state.Server ?? "", _state.Token ?? "", $"/saved-views/{_id}", payload);
            else await _api.PostNodeAsync(_state.Server ?? "", _state.Token ?? "", "/saved-views", payload);
            DialogResult = DialogResult.OK;
            Close();
        }
        catch (Exception ex) { _error.Text = ex.Message; }
    }
}

/// <summary>从现有未归档任务中选择一条（模板创建 / 覆盖使用）。</summary>
public sealed class TaskPickerForm : Form
{
    private readonly UiTextBox _filter = new("按标题筛选任务…");
    private readonly FlowLayoutPanel _host = new()
    {
        Location = new Point(18, 64),
        Size = new Size(448, 460),
        FlowDirection = FlowDirection.TopDown,
        WrapContents = false,
        AutoScroll = true,
        BackColor = Ui.Bg,
        Padding = new Padding(0, 0, 6, 8),
    };
    private readonly List<JsonNode> _tasks = new();

    public JsonNode? SelectedTask { get; private set; }

    public TaskPickerForm(JsonNode? boot, string title)
    {
        Text = title + " · eToe";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterParent;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ClientSize = new Size(484, 550);
        Ui.ApplyForm(this);
        AutoScaleMode = AutoScaleMode.None;

        _filter.Location = new Point(18, 16);
        _filter.Width = 448;
        _filter.Height = 38;
        _filter.Inner.TextChanged += (_, _) => Populate(_filter.Value.Trim());
        Controls.Add(_filter);
        Controls.Add(_host);
        var cancel = new UiButton("取消", UiButtonKind.Secondary) { Location = new Point(378, 534), Width = 88, Height = 34, DialogResult = DialogResult.Cancel };
        Controls.Add(cancel);
        CancelButton = cancel;

        if (boot != null)
        {
            foreach (var t in Jx.A(boot, "tasks"))
            {
                if (t == null) continue;
                var st = Jx.S(t, "status", "active");
                if (st == "archived") continue;
                _tasks.Add(t);
            }
        }
        _tasks = _tasks.OrderBy(t => Jx.S(t, "status", "active") == "active" ? 0 : 1)
            .ThenBy(t => Jx.S(t, "title")).ToList();
        Populate("");
    }

    private void Populate(string filter)
    {
        _host.SuspendLayout();
        foreach (Control c in _host.Controls.Cast<Control>().ToList()) { _host.Controls.Remove(c); c.Dispose(); }
        _host.Controls.Clear();
        var count = 0;
        foreach (var task in _tasks)
        {
            var title = Jx.S(task, "title", "未命名任务");
            if (filter.Length > 0 && !title.Contains(filter, StringComparison.OrdinalIgnoreCase)) continue;
            var t = task;
            var st = Jx.S(t, "status", "active");
            var metaParts = new List<string>();
            if (Jx.I(t, "priority", 1) == 2) metaParts.Add("高优先级");
            if (st == "paused") metaParts.Add("已暂停");
            var dueTime = Jx.S(t, "dueTime");
            if (dueTime.Length > 0) metaParts.Add(dueTime);
            var tags = Jx.A(t, "tags").Select(n => n?.ToString() ?? "").Where(s => s.Length > 0).Take(3);
            metaParts.AddRange(tags.Select(s => "#" + s));
            var row = new UiItem
            {
                Title = title,
                Meta = string.Join(" · ", metaParts),
                Width = 428,
                Height = 56,
                ShowCircle = false,
                ShowMenu = false,
                RightText = "选择",
                RightColor = Ui.Accent,
                StrongRight = true,
                OnOpen = () =>
                {
                    SelectedTask = t;
                    DialogResult = DialogResult.OK;
                    Close();
                },
            };
            _host.Controls.Add(row);
            count++;
        }
        if (count == 0)
        {
            var empty = Ui.Label("没有匹配的未归档任务", 9f, Ui.Faint);
            empty.Margin = new Padding(8, 16, 0, 0);
            _host.Controls.Add(empty);
        }
        _host.ResumeLayout();
    }
}

/// <summary>外部日历订阅管理（只读聚合到日程页）。</summary>
public sealed class CalendarSubscriptionForm : Form
{
    private readonly Api _api;
    private readonly AppState _state;
    private readonly FlowLayoutPanel _host = new()
    {
        Location = new Point(18, 76),
        Size = new Size(644, 480),
        FlowDirection = FlowDirection.TopDown,
        WrapContents = false,
        AutoScroll = true,
        BackColor = Ui.Bg,
        Padding = new Padding(0, 0, 4, 8),
    };
    private readonly Label _status = Ui.Label("", 8.5f, Ui.Muted);

    public bool Changed { get; private set; }

    public CalendarSubscriptionForm(Api api, AppState state)
    {
        _api = api;
        _state = state;
        Text = "外部日历订阅 · eToe";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterParent;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ClientSize = new Size(680, 622);
        Ui.ApplyForm(this);
        AutoScaleMode = AutoScaleMode.None;

        var hint = Ui.Label("把外部 ICS 日历只读聚合到日程页，最多 10 个；事件不会写入本机任务。", 8.5f, Ui.Faint);
        hint.Location = new Point(18, 16);
        var refreshAll = new UiButton("刷新全部", UiButtonKind.Secondary) { Location = new Point(426, 10), Width = 104, Height = 34 };
        refreshAll.Click += async (_, _) =>
        {
            try
            {
                var res = await _api.PostNodeAsync(_state.Server ?? "", _state.Token ?? "", "/external-calendars/refresh-all");
                _status.Text = $"已刷新 {Jx.I(res, "refreshed")} 个，失败 {Jx.I(res, "failed")} 个";
                Changed = true;
                await ReloadAsync();
            }
            catch (Exception ex) { _status.Text = "刷新失败：" + ex.Message; }
        };
        var add = new UiButton("＋ 添加订阅", UiButtonKind.Primary) { Location = new Point(538, 10), Width = 122, Height = 34 };
        add.Click += async (_, _) =>
        {
            using var form = new CalendarItemEditorForm(_api, _state, null);
            if (form.ShowDialog(this) != DialogResult.OK) return;
            Changed = true;
            await ReloadAsync();
        };
        _status.Location = new Point(18, 50);
        _status.AutoSize = false;
        _status.AutoEllipsis = true;
        _status.Size = new Size(640, 20);
        Controls.AddRange(new Control[] { hint, refreshAll, add, _status, _host });
        var close = new UiButton("关闭", UiButtonKind.Secondary) { Location = new Point(572, 572), Width = 90, Height = 36, DialogResult = DialogResult.Cancel };
        Controls.Add(close);
        AcceptButton = close;
        CancelButton = close;
        Shown += async (_, _) => await ReloadAsync();
    }

    private async Task ReloadAsync()
    {
        try
        {
            var root = await _api.GetNodeAsync(_state.Server ?? "", _state.Token ?? "", "/external-calendars");
            if (IsDisposed) return;
            var items = Jx.List(root);
            _host.SuspendLayout();
            foreach (Control c in _host.Controls.Cast<Control>().ToList()) { _host.Controls.Remove(c); c.Dispose(); }
            _host.Controls.Clear();
            if (items.Count == 0)
            {
                var empty = Ui.Label("还没有外部日历订阅。点右上角「＋ 添加订阅」填入 ICS 链接。", 9f, Ui.Faint);
                empty.Margin = new Padding(6, 12, 0, 0);
                _host.Controls.Add(empty);
            }
            foreach (var item in items)
            {
                if (item == null) continue;
                _host.Controls.Add(BuildRow(item));
            }
            _host.ResumeLayout();
        }
        catch (Exception ex)
        {
            _status.Text = "加载失败：" + ex.Message;
        }
    }

    private Control BuildRow(JsonNode item)
    {
        var id = Jx.L(item, "id");
        var name = Jx.S(item, "name", "外部日历");
        var url = Jx.S(item, "url");
        var enabled = Jx.B(item, "enabled");
        var color = ProjectRowControl.ParseColor(Jx.S(item, "color", "#64748B"));
        var card = new UiCard { Width = 614, Height = 118, Margin = new Padding(0, 0, 0, 10), Padding = new Padding(0), Radius = 16 };
        card.Paint += (_, e) =>
        {
            e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            Ui.FillRounded(e.Graphics, color, new Rectangle(22, 19, 12, 12), 4);
        };
        var title = Ui.Label(name, 10.5f, Ui.Ink, true);
        title.Location = new Point(42, 12);
        title.AutoSize = false;
        title.AutoEllipsis = true;
        title.Size = new Size(520, 22);
        var urlLbl = Ui.Label(url, 8.5f, Ui.Muted);
        urlLbl.Location = new Point(42, 36);
        urlLbl.AutoSize = false;
        urlLbl.AutoEllipsis = true;
        urlLbl.Size = new Size(554, 18);
        var lastFetch = Jx.ShortDateTime(Jx.S(item, "lastFetchedAt"));
        var lastError = Jx.S(item, "lastError");
        var metaText = !enabled ? "已停用"
            : lastError.Length > 0 ? "刷新失败：" + lastError
            : $"{Jx.I(item, "eventCount")} 个事件 · 上次刷新 {(lastFetch.Length > 0 ? lastFetch : "从未")}";
        var meta = Ui.Label(metaText, 8.5f, !enabled ? Ui.Faint : lastError.Length > 0 ? Ui.Danger : Ui.Muted);
        meta.Location = new Point(42, 58);
        meta.AutoSize = false;
        meta.AutoEllipsis = true;
        meta.Size = new Size(554, 18);

        var refresh = new UiButton("刷新", UiButtonKind.Secondary) { Location = new Point(328, 80), Width = 56, Height = 26, Radius = 8, Font = Ui.F(8f) };
        var edit = new UiButton("编辑", UiButtonKind.Secondary) { Location = new Point(392, 80), Width = 56, Height = 26, Radius = 8, Font = Ui.F(8f) };
        var toggle = new UiButton(enabled ? "停用" : "启用", UiButtonKind.Soft) { Location = new Point(456, 80), Width = 78, Height = 26, Radius = 8, Font = Ui.F(8f) };
        var del = new UiButton("删除", UiButtonKind.SoftDanger) { Location = new Point(542, 80), Width = 56, Height = 26, Radius = 8, Font = Ui.F(8f) };
        refresh.Click += async (_, _) =>
        {
            try
            {
                await _api.PostNodeAsync(_state.Server ?? "", _state.Token ?? "", $"/external-calendars/{id}/refresh");
                Changed = true;
                await ReloadAsync();
            }
            catch (Exception ex) { _status.Text = "刷新失败：" + ex.Message; }
        };
        edit.Click += async (_, _) =>
        {
            using var form = new CalendarItemEditorForm(_api, _state, item);
            if (form.ShowDialog(this) != DialogResult.OK) return;
            Changed = true;
            await ReloadAsync();
        };
        toggle.Click += async (_, _) =>
        {
            try
            {
                await _api.PatchNodeAsync(_state.Server ?? "", _state.Token ?? "", $"/external-calendars/{id}", new { enabled = !enabled });
                Changed = true;
                await ReloadAsync();
            }
            catch (Exception ex) { _status.Text = "操作失败：" + ex.Message; }
        };
        del.Click += async (_, _) =>
        {
            if (MessageBox.Show(this, $"删除外部日历「{name}」？", "删除订阅", MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
            try
            {
                await _api.DeleteNodeAsync(_state.Server ?? "", _state.Token ?? "", $"/external-calendars/{id}");
                Changed = true;
                await ReloadAsync();
            }
            catch (Exception ex) { _status.Text = "删除失败：" + ex.Message; }
        };
        card.Controls.AddRange(new Control[] { title, urlLbl, meta, refresh, edit, toggle, del });
        return card;
    }
}

/// <summary>单个外部日历订阅的新建 / 编辑弹窗。</summary>
public sealed class CalendarItemEditorForm : Form
{
    private readonly Api _api;
    private readonly AppState _state;
    private readonly long _id;
    private readonly UiTextBox _name = new("日历名称（必填，最多 40 字）");
    private readonly UiTextBox _url = new("https://example.com/calendar.ics");
    private readonly UiSelect _color = new();
    private readonly Label _error = Ui.Label("", 8.5f, Ui.Danger);

    public CalendarItemEditorForm(Api api, AppState state, JsonNode? item)
    {
        _api = api;
        _state = state;
        _id = item == null ? 0 : Jx.L(item, "id");
        Text = _id > 0 ? "编辑外部日历 · eToe" : "添加外部日历 · eToe";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterParent;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ClientSize = new Size(480, 350);
        Ui.ApplyForm(this);
        AutoScaleMode = AutoScaleMode.None;

        AddLabel("名称", 20, 18);
        _name.Location = new Point(20, 38); _name.Width = 440; _name.Height = 38; Controls.Add(_name);
        AddLabel("ICS 地址", 20, 88);
        _url.Location = new Point(20, 108); _url.Width = 440; _url.Height = 38; Controls.Add(_url);
        AddLabel("颜色", 20, 158);
        _color.Location = new Point(20, 178); _color.Width = 180; _color.Height = 38;
        _color.Items.AddRange(ColorChoices.Labels);
        _color.SelectedIndex = 0;
        Controls.Add(_color);
        var hint = Ui.Label("保存时会立即抓取一次；地址需为 http/https，抓取失败会返回错误。", 8.5f, Ui.Faint);
        hint.Location = new Point(216, 188);
        hint.AutoSize = false;
        hint.MaximumSize = new Size(244, 40);
        Controls.Add(hint);
        _error.Location = new Point(20, 238);
        _error.AutoSize = false;
        _error.Size = new Size(440, 24);
        Controls.Add(_error);
        var cancel = new UiButton("取消", UiButtonKind.Secondary) { Location = new Point(266, 290), Width = 88, Height = 36, DialogResult = DialogResult.Cancel };
        var save = new UiButton(_id > 0 ? "保存修改" : "添加", UiButtonKind.Primary) { Location = new Point(362, 290), Width = 98, Height = 36 };
        save.Click += async (_, _) => await SaveAsync();
        Controls.AddRange(new Control[] { cancel, save });
        AcceptButton = save;
        CancelButton = cancel;

        if (item != null)
        {
            _name.Value = Jx.S(item, "name");
            _url.Value = Jx.S(item, "url");
            _color.SelectedIndex = ColorChoices.IndexOfHex(Jx.S(item, "color"));
        }
    }

    private void AddLabel(string text, int x, int y)
    {
        var l = Ui.Label(text, 8.5f, Ui.Muted);
        l.Location = new Point(x, y);
        Controls.Add(l);
    }

    private async Task SaveAsync()
    {
        var name = _name.Value.Trim();
        var url = _url.Value.Trim();
        if (name.Length == 0) { _error.Text = "请填写日历名称"; return; }
        if (url.Length == 0) { _error.Text = "请填写 ICS 地址"; return; }
        var hex = ColorChoices.All[Math.Max(0, _color.SelectedIndex)].Hex;
        var payload = new Dictionary<string, object?> { ["name"] = name, ["url"] = url, ["color"] = hex };
        try
        {
            if (_id > 0) await _api.PatchNodeAsync(_state.Server ?? "", _state.Token ?? "", $"/external-calendars/{_id}", payload);
            else await _api.PostNodeAsync(_state.Server ?? "", _state.Token ?? "", "/external-calendars", payload);
            DialogResult = DialogResult.OK;
            Close();
        }
        catch (Exception ex) { _error.Text = ex.Message; }
    }
}
