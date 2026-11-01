using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>
/// 托盘弹出的小面板：今日 + 逾期，点圆圈完成。
/// 无边框、置顶、不抢焦点（WS_EX_NOACTIVATE），鼠标移开 400ms 自动隐藏。
/// </summary>
public sealed class TaskPanel : Form
{
    private const int PanelWidth = 330;
    private const int MaxRows = 7;
    private const int RowHeight = 36;
    private const int HeaderHeight = 26;
    private const int FooterHeight = 26;
    private const int Pad = 12;

    private readonly Func<IReadOnlyList<PlanItem>> _getItems;
    private readonly Func<long, System.Threading.Tasks.Task> _onComplete;
    private readonly Action _onOpenWeb;
    private readonly System.Windows.Forms.Timer _hideTimer;
    private DateTime _leftAt = DateTime.MinValue;

    /// <summary>上次同步时间，显示在底部，方便判断看到的是不是旧数据</summary>
    public DateTimeOffset LastSync { get; set; }

    public TaskPanel(
        Func<IReadOnlyList<PlanItem>> getItems,
        Func<long, System.Threading.Tasks.Task> onComplete,
        Action onOpenWeb)
    {
        _getItems = getItems;
        _onComplete = onComplete;
        _onOpenWeb = onOpenWeb;

        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.White;
        DoubleBuffered = true;

        _hideTimer = new System.Windows.Forms.Timer { Interval = 150 };
        _hideTimer.Tick += (_, _) => CheckMouseLeave();
    }

    protected override bool ShowWithoutActivation => true;

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.ExStyle |= 0x08000000; // WS_EX_NOACTIVATE
            cp.ExStyle |= 0x00000080; // WS_EX_TOOLWINDOW（不进 Alt+Tab）
            return cp;
        }
    }

    protected override void WndProc(ref Message m)
    {
        // 点击不要激活窗口，避免抢走用户当前的输入焦点
        if (m.Msg == 0x0021) // WM_MOUSEACTIVATE
        {
            m.Result = (IntPtr)3; // MA_NOACTIVATE
            return;
        }
        base.WndProc(ref m);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        using var pen = new Pen(Color.FromArgb(0xE6, 0xE3, 0xDC));
        e.Graphics.DrawRectangle(pen, 0, 0, Width - 1, Height - 1);
    }

    public void ShowNearTray()    {
        RefreshContent();
        var wa = Screen.FromPoint(Cursor.Position).WorkingArea;
        Location = new Point(wa.Right - Width - 12, wa.Bottom - Height - 12);
        if (!Visible) Show();
        BringToFront();
        _hideTimer.Start();
        _leftAt = DateTime.MinValue;
    }

    public void HidePanel()
    {
        _hideTimer.Stop();
        if (!Visible) return;
        Hide();
        Hidden?.Invoke(this, EventArgs.Empty);
    }

    /// <summary>面板被收起时触发（用于设置冷却时间）</summary>
    public event EventHandler? Hidden;

    private void CheckMouseLeave()
    {
        var inside = Bounds.Contains(Cursor.Position);
        if (inside)
        {
            _leftAt = DateTime.MinValue;
            return;
        }
        if (_leftAt == DateTime.MinValue)
        {
            _leftAt = DateTime.Now;
            return;
        }
        if ((DateTime.Now - _leftAt).TotalMilliseconds > 400) HidePanel();
    }

    public void RefreshContent()
    {
        SuspendLayout();

        // 清空旧控件
        foreach (Control c in Controls.Cast<Control>().ToList())
        {
            Controls.Remove(c);
            c.Dispose();
        }

        var items = _getItems();
        var today = DateTimeOffset.Now.Date;
        var rows = items.Take(MaxRows).ToList();

        int y = Pad;

        var header = new Label
        {
            Text = $"今天 · {items.Count} 件",
            Font = new Font("Microsoft YaHei UI", 9.5F, FontStyle.Bold),
            ForeColor = Color.FromArgb(0x1C, 0x1B, 0x18),
            Location = new Point(Pad, y),
            AutoSize = true,
        };
        Controls.Add(header);

        var date = new Label
        {
            Text = $"{today:MM/dd}",
            Font = new Font("Microsoft YaHei UI", 8.5F),
            ForeColor = Color.FromArgb(0x7A, 0x77, 0x6F),
            AutoSize = true,
        };
        date.Location = new Point(PanelWidth - Pad - date.PreferredWidth, y + 2);
        Controls.Add(date);

        y += HeaderHeight;
        Controls.Add(Separator(y));
        y += 6;

        if (rows.Count == 0)
        {
            var empty = new Label
            {
                Text = "今天空着",
                Font = new Font("Microsoft YaHei UI", 9F),
                ForeColor = Color.FromArgb(0xA9, 0xA5, 0x9B),
                Location = new Point(Pad, y + 8),
                AutoSize = true,
            };
            Controls.Add(empty);
            y += RowHeight;
        }
        else
        {
            foreach (var item in rows)
            {
                var row = BuildRow(item);
                row.Location = new Point(0, y);
                Controls.Add(row);
                y += RowHeight;
            }
        }

        y += 2;
        Controls.Add(Separator(y));
        y += 6;

        var foot = new Label
        {
            Text = "打开今日 ›",
            Font = new Font("Microsoft YaHei UI", 8.5F),
            ForeColor = Color.FromArgb(0x1F, 0x6F, 0x5C),
            Location = new Point(Pad, y + 4),
            AutoSize = true,
            Cursor = Cursors.Hand,
        };
        foot.Click += (_, _) =>
        {
            HidePanel();
            _onOpenWeb();
        };
        Controls.Add(foot);

        var more = new Label
        {
            // 有隐藏条目就报数量，否则显示上次同步时间——免得看到的是旧数据却不知道
            Text = items.Count > rows.Count
                ? $"还有 {items.Count - rows.Count} 件"
                : LastSync == default ? "" : $"{LastSync.ToLocalTime():HH:mm} 同步",
            Font = new Font("Microsoft YaHei UI", 8.5F),
            ForeColor = Color.FromArgb(0x7A, 0x77, 0x6F),
            AutoSize = true,
        };
        more.Location = new Point(PanelWidth - Pad - more.PreferredWidth, y + 4);
        Controls.Add(more);

        y += FooterHeight + Pad;

        int oldBottom = Top + Height;
        Width = PanelWidth;
        Height = y;
        if (Visible) Top = oldBottom - Height; // 保持底边不动，避免跳动

        ResumeLayout();
        Invalidate();
    }

    private Control BuildRow(PlanItem item)
    {
        var row = new Panel
        {
            Location = new Point(0, 0),
            Size = new Size(PanelWidth, RowHeight),
            BackColor = Color.White,
            Cursor = Cursors.Hand,
        };

        var circle = new Label
        {
            Text = "○",
            Font = new Font("Segoe UI", 10F),
            ForeColor = Color.FromArgb(0xCB, 0xC7, 0xBD),
            Location = new Point(Pad, 8),
            AutoSize = true,
            BackColor = Color.Transparent,
        };

        // 和网页保持一致：只有"到期日早于今天"才算逾期。
        // 按时刻算的话，每天 09:00 之后所有全天任务都会变红，提示就没意义了。
        var now = DateTimeOffset.Now;
        var today = now.Date;
        var overdue = item.DueAt.ToLocalTime().Date < today;
        var snoozedUntil = item.SnoozeUntil is DateTimeOffset u && u > now ? u : (DateTimeOffset?)null;
        // 自动提醒用完了：和网页一样标出来，别再让人等一个不会来的提醒
        var exhausted = item.RemindMax > 0 && item.RemindCount >= item.RemindMax;
        var timeText = overdue
            ? $"{item.DueAt.ToLocalTime():MM-dd} 逾期"
            : snoozedUntil is not null
                ? $"推迟 {snoozedUntil.Value.ToLocalTime():HH:mm}"
                : exhausted
                    ? $"{item.DueAt.ToLocalTime():HH:mm} 已提醒完"
                    : $"{item.DueAt.ToLocalTime():HH:mm}";
        var timeFont = new Font("Microsoft YaHei UI", 8.5F);

        // 固定宽度 + 右对齐，右边缘贴在 PanelWidth - Pad，避免测量误差把字裁掉
        const int timeW = 118;
        var timeX = PanelWidth - Pad - timeW;
        var time = new Label
        {
            Text = timeText,
            Font = timeFont,
            ForeColor = overdue ? Color.FromArgb(0xB4, 0x53, 0x09) : Color.FromArgb(0x7A, 0x77, 0x6F),
            Location = new Point(timeX, 9),
            Width = timeW,
            Height = 17,
            AutoSize = false,
            TextAlign = ContentAlignment.MiddleRight,
            BackColor = Color.Transparent,
        };

        var title = new Label
        {
            Text = item.Title,
            Font = new Font("Microsoft YaHei UI", 9F),
            ForeColor = Color.FromArgb(0x1C, 0x1B, 0x18),
            Location = new Point(Pad + 22, 9),
            Width = Math.Max(60, timeX - (Pad + 22) - 8),
            Height = 18,
            AutoEllipsis = true,
            BackColor = Color.Transparent,
        };

        row.Controls.Add(circle);
        row.Controls.Add(title);
        row.Controls.Add(time);

        void Wire(Control c)
        {
            c.MouseEnter += (_, _) => row.BackColor = Color.FromArgb(0xF6, 0xF5, 0xF2);
            c.MouseLeave += (_, _) =>
            {
                if (!row.ClientRectangle.Contains(row.PointToClient(Cursor.Position)))
                    row.BackColor = Color.White;
            };
            c.Click += async (_, _) => await CompleteAsync(row, circle, title, item.InstanceId);
            foreach (Control child in c.Controls) Wire(child);
        }
        Wire(row);

        return row;
    }

    private async System.Threading.Tasks.Task CompleteAsync(Control row, Label circle, Label title, long instanceId)
    {
        // 先变灰，300ms 后移除，给一个明确的反馈
        circle.Text = "✓";
        circle.ForeColor = Color.FromArgb(0x1F, 0x6F, 0x5C);
        title.ForeColor = Color.FromArgb(0x9A, 0x97, 0x8E);
        title.Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Strikeout);
        row.Enabled = false;

        try
        {
            await _onComplete(instanceId);
        }
        catch
        {
            // 失败了就恢复原样
            circle.Text = "○";
            circle.ForeColor = Color.FromArgb(0xCB, 0xC7, 0xBD);
            title.ForeColor = Color.FromArgb(0x1C, 0x1B, 0x18);
            title.Font = new Font("Microsoft YaHei UI", 9F);
            row.Enabled = true;
            return;
        }

        await System.Threading.Tasks.Task.Delay(300);
        if (!IsDisposed) RefreshContent();
    }

    private Control Separator(int y) => new Panel
    {
        Location = new Point(Pad, y),
        Size = new Size(PanelWidth - Pad * 2, 1),
        BackColor = Color.FromArgb(0xEF, 0xED, 0xE7),
    };
}
