import { useEffect, useState } from "react";
import { useStore } from "../store";
import { ApiError, getBase } from "../lib/api";
import { isNative, nativeLogin } from "../native";

export function AuthScreen() {
  const { initialized, login, setup, reload } = useStore();
  const native = isNative();

  const [server, setServer] = useState(getBase() || "https://etoe.pidexe.eu.org");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [needTotp, setNeedTotp] = useState(false);
  const [totp, setTotp] = useState("");

  const isSetup = !initialized && !native;

  // 仅开发环境：?u=账号&p=密码 直接登录，方便截图和联调（生产构建里这段会被剔除）
  useEffect(() => {
    if (!import.meta.env.DEV || native) return;
    const params = new URLSearchParams(location.search);
    const u = params.get("u");
    const p = params.get("p");
    if (u && p) login(u, p).catch(() => setErr("自动登录失败"));
  }, [login, native]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setErr("");
    if (isSetup) {
      if (username.trim().length < 3) return setErr("用户名至少 3 个字符");
      if (password.length < 8) return setErr("密码至少 8 位");
      if (password !== confirm) return setErr("两次输入的密码不一样");
    }
    setBusy(true);
    try {
      if (native) {
        if (!/^https?:\/\//.test(server)) throw new Error("服务器地址要以 http(s):// 开头");
        await nativeLogin(server.trim(), username.trim(), password, totp.trim() || undefined);
        await reload();
      } else if (isSetup) {
        await setup(username.trim(), password);
      } else {
        await login(username.trim(), password, totp.trim() || undefined);
      }
    } catch (e) {
      const code = e instanceof ApiError ? e.code : (e as { code?: string } | null)?.code;
      if (code === "TOTP_REQUIRED" || code === "TOTP_INVALID") setNeedTotp(true);
      setErr(e instanceof Error ? e.message : "登录失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <form className="auth-card" onSubmit={submit}>
        <div className="auth-brand">
          <span className="brand-mark">e</span>
          <span className="brand-name">Toe</span>
        </div>
        <h1>{isSetup ? "先建个账号" : "登录"}</h1>
        <p className="hint">
          {isSetup
            ? "第一次使用，设置一个用户名和密码。数据只存在你自己的服务器上。"
            : native
              ? "登录后进入 Android 原生主界面；设置、复盘、模板等高级功能可在「更多 → 网页功能」中打开。"
              : "只有你自己的服务器上这一份数据。"}
        </p>

        {native && (
          <>
            <label className="auth-label">服务器</label>
            <input
              className="control"
              value={server}
              onChange={(e) => setServer(e.target.value)}
              placeholder="https://etoe.example.com"
              autoCapitalize="none"
              autoCorrect="off"
            />
          </>
        )}

        <label className="auth-label">用户名</label>
        <input
          className="control"
          autoFocus={!native}
          value={username}
          autoComplete="username"
          onChange={(e) => setUsername(e.target.value)}
          placeholder={isSetup ? "至少 3 个字符" : ""}
        />

        <label className="auth-label">密码</label>
        <input
          className="control"
          type="password"
          value={password}
          autoComplete={isSetup ? "new-password" : "current-password"}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={isSetup ? "至少 8 位" : ""}
        />

        {needTotp && (
          <>
            <label className="auth-label">两步验证码</label>
            <input
              className="control"
              autoComplete="one-time-code"
              maxLength={20}
              value={totp}
              onChange={(e) => setTotp(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ""))}
              placeholder="6 位动态码，或恢复码 XXXX-XXXX-XXXX"
            />
          </>
        )}

        {isSetup && (
          <>
            <label className="auth-label">再输一次</label>
            <input
              className="control"
              type="password"
              value={confirm}
              autoComplete="new-password"
              onChange={(e) => setConfirm(e.target.value)}
            />
          </>
        )}

        {err && <div className="field-error">{err}</div>}

        <button className="primary auth-submit" type="submit" disabled={busy}>
          {busy ? "请稍候…" : isSetup ? "创建并进入" : "登录"}
        </button>

        <p className="auth-foot">
          {native
            ? "账号先在网页版创建。登录后会请求通知权限，请允许。"
            : "没有注册入口，也没有「忘记密码」——忘密码就在服务器上跑一次重置脚本。"}
        </p>
      </form>
    </div>
  );
}

export function BootScreen({ label }: { label: string }) {
  return (
    <div className="boot">
      <div className="boot-dot" />
      {label}
    </div>
  );
}

export function ErrorScreen() {
  const { error, retry } = useStore();
  return (
    <div className="boot error">
      <div>连不上服务器</div>
      <p className="hint">{error}</p>
      <button className="ghost" onClick={retry}>
        重试
      </button>
    </div>
  );
}
