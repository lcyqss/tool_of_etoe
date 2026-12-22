using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>全局热键唤出的快速添加小窗：只填一句话，解析结果实时预览；也可原样记到收集箱。</summary>
public sealed class QuickAddForm : Form
{
    private readonly UiTextBox _input = new("明天 9点 交周报 @工作 #汇报 提前1小时");
    private readonly Label _preview;
    private readonly Label _error;
    private readonly UiButton _save;
    private readonly UiButton _inbox;
    private readonly string[] _projectNames;
    private readonly Func<QuickAddInput, Task> _onSubmit;
    private readonly Func<string, Task> _onCaptureInbox;
    private bool _busy;

    public bool CapturedInbox { get; private set; }

    public QuickAddForm(
        IEnumerable<string> projectNames,
        Func<QuickAddInput, Task> onSubmit,
        Func<string, Task> onCaptureInbox)
    {
        _projectNames = projectNames.ToArray();
        _onSubmit = onSubmit;
        _onCaptureInbox = onCaptureInbox;

        Text = "eToe 快速添加";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        TopMost = true;
        ShowInTaskbar = false;
        MaximizeBox = false;
        MinimizeBox = false;
        ClientSize = new Size(560, 234);
        Ui.ApplyForm(this);
        AutoScaleMode = AutoScaleMode.None;

        var title = Ui.Label("快速记一条", 13f, Ui.Ink, true);
        title.Location = new Point(24, 18);
        var hint = Ui.Label("Enter 添加任务 · Esc 取消", 8.5f, Ui.Faint);
        hint.Location = new Point(536 - hint.PreferredWidth, 27);
        _input.Location = new Point(24, 52);
        _input.Width = 512;
        _input.Height = 44;
        _input.Inner.Font = Ui.F(11.5f);
        _preview = new Label
        {
            Location = new Point(24, 104),
            Width = 512,
            Height = 26,
            ForeColor = Ui.Muted,
            BackColor = Ui.Bg,
            AutoEllipsis = true,
            Font = Ui.F(9f),
        };
        _error = new Label
        {
            Location = new Point(24, 134),
            Width = 512,
            Height = 22,
            ForeColor = Ui.Danger,
            BackColor = Ui.Bg,
            Font = Ui.F(8.5f),
        };
        _inbox = new UiButton("记到收集箱", UiButtonKind.Secondary) { Location = new Point(258, 174), Width = 110, Height = 40 };
        _save = new UiButton("添加任务", UiButtonKind.Primary) { Location = new Point(378, 174), Width = 94, Height = 40 };
        var cancel = new UiButton("取消", UiButtonKind.Ghost) { Location = new Point(480, 174), Width = 56, Height = 40, DialogResult = DialogResult.Cancel };

        Controls.AddRange(new Control[] { title, hint, _input, _preview, _error, _inbox, _save, cancel });
        AcceptButton = _save;
        CancelButton = cancel;
        _input.Inner.TextChanged += (_, _) => UpdatePreview();
        _save.Click += async (_, _) => await SubmitAsync();
        _inbox.Click += async (_, _) => await SubmitInboxAsync();
        Shown += (_, _) => _input.Inner.Focus();
        UpdatePreview();
    }

    private QuickAddInput Current => QuickParser.Parse(_input.Value, DateTime.Today, _projectNames);

    private void UpdatePreview()
    {
        _preview.Text = QuickParser.PreviewLabel(Current, DateTime.Today);
        _error.Text = "";
    }

    private async Task SubmitAsync()
    {
        if (_busy) return;
        var parsed = Current;
        if (string.IsNullOrWhiteSpace(parsed.Title))
        {
            _error.Text = "先写点什么吧";
            return;
        }
        _busy = true;
        _save.Enabled = false;
        _inbox.Enabled = false;
        _error.Text = "";
        try
        {
            await _onSubmit(parsed);
            CapturedInbox = false;
            DialogResult = DialogResult.OK;
            Close();
        }
        catch (Exception ex)
        {
            _error.Text = ex.Message;
        }
        finally
        {
            _busy = false;
            _save.Enabled = true;
            _inbox.Enabled = true;
        }
    }

    private async Task SubmitInboxAsync()
    {
        if (_busy) return;
        var raw = _input.Value.Trim();
        if (string.IsNullOrEmpty(raw))
        {
            _error.Text = "先写点什么吧";
            return;
        }
        _busy = true;
        _save.Enabled = false;
        _inbox.Enabled = false;
        _error.Text = "";
        try
        {
            await _onCaptureInbox(raw);
            CapturedInbox = true;
            DialogResult = DialogResult.OK;
            Close();
        }
        catch (Exception ex)
        {
            _error.Text = ex.Message;
        }
        finally
        {
            _busy = false;
            _save.Enabled = true;
            _inbox.Enabled = true;
        }
    }
}
