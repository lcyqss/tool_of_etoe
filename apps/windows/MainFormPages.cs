using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

public sealed partial class MainForm
{
    // ================= 目标 =================
    private async Task LoadGoalsAsync(int seq)
    {
        var root = await _api.GetNodeAsync(_state.Server, _state.Token ?? "", "/goals");
        if (seq != _navSeq || IsDisposed) return;
        _stack.Controls.Clear();
        var items = Jx.A(root, "items");
        var header = NewCard(78);
        var hint = Ui.Label("追踪数值目标与进度，完成后可重新开始；删除会进入回收站。", 9f, Ui.Muted);
        hint.Location = new Point(20, 28);
        var add = new UiButton("＋ 新建目标", UiButtonKind.Primary) { Location = new Point(CardW - 130, 20), Width = 110, Height = 36 };
        add.Click += async (_, _) => await OpenGoalEditorAsync(null);
        header.Controls.Add(hint);
        header.Controls.Add(add);
        _stack.Controls.Add(header);
        if (items.Count == 0)
        {
            _stack.Controls.Add(EmptyCard("还没有目标。点「＋ 新建目标」开始追踪一件想完成的事。"));
            return;
        }
        foreach (var g in items.OrderBy(n => Jx.S(n, "status", "active") == "done" ? 1 : 0).ThenBy(n => Jx.L(n, "id")))
        {
            if (g == null) continue;
            var goal = g;
            var id = Jx.L(goal, "id");
            var isDone = Jx.S(goal, "status", "active") == "done";
            var current = Jx.D(goal, "currentValue");
            var target = Math.Max(0.01, Jx.D(goal, "targetValue", 1));
            var unit = Jx.S(goal, "unit");
            var due = Jx.S(goal, "dueDate");
            var card = NewCard(118);
            var title = Ui.Label((isDone ? "✓ " : "") + Jx.S(goal, "title", "目标"), 11.5f, isDone ? Ui.Accent : Ui.Ink, true);
            title.Location = new Point(20, 16);
            title.MaximumSize = new Size(500, 0);
            var meta = new List<string>
            {
                $"{TrimNum(current)} / {TrimNum(target)} {unit}",
            };
            var pname = GoalProjectName(goal);
            if (!string.IsNullOrEmpty(pname)) meta.Add(pname);
            if (!string.IsNullOrEmpty(due)) meta.Add("截止 " + Jx.ShortDate(due));
            if (isDone) meta.Add("已完成");
            var metaLbl = Ui.Label(string.Join(" · ", meta), 8.5f, isDone ? Ui.Accent : Ui.Muted);
            metaLbl.Location = new Point(20, 46);
            var bar = new UiBar { Location = new Point(20, 76), Width = 500, Height = 8, Fill = Ui.Accent };
            bar.SetValue(current / target);
            var notes = Ui.Label(Jx.S(goal, "notes"), 8.5f, Ui.Faint);
            notes.Location = new Point(20, 92);
            notes.AutoSize = false;
            notes.Width = 500;
            notes.Height = 18;
            notes.AutoEllipsis = true;
            card.Controls.Add(title);
            card.Controls.Add(metaLbl);
            card.Controls.Add(bar);
            card.Controls.Add(notes);

            // 右侧操作排成一行：减 / 加 / 完成 / 编辑 / 删除
            const int btnY = 42;
            const int btnH = 34;
            var btnX = CardW - 332;
            var minus = new UiButton("−1", UiButtonKind.Secondary) { Location = new Point(btnX, btnY), Width = 42, Height = btnH, Radius = 10, Font = Ui.F(9f) };
            var plus = new UiButton("+1", UiButtonKind.Secondary) { Location = new Point(btnX + 48, btnY), Width = 42, Height = btnH, Radius = 10, Font = Ui.F(9f) };
            minus.Click += async (_, _) => await PatchGoalAsync(id, new Dictionary<string, object?> { ["currentValue"] = Math.Max(0, current - 1) });
            plus.Click += async (_, _) => await PatchGoalAsync(id, new Dictionary<string, object?> { ["currentValue"] = Math.Min(target, current + 1) });
            var doneBtn = new UiButton(isDone ? "重新开始" : "完成", isDone ? UiButtonKind.Secondary : UiButtonKind.Soft) { Location = new Point(btnX + 96, btnY), Width = isDone ? 82 : 72, Height = btnH, Radius = 10, Font = Ui.F(9f, !isDone) };
            doneBtn.Click += async (_, _) => await PatchGoalAsync(id, new Dictionary<string, object?> { ["status"] = isDone ? "active" : "done" });
            var edit = new UiButton("编辑", UiButtonKind.Secondary) { Location = new Point(btnX + 194, btnY), Width = 56, Height = btnH, Radius = 10, Font = Ui.F(9f) };
            edit.Click += async (_, _) => await OpenGoalEditorAsync(goal);
            var del = new UiButton("删除", UiButtonKind.SoftDanger) { Location = new Point(btnX + 258, btnY), Width = 56, Height = btnH, Radius = 10, Font = Ui.F(9f) };
            del.Click += async (_, _) =>
            {
                if (MessageBox.Show(this, $"删除目标「{Jx.S(goal, "title")}」？会进入回收站。", "删除目标", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
                try { await _api.DeleteNodeAsync(_state.Server, _state.Token ?? "", $"/goals/{id}"); Toast("目标已删除"); await RefreshPageAsync(); }
                catch (Exception ex) { Toast("删除失败：" + ex.Message, true); }
            };
            card.Controls.AddRange(new Control[] { minus, plus, doneBtn, edit, del });
            _stack.Controls.Add(card);
        }
    }

    private string GoalProjectName(JsonNode goal)
    {
        var pid = Jx.L(goal, "projectId");
        if (pid <= 0) return "";
        if (_boot != null)
        {
            foreach (var p in Jx.A(_boot, "projects"))
                if (p != null && Jx.L(p, "id") == pid) return Jx.S(p, "name");
        }
        return "";
    }

    private static string TrimNum(double v) => Math.Abs(v - Math.Round(v)) < 0.0001 ? ((long)Math.Round(v)).ToString() : v.ToString("0.##");

    private async Task PatchGoalAsync(long id, object payload)
    {
        try
        {
            await _api.PatchNodeAsync(_state.Server, _state.Token ?? "", $"/goals/{id}", payload);
            await RefreshPageAsync();
        }
        catch (Exception ex) { Toast("保存失败：" + ex.Message, true); }
    }

    private async Task OpenGoalEditorAsync(JsonNode? goal)
    {
        using var form = new GoalEditorForm(_api, _state, goal);
        if (form.ShowDialog(this) == DialogResult.OK)
        {
            Toast(goal == null ? "目标已创建" : "目标已保存");
            await RefreshPageAsync();
        }
    }

    // ================= 专注 =================
    private System.Windows.Forms.Timer? _focusTimer;
    private bool _focusRunning;
    private string _focusMode = "pomodoro";
    private int _focusTargetMinutes = 25;
    private int _focusSeconds;
    private DateTimeOffset _focusStartedAt;
    private long _focusTaskId;
    private Label? _focusTimeLabel;
    private Label? _focusStatusLabel;
    private UiSelect? _focusTaskCombo;
    private UiSelect? _focusTargetCombo;
    private List<JsonNode?> _focusTaskOptions = new();

    private void EnsureFocusTimer()
    {
        if (_focusTimer != null) return;
        _focusTimer = new System.Windows.Forms.Timer { Interval = 1000 };
        _focusTimer.Tick += async (_, _) =>
        {
            if (!_focusRunning) return;
            _focusSeconds++;
            var reached = _focusMode == "pomodoro" && _focusSeconds >= _focusTargetMinutes * 60;
            if (reached) _focusRunning = false;
            UpdateFocusLabels();
            if (reached)
            {
                Toast("番茄钟完成！");
                await SaveFocusSessionAsync(silentIfEmpty: true);
            }
        };
    }

    private void UpdateFocusLabels()
    {
        if (_focusTimeLabel == null) return;
        var show = _focusSeconds;
        if (_focusMode == "pomodoro")
        {
            var remain = Math.Max(0, _focusTargetMinutes * 60 - _focusSeconds);
            _focusTimeLabel.Text = $"{remain / 60:00}:{remain % 60:00}";
        }
        else
        {
            _focusTimeLabel.Text = $"{_focusSeconds / 60:00}:{_focusSeconds % 60:00}";
        }
        if (_focusStatusLabel != null)
            _focusStatusLabel.Text = _focusRunning ? "专注进行中…" : (_focusSeconds > 0 ? "已暂停，可继续或完成记录" : "准备开始一段专注");
    }

    private async Task LoadFocusAsync(int seq)
    {
        EnsureFocusTimer();
        var today = Jx.Today;
        var root = await _api.GetNodeAsync(_state.Server, _state.Token ?? "", $"/focus/sessions?from={today}&to={today}");
        if (seq != _navSeq || IsDisposed) return;
        if (_boot == null)
        {
            try { _boot = await _api.GetNodeAsync(_state.Server, _state.Token ?? "", "/bootstrap"); } catch { }
        }
        _stack.Controls.Clear();

        // 计时器卡
        var timerCard = NewCard(348);
        var modeRow = new UiPill { Location = new Point(20, 18), Size = new Size(220, 38), Fill = Ui.Chip, Radius = 12 };
        var pomo = new UiButton("番茄钟", _focusMode == "pomodoro" ? UiButtonKind.Primary : UiButtonKind.Ghost) { Location = new Point(3, 3), Width = 104, Height = 32, Radius = 10 };
        var stop = new UiButton("正计时", _focusMode == "stopwatch" ? UiButtonKind.Primary : UiButtonKind.Ghost) { Location = new Point(111, 3), Width = 104, Height = 32, Radius = 10 };
        pomo.Click += async (_, _) =>
        {
            if (_focusRunning) return;
            _focusMode = "pomodoro";
            _focusSeconds = 0;
            await RefreshPageAsync();
        };
        stop.Click += async (_, _) =>
        {
            if (_focusRunning) return;
            _focusMode = "stopwatch";
            _focusSeconds = 0;
            await RefreshPageAsync();
        };
        modeRow.Controls.Add(pomo);
        modeRow.Controls.Add(stop);
        timerCard.Controls.Add(modeRow);

        var timeLbl = Ui.Label("25:00", 40f, Ui.Ink, true);
        timeLbl.AutoSize = false;
        timeLbl.TextAlign = ContentAlignment.MiddleCenter;
        timeLbl.Location = new Point(20, 70);
        timeLbl.Size = new Size(CardW - 40, 82);
        _focusTimeLabel = timeLbl;
        var status = Ui.Label("", 9f, Ui.Muted);
        status.AutoSize = false;
        status.TextAlign = ContentAlignment.MiddleCenter;
        status.Location = new Point(20, 150);
        status.Size = new Size(CardW - 40, 24);
        _focusStatusLabel = status;
        timerCard.Controls.Add(timeLbl);
        timerCard.Controls.Add(status);

        var taskLbl = Ui.Label("关联任务（可选）", 8.5f, Ui.Muted);
        taskLbl.Location = new Point(221, 196);
        var taskCombo = new UiSelect { Location = new Point(221, 218), Width = 250, Height = 38 };
        _focusTaskOptions.Clear();
        _focusTaskOptions.Add(null);
        taskCombo.Items.Add("自由专注（不关联任务）");
        if (_boot != null)
        {
            foreach (var t in Jx.A(_boot, "tasks"))
            {
                if (t == null || Jx.S(t, "status", "active") == "archived") continue;
                _focusTaskOptions.Add(t);
                taskCombo.Items.Add(Jx.S(t, "title", "任务"));
            }
        }
        taskCombo.SelectedIndex = 0;
        if (_focusTaskId > 0)
        {
            for (var i = 0; i < _focusTaskOptions.Count; i++)
            {
                if (_focusTaskOptions[i] != null && Jx.L(_focusTaskOptions[i], "id") == _focusTaskId)
                {
                    taskCombo.SelectedIndex = i;
                    break;
                }
            }
        }
        _focusTaskCombo = taskCombo;
        timerCard.Controls.Add(taskLbl);
        timerCard.Controls.Add(taskCombo);

        var targetLbl = Ui.Label("番茄时长", 8.5f, Ui.Muted);
        targetLbl.Location = new Point(495, 196);
        var targetCombo = new UiSelect { Location = new Point(495, 218), Width = 160, Height = 38 };
        targetCombo.Items.AddRange(new[] { "25 分钟", "45 分钟", "60 分钟" });
        targetCombo.SelectedIndex = _focusTargetMinutes == 45 ? 1 : _focusTargetMinutes == 60 ? 2 : 0;
        targetCombo.Enabled = _focusMode == "pomodoro";
        targetCombo.SelectedIndexChanged += (_, _) =>
        {
            if (_focusRunning) return;
            _focusTargetMinutes = targetCombo.SelectedIndex == 1 ? 45 : targetCombo.SelectedIndex == 2 ? 60 : 25;
            _focusSeconds = _focusMode == "pomodoro" ? 0 : _focusSeconds;
            UpdateFocusLabels();
        };
        _focusTargetCombo = targetCombo;
        timerCard.Controls.Add(targetLbl);
        timerCard.Controls.Add(targetCombo);

        var btnY = 278;
        var startBtn = new UiButton(_focusRunning ? "专注中…" : (_focusSeconds > 0 ? "继续" : "开始专注"), UiButtonKind.Primary) { Location = new Point(CardW / 2 - 222, btnY), Width = 140, Height = 40 };
        startBtn.Enabled = !_focusRunning;
        var pauseBtn = new UiButton("暂停", UiButtonKind.Secondary) { Location = new Point(CardW / 2 - 70, btnY), Width = 104, Height = 40 };
        pauseBtn.Enabled = _focusRunning;
        var finishBtn = new UiButton("完成并记录", UiButtonKind.Soft) { Location = new Point(CardW / 2 + 46, btnY), Width = 140, Height = 40 };
        finishBtn.Enabled = _focusSeconds > 0;
        var resetBtn = new UiButton("重置", UiButtonKind.Ghost) { Location = new Point(CardW / 2 + 194, btnY), Width = 72, Height = 40 };
        startBtn.Click += (_, _) =>
        {
            if (_focusRunning) return;
            if (_focusSeconds == 0)
            {
                _focusStartedAt = DateTimeOffset.Now;
                if (_focusTaskCombo != null && _focusTaskCombo.SelectedIndex >= 0 && _focusTaskCombo.SelectedIndex < _focusTaskOptions.Count)
                {
                    var t = _focusTaskOptions[_focusTaskCombo.SelectedIndex];
                    _focusTaskId = t != null ? Jx.L(t, "id") : 0;
                }
                else _focusTaskId = 0;
            }
            _focusRunning = true;
            _focusTimer?.Start();
            startBtn.Enabled = false;
            pauseBtn.Enabled = true;
            UpdateFocusLabels();
        };
        pauseBtn.Click += (_, _) =>
        {
            _focusRunning = false;
            _focusTimer?.Stop();
            startBtn.Enabled = true;
            pauseBtn.Enabled = false;
            UpdateFocusLabels();
        };
        finishBtn.Click += async (_, _) => await SaveFocusSessionAsync();
        resetBtn.Click += async (_, _) =>
        {
            _focusRunning = false;
            _focusTimer?.Stop();
            _focusSeconds = 0;
            _focusTaskId = 0;
            await RefreshPageAsync();
        };
        timerCard.Controls.AddRange(new Control[] { startBtn, pauseBtn, finishBtn, resetBtn });
        _stack.Controls.Add(timerCard);
        UpdateFocusLabels();

        // 今日专注记录
        var totalSeconds = Jx.I(root, "totalSeconds");
        _stack.Controls.Add(SectionLabel($"今日专注 · {Jx.DurationSeconds(totalSeconds)} · {Jx.I(root, "totalSessions")} 次"));
        var sessions = Jx.A(root, "sessions");
        if (sessions.Count == 0) _stack.Controls.Add(EmptyCard("今天还没有专注记录。开始一段 25 分钟番茄钟吧。"));
        else
        {
            var rows = new List<Control>();
            foreach (var s in sessions)
            {
                if (s == null) continue;
                var title = Jx.S(s, "title", "自由专注");
                var mode = Jx.S(s, "mode") == "pomodoro" ? "番茄钟" : "正计时";
                var secs = Jx.I(s, "durationSeconds");
                var time = Jx.LocalTime(Jx.S(s, "endedAt"), "HH:mm");
                var row = new UiItem
                {
                    Title = title,
                    Meta = $"{mode} · {Jx.DurationSeconds(secs)}" + (string.IsNullOrEmpty(time) ? "" : $" · 结束 {time}"),
                    ShowCircle = false,
                    ShowMenu = false,
                    OnOpen = null,
                };
                rows.Add(row);
            }
            _stack.Controls.Add(RowsCard(rows, 56));
        }
    }

    private async Task SaveFocusSessionAsync(bool silentIfEmpty = false)
    {
        _focusRunning = false;
        _focusTimer?.Stop();
        if (_focusSeconds <= 0)
        {
            if (!silentIfEmpty) Toast("还没有开始专注", true);
            return;
        }
        var secs = _focusSeconds;
        var started = _focusStartedAt == default ? DateTimeOffset.Now.AddSeconds(-secs) : _focusStartedAt;
        var title = "自由专注";
        JsonNode? task = null;
        if (_focusTaskId > 0)
        {
            for (var i = 1; i < _focusTaskOptions.Count; i++)
            {
                var t = _focusTaskOptions[i];
                if (t != null && Jx.L(t, "id") == _focusTaskId) { task = t; title = Jx.S(t, "title", title); break; }
            }
        }
        try
        {
            var body = new Dictionary<string, object?>
            {
                ["title"] = title,
                ["mode"] = _focusMode,
                ["targetMinutes"] = _focusMode == "pomodoro" ? _focusTargetMinutes : null,
                ["startedAt"] = started.ToUniversalTime().ToString("o"),
                ["endedAt"] = DateTimeOffset.UtcNow.ToString("o"),
                ["durationSeconds"] = Math.Max(1, secs),
            };
            if (_focusTaskId > 0) body["taskId"] = _focusTaskId;
            await _api.PostNodeAsync(_state.Server, _state.Token ?? "", "/focus/sessions", body);
            _focusSeconds = 0;
            _focusTaskId = 0;
            Toast($"已记录专注 {Jx.DurationSeconds(secs)}");
            if (_page == "focus") await RefreshPageAsync();
        }
        catch (Exception ex)
        {
            Toast("保存专注记录失败：" + ex.Message, true);
        }
    }

    // ================= 统计与复盘 =================
    private int _reviewDays = 30;

    private async Task LoadReviewAsync(int seq)
    {
        var days = Math.Clamp(_reviewDays, 7, 90);
        var stats = await _api.GetNodeAsync(_state.Server, _state.Token ?? "", $"/stats?days={days}");
        if (seq != _navSeq || IsDisposed) return;
        var from = Jx.DateKey(DateTime.Today.AddDays(-(days - 1)));
        var review = await _api.GetNodeAsync(_state.Server, _state.Token ?? "", $"/review?from={from}&to={Jx.Today}");
        if (seq != _navSeq || IsDisposed) return;
        _stack.Controls.Clear();

        var head = NewCard(72);
        var seg = new UiPill { Location = new Point(18, 16), Size = new Size(332, 38), Fill = Ui.Chip, Radius = 12 };
        var x = 3;
        foreach (var d in new[] { 7, 14, 30, 90 })
        {
            var dd = d;
            var on = days == dd;
            var btn = new UiButton(dd + " 天", on ? UiButtonKind.Primary : UiButtonKind.Ghost) { Location = new Point(x, 3), Width = 77, Height = 32, Radius = 10, Font = Ui.F(9f, on) };
            btn.Click += async (_, _) => { _reviewDays = dd; await RefreshPageAsync(); };
            seg.Controls.Add(btn);
            x += 81;
        }
        head.Controls.Add(seg);
        var peakDone = 0;
        var totalDone = 0;
        var daily = new List<double>();
        var totals = new List<double>();
        foreach (var d in Jx.A(stats, "daily"))
        {
            if (d == null) continue;
            var done = Jx.I(d, "done");
            totalDone += done;
            peakDone = Math.Max(peakDone, done);
            daily.Add(done);
            totals.Add(Jx.I(d, "total"));
        }
        var summaryHint = Ui.Label($"近 {days} 天完成 {totalDone} 件 · 峰值 {peakDone} 件/天", 9f, Ui.Muted);
        summaryHint.Location = new Point(368, 26);
        head.Controls.Add(summaryHint);
        _stack.Controls.Add(head);

        var metrics = new (string Label, string Value, string Sub)[]
        {
            ("连续完成", Jx.I(stats, "streak") + " 天", "今天有完成就算连着"),
            ("累计完成", Jx.I(stats, "doneTotal").ToString(), $"近 {days} 天"),
            ("按时率", Jx.I(stats, "onTimeRate") + "%", $"{Jx.I(stats, "onTime")}/{Jx.I(stats, "doneTotal")} 件按时"),
            ("专注时长", Jx.DurationSeconds(Jx.I(stats, "focusSeconds")), $"{Jx.I(stats, "focusSessions")} 次专注"),
            ("本周对比上周", (Jx.I(stats, "weekDiff") >= 0 ? "+" : "") + Jx.I(stats, "weekDiff"), "近 7 天 vs 前 7 天"),
            ("当前任务", Jx.I(stats, "activeTasks") + " 进行中", "归档 " + Jx.I(stats, "archived") + " 件"),
        };
        var grid = new FlowLayoutPanel
        {
            Width = CardW,
            Height = 212,
            FlowDirection = FlowDirection.LeftToRight,
            WrapContents = true,
            BackColor = Ui.Bg,
            Margin = new Padding(0),
            Padding = new Padding(0),
        };
        const int colW = (CardW - 36) / 3;
        foreach (var m in metrics)
        {
            var c = new UiCard { Width = colW, Height = 94, Margin = new Padding(0, 0, 12, 10), Padding = new Padding(0), Radius = 16 };
            var l = Ui.Label(m.Label, 8.5f, Ui.Muted);
            l.Location = new Point(14, 12);
            var v = Ui.Label(m.Value, 16f, Ui.Ink, true);
            v.Location = new Point(14, 32);
            var s = Ui.Label(m.Sub, 8f, Ui.Faint);
            s.Location = new Point(14, 64);
            c.Controls.AddRange(new Control[] { l, v, s });
            grid.Controls.Add(c);
        }
        _stack.Controls.Add(grid);

        var chartCard = NewCard(234);
        var ct = Ui.Label("每天完成情况", 11f, Ui.Ink, true);
        ct.Location = new Point(18, 14);
        var fromDate = Jx.ParseDate(from, DateTime.Today);
        var toDate = Jx.ParseDate(Jx.Today, DateTime.Today);
        var chart = new UiBarChart
        {
            Location = new Point(18, 44),
            Width = CardW - 36,
            Height = 150,
            Values = daily.Skip(Math.Max(0, daily.Count - 31)).ToArray(),
            Totals = totals.Skip(Math.Max(0, totals.Count - 31)).ToArray(),
            LeftLabel = fromDate.ToString("M/d"),
            RightLabel = toDate.ToString("M/d"),
        };
        var legend = Ui.Label("深色柱：完成   浅色柱：当天应做   共 " + days + " 天", 8.5f, Ui.Faint);
        legend.Location = new Point(18, 202);
        chartCard.Controls.Add(ct);
        chartCard.Controls.Add(chart);
        chartCard.Controls.Add(legend);
        _stack.Controls.Add(chartCard);

        // 复盘报告
        var reportCard = NewCard(344);
        var rt = Ui.Label("周期复盘报告", 11f, Ui.Ink, true);
        rt.Location = new Point(18, 14);
        var rsub = Ui.Label($"{from} ~ {Jx.Today} · 可直接复制或保存为 Markdown", 8.5f, Ui.Muted);
        rsub.Location = new Point(18, 38);
        var copy = new UiButton("复制 Markdown", UiButtonKind.Soft) { Location = new Point(CardW - 166, 12), Width = 148, Height = 32, Font = Ui.F(9f) };
        var md = Jx.S(review, "markdown");
        copy.Click += (_, _) =>
        {
            if (string.IsNullOrEmpty(md)) return;
            try { Clipboard.SetText(md); Toast("已复制 Markdown 报告"); }
            catch (Exception ex) { Toast("复制失败：" + ex.Message, true); }
        };
        var mdHost = new UiPill
        {
            Location = new Point(18, 68),
            Size = new Size(CardW - 36, 258),
            Fill = Ui.Field,
            Radius = 14,
        };
        var mdBox = new TextBox
        {
            Multiline = true,
            ReadOnly = true,
            ScrollBars = ScrollBars.Vertical,
            BorderStyle = BorderStyle.None,
            BackColor = Ui.Field,
            ForeColor = Ui.Ink2,
            Font = new Font("Consolas", 9.2f),
            Location = new Point(12, 10),
            Size = new Size(CardW - 60, 238),
            Text = md,
            WordWrap = true,
        };
        mdHost.Controls.Add(mdBox);
        reportCard.Controls.Add(rt);
        reportCard.Controls.Add(rsub);
        reportCard.Controls.Add(copy);
        reportCard.Controls.Add(mdHost);
        _stack.Controls.Add(reportCard);
    }

    // ================= 回收站 =================
    private async Task LoadTrashAsync(int seq)
    {
        var root = await _api.GetNodeAsync(_state.Server, _state.Token ?? "", "/trash");
        if (seq != _navSeq || IsDisposed) return;
        _stack.Controls.Clear();
        var items = Jx.O(root, "items");
        var counts = Jx.O(root, "counts");
        var total = counts == null ? 0 : Jx.I(counts, "total");
        var head = NewCard(74);
        var hint = Ui.Label(total > 0 ? $"回收站共 {total} 项，恢复后回到原位置；彻底删除不可恢复。" : "回收站是空的。", 9f, Ui.Muted);
        hint.Location = new Point(18, 26);
        var clear = new UiButton("清空回收站", UiButtonKind.SoftDanger) { Location = new Point(CardW - 130, 20), Width = 112, Height = 34 };
        clear.Enabled = total > 0;
        clear.Click += async (_, _) =>
        {
            var confirm = TextPromptDialog.Ask(this, "清空回收站", "输入「清空回收站」确认彻底删除全部内容", "");
            if (confirm == null) return;
            if (confirm.Trim() != "清空回收站") { Toast("确认文字不匹配", true); return; }
            try
            {
                await _api.PostNodeAsync(_state.Server, _state.Token ?? "", "/trash/empty", new { confirm = "清空回收站" });
                Toast("回收站已清空");
                await RefreshPageAsync();
            }
            catch (Exception ex) { Toast("清空失败：" + ex.Message, true); }
        };
        head.Controls.Add(hint);
        head.Controls.Add(clear);
        _stack.Controls.Add(head);

        if (items != null)
        {
            var kinds = new (string Key, string Label)[]
            {
                ("tasks", "任务"), ("projects", "项目"), ("goals", "目标"), ("blocks", "时间块"), ("inbox", "速记"),
            };
            foreach (var (key, label) in kinds)
            {
                var arr = Jx.A(items, key);
                if (arr.Count == 0) continue;
                _stack.Controls.Add(SectionLabel($"{label} · {arr.Count}"));
                var rows = new List<Control>();
                foreach (var it in arr)
                {
                    if (it == null) continue;
                    var id = Jx.L(it, "id");
                    var title = Jx.S(it, "title");
                    if (string.IsNullOrEmpty(title)) title = Jx.S(it, "name", "");
                    if (string.IsNullOrEmpty(title)) title = Jx.S(it, "content", "未命名");
                    if (string.IsNullOrEmpty(title)) title = Jx.S(it, "text", "未命名");
                    if (string.IsNullOrEmpty(title)) title = "未命名";
                    var kindKey = key switch { "tasks" => "task", "projects" => "project", "goals" => "goal", "blocks" => "block", _ => "inbox" };
                    var delAt = Jx.LocalTime(Jx.S(it, "deletedAt"), "M月d日 HH:mm");
                    rows.Add(new TrashRowControl(title, string.IsNullOrEmpty(delAt) ? label : $"{label} · {delAt}",
                        async () =>
                        {
                            try
                            {
                                await _api.PostNodeAsync(_state.Server, _state.Token ?? "", $"/trash/{kindKey}/{id}/restore");
                                Toast("已恢复");
                                _syncNow();
                                await RefreshPageAsync();
                            }
                            catch (Exception ex) { Toast("恢复失败：" + ex.Message, true); }
                        },
                        async () =>
                        {
                            if (MessageBox.Show(this, $"彻底删除「{title}」？此操作不可恢复。", "彻底删除", MessageBoxButtons.OKCancel, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
                            try
                            {
                                await _api.DeleteNodeAsync(_state.Server, _state.Token ?? "", $"/trash/{kindKey}/{id}");
                                Toast("已彻底删除");
                                await RefreshPageAsync();
                            }
                            catch (Exception ex) { Toast("删除失败：" + ex.Message, true); }
                        }));
                }
                _stack.Controls.Add(RowsCard(rows, 58));
            }
        }
    }

    private sealed class TrashRowControl : Control
    {
        private readonly string _title;
        private readonly string _meta;
        private readonly Action _restore;
        private readonly Action _delete;
        private int _hoverAction = -1;
        private bool _hover;

        public bool ShowSeparator { get; set; } = true;

        public TrashRowControl(string title, string meta, Action restore, Action delete)
        {
            _title = title;
            _meta = meta;
            _restore = restore;
            _delete = delete;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.SupportsTransparentBackColor, true);
            BackColor = Color.Transparent;
        }

        private Rectangle RestoreRect => new(Width - 184, 13, 74, 32);
        private Rectangle DeleteRect => new(Width - 100, 13, 82, 32);

        protected override void OnMouseMove(MouseEventArgs e)
        {
            var h = RestoreRect.Contains(e.Location) ? 0 : DeleteRect.Contains(e.Location) ? 1 : -1;
            if (h != _hoverAction) { _hoverAction = h; Invalidate(); }
            Cursor = h >= 0 ? Cursors.Hand : Cursors.Default;
            base.OnMouseMove(e);
        }

        protected override void OnMouseLeave(EventArgs e) { _hover = false; _hoverAction = -1; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }

        protected override void OnMouseClick(MouseEventArgs e)
        {
            base.OnMouseClick(e);
            if (e.Button != MouseButtons.Left) return;
            if (RestoreRect.Contains(e.Location)) _restore();
            else if (DeleteRect.Contains(e.Location)) _delete();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            using (var bg = new SolidBrush(_hover ? Color.FromArgb(0xFA, 0xF9, 0xF6) : Ui.Card)) g.FillRectangle(bg, ClientRectangle);
            TextRenderer.DrawText(g, _title, Ui.F(10.5f), new Rectangle(18, 10, Width - 210, 24), Ui.Ink, TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
            TextRenderer.DrawText(g, _meta, Ui.F(8.5f), new Rectangle(18, 33, Width - 210, 18), Ui.Faint, TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
            if (_hoverAction == 0) Ui.FillRounded(g, Ui.AccentWeak, RestoreRect, 9);
            if (_hoverAction == 1) Ui.FillRounded(g, Ui.DangerWeak, DeleteRect, 9);
            TextRenderer.DrawText(g, "恢复", Ui.F(8.5f, true), RestoreRect, Ui.Accent, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            TextRenderer.DrawText(g, "彻底删除", Ui.F(8.5f), DeleteRect, Ui.Danger, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            if (ShowSeparator)
            {
                using var sep = new Pen(Ui.LineSoft);
                g.DrawLine(sep, 18, Height - 1, Width - 18, Height - 1);
            }
        }
    }

    // ================= 设置 / 备份 / 令牌 / Webhook =================
    private async Task LoadSettingsAsync(int seq)
    {
        var server = _state.Server ?? "";
        if (_boot == null)
        {
            try { _boot = await _api.GetNodeAsync(server, _state.Token ?? "", "/bootstrap"); } catch { }
        }
        var tokens = await _api.GetNodeAsync(server, _state.Token ?? "", "/tokens");
        var hooks = await _api.GetNodeAsync(server, _state.Token ?? "", "/webhooks");
        if (seq != _navSeq || IsDisposed) return;
        _stack.Controls.Clear();

        var user = _boot == null ? null : Jx.O(_boot, "user");
        // 账号
        _stack.Controls.Add(SectionLabel("账号与客户端"));
        var accountCard = NewCard(164);
        var name = user == null ? (_state.Username ?? "已登录") : Jx.S(user, "username", "已登录");
        var role = user == null ? (_state.Role ?? "member") : Jx.S(user, "role", "member");
        var t1 = Ui.Label(name, 14f, Ui.Ink, true);
        t1.Location = new Point(20, 16);
        var s1 = Ui.Label($"{(_state.Server ?? "").Replace("https://", "").Replace("http://", "")} · {("admin" == role ? "管理员" : "成员")} · 上次同步 {_state.LastSync.ToLocalTime():M月d日 HH:mm}", 9f, Ui.Muted);
        s1.Location = new Point(20, 48);
        var policyBtn = new UiButton("提醒与策略设置…", UiButtonKind.Secondary) { Location = new Point(20, 92), Width = 160, Height = 36 };
        policyBtn.Click += (_, _) =>
        {
            using var form = new SettingsForm(_state, _api, _syncNow);
            form.ShowDialog(this);
            _ = RefreshPageAsync();
        };
        var webBtn = new UiButton("打开网页版", UiButtonKind.Ghost) { Location = new Point(190, 92), Width = 110, Height = 36 };
        webBtn.Click += (_, _) => ToastHandler.OpenToday(_state.Server ?? "");
        var logoutBtn = new UiButton("退出登录", UiButtonKind.SoftDanger) { Location = new Point(CardW - 110, 92), Width = 90, Height = 36 };
        logoutBtn.Click += (_, _) =>
        {
            if (MessageBox.Show(this, "退出登录后需要重新输入密码。", "退出登录", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
            _state.Token = null;
            _state.Save();
            Toast("已退出登录，请在托盘中重新登录");
            Close();
        };
        accountCard.Controls.AddRange(new Control[] { t1, s1, policyBtn, webBtn, logoutBtn });
        _stack.Controls.Add(accountCard);

        // 数据与备份
        _stack.Controls.Add(SectionLabel("数据与备份"));
        var backupCard = NewCard(104);
        var export = new UiButton("导出 JSON 备份", UiButtonKind.Soft) { Location = new Point(20, 32), Width = 150, Height = 38 };
        export.Click += async (_, _) => await ExportBackupAsync();
        var merge = new UiButton("合并导入…", UiButtonKind.Secondary) { Location = new Point(180, 32), Width = 120, Height = 38 };
        merge.Click += async (_, _) => await ImportBackupAsync(false);
        var replace = new UiButton("覆盖导入…", UiButtonKind.SoftDanger) { Location = new Point(310, 32), Width = 120, Height = 38 };
        replace.Click += async (_, _) => await ImportBackupAsync(true);
        backupCard.Controls.AddRange(new Control[] { export, merge, replace });
        _stack.Controls.Add(backupCard);

        // API 令牌
        _stack.Controls.Add(SectionLabel("API 令牌"));
        var tokenCard = NewCard(0);
        var tokenRows = new List<Control>();
        var tokenItems = Jx.A(tokens, "items").Where(n => n != null).ToList();
        for (var ti = 0; ti < tokenItems.Count; ti++)
        {
            var tk = tokenItems[ti]!;
            var last = ti == tokenItems.Count - 1;
            var id = Jx.L(tk, "id");
            var kind = Jx.S(tk, "kind", "api");
            var scopes = string.Join(", ", Jx.A(tk, "scopes").Select(n => n?.ToString() ?? ""));
            var expires = Jx.S(tk, "expiresAt");
            var meta = $"{(kind == "webhook" ? "收件箱 Webhook 令牌" : "API 令牌")} · 权限 {scopes}" +
                       (string.IsNullOrEmpty(expires) ? " · 永不过期" : " · 到期 " + Jx.ShortDateTime(expires)) +
                       (Jx.B(tk, "expired") ? " · 已过期" : "");
            var nameLbl = Ui.Label(Jx.S(tk, "name", "令牌"), 10f, Ui.Ink, true);
            var metaLbl = Ui.Label(meta, 8.5f, Ui.Muted);
            var row = new Panel { Width = CardW - 36, Height = 48, BackColor = Ui.Card };
            nameLbl.Location = new Point(0, 3);
            metaLbl.Location = new Point(0, 24);
            if (!last)
                row.Paint += (_, e) =>
                {
                    using var pen = new Pen(Ui.LineSoft);
                    e.Graphics.DrawLine(pen, 0, row.Height - 1, row.Width, row.Height - 1);
                };
            var revoke = new UiButton("撤销", UiButtonKind.SoftDanger) { Location = new Point(CardW - 126, 7), Width = 70, Height = 30, Radius = 9, Font = Ui.F(8.5f) };
            revoke.Click += async (_, _) =>
            {
                if (MessageBox.Show(this, $"撤销令牌「{Jx.S(tk, "name")}」？使用它的脚本会立即失效。", "撤销令牌", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
                try { await _api.DeleteNodeAsync(server, _state.Token ?? "", $"/tokens/{id}"); Toast("令牌已撤销"); await RefreshPageAsync(); }
                catch (Exception ex) { Toast("撤销失败：" + ex.Message, true); }
            };
            row.Controls.AddRange(new Control[] { nameLbl, metaLbl, revoke });
            tokenRows.Add(row);
        }
        var tokenInput = new UiTextBox("新令牌名称，例如：脚本自动化") { Location = new Point(18, 16), Width = 360, Height = 38 };
        var tokenKind = new UiSelect { Location = new Point(390, 16), Width = 220, Height = 38 };
        tokenKind.Items.AddRange(new[] { "API 令牌", "Webhook 回调令牌" });
        tokenKind.SelectedIndex = 0;
        var createToken = new UiButton("生成", UiButtonKind.Primary) { Location = new Point(CardW - 110, 17), Width = 88, Height = 36 };
        createToken.Click += async (_, _) =>
        {
            var n = tokenInput.Value.Trim();
            if (n.Length == 0) { Toast("请填写令牌名称", true); return; }
            try
            {
                var res = await _api.PostNodeAsync(server, _state.Token ?? "", "/tokens",
                    new { name = n, kind = tokenKind.SelectedIndex == 1 ? "webhook" : "api" });
                var token = Jx.S(res, "token");
                if (!string.IsNullOrEmpty(token)) ShowSecretDialog("令牌已生成", "请立即复制保存，令牌明文只显示这一次：", token);
                await RefreshPageAsync();
            }
            catch (Exception ex) { Toast("生成失败：" + ex.Message, true); }
        };
        tokenCard.Controls.Add(tokenInput);
        tokenCard.Controls.Add(tokenKind);
        tokenCard.Controls.Add(createToken);
        var tokenListHost = new FlowLayoutPanel { Location = new Point(18, 68), Width = CardW - 36, FlowDirection = FlowDirection.TopDown, WrapContents = false, BackColor = Ui.Card, AutoSize = true };
        foreach (var r in tokenRows) tokenListHost.Controls.Add(r);
        if (tokenRows.Count == 0)
        {
            var none = Ui.Label("还没有 API 令牌或 Webhook 回调令牌。", 9f, Ui.Faint);
            none.Margin = new Padding(0, 4, 0, 4);
            tokenListHost.Controls.Add(none);
        }
        tokenCard.Controls.Add(tokenListHost);
        tokenCard.Height = 84 + tokenListHost.PreferredSize.Height + 12;
        _stack.Controls.Add(tokenCard);

        // 出站 Webhook
        _stack.Controls.Add(SectionLabel("出站 Webhook"));
        var hookCard = NewCard(0);
        var hookInput = new UiTextBox("名称，例如：通知机器人") { Location = new Point(18, 16), Width = 190, Height = 38 };
        var urlInput = new UiTextBox("https://example.com/hook") { Location = new Point(216, 16), Width = 520, Height = 38 };
        var createHook = new UiButton("添加", UiButtonKind.Primary) { Location = new Point(CardW - 110, 17), Width = 88, Height = 36 };
        createHook.Click += async (_, _) =>
        {
            var n = hookInput.Value.Trim();
            var url = urlInput.Value.Trim();
            if (n.Length == 0 || url.Length == 0) { Toast("请填写名称和地址", true); return; }
            try
            {
                await _api.PostNodeAsync(server, _state.Token ?? "", "/webhooks", new { name = n, url });
                Toast("Webhook 已添加");
                await RefreshPageAsync();
            }
            catch (Exception ex) { Toast("添加失败：" + ex.Message, true); }
        };
        hookCard.Controls.Add(hookInput);
        hookCard.Controls.Add(urlInput);
        hookCard.Controls.Add(createHook);
        var hookItems = Jx.A(hooks, "items").Where(n => n != null).ToList();
        var hookHost = new FlowLayoutPanel { Location = new Point(18, 68), Width = CardW - 36, FlowDirection = FlowDirection.TopDown, WrapContents = false, BackColor = Ui.Card, AutoSize = true };
        for (var hi = 0; hi < hookItems.Count; hi++)
        {
            var hk = hookItems[hi]!;
            var last = hi == hookItems.Count - 1;
            var id = Jx.L(hk, "id");
            var row = new Panel { Width = CardW - 36, Height = 52, BackColor = Ui.Card };
            if (!last)
                row.Paint += (_, e) =>
                {
                    using var pen = new Pen(Ui.LineSoft);
                    e.Graphics.DrawLine(pen, 0, row.Height - 1, row.Width, row.Height - 1);
                };
            var nameLbl = Ui.Label(Jx.S(hk, "name", "Webhook"), 10f, Ui.Ink, true);
            nameLbl.Location = new Point(0, 4);
            var urlLbl = Ui.Label(Jx.S(hk, "url"), 8.5f, Ui.Muted);
            urlLbl.AutoSize = false;
            urlLbl.AutoEllipsis = true;
            urlLbl.Location = new Point(0, 25);
            urlLbl.Size = new Size(CardW - 250, 18);
            var test = new UiButton("发送测试", UiButtonKind.Soft) { Location = new Point(CardW - 204, 9), Width = 82, Height = 30, Radius = 9, Font = Ui.F(8.5f) };
            test.Click += async (_, _) =>
            {
                try
                {
                    var res = await _api.PostNodeAsync(server, _state.Token ?? "", $"/webhooks/{id}/test");
                    var ok = Jx.B(res, "ok");
                    var status = Jx.I(res, "status");
                    var err = Jx.S(res, "error");
                    Toast(ok ? $"测试已送达（HTTP {status}）" : $"测试失败：{err}", !ok);
                }
                catch (Exception ex) { Toast("测试失败：" + ex.Message, true); }
            };
            var del = new UiButton("删除", UiButtonKind.SoftDanger) { Location = new Point(CardW - 114, 9), Width = 66, Height = 30, Radius = 9, Font = Ui.F(8.5f) };
            del.Click += async (_, _) =>
            {
                if (MessageBox.Show(this, $"删除 Webhook「{Jx.S(hk, "name")}」？", "删除 Webhook", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
                try { await _api.DeleteNodeAsync(server, _state.Token ?? "", $"/webhooks/{id}"); Toast("Webhook 已删除"); await RefreshPageAsync(); }
                catch (Exception ex) { Toast("删除失败：" + ex.Message, true); }
            };
            row.Controls.AddRange(new Control[] { nameLbl, urlLbl, test, del });
            hookHost.Controls.Add(row);
        }
        if (hookItems.Count == 0)
        {
            var none = Ui.Label("还没有出站 Webhook。任务创建、完成、跳过或收集箱速记时 POST JSON 通知。", 9f, Ui.Faint);
            none.Margin = new Padding(0, 4, 0, 4);
            hookHost.Controls.Add(none);
        }
        hookCard.Controls.Add(hookHost);
        hookCard.Height = 84 + hookHost.PreferredSize.Height + 12;
        _stack.Controls.Add(hookCard);

        // 外部日历订阅
        var calCard = NewCard(104);
        var calHint = Ui.Label("外部日历订阅：把 ICS 链接只读聚合到日程页，可刷新、停用或删除。", 9f, Ui.Muted);
        calHint.Location = new Point(18, 40);
        var calBtn = new UiButton("管理外部日历订阅…", UiButtonKind.Soft) { Location = new Point(CardW - 190, 33), Width = 170, Height = 38 };
        calBtn.Click += async (_, _) =>
        {
            using var form = new CalendarSubscriptionForm(_api, _state);
            form.ShowDialog(this);
            if (form.Changed)
            {
                _calendarCache = null;
                _syncNow();
                await RefreshPageAsync();
            }
        };
        calCard.Controls.Add(calHint);
        calCard.Controls.Add(calBtn);
        _stack.Controls.Add(calCard);

        var tipCard = NewCard(72);
        var tip = Ui.Label("CalDAV、保存的视图与模板、管理员后台等高级功能也可在网页版管理。", 8.5f, Ui.Faint);
        tip.Location = new Point(18, 26);
        tipCard.Controls.Add(tip);
        _stack.Controls.Add(tipCard);
    }

    private void ShowSecretDialog(string title, string hint, string secret)
    {
        using var form = new Form
        {
            Text = title,
            FormBorderStyle = FormBorderStyle.FixedDialog,
            StartPosition = FormStartPosition.CenterParent,
            MaximizeBox = false,
            MinimizeBox = false,
            ShowInTaskbar = false,
            ClientSize = new Size(560, 190),
            BackColor = Ui.Bg,
            Font = Ui.F(9.5f),
        };
        var lbl = Ui.Label(hint, 9f, Ui.Muted) ;
        lbl.Location = new Point(18, 16);
        var box = new UiTextBox("令牌") { Location = new Point(18, 46), Width = 524, Height = 38, Value = secret };
        var copy = new UiButton("复制", UiButtonKind.Primary) { Location = new Point(432, 108), Width = 100, Height = 36 };
        copy.Click += (_, _) => { try { Clipboard.SetText(secret); } catch { } };
        var close = new UiButton("关闭", UiButtonKind.Secondary) { Location = new Point(324, 108), Width = 96, Height = 36, DialogResult = DialogResult.OK };
        form.Controls.AddRange(new Control[] { lbl, box, copy, close });
        form.AcceptButton = close;
        form.CancelButton = close;
        form.ShowDialog(this);
    }

    private async Task ExportBackupAsync()
    {
        try
        {
            var node = await _api.GetNodeAsync(_state.Server, _state.Token ?? "", "/export.json");
            if (node == null) { Toast("导出内容为空", true); return; }
            using var dlg = new SaveFileDialog
            {
                Filter = "JSON 备份|*.json",
                FileName = $"etoe-backup-{DateTime.Today:yyyy-MM-dd}.json",
            };
            if (dlg.ShowDialog(this) != DialogResult.OK) return;
            await File.WriteAllTextAsync(dlg.FileName, node.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
            Toast("已导出备份：" + Path.GetFileName(dlg.FileName));
        }
        catch (Exception ex) { Toast("导出失败：" + ex.Message, true); }
    }

    private async Task ImportBackupAsync(bool replace)
    {
        using var dlg = new OpenFileDialog { Filter = "JSON 备份|*.json" };
        if (dlg.ShowDialog(this) != DialogResult.OK) return;
        try
        {
            var raw = await File.ReadAllTextAsync(dlg.FileName);
            var data = JsonNode.Parse(raw);
            if (data == null) { Toast("文件内容无法解析", true); return; }
            string confirm = "";
            if (replace)
            {
                var user = _boot == null ? null : Jx.O(_boot, "user");
                var username = user == null ? (_state.Username ?? "") : Jx.S(user, "username");
                var typed = TextPromptDialog.Ask(this, "覆盖导入确认", $"会先清空当前全部数据，再导入备份。请输入用户名「{username}」确认", "");
                if (typed == null) return;
                if (typed.Trim() != username) { Toast("用户名不匹配", true); return; }
                confirm = typed.Trim();
            }
            else if (MessageBox.Show(this, "合并导入会追加备份里的任务、历史、速记、目标、专注、时间块与模板，不改当前设置。继续？", "合并导入", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
            var body = new Dictionary<string, object?> { ["mode"] = replace ? "replace" : "merge", ["confirm"] = confirm, ["data"] = data };
            await _api.SendNodeAsync(HttpMethod.Post, _state.Server, _state.Token ?? "", "/import", body);
            Toast(replace ? "已覆盖导入备份" : "已合并导入备份");
            _syncNow();
            await RefreshPageAsync();
        }
        catch (Exception ex) { Toast("导入失败：" + ex.Message, true); }
    }
}
