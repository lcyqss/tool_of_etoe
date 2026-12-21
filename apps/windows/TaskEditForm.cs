using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Linq;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>
/// 托盘面板右键「编辑任务」：标题 / 日期时间 / 项目 / 循环 / 提醒 / 优先级 / 标签 / 备注 / 检查清单。
/// 保存时带 If-Match 乐观锁版本号。
/// </summary>
public sealed class TaskEditForm : Form
{
    private readonly TaskDetail _original;
    private readonly List<ProjectBrief> _projects;

    private readonly TextBox _title = new()
    {
        Location = new Point(98, 18),
        Width = 324,
        MaxLength = 80,
    };

    private readonly DateTimePicker _date = new()
    {
        Location = new Point(106, 54),
        Width = 132,
        Format = DateTimePickerFormat.Custom,
        CustomFormat = "yyyy-MM-dd",
    };

    private readonly CheckBox _allDay = new()
    {
        Text = "全天",
        Location = new Point(246, 56),
        AutoSize = true,
    };

    private readonly DateTimePicker _time = new()
    {
        Location = new Point(320, 54),
        Width = 90,
        Format = DateTimePickerFormat.Custom,
        CustomFormat = "HH:mm",
        ShowUpDown = true,
    };

    private readonly ComboBox _project = new()
    {
        Location = new Point(98, 90),
        Width = 220,
        DropDownStyle = ComboBoxStyle.DropDownList,
    };

    private readonly ComboBox _repeat = new()
    {
        Location = new Point(98, 126),
        Width = 140,
        DropDownStyle = ComboBoxStyle.DropDownList,
    };

    private readonly Panel _repeatDetail = new()
    {
        Location = new Point(98, 158),
        Size = new Size(326, 28),
    };

    private readonly NumericUpDown _interval = new()
    {
        Minimum = 2,
        Maximum = 30,
        Value = 2,
        Width = 56,
        Location = new Point(32, 2),
    };

    private readonly NumericUpDown _monthDay = new()
    {
        Minimum = 1,
        Maximum = 31,
        Value = 1,
        Width = 56,
        Location = new Point(36, 2),
    };

    private readonly CheckBox[] _weekdayBoxes = new CheckBox[7];

    private readonly CheckBox _noRemind = new()
    {
        Text = "不提醒",
        AutoSize = true,
        Margin = new Padding(0, 0, 8, 2),
    };

    private readonly FlowLayoutPanel _offsetsPanel = new()
    {
        Location = new Point(98, 194),
        Size = new Size(326, 74),
        WrapContents = true,
        Margin = new Padding(0),
    };

    private readonly List<(int Value, CheckBox Box)> _offsetBoxes = new();
    private bool _offsetsGuard;

    private readonly NumericUpDown _remindMax = new()
    {
        Location = new Point(98, 274),
        Width = 56,
        Minimum = 1,
        Maximum = 5,
        Value = 3,
    };

    private readonly ComboBox _priority = new()
    {
        Location = new Point(98, 310),
        Width = 120,
        DropDownStyle = ComboBoxStyle.DropDownList,
    };

    private readonly TextBox _tags = new()
    {
        Location = new Point(98, 346),
        Width = 204,
        MaxLength = 120,
    };

    private readonly TextBox _notes = new()
    {
        Location = new Point(98, 382),
        Width = 324,
        Height = 64,
        Multiline = true,
        ScrollBars = ScrollBars.Vertical,
        MaxLength = 2000,
    };

    private readonly CheckedListBox _checklist = new()
    {
        Location = new Point(98, 456),
        Size = new Size(324, 84),
        CheckOnClick = true,
        IntegralHeight = false,
    };

    private readonly TextBox _checkInput = new()
    {
        Location = new Point(98, 548),
        Width = 242,
        MaxLength = 60,
    };

    private readonly Label _error = new()
    {
        Location = new Point(98, 610),
        Width = 324,
        Height = 22,
        ForeColor = Color.FromArgb(0xC0, 0x39, 0x2B),
    };

    public string TitleValue => _title.Text.Trim();
    public string DateValue => _date.Value.ToString("yyyy-MM-dd");
    public string? DueTimeValue => _allDay.Checked ? null : _time.Value.ToString("HH:mm");
    public string RemindAtValue => _time.Value.ToString("HH:mm");
    public int PriorityValue => Math.Max(0, Math.Min(2, _priority.SelectedIndex));
    public string NotesValue => _notes.Text.Trim();
    public long? ProjectIdValue =>
        _project.SelectedIndex > 0 && _project.SelectedIndex - 1 < _projects.Count
            ? _projects[_project.SelectedIndex - 1].Id
            : null;
    public string RepeatKindValue => _repeat.SelectedIndex <= 0 ? "once" : "recurring";

    public Dictionary<string, object?>? RruleValue
    {
        get
        {
            if (_repeat.SelectedIndex <= 0) return null;
            var rr = new QuickRepeat();
            if (_repeat.SelectedIndex == 1)
            {
                rr.Kind = "daily";
                rr.Interval = 1;
            }
            else if (_repeat.SelectedIndex == 2)
            {
                rr.Kind = "daily";
                rr.Interval = (int)_interval.Value;
            }
            else if (_repeat.SelectedIndex == 3)
            {
                rr.Kind = "weekly";
                var days = _weekdayBoxes
                    .Select((box, idx) => (box, idx))
                    .Where(x => x.box.Checked)
                    .Select(x => x.idx + 1)
                    .ToList();
                if (days.Count == 0) days.Add(IsoWeekday(_date.Value));
                rr.Days = days;
            }
            else
            {
                rr.Kind = "monthly";
                rr.Day = (int)_monthDay.Value;
            }
            var dict = rr.ToRrule() ?? new Dictionary<string, object?>();
            if (!string.IsNullOrWhiteSpace(_original.Rrule?.Until)) dict["until"] = _original.Rrule!.Until;
            return dict;
        }
    }

    public List<int> RemindOffsetsValue =>
        _noRemind.Checked ? new List<int>() : _offsetBoxes.Where(o => o.Box.Checked).Select(o => o.Value).ToList();

    public int RemindMaxValue => (int)_remindMax.Value;

    public List<Dictionary<string, object?>> ChecklistValue
    {
        get
        {
            var list = new List<Dictionary<string, object?>>();
            for (var i = 0; i < _checklist.Items.Count; i++)
            {
                var text = (_checklist.GetItemText(_checklist.Items[i]) ?? "").Trim();
                if (text.Length == 0) continue;
                list.Add(new Dictionary<string, object?>
                {
                    ["text"] = text,
                    ["done"] = _checklist.GetItemChecked(i),
                });
            }
            return list;
        }
    }

    public List<string> TagsValue => _tags.Text
        .Split(new[] { ',', '，', ' ', '#', '\t' }, StringSplitOptions.RemoveEmptyEntries)
        .Select((x) => x.Trim())
        .Where((x) => x.Length > 0)
        .Distinct(StringComparer.OrdinalIgnoreCase)
        .Take(5)
        .ToList();

    public TaskEditForm(TaskDetail task, IReadOnlyList<ProjectBrief> projects)
    {
        _original = task;
        _projects = projects.ToList();

        Text = "编辑任务";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ClientSize = new Size(440, 684);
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

        _project.Items.Add("收件箱（不关联项目）");
        foreach (var p in _projects) _project.Items.Add(p.Name);
        var projectIndex = _projects.FindIndex((p) => p.Id == task.ProjectId);
        _project.SelectedIndex = projectIndex >= 0 ? projectIndex + 1 : 0;

        _repeat.Items.AddRange(new object[] { "不循环", "每天", "每 N 天", "每周", "每月" });
        var repeatIndex = 0;
        if (task.Kind == "recurring" && task.Rrule != null)
        {
            repeatIndex = task.Rrule.Type switch
            {
                "daily" => (task.Rrule.Interval ?? 1) > 1 ? 2 : 1,
                "weekly" => 3,
                "monthly" => 4,
                _ => 0,
            };
        }
        _interval.Value = Math.Clamp(task.Rrule?.Interval ?? 2, 2, 30);
        _monthDay.Value = Math.Clamp(task.Rrule?.Day ?? d.Day, 1, 31);
        for (var i = 0; i < 7; i++)
        {
            var dayIndex = i + 1;
            _weekdayBoxes[i] = new CheckBox
            {
                Text = "一二三四五六日"[i].ToString(),
                Location = new Point(i * 42, 4),
                Width = 38,
                AutoSize = false,
            };
            if (task.Rrule?.Type == "weekly" && (task.Rrule.Days ?? new List<int>()).Contains(dayIndex))
            {
                _weekdayBoxes[i].Checked = true;
            }
        }
        _repeat.SelectedIndex = repeatIndex;
        _repeat.SelectedIndexChanged += (_, _) => RebuildRepeatDetail();
        RebuildRepeatDetail();

        _priority.Items.AddRange(new object[] { "低", "普通", "高" });
        _priority.SelectedIndex = Math.Max(0, Math.Min(2, task.Priority));
        _tags.Text = string.Join(", ", task.Tags ?? new List<string>());
        _notes.Text = task.Notes ?? "";

        // 提醒：不提醒 / 到点 / 各提前量，最多 5 档
        _noRemind.CheckedChanged += (_, _) => OnOffsetChanged(_noRemind);
        _offsetsPanel.Controls.Add(_noRemind);
        var choices = new (int Value, string Label)[]
        {
            (0, "到点"),
            (-5, "提前5分"),
            (-10, "提前10分"),
            (-30, "提前30分"),
            (-60, "提前1小时"),
            (-120, "提前2小时"),
        };
        var offsets = task.RemindOffsets ?? new List<int> { 0 };
        if (offsets.Count == 0) _noRemind.Checked = true;
        foreach (var (value, label) in choices)
        {
            var box = new CheckBox
            {
                Text = label,
                AutoSize = true,
                Margin = new Padding(0, 0, 8, 2),
                Checked = offsets.Contains(value),
            };
            box.CheckedChanged += (_, _) => OnOffsetChanged(box);
            _offsetBoxes.Add((value, box));
            _offsetsPanel.Controls.Add(box);
        }
        _remindMax.Value = Math.Clamp(task.RemindMax, 1, 5);
        _remindMax.Enabled = _offsetBoxes.Any((o) => o.Box.Checked);

        foreach (var item in task.Checklist ?? new List<TaskChecklistItem>())
        {
            if (string.IsNullOrWhiteSpace(item.Text)) continue;
            var idx = _checklist.Items.Add(item.Text.Trim());
            _checklist.SetItemChecked(idx, item.Done);
            if (_checklist.Items.Count >= 20) break;
        }

        var checkAdd = new Button
        {
            Text = "添加",
            Location = new Point(346, 546),
            Width = 76,
            Height = 28,
        };
        checkAdd.Click += (_, _) => AddCheckItem();
        var checkRemove = new Button
        {
            Text = "删除选中项",
            Location = new Point(98, 578),
            Width = 96,
            Height = 28,
        };
        checkRemove.Click += (_, _) =>
        {
            if (_checklist.SelectedIndex < 0)
            {
                _error.Text = "先在上面选中要删除的清单项";
                return;
            }
            _checklist.Items.RemoveAt(_checklist.SelectedIndex);
            _error.Text = "";
        };
        _checkInput.KeyDown += (_, e) =>
        {
            if (e.KeyCode == Keys.Enter)
            {
                e.SuppressKeyPress = true;
                AddCheckItem();
            }
        };
        _checklist.KeyDown += (_, e) =>
        {
            if (e.KeyCode == Keys.Delete && _checklist.SelectedIndex >= 0)
            {
                _checklist.Items.RemoveAt(_checklist.SelectedIndex);
                _error.Text = "";
            }
        };

        Controls.Add(Label("标题", 18, 22));
        Controls.Add(_title);
        Controls.Add(Label("日期与时间", 18, 58));
        Controls.Add(_date);
        Controls.Add(_allDay);
        Controls.Add(_time);
        Controls.Add(Label("项目", 18, 94));
        Controls.Add(_project);
        Controls.Add(Label("循环", 18, 130));
        Controls.Add(_repeat);
        Controls.Add(_repeatDetail);
        Controls.Add(Label("提醒", 18, 198));
        Controls.Add(_offsetsPanel);
        Controls.Add(Label("每天最多", 18, 278));
        Controls.Add(_remindMax);
        Controls.Add(new Label
        {
            Text = "次（推迟和逾期催促不占次数）",
            Location = new Point(160, 278),
            AutoSize = true,
            ForeColor = Color.FromArgb(0xA0, 0x9C, 0x92),
        });
        Controls.Add(Label("优先级", 18, 314));
        Controls.Add(_priority);
        Controls.Add(Label("标签", 18, 350));
        Controls.Add(_tags);
        Controls.Add(new Label
        {
            Text = "最多 5 个",
            Location = new Point(306, 350),
            AutoSize = true,
            ForeColor = Color.FromArgb(0xA0, 0x9C, 0x92),
        });
        Controls.Add(Label("备注", 18, 386));
        Controls.Add(_notes);
        Controls.Add(Label("检查清单", 18, 460));
        Controls.Add(_checklist);
        Controls.Add(_checkInput);
        Controls.Add(checkAdd);
        Controls.Add(checkRemove);
        Controls.Add(new Label
        {
            Text = "勾选表示已完成，最多 20 项",
            Location = new Point(202, 584),
            AutoSize = true,
            ForeColor = Color.FromArgb(0xA0, 0x9C, 0x92),
        });
        Controls.Add(_error);

        var save = new Button
        {
            Text = "保存",
            Location = new Point(242, 640),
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
            if (RemindOffsetsValue.Count > 5)
            {
                _error.Text = "最多选择 5 个提醒提前量";
                return;
            }
            DialogResult = DialogResult.OK;
            Close();
        };
        var cancel = new Button
        {
            Text = "取消",
            Location = new Point(336, 640),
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

    private void RebuildRepeatDetail()
    {
        _repeatDetail.Controls.Clear();
        var muted = Color.FromArgb(0xA0, 0x9C, 0x92);
        switch (_repeat.SelectedIndex)
        {
            case 2:
                _repeatDetail.Controls.Add(new Label { Text = "每", Location = new Point(0, 6), AutoSize = true, ForeColor = muted });
                _repeatDetail.Controls.Add(_interval);
                _repeatDetail.Controls.Add(new Label { Text = "天执行一次", Location = new Point(96, 6), AutoSize = true, ForeColor = muted });
                break;
            case 3:
                var any = _weekdayBoxes.Any((b) => b.Checked);
                if (!any)
                {
                    var iso = IsoWeekday(_date.Value);
                    _weekdayBoxes[iso - 1].Checked = true;
                }
                foreach (var box in _weekdayBoxes) _repeatDetail.Controls.Add(box);
                break;
            case 4:
                _repeatDetail.Controls.Add(new Label { Text = "每月", Location = new Point(0, 6), AutoSize = true, ForeColor = muted });
                _repeatDetail.Controls.Add(_monthDay);
                _repeatDetail.Controls.Add(new Label { Text = "号（小月自动落到月末）", Location = new Point(100, 6), AutoSize = true, ForeColor = muted });
                break;
            case 1:
                _repeatDetail.Controls.Add(new Label { Text = "每天执行一次", Location = new Point(0, 6), AutoSize = true, ForeColor = muted });
                break;
            default:
                _repeatDetail.Controls.Add(new Label { Text = "只出现一次", Location = new Point(0, 6), AutoSize = true, ForeColor = muted });
                break;
        }
    }

    private void OnOffsetChanged(CheckBox changed)
    {
        if (_offsetsGuard) return;
        _offsetsGuard = true;
        if (changed == _noRemind)
        {
            if (_noRemind.Checked)
            {
                foreach (var (_, box) in _offsetBoxes) box.Checked = false;
            }
        }
        else if (changed.Checked)
        {
            _noRemind.Checked = false;
        }
        _remindMax.Enabled = _offsetBoxes.Any((o) => o.Box.Checked);
        _offsetsGuard = false;
        _error.Text = "";
    }

    private void AddCheckItem()
    {
        var text = _checkInput.Text.Trim();
        if (text.Length == 0) return;
        if (_checklist.Items.Count >= 20)
        {
            _error.Text = "检查清单最多 20 项";
            return;
        }
        _checklist.Items.Add(text.Length > 60 ? text[..60] : text);
        _checkInput.Text = "";
        _error.Text = "";
    }

    private static int IsoWeekday(DateTime dt)
    {
        var w = (int)dt.DayOfWeek;
        return w == 0 ? 7 : w;
    }

    private static Label Label(string text, int x, int y) => new()
    {
        Text = text,
        Location = new Point(x, y),
        AutoSize = true,
        ForeColor = Color.FromArgb(0x57, 0x54, 0x4C),
    };
}
