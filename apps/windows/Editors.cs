using System;
using System.Collections.Generic;
using System.Drawing;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>原生时间块新建 / 编辑弹窗。</summary>
public sealed class BlockEditorForm : Form
{
    private readonly Api _api;
    private readonly AppState _state;
    private readonly JsonNode? _block;
    private readonly long _blockId;
    private readonly long _seedTaskId;
    private readonly UiTextBox _title = new("时间块标题（必填）");
    private readonly DateTimePicker _date = new() { Format = DateTimePickerFormat.Custom, CustomFormat = "yyyy-MM-dd" };
    private readonly UiTextBox _start = new("09:00");
    private readonly UiTextBox _end = new("10:00");
    private readonly UiTextBox _notes = new("备注（可选）", multiline: true);
    private readonly Label _error = Ui.Label("", 8.5f, Ui.Danger);

    public BlockEditorForm(Api api, AppState state, string selectedDate, JsonNode? block, JsonNode? seedTask = null)
    {
        _api = api;
        _state = state;
        _block = block;
        _blockId = block == null ? 0 : Jx.L(block, "id");
        _seedTaskId = seedTask == null ? 0 : Jx.L(seedTask, "id");

        Text = _blockId > 0 ? "编辑时间块 · eToe" : "新建时间块 · eToe";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterParent;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ClientSize = new Size(500, 438);
        Ui.ApplyForm(this);

        _date.Font = Ui.F(9.5f);
        var y = 20;
        AddLabel("标题", y); y += 20;
        _title.Location = new Point(20, y); _title.Width = 460; Add(_title); y += 48;
        AddLabel("日期", y); y += 20;
        _date.Location = new Point(20, y); _date.Width = 160; Add(_date);
        AddLabelAt("开始", 200, y - 20);
        _start.Location = new Point(200, y); _start.Width = 120; Add(_start);
        AddLabelAt("结束", 340, y - 20);
        _end.Location = new Point(340, y); _end.Width = 120; Add(_end);
        y += 48;
        AddLabel("备注", y); y += 20;
        _notes.Location = new Point(20, y); _notes.Width = 460; _notes.Height = 92; Add(_notes); y += 102;

        _error.Location = new Point(20, y);
        Add(_error);
        var cancel = new UiButton("取消", UiButtonKind.Secondary) { Location = new Point(272, 386), Width = 88, Height = 36, DialogResult = DialogResult.Cancel };
        var save = new UiButton("保存", UiButtonKind.Primary) { Location = new Point(372, 386), Width = 108, Height = 36 };
        save.Click += async (_, _) => await SaveAsync();
        if (_blockId > 0)
        {
            var del = new UiButton("删除", UiButtonKind.SoftDanger) { Location = new Point(20, 386), Width = 76, Height = 36 };
            del.Click += async (_, _) =>
            {
                if (MessageBox.Show(this, "删除这个时间块？会进入回收站。", "删除时间块", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
                try
                {
                    await _api.DeleteNodeAsync(_state.Server, _state.Token ?? "", $"/blocks/{_blockId}");
                    DialogResult = DialogResult.OK;
                    Close();
                }
                catch (Exception ex) { _error.Text = ex.Message; }
            };
            Controls.Add(del);
        }
        Controls.Add(cancel);
        Controls.Add(save);
        AcceptButton = save;
        CancelButton = cancel;

        if (block != null)
        {
            _title.Value = Jx.S(block, "title");
            _date.Value = Jx.ParseDate(Jx.S(block, "date"), DateTime.Today);
            _start.Value = Jx.S(block, "startTime", "09:00");
            _end.Value = Jx.S(block, "endTime", "10:00");
            _notes.Value = Jx.S(block, "notes");
        }
        else
        {
            _date.Value = Jx.ParseDate(selectedDate, DateTime.Today);
            _title.Value = seedTask == null ? "" : Jx.S(seedTask, "title");
            var start = seedTask == null ? "09:00" : Jx.S(seedTask, "dueTime", "09:00");
            if (!Regex.IsMatch(start, "^([01]\\d|2[0-3]):[0-5]\\d$")) start = "09:00";
            _start.Value = start;
            if (DateTime.TryParseExact(start, "HH:mm", System.Globalization.CultureInfo.InvariantCulture, System.Globalization.DateTimeStyles.None, out var st))
            {
                var est = seedTask == null ? 60 : Jx.I(seedTask, "estimateMinutes", 60);
                if (est <= 0) est = 60;
                _end.Value = st.AddMinutes(Math.Min(est, 1439)).ToString("HH:mm");
            }
            else _end.Value = "10:00";
        }
    }

    private void AddLabel(string text, int y) => AddLabelAt(text, 20, y);
    private void AddLabelAt(string text, int x, int y)
    {
        var l = Ui.Label(text, 8.5f, Ui.Muted);
        l.Location = new Point(x, y);
        Controls.Add(l);
    }
    private void Add(Control c) => Controls.Add(c);

    private async Task SaveAsync()
    {
        var title = _title.Value.Trim();
        if (title.Length == 0) { _error.Text = "请填写标题"; return; }
        var start = _start.Value.Trim();
        var end = _end.Value.Trim();
        if (!Regex.IsMatch(start, "^([01]\\d|2[0-3]):[0-5]\\d$") || !Regex.IsMatch(end, "^([01]\\d|2[0-3]):[0-5]\\d$"))
        {
            _error.Text = "时间格式应为 HH:mm"; return;
        }
        if (start == end) { _error.Text = "结束时间不能等于开始时间"; return; }
        var payload = new Dictionary<string, object?>
        {
            ["title"] = title,
            ["date"] = _date.Value.ToString("yyyy-MM-dd"),
            ["startTime"] = start,
            ["endTime"] = end,
            ["notes"] = _notes.Value.Trim(),
        };
        try
        {
            if (_blockId > 0)
                await _api.PatchNodeAsync(_state.Server, _state.Token ?? "", $"/blocks/{_blockId}", payload);
            else
            {
                if (_seedTaskId > 0) payload["taskId"] = _seedTaskId;
                await _api.PostNodeAsync(_state.Server, _state.Token ?? "", "/blocks", payload);
            }
            DialogResult = DialogResult.OK;
            Close();
        }
        catch (Exception ex) { _error.Text = ex.Message; }
    }
}

/// <summary>目标新建 / 编辑弹窗。</summary>
public sealed class GoalEditorForm : Form
{
    private readonly Api _api;
    private readonly AppState _state;
    private readonly JsonNode? _goal;
    private readonly long _id;
    private readonly UiTextBox _title = new("目标标题（必填）");
    private readonly UiNumber _target = new() { DecimalPlaces = 2, Minimum = 0.01m, Maximum = 1000000, Increment = 1, Value = 10 };
    private readonly UiNumber _current = new() { DecimalPlaces = 2, Minimum = 0, Maximum = 1000000, Increment = 1, Value = 0 };
    private readonly UiTextBox _unit = new("单位，例如：次 / 小时 / 本");
    private readonly UiTextBox _due = new("截止日期 YYYY-MM-DD，可留空");
    private readonly UiTextBox _notes = new("备注（可选）", multiline: true);
    private readonly Label _error = Ui.Label("", 8.5f, Ui.Danger);

    public GoalEditorForm(Api api, AppState state, JsonNode? goal)
    {
        _api = api;
        _state = state;
        _goal = goal;
        _id = goal == null ? 0 : Jx.L(goal, "id");
        Text = _id > 0 ? "编辑目标 · eToe" : "新建目标 · eToe";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterParent;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ClientSize = new Size(500, 438);
        Ui.ApplyForm(this);

        var y = 20;
        Label("标题", 20, y); y += 20;
        _title.Location = new Point(20, y); _title.Width = 460; Controls.Add(_title); y += 48;
        Label("当前进度", 20, y); Label("目标值", 200, y); Label("单位", 380, y); y += 20;
        _current.Location = new Point(20, y); _current.Width = 150; Controls.Add(_current);
        _target.Location = new Point(200, y); _target.Width = 150; Controls.Add(_target);
        _unit.Location = new Point(380, y); _unit.Width = 100; Controls.Add(_unit); y += 48;
        Label("截止日期", 20, y); y += 20;
        _due.Location = new Point(20, y); _due.Width = 220; Controls.Add(_due); y += 48;
        Label("备注", 20, y); y += 20;
        _notes.Location = new Point(20, y); _notes.Width = 460; _notes.Height = 84; Controls.Add(_notes); y += 94;
        _error.Location = new Point(20, y); Controls.Add(_error);

        var cancel = new UiButton("取消", UiButtonKind.Secondary) { Location = new Point(276, 386), Width = 88, Height = 36, DialogResult = DialogResult.Cancel };
        var save = new UiButton(_id > 0 ? "保存修改" : "创建目标", UiButtonKind.Primary) { Location = new Point(372, 386), Width = 108, Height = 36 };
        save.Click += async (_, _) => await SaveAsync();
        Controls.Add(cancel);
        Controls.Add(save);
        AcceptButton = save;
        CancelButton = cancel;

        if (goal != null)
        {
            _title.Value = Jx.S(goal, "title");
            _current.Value = Clamp((decimal)Jx.D(goal, "currentValue"), _current.Minimum, _current.Maximum);
            _target.Value = Clamp((decimal)Jx.D(goal, "targetValue", 1), _target.Minimum, _target.Maximum);
            _unit.Value = Jx.S(goal, "unit");
            _due.Value = Jx.S(goal, "dueDate");
            _notes.Value = Jx.S(goal, "notes");
        }
    }

    private static decimal Clamp(decimal v, decimal min, decimal max) => Math.Max(min, Math.Min(max, v));

    private void Label(string text, int x, int y)
    {
        var l = Ui.Label(text, 8.5f, Ui.Muted);
        l.Location = new Point(x, y);
        Controls.Add(l);
    }

    private async Task SaveAsync()
    {
        var title = _title.Value.Trim();
        if (title.Length == 0) { _error.Text = "请填写目标标题"; return; }
        var due = _due.Value.Trim();
        if (due.Length > 0 && Jx.ParseDateOrNull(due) == null) { _error.Text = "截止日期格式应为 YYYY-MM-DD"; return; }
        if (_target.Value <= 0) { _error.Text = "目标值要大于 0"; return; }
        var payload = new Dictionary<string, object?>
        {
            ["title"] = title,
            ["notes"] = _notes.Value.Trim(),
            ["targetValue"] = (double)_target.Value,
            ["currentValue"] = (double)_current.Value,
            ["unit"] = _unit.Value.Trim(),
            ["dueDate"] = due.Length > 0 ? due : null,
        };
        try
        {
            if (_id > 0) await _api.PatchNodeAsync(_state.Server, _state.Token ?? "", $"/goals/{_id}", payload);
            else
            {
                payload["status"] = "active";
                await _api.PostNodeAsync(_state.Server, _state.Token ?? "", "/goals", payload);
            }
            DialogResult = DialogResult.OK;
            Close();
        }
        catch (Exception ex) { _error.Text = ex.Message; }
    }
}
