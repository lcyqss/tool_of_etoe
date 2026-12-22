import { useCallback, useEffect, useState } from "react";
import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import { api, type ApiPasskey } from "../lib/api";
import { useStore } from "../store";

function fmt(iso: string | null): string {
  if (!iso) return "从未使用";
  return new Date(iso).toLocaleString("zh-CN", { hour12: false });
}

/** 设置页：通行密钥（Passkeys）管理 —— 注册、重命名、删除 */
export function PasskeyPanel() {
  const { notify } = useStore();
  const [items, setItems] = useState<ApiPasskey[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const supported = (() => {
    try {
      return browserSupportsWebAuthn();
    } catch {
      return false;
    }
  })();

  const load = useCallback(async () => {
    try {
      setItems((await api.passkeys()).items);
    } catch (e) {
      notify(e instanceof Error ? e.message : "读取通行密钥失败");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  async function add() {
    if (busy) return;
    setBusy(true);
    try {
      const opts = await api.passkeyRegisterOptions(name.trim() || undefined);
      const response = await startRegistration({ optionsJSON: opts.options });
      const created = await api.passkeyRegisterVerify({
        challengeId: opts.challengeId,
        response,
        name: name.trim() || undefined,
      });
      setName("");
      notify(`已添加通行密钥「${created.name}」`);
      await load();
    } catch (e) {
      const err = e as { name?: string; message?: string };
      notify(
        err?.name === "NotAllowedError"
          ? "已取消添加通行密钥"
          : err?.name === "InvalidStateError"
            ? "这个设备已经注册过通行密钥"
            : err?.message || "添加通行密钥失败",
      );
    } finally {
      setBusy(false);
    }
  }

  async function rename(p: ApiPasskey) {
    const next = window.prompt("重命名通行密钥", p.name);
    if (next === null) return;
    const trimmed = next.trim();
    if (!trimmed || trimmed === p.name) return;
    try {
      await api.passkeyRename(p.id, trimmed);
      notify("已重命名通行密钥");
      await load();
    } catch (e) {
      notify(e instanceof Error ? e.message : "重命名失败");
    }
  }

  async function remove(p: ApiPasskey) {
    if (!window.confirm(`删除通行密钥「${p.name}」？之后该设备不能再用于登录（密码与两步验证仍可登录）`)) return;
    try {
      await api.passkeyDelete(p.id);
      notify("已删除通行密钥");
      await load();
    } catch (e) {
      notify(e instanceof Error ? e.message : "删除失败");
    }
  }

  return (
    <>
      <div className="setting-row">
        <div>
          <div className="setting-title">
            通行密钥（Passkeys）
            <em className={`badge${items.length > 0 ? " ok" : ""}`}>
              {items.length > 0 ? `已注册 ${items.length} 个` : "未注册"}
            </em>
          </div>
          <div className="hint">
            使用指纹 / 面容 / 设备 PIN 直接登录，不保存生物特征，只保存公钥；密码与两步验证保留作为兜底。在浏览器支持的设备上可注册多个通行密钥。
            {!supported && "（当前浏览器不支持 WebAuthn）"}
          </div>
        </div>
        <div className="inline passkey-add">
          <input
            className="control passkey-name-input"
            value={name}
            maxLength={40}
            placeholder="名称（可选，如：我的笔记本）"
            disabled={!supported || busy}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="primary sm" disabled={!supported || busy} onClick={() => void add()}>
            {busy ? "等待验证…" : "添加通行密钥"}
          </button>
        </div>
      </div>
      {items.length > 0 && (
        <div className="passkey-list">
          {items.map((p) => (
            <div className="passkey-row" key={p.id}>
              <div>
                <div className="passkey-name">{p.name}</div>
                <div className="hint">
                  {p.backedUp ? "可同步通行密钥" : "仅本设备"} · 注册 {fmt(p.createdAt)} · 最近使用 {fmt(p.lastUsedAt)}
                </div>
              </div>
              <div className="inline">
                <button className="ghost sm" onClick={() => void rename(p)}>
                  重命名
                </button>
                <button className="ghost sm danger" onClick={() => void remove(p)}>
                  删除
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {loading && items.length === 0 && <div className="hint passkey-loading">读取中…</div>}
    </>
  );
}
