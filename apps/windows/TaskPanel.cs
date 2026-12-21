using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>
/// 托盘弹出的小面板：今日 + 收集箱，点圆圈完成；今日任务右键可编辑/删除。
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
    private readonly Func<IReadOnlyList<InboxItemBrief>> _getInbox;
    private readonly Func<long, Task> _onComplete;
    private readonly Func<InboxItemBrief, Task> _onDeleteInbox;
    private readonly Func<InboxItemBrief, Task> _onConvertInbox;
    private readonly Func<InboxItemBrief, Task> _onEditInbox;
    private readonly Func<PlanItem, Task> _onEditTask;
    private readonly Func<PlanItem, Task> _onEditInstance;
    private readonly Func<PlanItem, Task> _onSkipInstance;
    private readonly Func<PlanItem, Task> _onDeleteTask;
    private readonly Action _onQuickAdd;
    private readonly Action _onOpenWeb;
    private readonly System.Windows.Forms.Timer _hideTimer;
    private readonly ContextMenuStrip _rowMenu;
    private readonly ToolTip _tip = new();
    private PlanItem? _menuItem;
    private bool _menuOpen;
    private bool _showInbox;
    private DateTime _leftAt = DateTime.MinValue;

    /// <summary>上次同步时间，显示在底部，方便判断看到的是不是旧数据</summary>
    public DateTimeOffset LastSync { get; set; }

    public TaskPanel(
        Func<IReadOnlyList<PlanItem>> getItems,
        Func<IReadOnlyList<InboxItemBrief>> getInbox,
        Func<long, Task> onComplete,
        Func<InboxItemBrief, Task> onDeleteInbox,
        Func<InboxItemBrief, Task> onConvertInbox,
        Func<InboxItemBrief, Task> onEditInbox,
        Func<PlanItem, Task> onEditTask,
        Func<PlanItem, Task> onEditInstance,
        Func<PlanItem, Task> onSkipInstance,
        Func<PlanItem, Task> onDeleteTask,
        Action onQuickAdd,
        Action onOpenWeb)
    {
        _getItems = getItems;
        _getInbox = getInbox;
        _onComplete = onComplete;
        _onDeleteInbox = onDeleteInbox;
        _onConvertInbox = onConvertInbox;
        _onEditInbox = onEditInbox;
        _onEditTask = onEditTask;
        _onEditInstance = onEditInstance;
        _onSkipInstance = onSkipInstance;
        _onDeleteTask = onDeleteTask;
        _onQuickAdd = onQuickAdd;
        _onOpenWeb = onOpenWeb;

        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        BackColor = Color.White;
        DoubleBuffered = true;

        _hideTimer = new System.Windows.Forms.Timer { Interval = 150 };
        _hideTimer.Tick += (_, _) => CheckMouseLeave();

        _rowMenu = new ContextMenuStrip();
        _rowMenu.Items.Add("编辑任务…", null, async (_, _) =>
        {
            await RunRowActionAsync(() =>
            {
                var item = _menuItem;
                return item == null ? Task.CompletedTask : _onEditTask(item);
            });
        });
        _rowMenu.Items.Add("仅改这一次…", null, async (_, _) =>
        {
            await RunRowActionAsync(() =>
            {
                var item = _menuItem;
                return item == null ? Task.CompletedTask : _onEditInstance(item);
            });
        });
        _rowMenu.Items.Add("跳过这次", null, async (_, _) =>
        {
            await RunRowActionAsync(() =>
            {
                var item = _menuItem;
                return item == null ? Task.CompletedTask : _onSkipInstance(item);
            });
        });
        _rowMenu.Items.Add(new ToolStripSeparator());
        _rowMenu.Items.Add("删除任务", null, async (_, _) =>
        {
            await RunRowActionAsync(() =>
            {
                var item = _menuItem;
                return item == null ? Task.CompletedTask : _onDeleteTask(item);
            });
        });
        _rowMenu.Opening += (_, _) =>
        {
            _menuOpen = true;
            _hideTimer.Stop();
        };
        _rowMenu.Closed += (_, _) =>
        {
            _menuOpen = false;
            _menuItem = null;
            _hideTimer.Start();
        };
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

    public void ShowNearTray()
    {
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
        if (_menuOpen) return;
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

    private async Task RunRowActionAsync(Func<Task> action)
    {
        try
        {
            await action();
        }
        catch (Exception ex)
        {
            MessageBox.Show("操作失败：" + ex.Message, "eToe", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
        if (!IsDisposed) RefreshContent();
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
        var inbox = _getInbox();
        var today = DateTimeOffset.Now.Date;

        int y = Pad;

        var todayTab = TabLabel($"今天 · {items.Count} 件", !_showInbox);
        todayTab.Location = new Point(Pad, y);
        todayTab.Click += (_, _) =>
        {
            if (_showInbox)
            {
                _showInbox = false;
                RefreshContent();
            }
        };
        Controls.Add(todayTab);

        var inboxTab = TabLabel($"收集箱 · {inbox.Count}", _showInbox);
        inboxTab.Location = new Point(PanelWidth - Pad - inboxTab.PreferredWidth, y);
        inboxTab.Click += (_, _) =>
        {
            if (!_showInbox)
            {
                _showInbox = true;
                RefreshContent();
            }
        };
        Controls.Add(inboxTab);

        var quick = new Label
        {
            Text = "＋快记",
            Font = new Font("Microsoft YaHei UI", 8.5F),
            ForeColor = Color.FromArgb(0x1F, 0x6F, 0x5C),
            AutoSize = true,
            Cursor = Cursors.Hand,
            BackColor = Color.Transparent,
        };
        quick.Location = new Point(PanelWidth / 2 - quick.PreferredWidth / 2, y + 2);
        quick.Click += (_, _) =>
        {
            HidePanel();
            _onQuickAdd();
        };
        Controls.Add(quick);

        y += HeaderHeight;
        Controls.Add(Separator(y));
        y += 6;

        if (!_showInbox)
        {
            var rows = items.Take(MaxRows).ToList();
            if (rows.Count == 0)
            {
                Controls.Add(EmptyLabel("今天空着", y));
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
            AddFooter(ref y, items.Count - rows.Count, lastSyncText: true);
        }
        else
        {
            var rows = inbox.Take(MaxRows).ToList();
            if (rows.Count == 0)
            {
                Controls.Add(EmptyLabel("收集箱是空的", y));
                y += RowHeight;
            }
            else
            {
                foreach (var item in rows)
                {
                    var row = BuildInboxRow(item);
                    row.Location = new Point(0, y);
                    Controls.Add(row);
                    y += RowHeight;
                }
            }
            AddFooter(ref y, inbox.Count - rows.Count, lastSyncText: true);
        }

        y += FooterHeight + Pad;

        int oldBottom = Top + Height;
        Width = PanelWidth;
        Height = y;
        if (Visible) Top = oldBottom - Height; // 保持底边不动，避免跳动

        ResumeLayout();
        Invalidate();
    }

    private void AddFooter(ref int y, int hiddenCount, bool lastSyncText)
    {
        y += 2;
        Controls.Add(Separator(y));
        y += 6;

        var foot = new Label
        {
            Text = "打开网页管理 ›",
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
            Text = hiddenCount > 0
                ? $"还有 {hiddenCount} 件"
                : !lastSyncText || LastSync == default ? "" : $"{LastSync.ToLocalTime():HH:mm} 同步",
            Font = new Font("Microsoft YaHei UI", 8.5F),
            ForeColor = Color.FromArgb(0x7A, 0x77, 0x6F),
            AutoSize = true,
        };
        more.Location = new Point(PanelWidth - Pad - more.PreferredWidth, y + 4);
        Controls.Add(more);
    }

    private Label TabLabel(string text, bool active) => new()
    {
        Text = text,
        Font = new Font(
            "Microsoft YaHei UI",
            active ? 9.5F : 9F,
            active ? FontStyle.Bold : FontStyle.Regular),
        ForeColor = active ? Color.FromArgb(0x1F, 0x6F, 0x5C) : Color.FromArgb(0x8A, 0x87, 0x7D),
        AutoSize = true,
        Cursor = Cursors.Hand,
        BackColor = Color.Transparent,
    };

    private static Label EmptyLabel(string text, int y) => new()
    {
        Text = text,
        Font = new Font("Microsoft YaHei UI", 9F),
        ForeColor = Color.FromArgb(0xA9, 0xA5, 0x9B),
        Location = new Point(Pad, y + 8),
        AutoSize = true,
    };

    private Control BuildInboxRow(InboxItemBrief item)
    {
        var row = new Panel
        {
            Location = new Point(0, 0),
            Size = new Size(PanelWidth, RowHeight),
            BackColor = Color.White,
        };
        var content = new Label
        {
            Text = item.Content,
            Font = new Font("Microsoft YaHei UI", 9F),
            ForeColor = Color.FromArgb(0x1C, 0x1B, 0x18),
            Location = new Point(Pad, 8),
            Width = PanelWidth - Pad - 142,
            Height = 20,
            AutoEllipsis = true,
            BackColor = Color.Transparent,
        };
        _tip.SetToolTip(content, item.Content);

        var edit = new Label
        {
            Text = "编辑",
            Font = new Font("Microsoft YaHei UI", 8.5F),
            ForeColor = Color.FromArgb(0x1F, 0x6F, 0x5C),
            Size = new Size(38, 22),
            Location = new Point(PanelWidth - Pad - 124, 7),
            TextAlign = ContentAlignment.MiddleCenter,
            Cursor = Cursors.Hand,
            BackColor = Color.FromArgb(0xEA, 0xF2, 0xEF),
        };
        edit.Click += async (_, _) =>
        {
            await RunRowActionAsync(() => _onEditInbox(item));
        };

        var convert = new Label
        {
            Text = "转为任务",
            Font = new Font("Microsoft YaHei UI", 8.5F),
            ForeColor = Color.FromArgb(0x1F, 0x6F, 0x5C),
            Size = new Size(56, 22),
            Location = new Point(PanelWidth - Pad - 82, 7),
            TextAlign = ContentAlignment.MiddleCenter,
            Cursor = Cursors.Hand,
            BackColor = Color.FromArgb(0xEA, 0xF2, 0xEF),
        };
        convert.Click += async (_, _) =>
        {
            await RunRowActionAsync(() => _onConvertInbox(item));
        };

        var remove = new Label
        {
            Text = "×",
            Font = new Font("Microsoft YaHei UI", 10.5F),
            ForeColor = Color.FromArgb(0xB4, 0x23, 0x18),
            Size = new Size(22, 22),
            Location = new Point(PanelWidth - Pad - 22, 7),
            TextAlign = ContentAlignment.MiddleCenter,
            Cursor = Cursors.Hand,
            BackColor = Color.FromArgb(0xFD, 0xEC, 0xEA),
        };
        remove.Click += async (_, _) =>
        {
            await RunRowActionAsync(() => _onDeleteInbox(item));
        };

        row.Controls.Add(content);
        row.Controls.Add(edit);
        row.Controls.Add(convert);
        row.Controls.Add(remove);

        void Hover(Control c)
        {
            c.MouseEnter += (_, _) => row.BackColor = Color.FromArgb(0xF6, 0xF5, 0xF2);
            c.MouseLeave += (_, _) =>
            {
                if (!row.ClientRectangle.Contains(row.PointToClient(Cursor.Position)))
                    row.BackColor = Color.White;
            };
            foreach (Control child in c.Controls) Hover(child);
        }
        Hover(row);
        return row;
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
        var now = DateTimeOffset.Now;
        var today = now.Date;
        var overdue = item.DueAt.ToLocalTime().Date < today;
        var snoozedUntil = item.SnoozeUntil is DateTimeOffset u && u > now ? u : (DateTimeOffset?)null;
        var exhausted = item.RemindMax > 0 && item.RemindCount >= item.RemindMax;
        var timeText = overdue
            ? $"{item.DueAt.ToLocalTime():MM-dd} 逾期"
            : snoozedUntil is not null
                ? $"推迟 {snoozedUntil.Value.ToLocalTime():HH:mm}"
                : exhausted
                    ? $"{item.DueAt.ToLocalTime():HH:mm} 已提醒完"
                    : $"{item.DueAt.ToLocalTime():HH:mm}";
        var timeFont = new Font("Microsoft YaHei UI", 8.5F);

        const int timeW = 112;
        var timeX = PanelWidth - Pad - 20 - timeW;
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

        var menu = new Label
        {
            Text = "⋯",
            Font = new Font("Microsoft YaHei UI", 11F),
            ForeColor = Color.FromArgb(0x9C, 0x98, 0x8E),
            Location = new Point(PanelWidth - Pad - 20, 5),
            Size = new Size(20, 24),
            TextAlign = ContentAlignment.MiddleCenter,
            Cursor = Cursors.Hand,
            BackColor = Color.Transparent,
        };
        _tip.SetToolTip(menu, "编辑 / 仅改这一次 / 跳过 / 删除");

        row.Controls.Add(circle);
        row.Controls.Add(title);
        row.Controls.Add(time);
        row.Controls.Add(menu);

        void Wire(Control c)
        {
            if (c == menu)
            {
                c.MouseEnter += (_, _) => row.BackColor = Color.FromArgb(0xF6, 0xF5, 0xF2);
                c.MouseLeave += (_, _) =>
                {
                    if (!row.ClientRectangle.Contains(row.PointToClient(Cursor.Position)))
                        row.BackColor = Color.White;
                };
                c.Click += (_, _) =>
                {
                    _menuItem = item;
                    _rowMenu.Show(c, new Point(-118, c.Height));
                };
                return;
            }
            c.MouseEnter += (_, _) => row.BackColor = Color.FromArgb(0xF6, 0xF5, 0xF2);
            c.MouseLeave += (_, _) =>
            {
                if (!row.ClientRectangle.Contains(row.PointToClient(Cursor.Position)))
                    row.BackColor = Color.White;
            };
            c.MouseUp += (_, e) =>
            {
                if (e.Button != MouseButtons.Right) return;
                _menuItem = item;
                _rowMenu.Show(Cursor.Position);
            };
            c.Click += async (_, _) => await CompleteAsync(row, circle, title, item.InstanceId);
            foreach (Control child in c.Controls) Wire(child);
        }
        Wire(row);

        return row;
    }

    private async Task CompleteAsync(Control row, Label circle, Label title, long instanceId)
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

        await Task.Delay(300);
        if (!IsDisposed) RefreshContent();
    }

    private Control Separator(int y) => new Panel
    {
        Location = new Point(Pad, y),
        Size = new Size(PanelWidth - Pad * 2, 1),
        BackColor = Color.FromArgb(0xEF, 0xED, 0xE7),
    };
}
