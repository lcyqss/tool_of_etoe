using System;
using System.Drawing;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>托盘面板收集箱「编辑」：修改速记原文（Ctrl+Enter 保存）。</summary>
public sealed class InboxEditForm : Form
{
    private readonly UiTextBox _content = new("速记内容", multiline: true);
    private readonly Label _error = Ui.Label("", 8.5f, Ui.Danger);

    public string ContentValue => _content.Value.Trim();

    public InboxEditForm(string content)
    {
        Text = "编辑速记 · eToe";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        TopMost = true;
        ShowInTaskbar = false;
        MaximizeBox = false;
        MinimizeBox = false;
        ClientSize = new Size(480, 262);
        Ui.ApplyForm(this);
        AutoScaleMode = AutoScaleMode.None;

        _content.Location = new Point(18, 18);
        _content.Size = new Size(444, 142);
        _content.Value = content;
        _content.Inner.MaxLength = 2000;
        _error.Location = new Point(20, 168);
        _error.AutoSize = false;
        _error.Size = new Size(440, 20);

        var hint = Ui.Label("Ctrl+Enter 保存", 8.5f, Ui.Faint);
        hint.Location = new Point(20, 214);
        var cancel = new UiButton("取消", UiButtonKind.Secondary) { Location = new Point(266, 202), Width = 90, Height = 36, DialogResult = DialogResult.Cancel };
        var save = new UiButton("保存", UiButtonKind.Primary) { Location = new Point(364, 202), Width = 96, Height = 36 };
        save.Click += (_, _) =>
        {
            if (string.IsNullOrWhiteSpace(_content.Value))
            {
                _error.Text = "速记内容不能为空";
                return;
            }
            DialogResult = DialogResult.OK;
            Close();
        };

        _content.Inner.KeyDown += (_, e) =>
        {
            if (e.KeyCode == Keys.Enter && e.Control)
            {
                e.SuppressKeyPress = true;
                save.PerformClick();
            }
        };
        _content.Inner.TextChanged += (_, _) => _error.Text = "";

        Controls.AddRange(new Control[] { _content, _error, hint, cancel, save });
        AcceptButton = save;
        CancelButton = cancel;
        Shown += (_, _) =>
        {
            _content.Inner.Focus();
            _content.Inner.SelectionStart = _content.Inner.TextLength;
        };
    }
}
