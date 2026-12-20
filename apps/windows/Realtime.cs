using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace EtEToe;

/// <summary>
/// 实时通道客户端。服务端只推 {type:"plan", version}，收到就让上层重新同步。
///
/// 低占用设计：
/// - 断线后按 1s→2s→4s…→60s 退避重连，不会疯狂重试
/// - 收到报文才动，空闲时只有一个 TCP 连接（几乎不耗 CPU）
/// - 应用退出/退出登录时立刻断开
/// </summary>
public sealed class Realtime : IDisposable
{
    private readonly Action _onPlanChanged;
    private CancellationTokenSource? _cts;
    private Task? _loop;
    private string _server = "";
    private string _token = "";

    /// <summary>服务端地址或令牌变了，重连</summary>
    public event Action<string, int>? StatusChanged;

    private volatile bool _connected;
    public bool Connected => _connected;

    public Realtime(Action onPlanChanged)
    {
        _onPlanChanged = onPlanChanged;
    }

    public void Start(string server, string token)
    {
        if (string.IsNullOrEmpty(server) || string.IsNullOrEmpty(token)) return;
        if (_loop is { IsCompleted: false } && _server == server && _token == token) return;
        Stop();
        _server = server;
        _token = token;
        _cts = new CancellationTokenSource();
        _loop = Task.Run(() => LoopAsync(_cts.Token));
    }

    public void Stop()
    {
        try { _cts?.Cancel(); } catch { }
        _cts = null;
        _connected = false;
    }

    private async Task LoopAsync(CancellationToken ct)
    {
        var attempt = 0;
        while (!ct.IsCancellationRequested)
        {
            using var ws = new ClientWebSocket();
            try
            {
                var baseUrl = Api.BaseOf(_server);
                var wsUrl = baseUrl.Replace("https://", "wss://").Replace("http://", "ws://");
                ws.Options.SetRequestHeader("Authorization", $"Bearer {_token}");
                // 心跳：30 秒一次，比默认更省电也比浏览器默认更慢
                ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(30);
                await ws.ConnectAsync(new Uri($"{wsUrl}/api/v1/ws"), ct);
                _connected = true;
                attempt = 0;
                StatusChanged?.Invoke("online", 0);

                var buffer = new byte[4096];
                var sb = new StringBuilder();
                while (!ct.IsCancellationRequested && ws.State == WebSocketState.Open)
                {
                    var result = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), ct);
                    if (result.MessageType == WebSocketMessageType.Close) break;
                    sb.Append(Encoding.UTF8.GetString(buffer, 0, result.Count));
                    if (!result.EndOfMessage) continue;
                    Handle(sb.ToString());
                    sb.Clear();
                }
            }
            catch (OperationCanceledException)
            {
                return;
            }
            catch
            {
                // 断线：下面退避重连
            }
            finally
            {
                // 掉线也要通知托盘把「实时」切回「轮询」，不能等下一次同步
                if (_connected)
                {
                    _connected = false;
                    StatusChanged?.Invoke("offline", 0);
                }
            }

            if (ct.IsCancellationRequested) return;
            var delay = TimeSpan.FromSeconds(Math.Min(60, Math.Pow(2, Math.Min(attempt, 6))));
            attempt += 1;
            try
            {
                await Task.Delay(delay, ct);
            }
            catch (OperationCanceledException)
            {
                return;
            }
        }
    }

    private void Handle(string text)
    {
        try
        {
            using var doc = JsonDocument.Parse(text);
            if (!doc.RootElement.TryGetProperty("type", out var type)) return;
            if (type.GetString() != "plan") return;
            _onPlanChanged();
        }
        catch
        {
            // 坏报文忽略
        }
    }

    public void Dispose() => Stop();
}
