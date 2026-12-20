using System;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

public sealed class LoginForm : Form
{
    private readonly TextBox _server = new() { Dock = DockStyle.Fill };
    private readonly TextBox _user = new() { Dock = DockStyle.Fill };
    private readonly TextBox _pass = new() { Dock = DockStyle.Fill, UseSystemPasswordChar = true };
    private readonly TextBox _totp = new() { Dock = DockStyle.Fill, MaxLength = 24, PlaceholderText = "动态码或恢复码（未开启可留空）" };
    private readonly Label _error = new()
    {
        Dock = DockStyle.Fill,
        ForeColor = System.Drawing.Color.Firebrick,
        AutoSize = false,
        Height = 40,
    };
    private readonly Button _ok = new() { Text = "登录", DialogResult = DialogResult.None, Width = 90 };

    public string Server => _server.Text.Trim();
    public string? Token { get; private set; }

    public LoginForm(string server)
    {
        Text = "eToe · 登录";
        FormBorderStyle = FormBorderStyle.FixedDialog;
        StartPosition = FormStartPosition.CenterScreen;
        MaximizeBox = false;
        MinimizeBox = false;
        ClientSize = new System.Drawing.Size(380, 300);
        Font = new System.Drawing.Font("Microsoft YaHei UI", 9F);

        var table = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            ColumnCount = 2,
            RowCount = 6,
            Padding = new Padding(16),
        };
        table.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 80));
        table.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        table.RowStyles.Add(new RowStyle(SizeType.Absolute, 40));
        table.RowStyles.Add(new RowStyle(SizeType.Absolute, 40));
        table.RowStyles.Add(new RowStyle(SizeType.Absolute, 40));
        table.RowStyles.Add(new RowStyle(SizeType.Absolute, 40));
        table.RowStyles.Add(new RowStyle(SizeType.Absolute, 46));
        table.RowStyles.Add(new RowStyle(SizeType.Percent, 100));

        _server.Text = string.IsNullOrEmpty(server) ? "https://etoe.pidexe.eu.org" : server;

        table.Controls.Add(Label("服务器"), 0, 0);
        table.Controls.Add(_server, 1, 0);
        table.Controls.Add(Label("用户名"), 0, 1);
        table.Controls.Add(_user, 1, 1);
        table.Controls.Add(Label("密码"), 0, 2);
        table.Controls.Add(_pass, 1, 2);
        table.Controls.Add(Label("两步验证"), 0, 3);
        table.Controls.Add(_totp, 1, 3);
        table.Controls.Add(_error, 0, 4);
        table.SetColumnSpan(_error, 2);

        var buttons = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft };
        _ok.Click += async (_, _) => await DoLoginAsync();
        var cancel = new Button { Text = "退出", DialogResult = DialogResult.Cancel, Width = 80 };
        buttons.Controls.Add(_ok);
        buttons.Controls.Add(cancel);
        table.Controls.Add(buttons, 0, 5);
        table.SetColumnSpan(buttons, 2);

        Controls.Add(table);
        AcceptButton = _ok;
        CancelButton = cancel;
    }

    private static Label Label(string text) => new() { Text = text, Dock = DockStyle.Fill, TextAlign = System.Drawing.ContentAlignment.MiddleLeft };

    private async Task DoLoginAsync()
    {
        _error.Text = "";
        _ok.Enabled = false;
        try
        {
            var token = await new Api().LoginAsync(Server, _user.Text.Trim(), _pass.Text, _totp.Text);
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
        }
    }
}
