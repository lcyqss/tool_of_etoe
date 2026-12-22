using System;
using System.Linq;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Toolkit.Uwp.Notifications;

namespace EtEToe;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();

        // 开发用：把弹面板离屏渲染成 PNG，便于不弹窗地检查布局
        if (args.Any(a => a == "--panel-preview"))
        {
            PanelPreview.Save(args.Skip(1).FirstOrDefault() ?? "panel.png");
            return;
        }

        if (args.Any(a => a == "--main-preview"))
        {
            MainPreview.Save(args.Skip(1).FirstOrDefault() ?? "main.png");
            return;
        }

        if (args.Any(a => a == "--editor-preview"))
        {
            EditorPreview.Save(args.Skip(1).FirstOrDefault() ?? "editor.png");
            return;
        }

        if (args.Any(a => a == "--self-test"))
        {
            SelfTest.Run();
            return;
        }

        if (args.Any(a => a == "--main-smoke"))
        {
            MainSmoke.Run(args.Skip(1).FirstOrDefault() ?? "main-smoke");
            return;
        }

        if (args.Any(a => a == "--settings-preview"))
        {
            SettingsPreview.Save(args.Skip(1).FirstOrDefault() ?? "settings.png");
            return;
        }

        if (args.Any(a => a == "--task-edit-preview"))
        {
            TaskEditPreview.Save(args.Skip(1).FirstOrDefault() ?? "task-edit.png");
            return;
        }

        if (args.Any(a => a == "--instance-edit-preview"))
        {
            InstanceEditPreview.Save(args.Skip(1).FirstOrDefault() ?? "instance-edit.png");
            return;
        }

        // Toast 被点击/按钮被点时，系统会以 -ToastActivated 启动一个新进程
        var activated = args.Any(a => a.Contains("-ToastActivated", StringComparison.OrdinalIgnoreCase));
        if (activated)
        {
            ToastNotificationManagerCompat.OnActivated += e =>
            {
                _ = ToastHandler.HandleAsync(e.Argument);
                Application.Exit();
            };

            var safety = new System.Windows.Forms.Timer { Interval = 5000 };
            safety.Tick += (_, _) => Application.Exit();
            safety.Start();
            Application.Run(new HiddenForm());
            return;
        }

        using var mutex = new Mutex(true, "eToe.SingleInstance", out var created);
        if (!created)
        {
            // 已经有一个在托盘里跑了
            ToastHandler.OpenToday(AppState.Load().Server);
            return;
        }

        Application.Run(new TrayApp());
    }
}

/// <summary>激活时用来挂消息循环的不可见窗体</summary>
internal sealed class HiddenForm : Form
{
    public HiddenForm()
    {
        ShowInTaskbar = false;
        FormBorderStyle = FormBorderStyle.None;
        WindowState = FormWindowState.Minimized;
        Opacity = 0;
    }

    protected override void SetVisibleCore(bool value)
    {
        // 永远不真正显示
        base.SetVisibleCore(false);
    }
}
