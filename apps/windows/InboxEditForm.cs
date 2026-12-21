using System;
using System.Drawing;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>托盘面板收集箱「编辑」：修改速记原文（Ctrl+Enter 保存）</summary>
public sealed class InboxEditForm : Form
{
    private readonly TextBox _content = new()
    {
        Location = new Point(18, 18),
        Width = 384,
        Height = 122,
        Multiline = true,
        AcceptsReturn = true,
        ScrollBars = ScrollBars.Vertical,
        MaxLength = 2000,
        Font = new Font("Microsoft YaHei UI", 10f),
    };

    private readonly Label _error = new()
    {
        Location = new Point(18, 146),
        Width = 384,
        Height = 20,
        ForeColor = Color.FromArgb(0xC0, 0x39, 0x2B),
    };

    public string ContentValue => _content.Text.Trim();

    public InboxEditForm(string content)
    {
        Text = "编辑速记";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        TopMost = true;
        ShowInTaskbar = false;
        MaximizeBox = false;
        MinimizeBox = false;
        ClientSize = new Size(420, 214);
        BackColor = Color.White;
        Font = new Font("Microsoft YaHei UI", 9.5f);

        _content.Text = content;

        var save = new Button
        {
            Text = "保存",
            Location = new Point(226, 172),
            Width = 84,
            Height = 30,
            BackColor = Color.FromArgb(0x2F, 0x6F, 0x5E),
            ForeColor = Color.White,
            FlatStyle = FlatStyle.Flat,
        };
        save.FlatAppearance.BorderSize = 0;
        save.Click += (_, _) =>
        {
            if (string.IsNullOrWhiteSpace(_content.Text))
            {
                _error.Text = "速记内容不能为空";
                return;
            }
            DialogResult = DialogResult.OK;
            Close();
        };
        var cancel = new Button
        {
            Text = "取消",
            Location = new Point(318, 172),
            Width = 84,
            Height = 30,
            DialogResult = DialogResult.Cancel,
        };

        _content.KeyDown += (_, e) =>
        {
            if (e.KeyCode == Keys.Enter && e.Control)
            {
                e.SuppressKeyPress = true;
                save.PerformClick();
            }
        };
        _content.TextChanged += (_, _) => _error.Text = "";

        Controls.Add(_content);
        Controls.Add(_error);
        Controls.Add(save);
        Controls.Add(cancel);
        AcceptButton = save;
        CancelButton = cancel;
        Shown += (_, _) =>
        {
            _content.Focus();
            _content.SelectionStart = _content.TextLength;
        };
    }
}
