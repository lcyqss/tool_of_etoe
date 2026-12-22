using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace EtEToe;

public sealed partial class MainForm
{
    private readonly UiTextBox _searchBox;
    private string _searchQuery = "";
    private JsonNode? _activeView;

    public void SetSearchQueryForSmoke(string q)
    {
        _searchBox.Value = q;
        _searchQuery = q;
    }

    public void SetScheduleDateForSmoke(string dateKey)
    {
        _selectedDate = dateKey;
        _calendarCache = null;
    }

    public async Task<bool> OpenFirstViewForSmokeAsync()
    {
        var root = await _api.GetNodeAsync(_state.Server ?? "", _state.Token ?? "", "/saved-views");
        var first = Jx.List(root).FirstOrDefault(n => n != null);
        if (first == null) return false;
        _activeView = first;
        await NavigateAsync("view");
        await Task.Delay(100);
        Application.DoEvents();
        return true;
    }

    public JsonNode? ActiveViewForSmoke => _activeView;

    // ================= 项目与标签 =================
    private async Task LoadProjectsAsync(int seq)
    {
        var server = _state.Server ?? "";
        var projects = Jx.List(await _api.GetNodeAsync(server, _state.Token ?? "", "/projects"));
        var tags = Jx.List(await _api.GetNodeAsync(server, _state.Token ?? "", "/tags"));
        if (seq != _navSeq || IsDisposed) return;
        _stack.Controls.Clear();

        var header = NewCard(78);
        var hint = Ui.Label("项目用于归类任务与时间块；标签可重命名或批量删除（作用于未归档任务）。", 9f, Ui.Muted);
        hint.Location = new Point(20, 29);
        var add = new UiButton("＋ 新建项目", UiButtonKind.Primary) { Location = new Point(CardW - 130, 20), Width = 110, Height = 36 };
        add.Click += async (_, _) => await OpenProjectEditorAsync(null);
        header.Controls.Add(hint);
        header.Controls.Add(add);
        _stack.Controls.Add(header);

        _stack.Controls.Add(SectionLabel($"项目 · {projects.Count}"));
        if (projects.Count == 0)
        {
            _stack.Controls.Add(EmptyCard("还没有项目。点右上角「＋ 新建项目」开始整理任务。"));
        }
        else
        {
            var rows = new List<Control>();
            foreach (var p in projects)
            {
                if (p == null) continue;
                var id = Jx.L(p, "id");
                var name = Jx.S(p, "name", "项目");
                var color = Jx.S(p, "color", "#64748B");
                var count = Jx.I(p, "taskCount");
                rows.Add(new ProjectRowControl(name, $"{count} 个进行中任务", color,
                    async () => await OpenProjectEditorAsync(p),
                    async () =>
                    {
                        if (MessageBox.Show(this, $"删除项目「{name}」？关联任务会回到收件箱，项目会进入回收站。", "删除项目", MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
                        try
                        {
                            await _api.DeleteNodeAsync(_state.Server ?? "", _state.Token ?? "", $"/projects/{id}");
                            _boot = null;
                            _calendarCache = null;
                            Toast("项目已删除");
                            _syncNow();
                            await RefreshPageAsync();
                        }
                        catch (Exception ex) { Toast("删除失败：" + ex.Message, true); }
                    }));
            }
            _stack.Controls.Add(RowsCard(rows, 58));
        }

        _stack.Controls.Add(SectionLabel($"标签 · {tags.Count}"));
        if (tags.Count == 0)
        {
            _stack.Controls.Add(EmptyCard("还没有标签。可在任务编辑器里给任务加标签。"));
        }
        else
        {
            var rows = new List<Control>();
            foreach (var t in tags.OrderByDescending(n => Jx.I(n, "count")))
            {
                if (t == null) continue;
                var name = Jx.S(t, "name");
                if (name.Length == 0) continue;
                var count = Jx.I(t, "count");
                rows.Add(new TagRowControl(name, count,
                    async () => { _searchQuery = name; await NavigateAsync("search"); },
                    async () =>
                    {
                        var next = TextPromptDialog.Ask(this, "重命名标签", $"把标签「#{name}」重命名为（最多 12 个字）", name);
                        if (next == null) return;
                        next = next.Trim().TrimStart('#');
                        if (next.Length == 0) { Toast("标签不能为空", true); return; }
                        if (next == name) return;
                        try
                        {
                            await _api.PostNodeAsync(_state.Server ?? "", _state.Token ?? "", "/tags/rename", new { from = name, to = next });
                            _boot = null;
                            Toast($"已把 #{name} 重命名为 #{next}");
                            _syncNow();
                            await RefreshPageAsync();
                        }
                        catch (Exception ex) { Toast("重命名失败：" + ex.Message, true); }
                    },
                    async () =>
                    {
                        if (MessageBox.Show(this, $"删除标签「#{name}」？会从未归档任务中移除它。", "删除标签", MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
                        try
                        {
                            await _api.PostNodeAsync(_state.Server ?? "", _state.Token ?? "", "/tags/delete", new { name });
                            _boot = null;
                            Toast($"已删除标签 #{name}");
                            _syncNow();
                            await RefreshPageAsync();
                        }
                        catch (Exception ex) { Toast("删除失败：" + ex.Message, true); }
                    }));
            }
            _stack.Controls.Add(RowsCard(rows, 56));
        }
    }

    private async Task OpenProjectEditorAsync(JsonNode? project)
    {
        using var form = new ProjectEditorForm(_api, _state, project);
        if (form.ShowDialog(this) != DialogResult.OK) return;
        _boot = null;
        _calendarCache = null;
        Toast(project == null ? "项目已创建" : "项目已保存");
        _syncNow();
        await RefreshPageAsync();
    }

    // ================= 保存视图 =================
    private async Task LoadViewsAsync(int seq)
    {
        var root = await _api.GetNodeAsync(_state.Server ?? "", _state.Token ?? "", "/saved-views");
        if (seq != _navSeq || IsDisposed) return;
        if (_boot == null)
        {
            try { _boot = await _api.GetNodeAsync(_state.Server ?? "", _state.Token ?? "", "/bootstrap"); } catch { }
        }
        _stack.Controls.Clear();
        var items = Jx.List(root);
        var header = NewCard(78);
        var hint = Ui.Label("保存常用筛选条件，一键查看匹配任务；视图随账号同步。", 9f, Ui.Muted);
        hint.Location = new Point(20, 29);
        var add = new UiButton("＋ 新建视图", UiButtonKind.Primary) { Location = new Point(CardW - 130, 20), Width = 110, Height = 36 };
        add.Click += async (_, _) => await OpenViewEditorAsync(null);
        header.Controls.Add(hint);
        header.Controls.Add(add);
        _stack.Controls.Add(header);

        if (items.Count == 0)
        {
            _stack.Controls.Add(EmptyCard("还没有保存视图。点「＋ 新建视图」保存一组常用筛选。"));
            return;
        }
        var projects = ProjectsFromBoot();
        foreach (var v in items)
        {
            if (v == null) continue;
            var view = v;
            var id = Jx.L(view, "id");
            var icon = Jx.S(view, "icon");
            var name = Jx.S(view, "name", "视图");
            var card = NewCard(104);
            var title = Ui.Label((string.IsNullOrEmpty(icon) ? "" : icon + " ") + name, 12f, Ui.Ink, true);
            title.Location = new Point(20, 18);
            title.MaximumSize = new Size(560, 0);
            var summary = Ui.Label(DescribeViewFilters(view, projects), 9f, Ui.Muted);
            summary.AutoSize = false;
            summary.AutoEllipsis = true;
            summary.Location = new Point(20, 50);
            summary.Size = new Size(574, 22);
            var open = new UiButton("查看任务", UiButtonKind.Soft) { Location = new Point(626, 34), Width = 92, Height = 34, Radius = 10, Font = Ui.F(9f) };
            var edit = new UiButton("编辑", UiButtonKind.Secondary) { Location = new Point(726, 34), Width = 62, Height = 34, Radius = 10, Font = Ui.F(9f) };
            var del = new UiButton("删除", UiButtonKind.SoftDanger) { Location = new Point(796, 34), Width = 62, Height = 34, Radius = 10, Font = Ui.F(9f) };
            open.Click += async (_, _) =>
            {
                _activeView = view;
                await NavigateAsync("view");
            };
            edit.Click += async (_, _) => await OpenViewEditorAsync(view);
            del.Click += async (_, _) =>
            {
                if (MessageBox.Show(this, $"删除保存视图「{name}」？", "删除视图", MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
                try
                {
                    await _api.DeleteNodeAsync(_state.Server ?? "", _state.Token ?? "", $"/saved-views/{id}");
                    if (_activeView != null && Jx.L(_activeView, "id") == id) _activeView = null;
                    Toast("视图已删除");
                    await RefreshPageAsync();
                }
                catch (Exception ex) { Toast("删除失败：" + ex.Message, true); }
            };
            card.Controls.AddRange(new Control[] { title, summary, open, edit, del });
            _stack.Controls.Add(card);
        }
    }

    private async Task OpenViewEditorAsync(JsonNode? view)
    {
        using var form = new ViewEditorForm(_api, _state, view, ProjectsFromBoot());
        if (form.ShowDialog(this) != DialogResult.OK) return;
        Toast(view == null ? "视图已创建" : "视图已保存");
        await RefreshPageAsync();
    }

    private static string DescribeViewFilters(JsonNode view, List<ProjectBrief> projects)
    {
        var f = Jx.O(view, "filters");
        var parts = new List<string>();
        if (f == null) return "无筛选条件";
        var q = Jx.S(f, "q");
        if (q.Length > 0) parts.Add($"关键词「{q}」");
        var projectId = Jx.S(f, "projectId");
        if (projectId == "none") parts.Add("收件箱");
        else if (projectId == "any" || projectId.Length == 0) { }
        else if (long.TryParse(projectId, out var pid))
        {
            var pn = projects.FirstOrDefault(p => p.Id == pid)?.Name;
            parts.Add("项目：" + (string.IsNullOrEmpty(pn) ? "#" + pid : pn));
        }
        var tag = Jx.S(f, "tag");
        if (tag.Length > 0) parts.Add("#" + tag);
        if (!Jx.Null(f, "minPriority"))
        {
            var mp = Jx.I(f, "minPriority", -1);
            if (mp >= 0) parts.Add("优先级≥" + (mp >= 2 ? "高" : mp == 1 ? "普通" : "低"));
        }
        var status = Jx.S(f, "status", "active");
        parts.Add(status switch { "paused" => "仅已暂停", "all" => "进行中+已暂停", _ => "仅进行中" });
        var due = Jx.S(f, "due", "any");
        var dueText = due switch
        {
            "has" => "有截止日期",
            "none" => "无截止日期",
            "overdue" => "已逾期",
            "today" => "今天截止",
            "week" => "7 天内截止",
            _ => "",
        };
        if (dueText.Length > 0) parts.Add(dueText);
        var sort = Jx.S(f, "sort", "planned") switch
        {
            "due" => "按截止日期",
            "priority" => "按优先级",
            "created" => "按创建时间",
            _ => "按计划日期",
        };
        parts.Add(sort + (Jx.B(f, "desc") ? " ↓" : " ↑"));
        return parts.Count == 0 ? "无筛选条件" : string.Join(" · ", parts);
    }

    private async Task LoadViewDetailAsync(int seq)
    {
        if (_activeView == null)
        {
            _stack.Controls.Clear();
            AddInfoCard("还没有选择视图", "请先到「保存视图」里选择一个视图，或新建一个视图。");
            return;
        }
        if (_boot == null)
        {
            try { _boot = await _api.GetNodeAsync(_state.Server ?? "", _state.Token ?? "", "/bootstrap"); } catch { }
        }
        if (seq != _navSeq || IsDisposed) return;
        _stack.Controls.Clear();
        var view = _activeView;
        var filters = Jx.O(view, "filters");
        var projects = ProjectsFromBoot();
        var matched = FilterViewTasks(filters, projects);

        var header = NewCard(92);
        var icon = Jx.S(view, "icon");
        var name = Jx.S(view, "name", "视图");
        var title = Ui.Label((string.IsNullOrEmpty(icon) ? "" : icon + " ") + name, 13f, Ui.Ink, true);
        title.Location = new Point(20, 16);
        var meta = Ui.Label($"匹配 {matched.Count} 个任务 · " + DescribeViewFilters(view, projects), 9f, Ui.Muted);
        meta.AutoSize = false;
        meta.AutoEllipsis = true;
        meta.Location = new Point(20, 48);
        meta.Size = new Size(650, 22);
        var back = new UiButton("返回视图", UiButtonKind.Ghost) { Location = new Point(CardW - 110, 26), Width = 90, Height = 34 };
        back.Click += async (_, _) => await NavigateAsync("views");
        var edit = new UiButton("编辑条件", UiButtonKind.Secondary) { Location = new Point(CardW - 210, 26), Width = 92, Height = 34 };
        edit.Click += async (_, _) =>
        {
            await OpenViewEditorAsync(view);
            // 编辑后刷新当前视图对象
            try
            {
                var root = await _api.GetNodeAsync(_state.Server ?? "", _state.Token ?? "", "/saved-views");
                var updated = Jx.List(root).FirstOrDefault(n => n != null && Jx.L(n, "id") == Jx.L(view, "id"));
                if (updated != null) _activeView = updated;
            }
            catch { }
            await RefreshPageAsync();
        };
        header.Controls.AddRange(new Control[] { title, meta, edit, back });
        _stack.Controls.Add(header);

        if (matched.Count == 0)
        {
            _stack.Controls.Add(EmptyCard("没有匹配当前视图条件的任务。可以点「编辑条件」放宽筛选。"));
            return;
        }
        _stack.Controls.Add(SectionLabel($"任务 · {matched.Count}"));
        var rows = new List<Control>();
        foreach (var t in matched)
        {
            if (t == null) continue;
            var task = t;
            var id = Jx.L(task, "id");
            var status = Jx.S(task, "status", "active");
            var parts = new List<string>();
            var pn = ProjectName(task);
            if (pn.Length > 0) parts.Add(pn);
            if (Jx.I(task, "priority", 1) == 2) parts.Add("高优先级");
            var tags = Jx.A(task, "tags").Select(n => n?.ToString() ?? "").Where(s => s.Length > 0).Take(3).ToList();
            if (tags.Count > 0) parts.Add(string.Join(" ", tags.Select(s => "#" + s)));
            var due = Jx.S(task, "dueDate");
            if (due.Length > 0) parts.Add("截止 " + Jx.ShortDate(due));
            var time = Jx.S(task, "dueTime");
            if (time.Length > 0) parts.Add(time);
            var est = Jx.I(task, "estimateMinutes");
            if (est > 0) parts.Add("预计 " + Jx.Duration(est));
            var rep = Jx.RepeatLabel(task);
            if (rep.Length > 0) parts.Add(rep);
            if (status == "paused") parts.Add("已暂停");
            rows.Add(new UiItem
            {
                Title = Jx.S(task, "title", "未命名任务"),
                Meta = string.Join(" · ", parts),
                ShowCircle = false,
                ShowMenu = false,
                RightText = status == "paused" ? "已暂停" : status == "archived" ? "已归档" : "进行中",
                RightColor = status == "paused" ? Ui.Warn : Ui.Muted,
                OnOpen = status == "archived" ? null : async () => await OpenTaskEditorAsync(id),
            });
        }
        _stack.Controls.Add(RowsCard(rows, 58));
    }

    private List<JsonNode?> FilterViewTasks(JsonNode? f, List<ProjectBrief> projects)
    {
        var list = new List<JsonNode?>();
        if (_boot == null) return list;
        var today = Jx.Today;
        var todayDate = Jx.ParseDate(today, DateTime.Today);
        var q = Jx.S(f, "q").ToLowerInvariant();
        var projectKey = f == null ? "" : Jx.S(f, "projectId");
        var tag = Jx.S(f, "tag");
        var minPriorityRaw = f == null ? "" : Jx.S(f, "minPriority");
        var minPriority = int.TryParse(minPriorityRaw, out var mp) ? mp : -1;
        var status = Jx.S(f, "status", "active");
        var due = Jx.S(f, "due", "any");
        var sort = Jx.S(f, "sort", "planned");
        var desc = Jx.B(f, "desc");
        foreach (var n in Jx.A(_boot, "tasks"))
        {
            if (n == null) continue;
            var st = Jx.S(n, "status", "active");
            if (st == "archived") continue;
            if (status == "active" && st != "active") continue;
            if (status == "paused" && st != "paused") continue;
            if (minPriority >= 0 && Jx.I(n, "priority", 1) < minPriority) continue;
            var pid = Jx.L(n, "projectId");
            if (projectKey == "none" && pid > 0) continue;
            if (projectKey != "none" && projectKey.Length > 0 && projectKey != "any" && long.TryParse(projectKey, out var wantPid) && pid != wantPid) continue;
            if (tag.Length > 0 && !Jx.A(n, "tags").Any(x => string.Equals(x?.ToString() ?? "", tag, StringComparison.OrdinalIgnoreCase))) continue;
            var dueDate = Jx.S(n, "dueDate");
            if (due == "none" && dueDate.Length > 0) continue;
            if (due == "has" && dueDate.Length == 0) continue;
            if (due == "overdue" && (dueDate.Length == 0 || string.CompareOrdinal(dueDate, today) >= 0)) continue;
            if (due == "today" && dueDate != today) continue;
            if (due == "week")
            {
                var d = Jx.ParseDateOrNull(dueDate);
                if (d is not { } dd || dd.Date < todayDate.Date || dd.Date > todayDate.Date.AddDays(6)) continue;
            }
            if (q.Length > 0)
            {
                var pname = ProjectName(n).ToLowerInvariant();
                var hay = (Jx.S(n, "title") + "\n" + Jx.S(n, "notes") + "\n" +
                           string.Join(" ", Jx.A(n, "tags").Select(x => x?.ToString() ?? "")) + "\n" + pname).ToLowerInvariant();
                if (!hay.Contains(q)) continue;
            }
            list.Add(n);
        }
        Comparison<JsonNode?> cmp = sort switch
        {
            "due" => (a, b) => string.CompareOrdinal(Jx.S(a, "dueDate", "9999-99-99"), Jx.S(b, "dueDate", "9999-99-99")),
            "priority" => (a, b) => Jx.I(b, "priority", 1).CompareTo(Jx.I(a, "priority", 1)),
            "created" => (a, b) => string.CompareOrdinal(Jx.S(a, "createdAt"), Jx.S(b, "createdAt")),
            _ => (a, b) => string.CompareOrdinal(Jx.S(a, "startDate", "9999-99-99"), Jx.S(b, "startDate", "9999-99-99")),
        };
        list.Sort(cmp);
        if (desc) list.Reverse();
        return list;
    }

    // ================= 模板 =================
    private async Task LoadTemplatesAsync(int seq)
    {
        var root = await _api.GetNodeAsync(_state.Server ?? "", _state.Token ?? "", "/task-templates");
        if (seq != _navSeq || IsDisposed) return;
        if (_boot == null)
        {
            try { _boot = await _api.GetNodeAsync(_state.Server ?? "", _state.Token ?? "", "/bootstrap"); } catch { }
        }
        _stack.Controls.Clear();
        var items = Jx.List(root);
        var projects = ProjectsFromBoot();
        var header = NewCard(78);
        var hint = Ui.Label("模板复用常用任务；使用模板会按今天创建新任务，可改名、用已有任务覆盖或删除。", 9f, Ui.Muted);
        hint.Location = new Point(20, 29);
        var add = new UiButton("＋ 从任务新建", UiButtonKind.Primary) { Location = new Point(CardW - 156, 20), Width = 136, Height = 36 };
        add.Click += async (_, _) => await CreateTemplateFromTaskAsync();
        header.Controls.Add(hint);
        header.Controls.Add(add);
        _stack.Controls.Add(header);

        if (items.Count == 0)
        {
            _stack.Controls.Add(EmptyCard("还没有模板。点「＋ 从任务新建」，或在任务编辑器里把任务存为模板。"));
            return;
        }
        foreach (var tplNode in items)
        {
            if (tplNode == null) continue;
            var tpl = tplNode;
            var id = Jx.L(tpl, "id");
            var name = Jx.S(tpl, "name", "模板");
            var data = Jx.O(tpl, "data");
            var card = NewCard(100);
            var title = Ui.Label(name, 11.5f, Ui.Ink, true);
            title.Location = new Point(20, 16);
            title.AutoSize = false;
            title.AutoEllipsis = true;
            title.Size = new Size(490, 24);
            var summary = BuildTemplateSummary(data, projects);
            var meta = Ui.Label(summary, 8.5f, Ui.Muted);
            meta.AutoSize = false;
            meta.AutoEllipsis = true;
            meta.Location = new Point(20, 46);
            meta.Size = new Size(490, 20);
            var updated = Ui.Label("更新于 " + Jx.ShortDateTime(Jx.S(tpl, "updatedAt")), 8f, Ui.Faint);
            updated.Location = new Point(20, 70);

            const int btnY = 33;
            const int btnH = 34;
            var use = new UiButton("使用", UiButtonKind.Soft) { Location = new Point(526, btnY), Width = 64, Height = btnH, Radius = 10, Font = Ui.F(9f) };
            var overwrite = new UiButton("用任务覆盖", UiButtonKind.Secondary) { Location = new Point(598, btnY), Width = 96, Height = btnH, Radius = 10, Font = Ui.F(9f) };
            var rename = new UiButton("改名", UiButtonKind.Secondary) { Location = new Point(702, btnY), Width = 66, Height = btnH, Radius = 10, Font = Ui.F(9f) };
            var del = new UiButton("删除", UiButtonKind.SoftDanger) { Location = new Point(776, btnY), Width = 66, Height = btnH, Radius = 10, Font = Ui.F(9f) };
            use.Click += async (_, _) =>
            {
                try
                {
                    await _api.PostNodeAsync(_state.Server ?? "", _state.Token ?? "", $"/task-templates/{id}/use", new { startDate = Jx.Today });
                    Toast($"已从模板「{name}」创建任务");
                    _boot = null;
                    _syncNow();
                    await RefreshPageAsync();
                }
                catch (Exception ex) { Toast("创建失败：" + ex.Message, true); }
            };
            overwrite.Click += async (_, _) => await OverwriteTemplateAsync(id);
            rename.Click += async (_, _) =>
            {
                var next = TextPromptDialog.Ask(this, "重命名模板", "模板名称（最多 40 个字）", name);
                if (next == null) return;
                next = next.Trim();
                if (next.Length == 0 || next == name) return;
                try
                {
                    await _api.PatchNodeAsync(_state.Server ?? "", _state.Token ?? "", $"/task-templates/{id}", new { name = next });
                    Toast("模板已改名");
                    await RefreshPageAsync();
                }
                catch (Exception ex) { Toast("改名失败：" + ex.Message, true); }
            };
            del.Click += async (_, _) =>
            {
                if (MessageBox.Show(this, $"删除模板「{name}」？", "删除模板", MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
                try
                {
                    await _api.DeleteNodeAsync(_state.Server ?? "", _state.Token ?? "", $"/task-templates/{id}");
                    Toast("模板已删除");
                    await RefreshPageAsync();
                }
                catch (Exception ex) { Toast("删除失败：" + ex.Message, true); }
            };
            card.Controls.AddRange(new Control[] { title, meta, updated, use, overwrite, rename, del });
            _stack.Controls.Add(card);
        }
    }

    private static string BuildTemplateSummary(JsonNode? data, List<ProjectBrief> projects)
    {
        if (data == null) return "无内容";
        var parts = new List<string>();
        var title = Jx.S(data, "title");
        if (title.Length > 0) parts.Add("任务：" + title);
        var pid = Jx.L(data, "projectId");
        if (pid > 0)
        {
            var pn = projects.FirstOrDefault(p => p.Id == pid)?.Name;
            if (!string.IsNullOrEmpty(pn)) parts.Add(pn);
        }
        parts.Add(Jx.I(data, "priority", 1) == 1 ? "普通" : Jx.PriorityLabel(Jx.I(data, "priority", 1)));
        var dueTime = Jx.S(data, "dueTime");
        if (dueTime.Length > 0) parts.Add(dueTime);
        var est = Jx.I(data, "estimateMinutes");
        if (est > 0) parts.Add("预计 " + Jx.Duration(est));
        var rep = Jx.RepeatLabel(data);
        if (rep.Length > 0) parts.Add(rep);
        var tags = Jx.A(data, "tags").Select(n => n?.ToString() ?? "").Where(s => s.Length > 0).Take(3).ToList();
        if (tags.Count > 0) parts.Add(string.Join(" ", tags.Select(s => "#" + s)));
        return string.Join(" · ", parts);
    }

    private async Task CreateTemplateFromTaskAsync()
    {
        if (_boot == null) { try { _boot = await _api.GetNodeAsync(_state.Server ?? "", _state.Token ?? "", "/bootstrap"); } catch { } }
        using var picker = new TaskPickerForm(_boot, "选择要保存为模板的任务");
        if (picker.ShowDialog(this) != DialogResult.OK || picker.SelectedTask == null) return;
        var task = picker.SelectedTask;
        var defaultName = Jx.S(task, "title", "新模板");
        var name = TextPromptDialog.Ask(this, "新建模板", "模板名称（最多 40 个字）", defaultName);
        if (name == null) return;
        name = name.Trim();
        if (name.Length == 0) { Toast("模板名称不能为空", true); return; }
        try
        {
            await _api.PostNodeAsync(_state.Server ?? "", _state.Token ?? "", $"/tasks/{Jx.L(task, "id")}/template", new { name });
            Toast($"已用任务保存模板「{name}」");
            await RefreshPageAsync();
        }
        catch (Exception ex) { Toast("保存失败：" + ex.Message, true); }
    }

    private async Task OverwriteTemplateAsync(long templateId)
    {
        if (_boot == null) { try { _boot = await _api.GetNodeAsync(_state.Server ?? "", _state.Token ?? "", "/bootstrap"); } catch { } }
        using var picker = new TaskPickerForm(_boot, "选择任务覆盖模板内容");
        if (picker.ShowDialog(this) != DialogResult.OK || picker.SelectedTask == null) return;
        try
        {
            await _api.PutNodeAsync(_state.Server ?? "", _state.Token ?? "", $"/task-templates/{templateId}/from-task", new { taskId = Jx.L(picker.SelectedTask, "id") });
            Toast("已用任务内容覆盖模板");
            await RefreshPageAsync();
        }
        catch (Exception ex) { Toast("覆盖失败：" + ex.Message, true); }
    }

    // ================= 搜索 =================
    private async Task LoadSearchAsync(int seq)
    {
        var q = _searchQuery.Trim();
        _stack.Controls.Clear();
        if (q.Length == 0)
        {
            AddInfoCard("搜索任务与历史实例", "在顶部搜索框输入关键词后按 Enter，可搜索标题、备注、标签、项目与历史实例。");
            return;
        }
        var root = await _api.GetNodeAsync(_state.Server ?? "", _state.Token ?? "", "/search?q=" + Uri.EscapeDataString(q));
        if (seq != _navSeq || IsDisposed) return;
        var tasks = Jx.A(root, "tasks");
        var instances = Jx.A(root, "instances");
        var header = NewCard(78);
        var title = Ui.Label($"搜索「{q}」", 11.5f, Ui.Ink, true);
        title.Location = new Point(20, 16);
        var meta = Ui.Label($"任务 {tasks.Count} 个 · 历史实例 {instances.Count} 条", 8.5f, Ui.Muted);
        meta.Location = new Point(20, 46);
        header.Controls.Add(title);
        header.Controls.Add(meta);
        _stack.Controls.Add(header);

        _stack.Controls.Add(SectionLabel($"任务 · {tasks.Count}"));
        if (tasks.Count == 0) _stack.Controls.Add(EmptyCard("没有匹配的任务。"));
        else
        {
            var rows = new List<Control>();
            foreach (var t in tasks)
            {
                if (t == null) continue;
                var task = t;
                var id = Jx.L(task, "id");
                var status = Jx.S(task, "status", "active");
                var parts = new List<string>();
                var pn = Jx.S(task, "projectName");
                if (pn.Length == 0) pn = ProjectName(task);
                if (pn.Length > 0) parts.Add(pn);
                var tags = Jx.A(task, "tags").Select(n => n?.ToString() ?? "").Where(s => s.Length > 0).Take(3);
                parts.AddRange(tags.Select(s => "#" + s));
                if (Jx.I(task, "priority", 1) == 2) parts.Add("高优先级");
                parts.Add(status == "archived" ? "已归档" : status == "paused" ? "已暂停" : "进行中");
                rows.Add(new UiItem
                {
                    Title = Jx.S(task, "title", "未命名任务"),
                    Meta = string.Join(" · ", parts),
                    ShowCircle = false,
                    ShowMenu = false,
                    RightText = status == "archived" ? "已归档" : "",
                    OnOpen = status == "archived" ? null : async () => await OpenTaskEditorAsync(id),
                });
            }
            _stack.Controls.Add(RowsCard(rows, 58));
        }

        if (instances.Count > 0)
        {
            _stack.Controls.Add(SectionLabel($"历史实例 · {instances.Count}"));
            var rows = new List<Control>();
            foreach (var it in instances)
            {
                if (it == null) continue;
                var inst = it;
                var status = Jx.S(inst, "status", "pending");
                var taskId = Jx.L(inst, "taskId");
                var metaParts = new List<string> { Jx.S(inst, "dueDate") };
                var pn = Jx.S(inst, "projectName");
                if (pn.Length > 0) metaParts.Add(pn);
                rows.Add(new UiItem
                {
                    Title = Jx.S(inst, "title", "实例"),
                    Meta = string.Join(" · ", metaParts),
                    Done = status == "done",
                    Skipped = status == "skipped",
                    ShowCircle = false,
                    ShowMenu = false,
                    RightText = status == "done" ? "已完成" : status == "skipped" ? "已跳过" : "待办",
                    RightColor = status == "done" ? Ui.Accent : status == "skipped" ? Ui.Faint : Ui.Muted,
                    OnOpen = async () => await OpenTaskEditorAsync(taskId),
                });
            }
            _stack.Controls.Add(RowsCard(rows, 58));
        }
    }

    // ================= 外部日历详情 =================
    private void ShowExternalEventDetail(JsonNode ev)
    {
        var lines = new List<string>();
        lines.Add(Jx.S(ev, "title", "外部日历事件"));
        lines.Add("日历：" + Jx.S(ev, "calendarName"));
        var time = Jx.B(ev, "allDay")
            ? "全天"
            : Jx.S(ev, "startTime") + (Jx.S(ev, "endTime").Length > 0 ? " – " + Jx.S(ev, "endTime") : "");
        lines.Add("时间：" + Jx.S(ev, "date") + " " + time);
        var loc = Jx.S(ev, "location");
        if (loc.Length > 0) lines.Add("地点：" + loc);
        var desc = Jx.S(ev, "description");
        if (desc.Length > 0) lines.Add("\n" + (desc.Length > 800 ? desc[..800] + "…" : desc));
        MessageBox.Show(this, string.Join("\r\n", lines), "外部日历事件（只读）", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    private string ProjectNameById(long pid)
    {
        if (pid <= 0 || _boot == null) return "";
        foreach (var p in Jx.A(_boot, "projects"))
            if (p != null && Jx.L(p, "id") == pid) return Jx.S(p, "name");
        return "";
    }
}

/// <summary>项目列表行：色点 + 名称 + 任务数 + 编辑/删除。</summary>
internal sealed class ProjectRowControl : Control
{
    private readonly string _title;
    private readonly string _meta;
    private readonly Color _color;
    private readonly Action _edit;
    private readonly Action _delete;
    private int _hoverAction = -1;
    private bool _hover;

    public bool ShowSeparator { get; set; } = true;

    public ProjectRowControl(string title, string meta, string colorHex, Action edit, Action delete)
    {
        _title = title;
        _meta = meta;
        _color = ParseColor(colorHex);
        _edit = edit;
        _delete = delete;
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                 ControlStyles.SupportsTransparentBackColor, true);
        BackColor = Color.Transparent;
    }

    internal static Color ParseColor(string? hex)
    {
        if (!string.IsNullOrWhiteSpace(hex) && hex.Length == 7 && hex[0] == '#')
        {
            try
            {
                return Color.FromArgb(255,
                    Convert.ToInt32(hex.Substring(1, 2), 16),
                    Convert.ToInt32(hex.Substring(3, 2), 16),
                    Convert.ToInt32(hex.Substring(5, 2), 16));
            }
            catch { }
        }
        return Ui.Muted;
    }

    private Rectangle EditRect => new(Width - 150, 13, 62, 32);
    private Rectangle DeleteRect => new(Width - 82, 13, 62, 32);

    protected override void OnMouseMove(MouseEventArgs e)
    {
        var h = EditRect.Contains(e.Location) ? 0 : DeleteRect.Contains(e.Location) ? 1 : -1;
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
        if (EditRect.Contains(e.Location)) _edit();
        else if (DeleteRect.Contains(e.Location)) _delete();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
        using (var bg = new SolidBrush(_hover ? Color.FromArgb(0xFA, 0xF9, 0xF6) : Ui.Card)) g.FillRectangle(bg, ClientRectangle);
        Ui.FillRounded(g, _color, new Rectangle(18, 19, 14, 14), 4);
        TextRenderer.DrawText(g, _title, Ui.F(10.5f, true), new Rectangle(42, 9, Width - 210, 24), Ui.Ink,
            TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
        TextRenderer.DrawText(g, _meta, Ui.F(8.5f), new Rectangle(42, 32, Width - 210, 18), Ui.Muted,
            TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
        if (_hoverAction == 0) Ui.FillRounded(g, Ui.Chip, EditRect, 9);
        if (_hoverAction == 1) Ui.FillRounded(g, Ui.DangerWeak, DeleteRect, 9);
        TextRenderer.DrawText(g, "编辑", Ui.F(8.5f), EditRect, Ui.Ink2, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        TextRenderer.DrawText(g, "删除", Ui.F(8.5f), DeleteRect, Ui.Danger, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        if (ShowSeparator)
        {
            using var sep = new Pen(Ui.LineSoft);
            g.DrawLine(sep, 18, Height - 1, Width - 18, Height - 1);
        }
    }
}

/// <summary>标签列表行：#名称 + 任务数 + 查看/重命名/删除。</summary>
internal sealed class TagRowControl : Control
{
    private readonly string _name;
    private readonly int _count;
    private readonly Action _view;
    private readonly Action _rename;
    private readonly Action _delete;
    private int _hoverAction = -1;
    private bool _hover;

    public bool ShowSeparator { get; set; } = true;

    public TagRowControl(string name, int count, Action view, Action rename, Action delete)
    {
        _name = name;
        _count = count;
        _view = view;
        _rename = rename;
        _delete = delete;
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                 ControlStyles.SupportsTransparentBackColor, true);
        BackColor = Color.Transparent;
    }

    private Rectangle ViewRect => new(Width - 240, 13, 60, 30);
    private Rectangle RenameRect => new(Width - 174, 13, 76, 30);
    private Rectangle DeleteRect => new(Width - 92, 13, 68, 30);

    protected override void OnMouseMove(MouseEventArgs e)
    {
        var h = ViewRect.Contains(e.Location) ? 0 : RenameRect.Contains(e.Location) ? 1 : DeleteRect.Contains(e.Location) ? 2 : -1;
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
        if (ViewRect.Contains(e.Location)) _view();
        else if (RenameRect.Contains(e.Location)) _rename();
        else if (DeleteRect.Contains(e.Location)) _delete();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
        using (var bg = new SolidBrush(_hover ? Color.FromArgb(0xFA, 0xF9, 0xF6) : Ui.Card)) g.FillRectangle(bg, ClientRectangle);
        TextRenderer.DrawText(g, "#" + _name, Ui.F(10.5f, true), new Rectangle(20, 9, Width - 280, 24), Ui.Ink,
            TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
        TextRenderer.DrawText(g, $"{_count} 个进行中任务", Ui.F(8.5f), new Rectangle(20, 32, Width - 280, 18), Ui.Muted,
            TextFormatFlags.Left | TextFormatFlags.VerticalCenter);
        if (_hoverAction == 0) Ui.FillRounded(g, Ui.Chip, ViewRect, 9);
        if (_hoverAction == 1) Ui.FillRounded(g, Ui.Chip, RenameRect, 9);
        if (_hoverAction == 2) Ui.FillRounded(g, Ui.DangerWeak, DeleteRect, 9);
        TextRenderer.DrawText(g, "查看", Ui.F(8.5f), ViewRect, Ui.Ink2, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        TextRenderer.DrawText(g, "重命名", Ui.F(8.5f), RenameRect, Ui.Ink2, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        TextRenderer.DrawText(g, "删除", Ui.F(8.5f), DeleteRect, Ui.Danger, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
        if (ShowSeparator)
        {
            using var sep = new Pen(Ui.LineSoft);
            g.DrawLine(sep, 18, Height - 1, Width - 18, Height - 1);
        }
    }
}

/// <summary>日程页外部日历只读事件行。</summary>
internal sealed class ExternalEventRow : Control
{
    private readonly JsonNode _ev;
    private readonly Action<JsonNode> _onOpen;
    private bool _hover;
    private readonly Color _color;
    private readonly string _time;
    private readonly string _title;
    private readonly string _meta;

    public bool ShowSeparator { get; set; } = true;

    public ExternalEventRow(JsonNode ev, Action<JsonNode> onOpen)
    {
        _ev = ev;
        _onOpen = onOpen;
        _color = ProjectRowControl.ParseColor(Jx.S(ev, "color", "#64748B"));
        var allDay = Jx.B(ev, "allDay");
        var start = Jx.S(ev, "startTime");
        var end = Jx.S(ev, "endTime");
        _time = allDay ? "全天" : start + (end.Length > 0 ? "–" + end : "");
        _title = Jx.S(ev, "title", "外部事件");
        var parts = new List<string> { Jx.S(ev, "calendarName", "外部日历") };
        var loc = Jx.S(ev, "location");
        if (loc.Length > 0) parts.Add(loc);
        var desc = Jx.S(ev, "description");
        if (desc.Length > 0) parts.Add(desc.Replace("\r", " ").Replace("\n", " "));
        _meta = string.Join(" · ", parts);
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint |
                 ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw |
                 ControlStyles.SupportsTransparentBackColor, true);
        BackColor = Color.Transparent;
        Cursor = Cursors.Hand;
    }

    protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { _hover = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnMouseClick(MouseEventArgs e)
    {
        base.OnMouseClick(e);
        if (e.Button == MouseButtons.Left) _onOpen(_ev);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
        using (var bg = new SolidBrush(_hover ? Color.FromArgb(0xFA, 0xF9, 0xF6) : Ui.Card)) g.FillRectangle(bg, ClientRectangle);
        var weak = Color.FromArgb(34, _color);
        Ui.FillRounded(g, weak, new Rectangle(14, 13, 112, 32), 10);
        TextRenderer.DrawText(g, _time, Ui.F(9f, true), new Rectangle(14, 13, 112, 32), _color,
            TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
        var titleX = 140;
        var titleW = Width - titleX - 72;
        TextRenderer.DrawText(g, _title, Ui.F(10.5f), new Rectangle(titleX, 10, titleW, 24), Ui.Ink,
            TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
        TextRenderer.DrawText(g, _meta, Ui.F(8.5f), new Rectangle(titleX, 33, titleW, 18), Ui.Muted,
            TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
        TextRenderer.DrawText(g, "只读", Ui.F(8.5f), new Rectangle(Width - 62, 0, 44, Height), Ui.Faint,
            TextFormatFlags.Right | TextFormatFlags.VerticalCenter);
        if (ShowSeparator)
        {
            using var sep = new Pen(Ui.LineSoft);
            g.DrawLine(sep, 14, Height - 1, Width - 14, Height - 1);
        }
    }
}
