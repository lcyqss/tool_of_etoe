using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>把托盘面板离屏渲染成 PNG，用于检查布局（eToe.exe --panel-preview out.png）</summary>
internal static class PanelPreview
{    public static void Save(string path)
    {
        try
        {
            var dir = Path.GetDirectoryName(Path.GetFullPath(path));
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

            var now = DateTimeOffset.Now;
            var items = new List<PlanItem>
            {
                new() { InstanceId = 1, Title = "交周报", DueAt = now.AddHours(-2), RepeatLabel = "不循环", ProjectName = "工作" },
                new() { InstanceId = 2, Title = "体检预约（CT 报告）", DueAt = now.AddMinutes(-30), RepeatLabel = "不循环", ProjectName = "健康" },
                new() { InstanceId = 3, Title = "吃维生素 B", DueAt = now.Date.AddHours(8), RepeatLabel = "每天", ProjectName = "健康" },
                new() { InstanceId = 4, Title = "背 20 个单词", DueAt = now.Date.AddHours(20).AddMinutes(30), RepeatLabel = "每天", ProjectName = "学习" },
                new() { InstanceId = 5, Title = "给妈妈打电话", DueAt = now.Date.AddHours(21), RepeatLabel = "每周日", ProjectName = "家里" },
                // 推迟过的条目也得出现在列表里
                new() { InstanceId = 6, Title = "晚饭", DueAt = now.Date.AddHours(9), RepeatLabel = "不循环", SnoozeUntil = now.AddMinutes(12) },
                new() { InstanceId = 7, Title = "英语单词", DueAt = now.Date.AddHours(9), RepeatLabel = "每天", RemindMax = 3, RemindCount = 3 },
            };

            var inboxItems = new List<InboxItemBrief>
            {
                new() { Id = 1, Content = "明天 9点 交周报 @工作 #汇报" },
                new() { Id = 2, Content = "周末查一下体检报告" },
            };
            var panel = new TaskPanel(
                () => items,
                () => inboxItems,
                _ => Task.CompletedTask,
                _ => Task.CompletedTask,
                _ => Task.CompletedTask,
                _ => Task.CompletedTask,
                _ => Task.CompletedTask,
                () => { });
            panel.StartPosition = FormStartPosition.Manual;
            panel.Location = new Point(-6000, -6000); // 屏幕外，不打扰用户
            panel.Show();
            Application.DoEvents();
            panel.RefreshContent();
            Application.DoEvents();

            using var bmp = new Bitmap(panel.Width, panel.Height);
            panel.DrawToBitmap(bmp, new Rectangle(0, 0, panel.Width, panel.Height));
            bmp.Save(path, System.Drawing.Imaging.ImageFormat.Png);

            File.WriteAllText(path + ".txt", $"ok {panel.Width}x{panel.Height}");
            panel.Hide();
        }
        catch (Exception ex)
        {
            File.WriteAllText(path + ".err.txt", ex.ToString());
        }
    }
}

/// <summary>设置窗口离屏渲染（eToe.exe --settings-preview out.png）</summary>
internal static class SettingsPreview
{
    public static void Save(string path)
    {
        try
        {
            var dir = Path.GetDirectoryName(Path.GetFullPath(path));
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

            var state = new AppState
            {
                Username = "etoe",
                Role = "admin",
                LastSync = DateTimeOffset.Now,
            };

            var form = new SettingsForm(state, new Api(), () => { });
            form.StartPosition = FormStartPosition.Manual;
            form.Location = new Point(-6000, -6000);
            form.Show();
            Application.DoEvents();

            using var bmp = new Bitmap(form.Width, form.Height);
            form.DrawToBitmap(bmp, new Rectangle(0, 0, form.Width, form.Height));
            bmp.Save(path, System.Drawing.Imaging.ImageFormat.Png);

            File.WriteAllText(path + ".txt", $"ok {form.Width}x{form.Height}");
            form.Hide();
        }
        catch (Exception ex)
        {
            File.WriteAllText(path + ".err.txt", ex.ToString());
        }
    }
}
