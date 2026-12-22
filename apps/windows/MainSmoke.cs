using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

/// <summary>开发用：带真实账号在屏遍历主窗口各页面并截图 + 错误报告（--main-smoke 输出目录，token 取环境变量 ETOE_SMOKE_TOKEN）。</summary>
internal static class MainSmoke
{
    public static void Run(string outDir)
    {
        Directory.CreateDirectory(outDir);
        var log = new System.Text.StringBuilder();
        try
        {
            var server = Environment.GetEnvironmentVariable("ETOE_SMOKE_SERVER") ?? "https://etoe.pidexe.eu.org";
            var token = Environment.GetEnvironmentVariable("ETOE_SMOKE_TOKEN") ?? "";
            if (string.IsNullOrEmpty(token))
            {
                File.WriteAllText(Path.Combine(outDir, "result.txt"), "missing ETOE_SMOKE_TOKEN");
                return;
            }
            var state = new AppState { Server = server, Token = token, Username = "smoke", LastSync = DateTimeOffset.Now };
            var form = new MainForm(state, new Api(), () => { });
            form.StartPosition = FormStartPosition.Manual;
            form.Location = new Point(24, 24);
            form.TopMost = true;
            form.Shown += async (_, _) =>
            {
                try
                {
                    form.Activate();
                    await Task.Delay(1800);
                    log.AppendLine("init=" + (string.IsNullOrEmpty(form.LastPageError) ? "ok" : form.LastPageError));
                    var pages = new[] { "today", "schedule", "inbox", "goals", "focus", "review", "trash", "settings", "projects", "views", "templates", "search" };
                    foreach (var page in pages)
                    {
                        try
                        {
                            if (page == "search") form.SetSearchQueryForSmoke("发布");
                            await form.GotoPageForSmokeAsync(page);
                            await Task.Delay(180);
                            form.Invalidate(true);
                            form.Update();
                            Application.DoEvents();
                            log.AppendLine(page + "=" + (string.IsNullOrEmpty(form.LastPageError) ? "ok" : "error " + form.LastPageError.Replace("\r", " ").Replace("\n", " | ")));
                            using var bmp = new Bitmap(form.Width, form.Height);
                            using (var g = Graphics.FromImage(bmp))
                                g.CopyFromScreen(form.Location, Point.Empty, form.Size);
                            bmp.Save(Path.Combine(outDir, page + ".png"), System.Drawing.Imaging.ImageFormat.Png);
                        }
                        catch (Exception ex)
                        {
                            log.AppendLine(page + "=exception " + ex.ToString().Replace("\r", " ").Replace("\n", " | "));
                        }
                    }
                    try
                    {
                        if (await form.OpenFirstViewForSmokeAsync())
                        {
                            log.AppendLine("view=" + (string.IsNullOrEmpty(form.LastPageError) ? "ok" : "error " + form.LastPageError.Replace("\r", " ").Replace("\n", " | ")));
                            await Task.Delay(120);
                            form.Invalidate(true);
                            form.Update();
                            Application.DoEvents();
                            using var bmp = new Bitmap(form.Width, form.Height);
                            using (var g = Graphics.FromImage(bmp))
                                g.CopyFromScreen(form.Location, Point.Empty, form.Size);
                            bmp.Save(Path.Combine(outDir, "view.png"), System.Drawing.Imaging.ImageFormat.Png);
                        }
                    }
                    catch (Exception ex) { log.AppendLine("view=exception " + ex.Message); }
                    try
                    {
                        form.SetScheduleDateForSmoke(Jx.DateKey(DateTime.Today.AddDays(1)));
                        await form.GotoPageForSmokeAsync("schedule");
                        await Task.Delay(160);
                        form.Invalidate(true);
                        form.Update();
                        Application.DoEvents();
                        using var bmp = new Bitmap(form.Width, form.Height);
                        using (var g = Graphics.FromImage(bmp))
                            g.CopyFromScreen(form.Location, Point.Empty, form.Size);
                        bmp.Save(Path.Combine(outDir, "schedule-ext.png"), System.Drawing.Imaging.ImageFormat.Png);
                        log.AppendLine("schedule-ext=" + (string.IsNullOrEmpty(form.LastPageError) ? "ok" : "error " + form.LastPageError.Replace("\r", " ").Replace("\n", " | ")));
                    }
                    catch (Exception ex) { log.AppendLine("schedule-ext=exception " + ex.Message); }
                }
                catch (Exception ex)
                {
                    log.AppendLine("loop=" + ex);
                }
                finally
                {
                    form.Close();
                }
            };
            Application.Run(form);
        }
        catch (Exception ex)
        {
            log.AppendLine("fatal=" + ex);
        }
        File.WriteAllText(Path.Combine(outDir, "result.txt"), log.ToString());
    }
}
