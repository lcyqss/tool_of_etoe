using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

internal static class EditorPreview
{
    public static void Save(string path)
    {
        try
        {
            var dir = Path.GetDirectoryName(Path.GetFullPath(path));
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            var state = new AppState { Server = "https://etoe.pidexe.eu.org", Token = "preview" };
            var projects = new List<ProjectBrief> { new() { Id = 1, Name = "工作" }, new() { Id = 2, Name = "学习" } };
            using var taskForm = new TaskEditorForm(new Api(), state, null, projects);
            taskForm.StartPosition = FormStartPosition.Manual;
            taskForm.Location = new Point(-9000, -9000);
            taskForm.Show();
            for (var i = 0; i < 4; i++) { Application.DoEvents(); System.Threading.Thread.Sleep(50); }
            using var bmp = new Bitmap(taskForm.Width, taskForm.Height);
            taskForm.DrawToBitmap(bmp, new Rectangle(0, 0, taskForm.Width, taskForm.Height));
            bmp.Save(Path.ChangeExtension(path, null) + "-task.png", System.Drawing.Imaging.ImageFormat.Png);
            taskForm.Close();
            using var blockForm = new BlockEditorForm(new Api(), state, Jx.Today, null);
            blockForm.StartPosition = FormStartPosition.Manual;
            blockForm.Location = new Point(-9000, -9000);
            blockForm.Show();
            Application.DoEvents();
            using var bmp2 = new Bitmap(blockForm.Width, blockForm.Height);
            blockForm.DrawToBitmap(bmp2, new Rectangle(0, 0, blockForm.Width, blockForm.Height));
            bmp2.Save(Path.ChangeExtension(path, null) + "-block.png", System.Drawing.Imaging.ImageFormat.Png);
            blockForm.Close();
            using var goalForm = new GoalEditorForm(new Api(), state, null);
            goalForm.StartPosition = FormStartPosition.Manual;
            goalForm.Location = new Point(-9000, -9000);
            goalForm.Show();
            Application.DoEvents();
            using var bmp3 = new Bitmap(goalForm.Width, goalForm.Height);
            goalForm.DrawToBitmap(bmp3, new Rectangle(0, 0, goalForm.Width, goalForm.Height));
            bmp3.Save(Path.ChangeExtension(path, null) + "-goal.png", System.Drawing.Imaging.ImageFormat.Png);
            goalForm.Close();
            using var loginForm = new LoginForm("https://etoe.pidexe.eu.org");
            loginForm.StartPosition = FormStartPosition.Manual;
            loginForm.Location = new Point(40, 40);
            loginForm.TopMost = true;
            loginForm.Show();
            System.Threading.Thread.Sleep(160);
            Application.DoEvents();
            using (var bmp4 = new Bitmap(loginForm.Width, loginForm.Height))
            {
                using (var sg = Graphics.FromImage(bmp4))
                    sg.CopyFromScreen(loginForm.Location, Point.Empty, loginForm.Size);
                bmp4.Save(Path.ChangeExtension(path, null) + "-login.png", System.Drawing.Imaging.ImageFormat.Png);
            }
            loginForm.Close();
            using var quickForm = new QuickAddForm(new[] { "工作", "学习" }, _ => Task.CompletedTask, _ => Task.CompletedTask);
            quickForm.StartPosition = FormStartPosition.Manual;
            quickForm.Location = new Point(520, 40);
            quickForm.TopMost = true;
            quickForm.Show();
            System.Threading.Thread.Sleep(160);
            Application.DoEvents();
            using (var bmp5 = new Bitmap(quickForm.Width, quickForm.Height))
            {
                using (var sg = Graphics.FromImage(bmp5))
                    sg.CopyFromScreen(quickForm.Location, Point.Empty, quickForm.Size);
                bmp5.Save(Path.ChangeExtension(path, null) + "-quick.png", System.Drawing.Imaging.ImageFormat.Png);
            }
            quickForm.Close();
            File.WriteAllText(path + ".txt", "ok editors");
        }
        catch (Exception ex)
        {
            try { File.WriteAllText(path + ".err.txt", ex.ToString()); } catch { }
        }
    }
}

/// <summary>主窗口离屏预览（eToe.exe --main-preview out.png）。</summary>
internal static class MainPreview
{
    public static void Save(string path)
    {
        try
        {
            var dir = Path.GetDirectoryName(Path.GetFullPath(path));
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            var state = new AppState
            {
                Server = "https://etoe.pidexe.eu.org",
                Token = "preview",
                Username = "etoe",
                Role = "admin",
                LastSync = DateTimeOffset.Now,
            };
            var form = new MainForm(state, new Api(), () => { }, preview: true);
            form.StartPosition = FormStartPosition.Manual;
            form.Location = new Point(-8000, -8000);
            form.Show();
            for (var i = 0; i < 6; i++)
            {
                Application.DoEvents();
                System.Threading.Thread.Sleep(60);
            }
            using var bmp = new Bitmap(form.Width, form.Height);
            form.DrawToBitmap(bmp, new Rectangle(0, 0, form.Width, form.Height));
            bmp.Save(path, System.Drawing.Imaging.ImageFormat.Png);
            File.WriteAllText(path + ".txt", $"ok {form.Width}x{form.Height}");
            form.Close();
        }
        catch (Exception ex)
        {
            try { File.WriteAllText(path + ".err.txt", ex.ToString()); } catch { }
        }
    }
}
