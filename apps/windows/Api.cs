using System;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace EtEToe;

public sealed class Api
{
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(20) };

    public async Task<string> LoginAsync(string server, string username, string password, CancellationToken ct = default)
    {
        var url = BaseOf(server) + "/api/v1/auth/login";
        var body = new
        {
            username,
            password,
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
            throw new Exception(ErrorMessage(text) ?? $"HTTP {(int)resp.StatusCode}");
        }
    }

    /// <summary>
    /// 归一化服务器地址：用户很可能把 "…/api/v1" 整段粘进来，
    /// 直接拼会变成 /api/v1/api/v1/... 全部 404
    /// </summary>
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
