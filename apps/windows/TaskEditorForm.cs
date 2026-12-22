using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>Windows 端完整任务编辑器：新建/编辑、循环、提醒、截止日期、检查清单、子任务、暂停与归档。</summary>
public sealed class TaskEditorForm : Form
{
    private readonly Api _api;
    private readonly AppState _state;
    private readonly long? _taskId;
    private readonly List<ProjectBrief> _projects;
    private readonly FlowLayoutPanel _body = new()
    {
        Dock = DockStyle.Fill,
        FlowDirection = FlowDirection.TopDown,
        WrapContents = false,
        AutoScroll = true,
        BackColor = Ui.Bg,
        Padding = new Padding(16, 10, 16, 20),
    };

    private readonly UiTextBox _title = new("任务标题（必填）");
    private readonly UiSelect _project = new();
    private readonly UiSelect _priority = new();
    private readonly DateTimePicker _startDate = new() { Format = DateTimePickerFormat.Custom, CustomFormat = "yyyy-MM-dd" };
    private readonly UiTextBox _dueTime = new("HH:mm，可留空表示全天");
    private readonly UiTextBox _dueDate = new("YYYY-MM-DD，可留空");
    private readonly UiTextBox _remindAt = new("全天提醒时刻 HH:mm");
    private readonly UiSelect _repeat = new();
    private readonly UiNumber _interval = new() { Minimum = 2, Maximum = 30, Value = 2, Width = 74, Height = 34 };
    private readonly FlowLayoutPanel _weekdays = new() { AutoSize = true, FlowDirection = FlowDirection.LeftToRight, WrapContents = false, BackColor = Ui.Card };
    private readonly CheckBox[] _weekdayBoxes = new CheckBox[7];
    private readonly UiTextBox _repeatUntil = new("重复结束日期 YYYY-MM-DD，可留空");
    private readonly FlowLayoutPanel _offsetsPanel = new() { AutoSize = true, FlowDirection = FlowDirection.LeftToRight, WrapContents = true, BackColor = Ui.Card, MaximumSize = new Size(480, 0) };
    private readonly List<(int Value, CheckBox Box)> _offsetBoxes = new();
    private readonly UiNumber _remindMax = new() { Minimum = 1, Maximum = 5, Value = 3, Width = 74, Height = 34 };
    private readonly UiTextBox _tags = new("标签，用逗号分隔（最多 5 个）");
    private readonly UiTextBox _notes = new("备注", multiline: true);
    private readonly CheckedListBox _checklist = new() { CheckOnClick = true, BorderStyle = BorderStyle.None, BackColor = Ui.Field, Font = Ui.F(9.5f), Height = 92, IntegralHeight = false };
    private readonly UiTextBox _checkAdd = new("新增检查项，回车添加");
    private readonly CheckedListBox _subtasks = new() { CheckOnClick = true, BorderStyle = BorderStyle.None, BackColor = Ui.Field, Font = Ui.F(9.5f), Height = 92, IntegralHeight = false };
    private readonly UiTextBox _subAdd = new("新增子任务，回车添加");
    private readonly Label _error = Ui.Label("", 8.5f, Ui.Danger);
    private readonly UiButton _pauseBtn;
    private readonly UiButton _archiveBtn;
    private readonly UiButton _saveBtn;
    private JsonNode? _loaded;
    private string _status = "active";
    private bool _loading;

    public TaskEditorForm(Api api, AppState state, long? taskId, IReadOnlyList<ProjectBrief> projects)
    {
        _api = api;
        _state = state;
        _taskId = taskId is > 0 ? taskId : null;
        _projects = projects.ToList();

        Text = _taskId == null ? "新建任务 · eToe" : "编辑任务 · eToe";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterParent;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ClientSize = new Size(580, 760);
        MinimumSize = new Size(580, 620);
        Ui.ApplyForm(this);
        BackColor = Ui.Bg;

        _title.Height = 42;
        _priority.Items.AddRange(new[] { "低", "普通", "高" });
        _repeat.Items.AddRange(new[] { "不循环", "每天", "每 N 天", "每周", "每月" });
        _startDate.Font = Ui.F(10f);
        _checklist.Font = Ui.F(9.5f);
        _subtasks.Font = Ui.F(9.5f);

        var s1 = AddSection("基础");
        var y = 34;
        y = Field(s1, y, "标题", _title);
        y = FieldPair(s1, y, "项目", _project, "优先级", _priority);
        y = FieldPair(s1, y, "计划日期", _startDate, "全天提醒时刻", _remindAt);
        y = FieldPair(s1, y, "计划时间", _dueTime, "截止日期", _dueDate);
        FinishSection(s1, y);

        var s2 = AddSection("循环与提醒");
        y = 34;
        y = Field(s2, y, "循环规则", _repeat);
        _weekdays.Margin = new Padding(0);
        _weekdays.Width = 500;
        for (var i = 0; i < 7; i++)
        {
            var box = new CheckBox
            {
                Text = "一二三四五六日"[i].ToString(),
                AutoSize = true,
                Font = Ui.F(9.5f),
                BackColor = Ui.Card,
                Margin = new Padding(0, 2, 12, 2),
            };
            _weekdayBoxes[i] = box;
            _weekdays.Controls.Add(box);
        }
        var intervalPanel = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.LeftToRight, WrapContents = false, BackColor = Ui.Card, Margin = new Padding(0) };
        var intervalLbl = Ui.Label("间隔", 8.5f, Ui.Muted);
        intervalLbl.Margin = new Padding(0, 8, 6, 0);
        var intervalUnit = Ui.Label("天", 8.5f, Ui.Muted);
        intervalUnit.Margin = new Padding(6, 8, 0, 0);
        intervalPanel.Controls.Add(intervalLbl);
        intervalPanel.Controls.Add(_interval);
        intervalPanel.Controls.Add(intervalUnit);
        s2.Controls.Add(_weekdays);
        _weekdays.Location = new Point(18, y);
        y += 34;
        s2.Controls.Add(intervalPanel);
        intervalPanel.Location = new Point(18, y);
        y += 38;
        y = Field(s2, y, "重复结束日期", _repeatUntil);
        _offsetsPanel.Margin = new Padding(0);
        s2.Controls.Add(_offsetsPanel);
        var offsetLabel = Ui.Label("提醒提前量（最多 5 档）", 8.5f, Ui.Muted);
        offsetLabel.Location = new Point(18, y);
        s2.Controls.Add(offsetLabel);
        _offsetsPanel.Location = new Point(18, y + 20);
        var offsetChoices = new (int Value, string Label)[]
        {
            (0, "到点"), (-5, "提前5分"), (-10, "提前10分"), (-30, "提前30分"),
            (-60, "提前1小时"), (-120, "提前2小时"),
        };
        var noRemind = new CheckBox { Text = "不提醒", AutoSize = true, Font = Ui.F(9f), BackColor = Ui.Card, Margin = new Padding(0, 2, 10, 2) };
        _offsetBoxes.Add((int.MinValue, noRemind));
        _offsetsPanel.Controls.Add(noRemind);
        foreach (var opt in offsetChoices)
        {
            var box = new CheckBox { Text = opt.Label, AutoSize = true, Font = Ui.F(9f), BackColor = Ui.Card, Margin = new Padding(0, 2, 10, 2), Tag = opt.Value };
            _offsetBoxes.Add((opt.Value, box));
            _offsetsPanel.Controls.Add(box);
        }
        y += 72;
        var maxPanel = new FlowLayoutPanel { AutoSize = true, FlowDirection = FlowDirection.LeftToRight, WrapContents = false, BackColor = Ui.Card, Margin = new Padding(0) };
        var maxLbl = Ui.Label("每天最多提醒", 8.5f, Ui.Muted);
        maxLbl.Margin = new Padding(0, 8, 6, 0);
        var maxUnit = Ui.Label("次", 8.5f, Ui.Muted);
        maxUnit.Margin = new Padding(6, 8, 0, 0);
        maxPanel.Controls.Add(maxLbl);
        maxPanel.Controls.Add(_remindMax);
        maxPanel.Controls.Add(maxUnit);
        s2.Controls.Add(maxPanel);
        maxPanel.Location = new Point(18, y);
        y += 36;
        FinishSection(s2, y);

        var s3 = AddSection("标签与备注");
        y = 34;
        y = Field(s3, y, "标签", _tags);
        y = Field(s3, y, "备注", _notes);
        FinishSection(s3, y);

        var s4 = AddSection("检查清单");
        y = 34;
        s4.Controls.Add(_checklist);
        _checklist.Location = new Point(18, y);
        _checklist.Width = 500;
        y += 98;
        s4.Controls.Add(_checkAdd);
        _checkAdd.Location = new Point(18, y);
        _checkAdd.Width = 400;
        var addCheck = new UiButton("添加", UiButtonKind.Soft) { Location = new Point(426, y), Width = 92, Height = 38 };
        addCheck.Click += (_, _) => AddChecklist();
        s4.Controls.Add(addCheck);
        var removeCheck = new UiButton("删除选中", UiButtonKind.Ghost) { Location = new Point(18, y + 44), Width = 110, Height = 32 };
        removeCheck.Click += (_, _) => RemoveSelected(_checklist);
        s4.Controls.Add(removeCheck);
        y += 82;
        FinishSection(s4, y);

        var s5 = AddSection("子任务");
        y = 34;
        s5.Controls.Add(_subtasks);
        _subtasks.Location = new Point(18, y);
        _subtasks.Width = 500;
        y += 98;
        s5.Controls.Add(_subAdd);
        _subAdd.Location = new Point(18, y);
        _subAdd.Width = 400;
        var addSub = new UiButton("添加", UiButtonKind.Soft) { Location = new Point(426, y), Width = 92, Height = 38 };
        addSub.Click += (_, _) => AddSubtask();
        s5.Controls.Add(addSub);
        var removeSub = new UiButton("删除选中", UiButtonKind.Ghost) { Location = new Point(18, y + 44), Width = 110, Height = 32 };
        removeSub.Click += (_, _) => RemoveSelected(_subtasks);
        s5.Controls.Add(removeSub);
        y += 82;
        FinishSection(s5, y);

        _checkAdd.Inner.KeyDown += (_, e) =>
        {
            if (e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; AddChecklist(); }
        };
        _subAdd.Inner.KeyDown += (_, e) =>
        {
            if (e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; AddSubtask(); }
        };
        _repeat.SelectedIndexChanged += (_, _) => UpdateRepeatVisibility();
        foreach (var (value, box) in _offsetBoxes)
        {
            box.CheckedChanged += (_, _) => OnOffsetChanged(box);
        }
        _body.Controls.AddRange(new Control[] { s1, s2, s3, s4, s5, _error });
        _error.Margin = new Padding(6, 4, 6, 12);

        var footer = new Panel { Dock = DockStyle.Bottom, Height = 64, BackColor = Ui.Card };
        footer.Paint += (_, e) =>
        {
            using var pen = new Pen(Ui.LineSoft);
            e.Graphics.DrawLine(pen, 0, 0, footer.Width, 0);
        };
        var cancel = new UiButton("取消", UiButtonKind.Secondary) { Width = 88, Height = 38, DialogResult = DialogResult.Cancel };
        _saveBtn = new UiButton(_taskId == null ? "创建任务" : "保存修改", UiButtonKind.Primary) { Width = 112, Height = 38 };
        _saveBtn.Click += async (_, _) => await SaveAsync();
        _pauseBtn = new UiButton("暂停任务", UiButtonKind.Ghost) { Width = 104, Height = 34, Visible = _taskId != null, LeftAlign = false };
        _pauseBtn.Click += async (_, _) => await TogglePauseAsync();
        _archiveBtn = new UiButton("归档", UiButtonKind.SoftDanger) { Width = 76, Height = 34, Visible = _taskId != null };
        _archiveBtn.Click += async (_, _) => await ArchiveAsync();
        var rightFlow = new FlowLayoutPanel { Dock = DockStyle.Right, Width = 310, FlowDirection = FlowDirection.RightToLeft, BackColor = Ui.Card, Padding = new Padding(0, 12, 16, 0), WrapContents = false };
        rightFlow.Controls.Add(_saveBtn);
        rightFlow.Controls.Add(cancel);
        var leftFlow = new FlowLayoutPanel { Dock = DockStyle.Left, Width = 250, FlowDirection = FlowDirection.LeftToRight, BackColor = Ui.Card, Padding = new Padding(16, 14, 0, 0), WrapContents = false };
        leftFlow.Controls.Add(_pauseBtn);
        leftFlow.Controls.Add(_archiveBtn);
        footer.Controls.Add(leftFlow);
        footer.Controls.Add(rightFlow);

        Controls.Add(_body);
        Controls.Add(footer);
        AcceptButton = _saveBtn;
        CancelButton = cancel;

        Shown += async (_, _) => await LoadAsync();
        ApplyDefaultNew();
    }

    private UiCard AddSection(string title)
    {
        var card = new UiCard { Width = 520, Height = 80, Padding = new Padding(0), Margin = new Padding(4, 6, 4, 0), Radius = 16 };
        var t = Ui.Label(title, 11f, Ui.Muted, true);
        t.Location = new Point(18, 12);
        card.Controls.Add(t);
        _body.Controls.Add(card);
        return card;
    }

    private void FinishSection(UiCard card, int y)
    {
        card.Height = y + 6;
    }

    private int Field(UiCard card, int y, string label, Control control)
    {
        var lbl = Ui.Label(label, 8.5f, Ui.Muted);
        lbl.Location = new Point(18, y);
        card.Controls.Add(lbl);
        control.Location = new Point(18, y + 20);
        control.Width = 500;
        card.Controls.Add(control);
        return y + 20 + control.Height + 10;
    }

    private int FieldPair(UiCard card, int y, string l1, Control c1, string l2, Control c2)
    {
        var a = Ui.Label(l1, 8.5f, Ui.Muted);
        a.Location = new Point(18, y);
        card.Controls.Add(a);
        c1.Location = new Point(18, y + 20);
        c1.Width = 240;
        card.Controls.Add(c1);
        var b = Ui.Label(l2, 8.5f, Ui.Muted);
        b.Location = new Point(276, y);
        card.Controls.Add(b);
        c2.Location = new Point(276, y + 20);
        c2.Width = 242;
        card.Controls.Add(c2);
        return y + 20 + Math.Max(c1.Height, c2.Height) + 10;
    }

    private void ApplyDefaultNew()
    {
        _project.Items.Add("收件箱（不关联项目）");
        foreach (var p in _projects) _project.Items.Add(p.Name);
        _project.SelectedIndex = 0;
        _priority.SelectedIndex = 1;
        _repeat.SelectedIndex = 0;
        _startDate.Value = DateTime.Today;
        _remindAt.Value = "09:00";
        _dueTime.Value = "";
        _dueDate.Value = "";
        _repeatUntil.Value = "";
        foreach (var (value, box) in _offsetBoxes)
        {
            if (value == 0) box.Checked = true;
            if (value == 0) break;
        }
        UpdateRepeatVisibility();
    }

    private async Task LoadAsync()
    {
        if (_taskId == null) return;
        _loading = true;
        try
        {
            var detail = await _api.GetNodeAsync(_state.Server, _state.Token ?? "", $"/tasks/{_taskId}");
            if (detail == null) return;
            _loaded = detail;
            _title.Value = Jx.S(detail, "title");
            var pid = Jx.L(detail, "projectId", 0);
            var pidx = _projects.FindIndex(p => p.Id == pid);
            _project.SelectedIndex = pidx >= 0 ? pidx + 1 : 0;
            _priority.SelectedIndex = Math.Max(0, Math.Min(2, Jx.I(detail, "priority", 1)));
            _startDate.Value = Jx.ParseDate(Jx.S(detail, "startDate"), DateTime.Today);
            _dueTime.Value = Jx.S(detail, "dueTime");
            _dueDate.Value = Jx.S(detail, "dueDate");
            _remindAt.Value = string.IsNullOrWhiteSpace(Jx.S(detail, "remindAt")) ? "09:00" : Jx.S(detail, "remindAt");
            _status = Jx.S(detail, "status", "active");
            _pauseBtn.Text = _status == "paused" ? "恢复任务" : "暂停任务";
            var offsets = Jx.A(detail, "remindOffsets");
            var list = new List<int>();
            foreach (var node in offsets)
            {
                if (node is System.Text.Json.Nodes.JsonValue jv && jv.TryGetValue<int>(out var n)) list.Add(n);
            }
            var noRemind = list.Count == 0;
            foreach (var (value, box) in _offsetBoxes)
            {
                if (value == int.MinValue) box.Checked = noRemind;
                else if (value != 0) box.Checked = list.Contains(value);
            }
            foreach (var (value, box) in _offsetBoxes)
            {
                if (value == 0) box.Checked = !noRemind && list.Contains(0);
            }
            _remindMax.Value = Math.Max(1, Math.Min(5, Jx.I(detail, "remindMax", 3)));
            _tags.Value = string.Join(", ", Jx.A(detail, "tags").Select(n => n?.ToString() ?? ""));
            _notes.Value = Jx.S(detail, "notes");
            _checklist.Items.Clear();
            foreach (var c in Jx.A(detail, "checklist"))
            {
                if (c == null) continue;
                var idx = _checklist.Items.Add(Jx.S(c, "text"));
                _checklist.SetItemChecked(idx, Jx.B(c, "done"));
            }
            _subtasks.Items.Clear();
            foreach (var c in Jx.A(detail, "subtasks"))
            {
                if (c == null) continue;
                var idx = _subtasks.Items.Add(Jx.S(c, "title"));
                _subtasks.SetItemChecked(idx, Jx.B(c, "done"));
            }
            var kind = Jx.S(detail, "kind", "once");
            var rrule = Jx.O(detail, "rrule");
            if (kind == "recurring" && rrule != null)
            {
                var type = Jx.S(rrule, "type", "daily");
                var interval = Jx.I(rrule, "interval", 1);
                _repeat.SelectedIndex = type switch
                {
                    "daily" => interval > 1 ? 2 : 1,
                    "weekly" => 3,
                    "monthly" => 4,
                    _ => 0,
                };
                _interval.Value = Math.Max(2, Math.Min(30, interval));
                _repeatUntil.Value = Jx.S(rrule, "until");
                if (type == "weekly")
                {
                    var days = Jx.A(rrule, "days");
                    for (var i = 0; i < 7; i++)
                        _weekdayBoxes[i].Checked = days.Any(n => n is System.Text.Json.Nodes.JsonValue jv && jv.TryGetValue<int>(out var d) && d == i + 1);
                }
            }
            else
            {
                _repeat.SelectedIndex = 0;
            }
            UpdateRepeatVisibility();
        }
        catch (Exception ex)
        {
            _error.Text = "读取任务失败：" + ex.Message;
        }
        finally
        {
            _loading = false;
        }
    }

    private void UpdateRepeatVisibility()
    {
        var mode = _repeat.SelectedIndex;
        _interval.Enabled = mode == 2;
        _weekdays.Visible = mode == 3;
        _repeatUntil.Visible = mode > 0;
    }

    private void OnOffsetChanged(CheckBox box)
    {
        var noRemind = _offsetBoxes.First(x => x.Value == int.MinValue).Box;
        if (box == noRemind && noRemind.Checked)
        {
            foreach (var (value, other) in _offsetBoxes)
                if (value != int.MinValue && other.Checked) other.Checked = false;
        }
        else if (box != noRemind && box.Checked)
        {
            noRemind.Checked = false;
        }
    }

    private void AddChecklist()
    {
        var text = _checkAdd.Value.Trim();
        if (string.IsNullOrEmpty(text) || _checklist.Items.Count >= 20) return;
        _checklist.Items.Add(text, false);
        _checkAdd.Value = "";
    }

    private void AddSubtask()
    {
        var text = _subAdd.Value.Trim();
        if (string.IsNullOrEmpty(text) || _subtasks.Items.Count >= 30) return;
        _subtasks.Items.Add(text, false);
        _subAdd.Value = "";
    }

    private static void RemoveSelected(CheckedListBox list)
    {
        if (list.SelectedIndex >= 0) list.Items.RemoveAt(list.SelectedIndex);
    }

    private async Task SaveAsync()
    {
        if (_loading) return;
        var title = _title.Value.Trim();
        if (title.Length == 0) { _error.Text = "请填写任务标题"; return; }
        var start = _startDate.Value.ToString("yyyy-MM-dd");
        var dueTime = _dueTime.Value.Trim();
        if (dueTime.Length > 0 && !System.Text.RegularExpressions.Regex.IsMatch(dueTime, "^([01]\\d|2[0-3]):[0-5]\\d$"))
        {
            _error.Text = "计划时间格式应为 HH:mm"; return;
        }
        var dueDate = _dueDate.Value.Trim();
        if (dueDate.Length > 0 && Jx.ParseDateOrNull(dueDate) == null)
        {
            _error.Text = "截止日期格式应为 YYYY-MM-DD"; return;
        }
        var remindAt = _remindAt.Value.Trim();
        if (!System.Text.RegularExpressions.Regex.IsMatch(remindAt, "^([01]\\d|2[0-3]):[0-5]\\d$")) { _error.Text = "提醒时刻格式应为 HH:mm"; return; }
        var until = _repeatUntil.Value.Trim();
        if (until.Length > 0 && Jx.ParseDateOrNull(until) == null) { _error.Text = "重复结束日期格式应为 YYYY-MM-DD"; return; }
        var reminders = _offsetBoxes.Where(x => x.Value != int.MinValue && x.Box.Checked).Select(x => x.Value).ToList();
        if (_offsetBoxes.First(x => x.Value == int.MinValue).Box.Checked) reminders.Clear();
        if (reminders.Count > 5) { _error.Text = "提醒提前量最多 5 档"; return; }

        object? rrule = null;
        var kind = "once";
        if (_repeat.SelectedIndex > 0)
        {
            kind = "recurring";
            var untilValue = until.Length > 0 ? until : null;
            if (_repeat.SelectedIndex == 1)
                rrule = new Dictionary<string, object?> { ["type"] = "daily", ["interval"] = 1, ["until"] = untilValue };
            else if (_repeat.SelectedIndex == 2)
                rrule = new Dictionary<string, object?> { ["type"] = "daily", ["interval"] = (int)_interval.Value, ["until"] = untilValue };
            else if (_repeat.SelectedIndex == 3)
            {
                var days = Enumerable.Range(0, 7).Where(i => _weekdayBoxes[i].Checked).Select(i => i + 1).ToList();
                if (days.Count == 0)
                {
                    var iso = (int)_startDate.Value.DayOfWeek;
                    days.Add(iso == 0 ? 7 : iso);
                }
                rrule = new Dictionary<string, object?> { ["type"] = "weekly", ["days"] = days, ["until"] = untilValue };
            }
            else
                rrule = new Dictionary<string, object?> { ["type"] = "monthly", ["day"] = _startDate.Value.Day, ["until"] = untilValue };
        }

        var checklist = new List<object>();
        for (var i = 0; i < _checklist.Items.Count; i++)
            checklist.Add(new Dictionary<string, object?> { ["text"] = _checklist.Items[i]?.ToString() ?? "", ["done"] = _checklist.GetItemChecked(i) });
        var subtasks = new List<object>();
        for (var i = 0; i < _subtasks.Items.Count; i++)
            subtasks.Add(new Dictionary<string, object?> { ["title"] = _subtasks.Items[i]?.ToString() ?? "", ["done"] = _subtasks.GetItemChecked(i) });

        var payload = new Dictionary<string, object?>
        {
            ["title"] = title,
            ["projectId"] = _project.SelectedIndex > 0 && _project.SelectedIndex - 1 < _projects.Count ? _projects[_project.SelectedIndex - 1].Id : null,
            ["priority"] = _priority.SelectedIndex,
            ["notes"] = _notes.Value.Trim(),
            ["tags"] = _tags.Value.Split(new[] { ',', '，', ' ', '#', '\t' }, StringSplitOptions.RemoveEmptyEntries)
                .Select(x => x.Trim()).Where(x => x.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).Take(5).ToList(),
            ["checklist"] = checklist,
            ["subtasks"] = subtasks,
            ["kind"] = kind,
            ["startDate"] = start,
            ["dueDate"] = dueDate.Length > 0 ? dueDate : null,
            ["dueTime"] = dueTime.Length > 0 ? dueTime : null,
            ["remindAt"] = remindAt,
            ["rrule"] = rrule,
            ["remindOffsets"] = reminders,
            ["remindMax"] = (int)_remindMax.Value,
        };

        _error.Text = "";
        _saveBtn.Enabled = false;
        try
        {
            if (_taskId == null)
            {
                await _api.PostNodeAsync(_state.Server, _state.Token ?? "", "/tasks", payload);
            }
            else
            {
                var version = _loaded != null ? Jx.I(_loaded, "version", 1) : 1;
                await _api.UpdateTaskAsync(_state.Server, _state.Token ?? "", _taskId.Value, payload, version);
            }
            DialogResult = DialogResult.OK;
            Close();
        }
        catch (Exception ex)
        {
            _error.Text = ex.Message;
        }
        finally
        {
            _saveBtn.Enabled = true;
        }
    }

    private async Task TogglePauseAsync()
    {
        if (_taskId == null) return;
        try
        {
            if (_status == "paused")
            {
                await _api.PostNodeAsync(_state.Server, _state.Token ?? "", $"/tasks/{_taskId}/resume");
                _status = "active";
                _pauseBtn.Text = "暂停任务";
                DialogResult = DialogResult.OK;
                Close();
                return;
            }
            var until = TextPromptDialog.Ask(this, "暂停任务", "暂停到指定日期（YYYY-MM-DD，留空表示手动恢复）", "");
            if (until == null) return;
            until = until.Trim();
            if (until.Length > 0 && (Jx.ParseDateOrNull(until) is not { } d || d.Date <= DateTime.Today))
            {
                _error.Text = "暂停日期必须晚于今天";
                return;
            }
            var body = new Dictionary<string, object?>();
            if (until.Length > 0) body["until"] = until;
            await _api.PostNodeAsync(_state.Server, _state.Token ?? "", $"/tasks/{_taskId}/pause", body);
            _status = "paused";
            _pauseBtn.Text = "恢复任务";
            DialogResult = DialogResult.OK;
            Close();
        }
        catch (Exception ex)
        {
            _error.Text = "操作失败：" + ex.Message;
        }
    }

    private async Task ArchiveAsync()
    {
        if (_taskId == null) return;
        if (MessageBox.Show(this, "归档任务？归档后任务会进入回收站，可在回收站恢复。", "归档任务",
                MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
        try
        {
            await _api.DeleteTaskAsync(_state.Server, _state.Token ?? "", _taskId.Value);
            DialogResult = DialogResult.OK;
            Close();
        }
        catch (Exception ex)
        {
            _error.Text = "归档失败：" + ex.Message;
        }
    }
}

public static class TextPromptDialog
{
    public static string? Ask(IWin32Window owner, string title, string hint, string initial)
    {
        using var form = new Form
        {
            Text = title,
            FormBorderStyle = FormBorderStyle.FixedDialog,
            StartPosition = FormStartPosition.CenterParent,
            MaximizeBox = false,
            MinimizeBox = false,
            ShowInTaskbar = false,
            ClientSize = new Size(380, 174),
            BackColor = Ui.Bg,
            Font = Ui.F(9.5f),
        };
        var label = Ui.Label(hint, 8.5f, Ui.Muted) ;
        label.Location = new Point(20, 18);
        var input = new UiTextBox("YYYY-MM-DD") { Location = new Point(20, 46), Width = 340, Value = initial };
        var ok = new UiButton("确定", UiButtonKind.Primary) { Location = new Point(258, 112), Width = 88, Height = 36, DialogResult = DialogResult.OK };
        var cancel = new UiButton("取消", UiButtonKind.Secondary) { Location = new Point(160, 112), Width = 88, Height = 36, DialogResult = DialogResult.Cancel };
        form.Controls.AddRange(new Control[] { label, input, ok, cancel });
        form.AcceptButton = ok;
        form.CancelButton = cancel;
        return form.ShowDialog(owner) == DialogResult.OK ? input.Value : null;
    }
}
