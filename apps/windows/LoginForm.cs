using System;
using System.Drawing;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

public sealed class LoginForm : Form
{
    private readonly UiTextBox _server = new("https://etoe.pidexe.eu.org");
    private readonly UiTextBox _user = new("用户名");
    private readonly UiTextBox _pass = new("密码", password: true);
    private readonly UiTextBox _totp = new("两步验证码或恢复码（未开启可留空）");
    private readonly Label _error = Ui.Label("", 8.5f, Ui.Danger);
    private readonly UiButton _ok = new("登录", UiButtonKind.Primary);

    public string Server => _server.Value.Trim();
    public string? Token { get; private set; }

    public LoginForm(string server)
    {
        Text = "eToe · 登录";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ClientSize = new Size(420, 512);
        Ui.ApplyForm(this);
        AutoScaleMode = AutoScaleMode.None;

        var brand = Ui.Label("eToe", 20f, Ui.Ink, true);
        brand.Location = new Point(28, 14);
        var sub = Ui.Label("自托管个人执行与时间管理", 9f, Ui.Muted);
        sub.Location = new Point(30, 64);
        var cancel = new UiButton("退出", UiButtonKind.Ghost) { Location = new Point(336, 20), Width = 60, Height = 30, DialogResult = DialogResult.Cancel };
        Controls.Add(brand);
        Controls.Add(sub);
        Controls.Add(cancel);

        _server.Value = string.IsNullOrEmpty(server) ? "https://etoe.pidexe.eu.org" : server;
        _totp.Inner.MaxLength = 24;
        var y = 96;
        y = AddField("服务器", _server, y);
        y = AddField("用户名", _user, y);
        y = AddField("密码", _pass, y);
        y = AddField("两步验证", _totp, y);
        _error.Location = new Point(28, y + 4);
        _error.AutoSize = false;
        _error.Width = 364;
        _error.Height = 24;
        Controls.Add(_error);
        _ok.Location = new Point(28, 452);
        _ok.Width = 364;
        _ok.Height = 44;
        _ok.Click += async (_, _) => await DoLoginAsync();
        Controls.Add(_ok);
        AcceptButton = _ok;
        CancelButton = cancel;
    }

    private int AddField(string label, Control input, int y)
    {
        var l = Ui.Label(label, 8.5f, Ui.Muted);
        l.Location = new Point(28, y);
        Controls.Add(l);
        input.Location = new Point(28, y + 20);
        input.Width = 364;
        input.Height = 40;
        Controls.Add(input);
        return y + 70;
    }

    private async Task DoLoginAsync()
    {
        _error.Text = "";
        _ok.Enabled = false;
        _ok.Text = "登录中…";
        try
        {
            var token = await new Api().LoginAsync(Server, _user.Value.Trim(), _pass.Value, _totp.Value);
            Token = token;
            DialogResult = DialogResult.OK;
            Close();
        }
        catch (Exception ex)
        {
            _error.Text = ex.Message;
        }
        finally
        {
            _ok.Enabled = true;
            _ok.Text = "登录";
        }
    }
}
