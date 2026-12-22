using System;
using System.Drawing;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>托盘面板右键「仅改这一次」：只调整这一条实例的日期与时刻，或跳过这次。</summary>
public sealed class InstanceEditForm : Form
{
    private readonly DateTimePicker _date = new()
    {
        Location = new Point(20, 98),
        Width = 160,
        Format = DateTimePickerFormat.Custom,
        CustomFormat = "yyyy-MM-dd",
    };

    private readonly DateTimePicker _time = new()
    {
        Location = new Point(190, 98),
        Width = 96,
        Format = DateTimePickerFormat.Custom,
        CustomFormat = "HH:mm",
        ShowUpDown = true,
    };

    public bool SkipRequested { get; private set; }
    public string DateValue => _date.Value.ToString("yyyy-MM-dd");
    public string TimeValue => _time.Value.ToString("HH:mm");

    public InstanceEditForm(PlanItem item)
    {
        Text = "仅改这一次 · eToe";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        TopMost = true;
        ShowInTaskbar = false;
        MaximizeBox = false;
        MinimizeBox = false;
        ClientSize = new Size(456, 222);
        Ui.ApplyForm(this);
        AutoScaleMode = AutoScaleMode.None;

        var local = item.DueAt.ToLocalTime();
        _date.Value = local.DateTime.Date;
        _time.Value = DateTime.Today.Add(local.TimeOfDay);
        _date.Font = Ui.F(10f);
        _time.Font = Ui.F(10f);

        var title = Ui.Label(string.IsNullOrEmpty(item.Title) ? "仅改这一次" : item.Title, 10.5f, Ui.Ink, true);
        title.Location = new Point(20, 18);
        title.MaximumSize = new Size(416, 0);
        var sub = Ui.Label($"原定 {local:M月d日 HH:mm} · 只改这一次，不影响模板和以后的循环。", 8.5f, Ui.Muted);
        sub.Location = new Point(20, 46);
        var dateLabel = Ui.Label("日期与时间", 8.5f, Ui.Muted);
        dateLabel.Location = new Point(20, 76);
        var hint = Ui.Label("改期会清掉这条的推迟/静音状态，并按新时间提醒。", 8.5f, Ui.Faint);
        hint.Location = new Point(20, 140);

        var skip = new UiButton("跳过这次", UiButtonKind.SoftDanger) { Location = new Point(20, 170), Width = 94, Height = 36 };
        skip.Click += (_, _) =>
        {
            SkipRequested = true;
            DialogResult = DialogResult.Abort;
            Close();
        };
        var cancel = new UiButton("取消", UiButtonKind.Secondary) { Location = new Point(250, 170), Width = 88, Height = 36, DialogResult = DialogResult.Cancel };
        var save = new UiButton("保存", UiButtonKind.Primary) { Location = new Point(346, 170), Width = 90, Height = 36 };
        save.Click += (_, _) =>
        {
            DialogResult = DialogResult.OK;
            Close();
        };

        Controls.AddRange(new Control[] { title, sub, dateLabel, _date, _time, hint, skip, cancel, save });
        AcceptButton = save;
        CancelButton = cancel;
    }
}
