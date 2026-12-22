using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;

namespace EtEToe;

public sealed class ApiException : Exception
{
    public int StatusCode { get; }
    public ApiException(string message, int statusCode) : base(message) => StatusCode = statusCode;
}

public sealed class Api
{
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(20) };

    public async Task<string> LoginAsync(
        string server, string username, string password, string? totp = null, CancellationToken ct = default)
    {
        var url = BaseOf(server) + "/api/v1/auth/login";
        var body = new
        {
            username,
            password,
            totp = string.IsNullOrWhiteSpace(totp) ? null : totp.Trim(),
            timezone = LocalIanaTimeZone(),
            device = new { name = Environment.MachineName, platform = "windows" },
        };
        var resp = await _http.PostAsJsonAsync(url, body, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode) throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");

        using var doc = JsonDocument.Parse(text);
        var token = doc.RootElement.GetProperty("device").GetProperty("token").GetString();
        if (string.IsNullOrEmpty(token)) throw new Exception("服务器没有返回设备令牌");
        return token;
    }

    public async Task<PlanResponse> GetPlanAsync(string server, string token, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, BaseOf(server) + "/api/v1/plan");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var resp = await _http.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode) throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");
        return JsonSerializer.Deserialize<PlanResponse>(text) ?? new PlanResponse();
    }

    /// <summary>拉实例列表（只取汇总需要的 dueDate/status/title），用于本地生成早间/晚间汇总</summary>
    public async Task<List<InstanceBrief>> GetInstancesAsync(string server, string token, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, BaseOf(server) + "/api/v1/instances");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var resp = await _http.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode) throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");
        using var doc = JsonDocument.Parse(text);
        var list = new List<InstanceBrief>();
        if (doc.RootElement.TryGetProperty("items", out var items) && items.ValueKind == JsonValueKind.Array)
        {
            foreach (var it in items.EnumerateArray())
            {
                list.Add(new InstanceBrief
                {
                    DueDate = it.TryGetProperty("dueDate", out var dd) ? dd.GetString() ?? "" : "",
                    Status = it.TryGetProperty("status", out var st) ? st.GetString() ?? "" : "",
                    Title = it.TryGetProperty("title", out var ti) ? ti.GetString() ?? "" : "",
                });
            }
        }
        return list;
    }

    /// <summary>
    /// 弹通知前的核对：别的设备可能已经完成/推迟/静音。
    /// 超时就当"还能响"，宁可多响一次也不漏。
    /// </summary>
    public async Task<bool> StillPendingAsync(string server, string token, long instanceId, CancellationToken ct = default)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(TimeSpan.FromSeconds(3));
        try
        {
            using var req = new HttpRequestMessage(
                HttpMethod.Get, BaseOf(server) + $"/api/v1/instances/{instanceId}/state");
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            var resp = await _http.SendAsync(req, cts.Token);
            if (!resp.IsSuccessStatusCode) return true;
            var text = await resp.Content.ReadAsStringAsync(cts.Token);
            using var doc = JsonDocument.Parse(text);
            var root = doc.RootElement;
            var status = root.TryGetProperty("status", out var s) ? s.GetString() : "pending";
            if (status != "pending") return false;
            if (root.TryGetProperty("snoozed", out var sz) && sz.GetBoolean()) return false;
            if (root.TryGetProperty("muted", out var mu) && mu.GetBoolean()) return false;
            return true;
        }
        catch
        {
            return true;
        }
    }

    private enum StateDecision
    {
        Allow,
        Deny,
        Wait,
    }

    /// <summary>
    /// 弹通知前的核对 + 多端认领：
    /// 主设备优先模式下，非主设备第一次会收到 wait_primary，短暂等待后带 deferred=1 再确认：
    /// 主设备已认领则抑制，主设备离线则自己补位。网络失败按允许处理，宁可多响一次也不漏。
    /// </summary>
    public async Task<bool> ClaimAndStillPendingAsync(
        string server, string token, long instanceId, string slot, CancellationToken ct = default)
    {
        for (var attempt = 0; attempt < 2; attempt++)
        {
            var decision = await CheckStateAsync(server, token, instanceId, slot, attempt > 0, ct);
            if (decision == StateDecision.Allow) return true;
            if (decision != StateDecision.Wait) return false;
            try
            {
                await Task.Delay(1500, ct);
            }
            catch
            {
                return false;
            }
        }
        return false;
    }

    private async Task<StateDecision> CheckStateAsync(
        string server, string token, long instanceId, string slot, bool deferred, CancellationToken ct)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(TimeSpan.FromSeconds(3));
        try
        {
            var query = $"/api/v1/instances/{instanceId}/state?claim=1&slot={Uri.EscapeDataString(slot ?? "default")}"
                + (deferred ? "&deferred=1" : "");
            using var req = new HttpRequestMessage(HttpMethod.Get, BaseOf(server) + query);
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            var resp = await _http.SendAsync(req, cts.Token);
            if (!resp.IsSuccessStatusCode) return StateDecision.Allow;
            var text = await resp.Content.ReadAsStringAsync(cts.Token);
            using var doc = JsonDocument.Parse(text);
            var root = doc.RootElement;
            var status = root.TryGetProperty("status", out var s) ? s.GetString() : "pending";
            if (status != "pending") return StateDecision.Deny;
            if (root.TryGetProperty("snoozed", out var sz) && sz.GetBoolean()) return StateDecision.Deny;
            if (root.TryGetProperty("muted", out var mu) && mu.GetBoolean()) return StateDecision.Deny;
            if (root.TryGetProperty("allowed", out var allowed) && !allowed.GetBoolean())
            {
                var reason = root.TryGetProperty("reason", out var r) ? r.GetString() ?? "" : "";
                if (!deferred && reason == "wait_primary") return StateDecision.Wait;
                return StateDecision.Deny;
            }
            return StateDecision.Allow;
        }
        catch
        {
            return StateDecision.Allow;
        }
    }

    public async Task<(string username, string role)> MeAsync(string server, string token, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, server.TrimEnd('/') + "/api/v1/auth/me");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var resp = await _http.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode) throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");
        using var doc = JsonDocument.Parse(text);
        var user = doc.RootElement.GetProperty("user");
        var name = user.GetProperty("username").GetString() ?? "";
        var role = user.TryGetProperty("role", out var r) ? r.GetString() ?? "member" : "member";
        return (name, role);
    }

    public async Task PostAsync(string server, string token, string path, string json, CancellationToken ct = default)
        => await SendAsync(HttpMethod.Post, server, token, path, json, ct);

    /// <summary>收集箱列表（Windows 客户端面板「收集箱」页）</summary>
    public async Task<List<InboxItemBrief>> GetInboxAsync(string server, string token, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, BaseOf(server) + "/api/v1/inbox");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var resp = await _http.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode) throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");
        using var doc = JsonDocument.Parse(text);
        var list = new List<InboxItemBrief>();
        if (doc.RootElement.TryGetProperty("items", out var items) && items.ValueKind == JsonValueKind.Array)
        {
            foreach (var it in items.EnumerateArray())
            {
                list.Add(new InboxItemBrief
                {
                    Id = it.TryGetProperty("id", out var id) ? id.GetInt64() : 0,
                    Content = it.TryGetProperty("content", out var content) ? content.GetString() ?? "" : "",
                    CreatedAt = it.TryGetProperty("createdAt", out var ca) ? ca.GetString() ?? "" : "",
                    UpdatedAt = it.TryGetProperty("updatedAt", out var ua) ? ua.GetString() ?? "" : "",
                });
            }
        }
        return list;
    }

    public async Task CreateInboxAsync(
        string server, string token, string content, CancellationToken ct = default)
    {
        var json = JsonSerializer.Serialize(new Dictionary<string, object?> { ["content"] = content });
        await PostAsync(server, token, "/inbox", json, ct);
    }

    public async Task UpdateInboxAsync(
        string server, string token, long id, string content, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Patch, BaseOf(server) + $"/api/v1/inbox/{id}");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var json = JsonSerializer.Serialize(new Dictionary<string, object?> { ["content"] = content });
        req.Content = new StringContent(json, Encoding.UTF8, "application/json");
        var resp = await _http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode)
        {
            var text = await resp.Content.ReadAsStringAsync(ct);
            throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");
        }
    }

    /// <summary>仅改这一次：修改实例日期/时刻（dueDate + 可选 dueAt 覆盖）</summary>
    public async Task PatchInstanceAsync(
        string server, string token, long id, string dueDate, string? dueAt = null, CancellationToken ct = default)
    {
        var payload = new Dictionary<string, object?> { ["dueDate"] = dueDate };
        if (!string.IsNullOrEmpty(dueAt)) payload["dueAt"] = dueAt;
        await SendAsync(HttpMethod.Patch, server, token, $"/instances/{id}", JsonSerializer.Serialize(payload), ct);
    }

    public async Task SkipInstanceAsync(
        string server, string token, long id, CancellationToken ct = default)
        => await PostAsync(server, token, $"/instances/{id}/skip", "{}", ct);

    public async Task DeleteInboxAsync(
        string server, string token, long id, bool hard = false, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(
            HttpMethod.Delete,
            BaseOf(server) + "/api/v1" + $"/inbox/{id}" + (hard ? "?hard=1" : ""));
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var resp = await _http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode)
        {
            var text = await resp.Content.ReadAsStringAsync(ct);
            throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");
        }
    }

    public async Task<TaskDetail> GetTaskAsync(
        string server, string token, long id, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, BaseOf(server) + $"/api/v1/tasks/{id}");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var resp = await _http.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode) throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");
        return JsonSerializer.Deserialize<TaskDetail>(text) ?? new TaskDetail();
    }

    public async Task UpdateTaskAsync(
        string server, string token, long id, object payload, int version, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Patch, BaseOf(server) + $"/api/v1/tasks/{id}");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        req.Headers.TryAddWithoutValidation("If-Match", version.ToString());
        req.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");
        var resp = await _http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode)
        {
            var text = await resp.Content.ReadAsStringAsync(ct);
            throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");
        }
    }

    public async Task DeleteTaskAsync(
        string server, string token, long id, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Delete, BaseOf(server) + $"/api/v1/tasks/{id}");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var resp = await _http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode)
        {
            var text = await resp.Content.ReadAsStringAsync(ct);
            throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");
        }
    }

    public async Task<AccountSettings> GetSettingsAsync(
        string server, string token, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, BaseOf(server) + "/api/v1/settings");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var resp = await _http.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode) throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");
        return JsonSerializer.Deserialize<AccountSettings>(text) ?? new AccountSettings();
    }

    public async Task<AccountSettings> PatchSettingsAsync(
        string server, string token, object payload, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Patch, BaseOf(server) + "/api/v1/settings");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        req.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");
        var resp = await _http.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode) throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");
        return JsonSerializer.Deserialize<AccountSettings>(text) ?? new AccountSettings();
    }

    /// <summary>快速添加用：取项目列表（做 @项目 匹配）</summary>
    public async Task<List<ProjectBrief>> GetProjectsAsync(string server, string token, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(HttpMethod.Get, BaseOf(server) + "/api/v1/projects");
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        var resp = await _http.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode) throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");
        return JsonSerializer.Deserialize<List<ProjectBrief>>(text) ?? new List<ProjectBrief>();
    }

    /// <summary>
    /// 通用 JSON 请求：供完整主窗口（日程、目标、专注、复盘、回收站、令牌、Webhook）复用。
    /// path 以 / 开头且不含 /api/v1 前缀；返回解析后的 JsonNode（无响应体时为 null）。
    /// </summary>
    public async Task<JsonNode?> SendNodeAsync(
        HttpMethod method, string server, string token, string path, object? body = null, CancellationToken ct = default)
    {
        using var req = new HttpRequestMessage(method, BaseOf(server) + "/api/v1" + path);
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        if (body != null)
            req.Content = new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");
        else if (method == HttpMethod.Post || method == HttpMethod.Patch || method == HttpMethod.Put)
            req.Content = new StringContent("{}", Encoding.UTF8, "application/json");
        var resp = await _http.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
            throw new ApiException(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}", (int)resp.StatusCode);
        if (string.IsNullOrWhiteSpace(text)) return null;
        try { return JsonNode.Parse(text); }
        catch { return JsonValue.Create(text); }
    }

    public async Task<JsonNode?> GetNodeAsync(string server, string token, string path, CancellationToken ct = default)
        => await SendNodeAsync(HttpMethod.Get, server, token, path, null, ct);

    public async Task<JsonNode?> PostNodeAsync(string server, string token, string path, object? body = null, CancellationToken ct = default)
        => await SendNodeAsync(HttpMethod.Post, server, token, path, body, ct);

    public async Task<JsonNode?> PatchNodeAsync(string server, string token, string path, object body, CancellationToken ct = default)
        => await SendNodeAsync(HttpMethod.Patch, server, token, path, body, ct);

    public async Task<JsonNode?> PutNodeAsync(string server, string token, string path, object? body = null, CancellationToken ct = default)
        => await SendNodeAsync(HttpMethod.Put, server, token, path, body, ct);

    public async Task DeleteNodeAsync(string server, string token, string path, CancellationToken ct = default)
        => await SendNodeAsync(HttpMethod.Delete, server, token, path, null, ct);

    public async Task CreateTaskAsync(string server, string token, object payload, CancellationToken ct = default)
    {
        var json = JsonSerializer.Serialize(payload);
        await PostAsync(server, token, "/tasks", json, ct);
    }

    public async Task PatchAsync(string server, string token, string path, string json, CancellationToken ct = default)
        => await SendAsync(HttpMethod.Patch, server, token, path, json, ct);

    private async Task SendAsync(
        HttpMethod method, string server, string token, string path, string json, CancellationToken ct)
    {
        using var req = new HttpRequestMessage(method, BaseOf(server) + "/api/v1" + path);
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        req.Content = new StringContent(json, System.Text.Encoding.UTF8, "application/json");
        var resp = await _http.SendAsync(req, ct);
        if (!resp.IsSuccessStatusCode)
        {
            var text = await resp.Content.ReadAsStringAsync(ct);
            throw new ApiException(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}", (int)resp.StatusCode);
        }
    }

    /// <summary>
    /// 归一化服务器地址：用户很可能把 "…/api/v1" 整段粘进来，
    /// 直接拼会变成 /api/v1/api/v1/... 全部 404
    /// </summary>
    public static string LocalIanaTimeZone()
    {
        try
        {
            var id = TimeZoneInfo.Local.Id;
            return TimeZoneInfo.TryConvertWindowsIdToIanaId(id, out var iana) && !string.IsNullOrEmpty(iana)
                ? iana
                : id;
        }
        catch
        {
            return "UTC";
        }
    }

    public static string BaseOf(string server)
    {
        var s = (server ?? "").Trim().TrimEnd('/');
        if (s.EndsWith("/api/v1", StringComparison.OrdinalIgnoreCase)) s = s[..^7];
        else if (s.EndsWith("/api", StringComparison.OrdinalIgnoreCase)) s = s[..^4];
        return s.TrimEnd('/');
    }
    private static string? ErrorMessage(string body)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            if (doc.RootElement.TryGetProperty("error", out var err) &&
                err.TryGetProperty("message", out var msg))
                return msg.GetString();
        }
        catch
        {
            // 不是 JSON
        }
        return null;
    }
}
