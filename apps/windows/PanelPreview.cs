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
                _ => Task.CompletedTask,
                _ => Task.CompletedTask,
                _ => Task.CompletedTask,
                () => { },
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

/// <summary>任务编辑窗口离屏渲染（eToe.exe --task-edit-preview out.png）</summary>
internal static class TaskEditPreview
{
    public static void Save(string path)
    {
        try
        {
            var dir = Path.GetDirectoryName(Path.GetFullPath(path));
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            var detail = new TaskDetail
            {
                Id = 1,
                ProjectId = 1,
                Title = "交周报",
                StartDate = "2026-12-22",
                DueTime = "09:30",
                RemindAt = "09:00",
                Priority = 1,
                Tags = new List<string> { "工作", "汇报" },
                Notes = "带上本周数据和下周计划",
                Kind = "recurring",
                Rrule = new TaskRrule { Type = "weekly", Days = new List<int> { 1, 3 }, Until = "2027-01-31" },
                RemindOffsets = new List<int> { 0, -30, -60 },
                RemindMax = 3,
                Checklist = new List<TaskChecklistItem>
                {
                    new() { Text = "整理数据", Done = true },
                    new() { Text = "发送邮件", Done = false },
                },
            };
            var projects = new List<ProjectBrief>
            {
                new() { Id = 1, Name = "工作" },
                new() { Id = 2, Name = "学习" },
            };
            var form = new TaskEditForm(detail, projects);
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

/// <summary>仅改这一次窗口离屏渲染（eToe.exe --instance-edit-preview out.png）</summary>
internal static class InstanceEditPreview
{
    public static void Save(string path)
    {
        try
        {
            var dir = Path.GetDirectoryName(Path.GetFullPath(path));
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            var item = new PlanItem
            {
                InstanceId = 1,
                TaskId = 1,
                Title = "交周报",
                DueAt = DateTimeOffset.Now.Date.AddHours(9).AddMinutes(30),
            };
            var form = new InstanceEditForm(item);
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
