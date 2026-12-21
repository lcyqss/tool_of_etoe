import { useEffect, useState } from "react";
import { api, type ApiWebhookDelivery, type ApiWebhookEndpoint } from "../lib/api";
import { useStore } from "../store";

const EVENTS = [
  { id: "task.created", label: "任务创建" },
  { id: "task.completed", label: "任务完成" },
  { id: "task.skipped", label: "任务跳过" },
  { id: "inbox.captured", label: "收件箱速记" },
];
const ALL_EVENTS = EVENTS.map((e) => e.id);
const eventLabel = (id: string) =>
  id === "ping" ? "测试 ping" : (EVENTS.find((e) => e.id === id)?.label ?? id);

const STATUS_LABEL: Record<ApiWebhookDelivery["status"], string> = {
  pending: "重试中",
  success: "成功",
  failed: "失败",
};

const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+\-.^_`|~]+$/;
const RESERVED_HEADER_RE =
  /^(?:host|content-length|transfer-encoding|connection|upgrade|expect|trailer|te|content-type|user-agent|x-etoe-.+)$/i;

/** 把「每行一个 名称: 值」解析成自定义请求头对象，校验规则与服务端一致 */
function parseHeaderLines(text: string): { headers: Record<string, string>; error: string } {
  const headers: Record<string, string> = {};
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf(":");
    if (idx <= 0) return { headers: {}, error: `请求头格式应为「名称: 值」：${line.slice(0, 30)}` };
    const name = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (!name || name.length > 64 || !HEADER_NAME_RE.test(name)) {
      return { headers: {}, error: `请求头名称不合法：${name.slice(0, 30)}` };
    }
    if (RESERVED_HEADER_RE.test(name)) {
      return { headers: {}, error: `请求头 ${name} 由 eToe 保留，不能自定义` };
    }
    const lower = name.toLowerCase();
    if (seen.has(lower)) return { headers: {}, error: `请求头 ${name} 重复` };
    seen.add(lower);
    if (value.length > 512 || /[\r\n\0]/.test(value)) {
      return { headers: {}, error: `请求头 ${name} 的值过长或包含非法字符` };
    }
    headers[name] = value;
    if (Object.keys(headers).length > 10) return { headers: {}, error: "自定义请求头最多 10 个" };
  }
  return { headers, error: "" };
}

function formatHeaderLines(headers: Record<string, string> | undefined): string {
  return Object.entries(headers ?? {})
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

/** 设置页：出站 Webhook 地址管理、事件订阅、签名密钥、测试投递与投递历史 */
export function WebhookPanel() {
  const { notify } = useStore();
  const [items, setItems] = useState<ApiWebhookEndpoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(ALL_EVENTS);
  const [headersText, setHeadersText] = useState("");
  const [creating, setCreating] = useState(false);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [armedId, setArmedId] = useState<number | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [deliveries, setDeliveries] = useState<ApiWebhookDelivery[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const [bulkRetrying, setBulkRetrying] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [editUrl, setEditUrl] = useState("");
  const [editEvents, setEditEvents] = useState<string[]>([]);
  const [editHeadersText, setEditHeadersText] = useState("");
  const [editError, setEditError] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  async function refresh() {
    try {
      setItems((await api.webhooks()).items);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }

  async function loadDeliveries(id: number) {
    setHistoryLoading(true);
    setHistoryError("");
    try {
      const r = await api.webhookDeliveries(id, 20);
      if (r.endpointId === id) setDeliveries(r.items);
    } catch (e) {
      setHistoryError(e instanceof Error ? e.message : "读取投递记录失败");
    } finally {
      setHistoryLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  function toggleHistory(id: number) {
    if (openId === id) {
      setOpenId(null);
      return;
    }
    setOpenId(id);
    setDeliveries([]);
    setHistoryError("");
    void loadDeliveries(id);
  }

  function toggleEvent(id: string) {
    setEvents((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function create() {
    const n = name.trim();
    const u = url.trim();
    if (!n) {
      setError("给 Webhook 起个名字");
      return;
    }
    if (!u) {
      setError("填写接收地址");
      return;
    }
    if (events.length === 0) {
      setError("至少选择一个事件");
      return;
    }
    const parsedHeaders = parseHeaderLines(headersText);
    if (parsedHeaders.error) {
      setError(parsedHeaders.error);
      return;
    }
    setCreating(true);
    setError("");
    try {
      await api.createWebhook({ name: n, url: u, events, headers: parsedHeaders.headers });
      setName("");
      setUrl("");
      setHeadersText("");
      await refresh();
      notify("已添加 Webhook");
    } catch (e) {
      setError(e instanceof Error ? e.message : "添加失败");
    } finally {
      setCreating(false);
    }
  }

  function startEdit(ep: ApiWebhookEndpoint) {
    setEditId(ep.id);
    setEditName(ep.name);
    setEditUrl(ep.url);
    setEditEvents([...ep.events]);
    setEditHeadersText(formatHeaderLines(ep.headers));
    setEditError("");
  }

  function toggleEditEvent(id: string) {
    setEditEvents((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setEditError("");
  }

  async function saveEdit(id: number) {
    const n = editName.trim();
    const u = editUrl.trim();
    if (!n) {
      setEditError("给 Webhook 起个名字");
      return;
    }
    if (!u) {
      setEditError("填写接收地址");
      return;
    }
    if (editEvents.length === 0) {
      setEditError("至少选择一个事件");
      return;
    }
    const parsedHeaders = parseHeaderLines(editHeadersText);
    if (parsedHeaders.error) {
      setEditError(parsedHeaders.error);
      return;
    }
    setEditSaving(true);
    setEditError("");
    try {
      const updated = await api.updateWebhook(id, {
        name: n,
        url: u,
        events: editEvents,
        headers: parsedHeaders.headers,
      });
      setItems((prev) => prev.map((x) => (x.id === id ? updated : x)));
      setEditId(null);
      notify("已保存 Webhook");
    } catch (e) {
      setEditError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setEditSaving(false);
    }
  }

  async function test(id: number) {
    if (testingId !== null) return;
    setTestingId(id);
    try {
      const r = await api.testWebhook(id);
      notify(r.ok ? `测试成功（HTTP ${r.status}）` : `测试失败：${r.error || `HTTP ${r.status}`}`);
      await refresh();
      if (openId === id) await loadDeliveries(id);
    } catch (e) {
      notify(e instanceof Error ? e.message : "测试失败");
      await refresh();
      if (openId === id) await loadDeliveries(id);
    } finally {
      setTestingId(null);
    }
  }

  async function retry(d: ApiWebhookDelivery) {
    if (retryingId !== null) return;
    setRetryingId(d.id);
    try {
      const r = await api.retryWebhookDelivery(d.id);
      notify(
        r.status === "success"
          ? `重新投递成功（HTTP ${r.lastStatus ?? 200}）`
          : `重新投递失败：${r.lastError || `HTTP ${r.lastStatus ?? "?"}`}`,
      );
      await refresh();
      await loadDeliveries(d.endpointId);
    } catch (e) {
      notify(e instanceof Error ? e.message : "重投失败");
      await loadDeliveries(d.endpointId);
    } finally {
      setRetryingId(null);
    }
  }

  async function retryAllFailed(endpointId: number) {
    if (bulkRetrying || retryingId !== null) return;
    const failed = deliveries.filter((d) => d.status === "failed");
    if (failed.length === 0) return;
    setBulkRetrying(true);
    let ok = 0;
    for (const d of failed) {
      try {
        const r = await api.retryWebhookDelivery(d.id);
        if (r.status === "success") ok += 1;
      } catch {
        /* 单条失败继续处理下一条 */
      }
    }
    setBulkRetrying(false);
    notify(`已重投 ${failed.length} 条失败记录，成功 ${ok} 条`);
    await refresh();
    await loadDeliveries(endpointId);
  }

  async function remove(id: number) {
    try {
      await api.deleteWebhook(id);
      setItems((prev) => prev.filter((x) => x.id !== id));
      if (openId === id) setOpenId(null);
      if (editId === id) setEditId(null);
      notify("已删除 Webhook");
    } catch (e) {
      notify(e instanceof Error ? e.message : "删除失败");
    }
  }

  function handleDelete(ep: ApiWebhookEndpoint) {
    if (armedId !== ep.id) {
      setArmedId(ep.id);
      window.setTimeout(() => setArmedId((prev) => (prev === ep.id ? null : prev)), 3000);
      return;
    }
    setArmedId(null);
    void remove(ep.id);
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify("已复制");
    } catch {
      notify("复制失败，请手动选择文本复制");
    }
  }

  return (
    <section>
      <h3>出站 Webhook</h3>
      <div className="setting-row">
        <div>
          <div className="setting-title">事件推送到外部地址</div>
          <div className="hint">
            任务创建 / 完成 / 跳过或收到速记时，eToe 向配置的地址 POST JSON：请求头{" "}
            <code>X-eToe-Event</code> 为事件名，<code>X-eToe-Signature</code> 为{" "}
            <code>sha256=HMAC-SHA256(secret, 原始请求体)</code>。事件先写入持久化队列：单次请求 5 秒超时，失败自动退避重试最多 5 次
            （30 秒 / 2 分钟 / 8 分钟 / 32 分钟），同一条投递的各次重试共用同一个{" "}
            <code>X-eToe-Delivery</code> 便于接收端去重；可在下方查看最近投递历史、手动重投失败记录或一键重投全部失败项（最多保留 200 条）。
            每个地址支持最多 10 个自定义请求头（例如 <code>Authorization</code>），但不能覆盖 <code>Content-Type</code>、{" "}
            <code>User-Agent</code> 或 <code>X-eToe-*</code> 等保留头；地址、订阅事件与请求头可随时编辑。
            最多 10 个地址，配置与投递历史不进入导出备份。
          </div>
        </div>
      </div>

      <div className="webhook-create">
        <div className="webhook-create-row">
          <input
            className="control webhook-name-input"
            value={name}
            maxLength={40}
            placeholder="名称，比如：n8n 自动化"
            onChange={(e) => {
              setName(e.target.value);
              setError("");
            }}
          />
          <input
            className="control webhook-url-input"
            value={url}
            maxLength={500}
            placeholder="https://example.com/webhook"
            onChange={(e) => {
              setUrl(e.target.value);
              setError("");
            }}
          />
        </div>
        <div className="webhook-create-row">
          <div className="chips">
            {EVENTS.map((ev) => (
              <button
                key={ev.id}
                className={`chip${events.includes(ev.id) ? " on" : ""}`}
                onClick={() => {
                  toggleEvent(ev.id);
                  setError("");
                }}
              >
                {ev.label}
              </button>
            ))}
          </div>
          <button
            className="primary sm"
            disabled={creating || !name.trim() || !url.trim() || events.length === 0}
            onClick={() => void create()}
          >
            {creating ? "添加中…" : "添加 Webhook"}
          </button>
        </div>
        <textarea
          className="control webhook-headers-input"
          rows={2}
          value={headersText}
          placeholder={"自定义请求头（可选，每行一个，例如：\nAuthorization: Bearer xxx"}
          onChange={(e) => {
            setHeadersText(e.target.value);
            setError("");
          }}
        />
      </div>
      {error && <div className="field-error">{error}</div>}

      <div className="webhook-list">
        {loading ? (
          <div className="empty sm">加载中…</div>
        ) : items.length === 0 ? (
          <div className="hint token-empty">还没有配置 Webhook。</div>
        ) : (
          items.map((ep) => (
            <div className="webhook-item" key={ep.id}>
              <div className="webhook-row">
                <div className="webhook-main">
                  <div className="setting-title">
                    {ep.name}
                    <em className="badge">{ep.events.map(eventLabel).join(" / ")}</em>
                  </div>
                  <div className="hint webhook-url">{ep.url}</div>
                  {Object.keys(ep.headers ?? {}).length > 0 && (
                    <div className="hint webhook-headers-view">
                      自定义请求头：
                      {Object.entries(ep.headers).map(([k, v]) => (
                        <code key={k} className="webhook-header-chip" title={`${k}: ${v}`}>
                          {k}: {v}
                        </code>
                      ))}
                    </div>
                  )}
                  <div className="hint webhook-secret-row">
                    签名密钥：<code className="webhook-secret">{ep.secret}</code>
                    <button className="ghost sm" onClick={() => void copy(ep.secret)}>
                      复制密钥
                    </button>
                  </div>
                  <div className={`hint${ep.lastError ? " field-warn" : ""}`}>
                    {ep.lastDeliveryAt
                      ? ep.lastError
                        ? `最近投递失败：${ep.lastError} · ${new Date(ep.lastDeliveryAt).toLocaleString("zh-CN", { hour12: false })}`
                        : `最近投递 HTTP ${ep.lastStatus} · ${new Date(ep.lastDeliveryAt).toLocaleString("zh-CN", { hour12: false })}`
                      : "尚未投递"}
                  </div>
                </div>
                <div className="webhook-actions">
                  <button
                    className="ghost sm"
                    onClick={() => (editId === ep.id ? setEditId(null) : startEdit(ep))}
                  >
                    {editId === ep.id ? "收起编辑" : "编辑"}
                  </button>
                  <button className="ghost sm" onClick={() => toggleHistory(ep.id)}>
                    {openId === ep.id ? "收起记录" : "投递记录"}
                  </button>
                  <button className="ghost sm" disabled={testingId === ep.id} onClick={() => void test(ep.id)}>
                    {testingId === ep.id ? "测试中…" : "测试"}
                  </button>
                  <button
                    className={`ghost sm danger${armedId === ep.id ? " armed" : ""}`}
                    onClick={() => handleDelete(ep)}
                  >
                    {armedId === ep.id ? "确认删除" : "删除"}
                  </button>
                </div>
              </div>

              {editId === ep.id && (
                <div className="webhook-edit">
                  <div className="webhook-create-row">
                    <input
                      className="control webhook-name-input"
                      value={editName}
                      maxLength={40}
                      placeholder="名称"
                      onChange={(e) => {
                        setEditName(e.target.value);
                        setEditError("");
                      }}
                    />
                    <input
                      className="control webhook-url-input"
                      value={editUrl}
                      maxLength={500}
                      placeholder="https://example.com/webhook"
                      onChange={(e) => {
                        setEditUrl(e.target.value);
                        setEditError("");
                      }}
                    />
                  </div>
                  <div className="chips webhook-edit-events">
                    {EVENTS.map((ev) => (
                      <button
                        key={ev.id}
                        className={`chip${editEvents.includes(ev.id) ? " on" : ""}`}
                        onClick={() => toggleEditEvent(ev.id)}
                      >
                        {ev.label}
                      </button>
                    ))}
                  </div>
                  <textarea
                    className="control webhook-headers-input"
                    rows={2}
                    value={editHeadersText}
                    placeholder={"自定义请求头（可选，每行一个，例如：\nAuthorization: Bearer xxx"}
                    onChange={(e) => {
                      setEditHeadersText(e.target.value);
                      setEditError("");
                    }}
                  />
                  {editError && <div className="field-error">{editError}</div>}
                  <div className="inline webhook-edit-actions">
                    <button className="ghost sm" disabled={editSaving} onClick={() => setEditId(null)}>
                      取消
                    </button>
                    <button
                      className="primary sm"
                      disabled={
                        editSaving || !editName.trim() || !editUrl.trim() || editEvents.length === 0
                      }
                      onClick={() => void saveEdit(ep.id)}
                    >
                      {editSaving ? "保存中…" : "保存修改"}
                    </button>
                  </div>
                </div>
              )}

              {openId === ep.id && (
                <div className="webhook-history">
                  <div className="webhook-history-head">
                    <span className="setting-title">最近投递记录</span>
                    <div className="inline">
                      {deliveries.some((d) => d.status === "failed") && (
                        <button
                          className="ghost sm"
                          disabled={bulkRetrying || retryingId !== null}
                          onClick={() => void retryAllFailed(ep.id)}
                        >
                          {bulkRetrying ? "重投中…" : "全部重投失败项"}
                        </button>
                      )}
                      <button className="ghost sm" disabled={historyLoading} onClick={() => void loadDeliveries(ep.id)}>
                        {historyLoading ? "刷新中…" : "刷新"}
                      </button>
                    </div>
                  </div>
                  {historyError && <div className="field-error">{historyError}</div>}
                  {historyLoading && deliveries.length === 0 ? (
                    <div className="hint token-empty">读取中…</div>
                  ) : deliveries.length === 0 ? (
                    <div className="hint token-empty">还没有投递记录。触发订阅事件或点击「测试」后会出现在这里。</div>
                  ) : (
                    deliveries.map((d) => (
                      <div className="webhook-delivery" key={d.id}>
                        <div className="webhook-delivery-main">
                          <div className="line-title">
                            <em className={`badge wh-${d.status}`}>{STATUS_LABEL[d.status]}</em>
                            <span>{eventLabel(d.event)}</span>
                            <span className="hint">
                              第 {d.attempts}/{d.maxAttempts} 次
                            </span>
                          </div>
                          <div className="line-meta">
                            <span>{new Date(d.createdAt).toLocaleString("zh-CN", { hour12: false })}</span>
                            {d.lastStatus !== null && <span>HTTP {d.lastStatus}</span>}
                            {d.lastError && <span className="field-warn">{d.lastError}</span>}
                            {d.status === "pending" && d.nextAttemptAt && (
                              <span>
                                下次重试{" "}
                                {new Date(d.nextAttemptAt).toLocaleTimeString("zh-CN", {
                                  hour12: false,
                                  hour: "2-digit",
                                  minute: "2-digit",
                                  second: "2-digit",
                                })}
                              </span>
                            )}
                            <span className="muted">ID {d.deliveryId}</span>
                          </div>
                        </div>
                        {d.status === "failed" && (
                          <button
                            className="ghost sm"
                            disabled={retryingId === d.id}
                            onClick={() => void retry(d)}
                          >
                            {retryingId === d.id ? "重投中…" : "重新投递"}
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
