using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>全局热键唤出的快速添加小窗：只填一句话，解析结果实时预览；也可原样记到收集箱</summary>
public sealed class QuickAddForm : Form
{
    private readonly TextBox _input;
    private readonly Label _preview;
    private readonly Label _error;
    private readonly Button _save;
    private readonly Button _inbox;
    private readonly string[] _projectNames;
    private readonly Func<QuickAddInput, Task> _onSubmit;
    private readonly Func<string, Task> _onCaptureInbox;
    private bool _busy;

    /// <summary>本次成功提交的是收集箱速记（而非任务）</summary>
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
        ClientSize = new Size(520, 168);
        BackColor = Color.White;
        Font = new Font("Microsoft YaHei UI", 9.5f);

        _input = new TextBox
        {
            Location = new Point(18, 18),
            Width = 484,
            Font = new Font("Microsoft YaHei UI", 12f),
            PlaceholderText = "明天 9点 交周报 @工作 #汇报 提前1小时",
        };
        _preview = new Label
        {
            Location = new Point(18, 58),
            Width = 484,
            Height = 28,
            ForeColor = Color.FromArgb(0x6B, 0x67, 0x5D),
            AutoEllipsis = true,
        };
        _error = new Label
        {
            Location = new Point(18, 90),
            Width = 484,
            Height = 22,
            ForeColor = Color.FromArgb(0xC0, 0x39, 0x2B),
        };
        _inbox = new Button
        {
            Text = "记到收集箱",
            Location = new Point(222, 122),
            Width = 102,
            Height = 30,
        };
        _save = new Button
        {
            Text = "添加",
            Location = new Point(334, 122),
            Width = 82,
            Height = 30,
            BackColor = Color.FromArgb(0x2F, 0x6F, 0x5E),
            ForeColor = Color.White,
            FlatStyle = FlatStyle.Flat,
        };
        _save.FlatAppearance.BorderSize = 0;
        var cancel = new Button
        {
            Text = "取消",
            Location = new Point(422, 122),
            Width = 80,
            Height = 30,
            DialogResult = DialogResult.Cancel,
        };

        Controls.AddRange(new Control[] { _input, _preview, _error, _inbox, _save, cancel });
        AcceptButton = _save;
        CancelButton = cancel;
        _input.TextChanged += (_, _) => UpdatePreview();
        _save.Click += async (_, _) => await SubmitAsync();
        _inbox.Click += async (_, _) => await SubmitInboxAsync();
        Shown += (_, _) => _input.Focus();
        UpdatePreview();
    }

    private QuickAddInput Current => QuickParser.Parse(_input.Text, DateTime.Today, _projectNames);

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
        var raw = _input.Text.Trim();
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
