using System;
using System.Drawing;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>托盘面板右键「仅改这一次」：只调整这一条实例的日期与时刻，或跳过这次</summary>
public sealed class InstanceEditForm : Form
{
    private readonly DateTimePicker _date = new()
    {
        Location = new Point(112, 86),
        Width = 132,
        Format = DateTimePickerFormat.Custom,
        CustomFormat = "yyyy-MM-dd",
    };

    private readonly DateTimePicker _time = new()
    {
        Location = new Point(252, 86),
        Width = 90,
        Format = DateTimePickerFormat.Custom,
        CustomFormat = "HH:mm",
        ShowUpDown = true,
    };

    public bool SkipRequested { get; private set; }
    public string DateValue => _date.Value.ToString("yyyy-MM-dd");
    public string TimeValue => _time.Value.ToString("HH:mm");

    public InstanceEditForm(PlanItem item)
    {
        Text = "仅改这一次";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        TopMost = true;
        ShowInTaskbar = false;
        MaximizeBox = false;
        MinimizeBox = false;
        ClientSize = new Size(420, 196);
        BackColor = Color.White;
        Font = new Font("Microsoft YaHei UI", 9.5f);

        var local = item.DueAt.ToLocalTime();
        _date.Value = local.DateTime.Date;
        _time.Value = DateTime.Today.Add(local.TimeOfDay);

        var info = new Label
        {
            Text = $"{item.Title}\r\n原定 {local:M月d日 HH:mm} · 只改这一次，不影响模板和以后的循环。",
            Location = new Point(18, 16),
            Width = 384,
            Height = 48,
            AutoEllipsis = true,
            ForeColor = Color.FromArgb(0x57, 0x54, 0x4C),
        };
        var dateLabel = new Label
        {
            Text = "日期与时间",
            Location = new Point(18, 90),
            AutoSize = true,
            ForeColor = Color.FromArgb(0x57, 0x54, 0x4C),
        };
        var hint = new Label
        {
            Text = "改期会清掉这条的推迟/静音状态，并按新时间提醒。",
            Location = new Point(18, 122),
            Width = 384,
            Height = 20,
            ForeColor = Color.FromArgb(0xA0, 0x9C, 0x92),
        };

        var skip = new Button
        {
            Text = "跳过这次",
            Location = new Point(18, 154),
            Width = 88,
            Height = 30,
        };
        skip.Click += (_, _) =>
        {
            SkipRequested = true;
            DialogResult = DialogResult.Abort;
            Close();
        };
        var cancel = new Button
        {
            Text = "取消",
            Location = new Point(228, 154),
            Width = 82,
            Height = 30,
            DialogResult = DialogResult.Cancel,
        };
        var save = new Button
        {
            Text = "保存",
            Location = new Point(320, 154),
            Width = 82,
            Height = 30,
            BackColor = Color.FromArgb(0x2F, 0x6F, 0x5E),
            ForeColor = Color.White,
            FlatStyle = FlatStyle.Flat,
        };
        save.FlatAppearance.BorderSize = 0;
        save.Click += (_, _) =>
        {
            DialogResult = DialogResult.OK;
            Close();
        };

        Controls.AddRange(new Control[] { info, dateLabel, _date, _time, hint, skip, cancel, save });
        AcceptButton = save;
        CancelButton = cancel;
    }
}
