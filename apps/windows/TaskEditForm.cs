using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Linq;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>托盘面板右键「编辑任务」：编辑标题/日期时间/优先级/标签/备注</summary>
public sealed class TaskEditForm : Form
{
    private readonly TextBox _title = new()
    {
        Location = new Point(88, 18),
        Width = 300,
        MaxLength = 80,
    };

    private readonly DateTimePicker _date = new()
    {
        Location = new Point(88, 54),
        Width = 150,
        Format = DateTimePickerFormat.Custom,
        CustomFormat = "yyyy-MM-dd",
    };

    private readonly CheckBox _allDay = new()
    {
        Text = "全天",
        Location = new Point(248, 56),
        AutoSize = true,
    };

    private readonly DateTimePicker _time = new()
    {
        Location = new Point(302, 54),
        Width = 86,
        Format = DateTimePickerFormat.Custom,
        CustomFormat = "HH:mm",
        ShowUpDown = true,
    };

    private readonly ComboBox _priority = new()
    {
        Location = new Point(88, 90),
        Width = 120,
        DropDownStyle = ComboBoxStyle.DropDownList,
    };

    private readonly TextBox _tags = new()
    {
        Location = new Point(88, 126),
        Width = 300,
        MaxLength = 120,
    };

    private readonly TextBox _notes = new()
    {
        Location = new Point(88, 162),
        Width = 300,
        Height = 96,
        Multiline = true,
        ScrollBars = ScrollBars.Vertical,
        MaxLength = 2000,
    };

    private readonly Label _error = new()
    {
        Location = new Point(88, 264),
        Width = 300,
        Height = 22,
        ForeColor = Color.FromArgb(0xC0, 0x39, 0x2B),
    };

    public string TitleValue => _title.Text.Trim();
    public string DateValue => _date.Value.ToString("yyyy-MM-dd");
    public string? DueTimeValue => _allDay.Checked ? null : _time.Value.ToString("HH:mm");
    public int PriorityValue => Math.Max(0, Math.Min(2, _priority.SelectedIndex));
    public string NotesValue => _notes.Text.Trim();
    public List<string> TagsValue => _tags.Text
        .Split(new[] { ',', '，', ' ', '#', '\t' }, StringSplitOptions.RemoveEmptyEntries)
        .Select((x) => x.Trim())
        .Where((x) => x.Length > 0)
        .Distinct(StringComparer.OrdinalIgnoreCase)
        .Take(5)
        .ToList();

    public TaskEditForm(TaskDetail task)
    {
        Text = "编辑任务";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ClientSize = new Size(410, 340);
        BackColor = Color.White;
        Font = new Font("Microsoft YaHei UI", 9.5f);

        _title.Text = task.Title;
        if (DateTime.TryParseExact(task.StartDate, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d))
        {
            _date.Value = d;
        }
        _allDay.Checked = string.IsNullOrEmpty(task.DueTime);
        var clock = !string.IsNullOrEmpty(task.DueTime) ? task.DueTime : task.RemindAt;
        if (!string.IsNullOrEmpty(clock) &&
            DateTime.TryParseExact(clock, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var t))
        {
            _time.Value = DateTime.Today.Add(t.TimeOfDay);
        }
        else
        {
            _time.Value = DateTime.Today.AddHours(9);
        }
        _time.Enabled = !_allDay.Checked;
        _allDay.CheckedChanged += (_, _) => _time.Enabled = !_allDay.Checked;

        _priority.Items.AddRange(new object[] { "低", "普通", "高" });
        _priority.SelectedIndex = Math.Max(0, Math.Min(2, task.Priority));
        _tags.Text = string.Join(", ", task.Tags ?? new List<string>());
        _notes.Text = task.Notes ?? "";

        Controls.Add(Label("标题", 18, 22));
        Controls.Add(_title);
        Controls.Add(Label("日期与时间", 18, 58));
        Controls.Add(_date);
        Controls.Add(_allDay);
        Controls.Add(_time);
        Controls.Add(Label("优先级", 18, 94));
        Controls.Add(_priority);
        Controls.Add(Label("标签", 18, 130));
        Controls.Add(_tags);
        Controls.Add(new Label
        {
            Text = "用逗号或空格分隔，最多 5 个",
            Location = new Point(196, 130),
            AutoSize = true,
            ForeColor = Color.FromArgb(0xA0, 0x9C, 0x92),
        });
        Controls.Add(Label("备注", 18, 166));
        Controls.Add(_notes);
        Controls.Add(_error);

        var save = new Button
        {
            Text = "保存",
            Location = new Point(206, 296),
            Width = 88,
            Height = 30,
            BackColor = Color.FromArgb(0x2F, 0x6F, 0x5E),
            ForeColor = Color.White,
            FlatStyle = FlatStyle.Flat,
        };
        save.FlatAppearance.BorderSize = 0;
        save.Click += (_, _) =>
        {
            if (string.IsNullOrWhiteSpace(_title.Text))
            {
                _error.Text = "先写点什么吧";
                return;
            }
            DialogResult = DialogResult.OK;
            Close();
        };
        var cancel = new Button
        {
            Text = "取消",
            Location = new Point(302, 296),
            Width = 86,
            Height = 30,
            DialogResult = DialogResult.Cancel,
        };
        Controls.Add(save);
        Controls.Add(cancel);
        AcceptButton = save;
        CancelButton = cancel;
        Shown += (_, _) =>
        {
            _title.Focus();
            _title.SelectAll();
        };
    }

    private static Label Label(string text, int x, int y) => new()
    {
        Text = text,
        Location = new Point(x, y),
        AutoSize = true,
        ForeColor = Color.FromArgb(0x57, 0x54, 0x4C),
    };
}
