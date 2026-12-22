import { useEffect, useState } from "react";
import { api, type ApiAiConfig } from "../lib/api";
import { useStore } from "../store";

/** 设置 → 自动化与集成：BYOK AI 助手（OpenAI 兼容接口，默认关闭，密钥仅服务端加密保存） */
export function AiPanel() {
  const { notify } = useStore();
  const [cfg, setCfg] = useState<ApiAiConfig | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .aiConfig()
      .then((c) => {
        setCfg(c);
        setBaseUrl(c.baseUrl);
        setModel(c.model);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "读取 AI 配置失败"));
  }, []);

  async function save(enable: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await api.updateAiConfig({
        enabled: enable,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setCfg(next);
      setApiKey("");
      notify(enable ? "AI 助手已启用" : "AI 配置已保存（未启用）");
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function clearKey() {
    if (busy) return;
    if (!window.confirm("清除已保存的 API Key？清除后 AI 助手会停用。")) return;
    setBusy(true);
    setError("");
    try {
      const next = await api.updateAiConfig({ enabled: false, clearApiKey: true });
      setCfg(next);
      setApiKey("");
      notify("已清除 API Key");
    } catch (e) {
      setError(e instanceof Error ? e.message : "清除失败");
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    if (testing || busy) return;
    setTesting(true);
    setError("");
    try {
      const r = await api.aiTest();
      notify(`连接成功：${r.model} 回复「${r.reply.slice(0, 40)}」`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "测试失败";
      setError(msg);
      notify(msg);
    } finally {
      setTesting(false);
    }
  }

  return (
    <section>
      <h3>
        AI 助手（BYOK）
        <em className={`badge${cfg?.configured ? " ok" : ""}`}>{cfg?.configured ? "已启用" : cfg?.hasApiKey ? "已配置未启用" : "未配置"}</em>
      </h3>
      <div className="setting-row">
        <div>
          <div className="setting-title">自带 OpenAI 兼容接口</div>
          <div className="hint">
            仅在你点击「AI 解析 / AI 拆解 / AI 润色」时，把当前输入文字发送到你填写的服务商；不后台同步、不自动发送，API Key 只在服务端 AES-256-GCM 加密保存且不会回显。
            默认关闭；接口地址只允许公开 http/https（禁止内网地址）；常见服务：OpenAI <code>https://api.openai.com/v1</code>、DeepSeek <code>https://api.deepseek.com/v1</code>、本地网关等。
          </div>
        </div>
      </div>
      <div className="ai-form">
        <label className="auth-label">接口地址（Base URL）</label>
        <input
          className="control"
          value={baseUrl}
          maxLength={300}
          placeholder="https://api.openai.com/v1"
          autoComplete="off"
          onChange={(e) => {
            setBaseUrl(e.target.value);
            setError("");
          }}
        />
        <label className="auth-label">模型</label>
        <input
          className="control"
          value={model}
          maxLength={80}
          placeholder="例如：gpt-4o-mini / deepseek-chat"
          autoComplete="off"
          onChange={(e) => {
            setModel(e.target.value);
            setError("");
          }}
        />
        <label className="auth-label">API Key</label>
        <input
          className="control"
          type="password"
          value={apiKey}
          maxLength={500}
          autoComplete="off"
          placeholder={cfg?.hasApiKey ? `已保存 ${cfg.apiKeyHint}，留空保持不变` : "sk-…（只显示掩码，不会回显）"}
          onChange={(e) => {
            setApiKey(e.target.value);
            setError("");
          }}
        />
        {error && <div className="field-error">{error}</div>}
        <div className="ai-actions inline">
          <button
            className="ghost sm"
            disabled={busy || !baseUrl.trim() || !model.trim() || (!cfg?.hasApiKey && !apiKey.trim())}
            onClick={() => void save(cfg?.enabled ?? false)}
          >
            {busy ? "保存中…" : "保存配置"}
          </button>
          <button className="ghost sm" disabled={busy} onClick={() => void test()}>
            {testing ? "测试中…" : "测试连接"}
          </button>
          {cfg?.hasApiKey && (
            <button className="ghost sm danger" disabled={busy} onClick={() => void clearKey()}>
              清除 API Key
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button
            className="primary sm"
            disabled={busy || cfg?.configured || !baseUrl.trim() || !model.trim() || (!cfg?.hasApiKey && !apiKey.trim())}
            onClick={() => void save(true)}
          >
            {busy ? "保存中…" : cfg?.configured ? "已启用" : "保存并启用"}
          </button>
          {cfg?.enabled && (
            <button
              className="ghost sm"
              disabled={busy}
              onClick={async () => {
                if (busy) return;
                setBusy(true);
                setError("");
                try {
                  const next = await api.updateAiConfig({ enabled: false });
                  setCfg(next);
                  notify("已停用 AI 助手");
                } catch (e) {
                  setError(e instanceof Error ? e.message : "停用失败");
                } finally {
                  setBusy(false);
                }
              }}
            >
              停用
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
