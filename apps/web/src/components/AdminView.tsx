import { useCallback, useEffect, useState } from "react";
import { api, type ApiAdminOverview, type ApiAdminUser, type ApiAuditEntry, type ApiBackupVerifyResult } from "../lib/api";
import { useStore } from "../store";
import { Plus, X } from "./Icons";

function bytes(n: number): string {
  if (!n) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function when(iso: string | null): string {
  if (!iso) return "从未";
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  return `${Math.floor(diff / 86400_000)} 天前`;
}

export function AdminView() {
  const { notify, me } = useStore();
  const [users, setUsers] = useState<ApiAdminUser[]>([]);
  const [maxUsers, setMaxUsers] = useState(5);
  const [syncMinutes, setSyncMinutes] = useState(15);
  const [overview, setOverview] = useState<ApiAdminOverview | null>(null);
  const [audit, setAudit] = useState<ApiAuditEntry[]>([]);
  const [backupCheck, setBackupCheck] = useState<ApiBackupVerifyResult | null>(null);
  const [verifyingBackup, setVerifyingBackup] = useState(false);
  const [loading, setLoading] = useState(true);

  const [creating, setCreating] = useState(false);
  const [pwdFor, setPwdFor] = useState<ApiAdminUser | null>(null);
  const [delFor, setDelFor] = useState<ApiAdminUser | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [list, ov, log] = await Promise.all([api.adminUsers(), api.adminOverview(), api.adminAudit(60)]);
      setUsers(list.items);
      setMaxUsers(list.maxUsers);
      setSyncMinutes(ov.syncMinutes ?? 15);
      setOverview(ov);
      setAudit(log.items);
    } catch (e) {
      notify(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  async function verifyBackup() {
    if (verifyingBackup) return;
    setVerifyingBackup(true);
    try {
      const r = await api.adminVerifyBackup();
      setBackupCheck(r);
      notify(r.ok ? `备份 ${r.file} 校验通过（可用于恢复）` : `备份校验未通过：${r.error || r.integrity}`);
    } catch (e) {
      notify(e instanceof Error ? e.message : "校验失败");
    } finally {
      setVerifyingBackup(false);
    }
  }

  async function toggle(u: ApiAdminUser) {
    setBusy(true);
    try {
      if (u.status === "active") {
        await api.adminDisableUser(u.id);
        notify(`已停用 ${u.username}，他的设备也会立刻退出`);
      } else {
        await api.adminEnableUser(u.id);
        notify(`已恢复 ${u.username}`);
      }
      await load();
    } catch (e) {
      notify(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin">
      <section className="admin-board">
        <div className="board-card">
          <div className="board-label">磁盘</div>
          <div className="board-value">
            {overview ? bytes(overview.diskFreeBytes) : "—"}
            <span className="board-unit">可用</span>
          </div>
          <div className="board-sub">
            {overview && overview.diskTotalBytes ? `共 ${bytes(overview.diskTotalBytes)}` : "—"}
          </div>
        </div>
        <div className="board-card">
          <div className="board-label">数据库</div>
          <div className="board-value">{overview ? bytes(overview.dbBytes) : "—"}</div>
          <div className="board-sub">{overview ? `${overview.tasks} 个任务 · ${overview.instances} 条实例` : "—"}</div>
        </div>
        <div className="board-card">
          <div className="board-label">备份</div>
          <div className="board-value">{overview ? bytes(overview.backupBytes) : "—"}</div>
          <div className="board-sub">
            {overview ? `${overview.backups} 份` : "—"}
            <button className="ghost sm verify-backup-btn" disabled={verifyingBackup} onClick={() => void verifyBackup()}>
              {verifyingBackup ? "校验中…" : "校验最新备份"}
            </button>
          </div>
          {backupCheck && (
            <div className={`hint backup-check${backupCheck.ok ? "" : " field-warn"}`}>
              {backupCheck.ok
                ? `${backupCheck.file} 完整可用（用户 ${backupCheck.counts.users} / 任务 ${backupCheck.counts.tasks} / 实例 ${backupCheck.counts.instances}）`
                : `校验失败：${backupCheck.error || backupCheck.integrity}（${backupCheck.file}）`}
            </div>
          )}
        </div>
        <div className="board-card">
          <div className="board-label">用户</div>
          <div className="board-value">
            {overview ? `${overview.users}/${overview.maxUsers}` : "—"}
          </div>
          <div className="board-sub">{overview ? `${overview.activeUsers} 个在用` : "—"}</div>
        </div>
      </section>

      <section className="admin-users">
        <div className="admin-head">
          <h3>用户</h3>
          <div className="inline">
            <label className="hint">同步间隔</label>
            <input
              className="control num-input"
              type="number"
              min={15}
              max={240}
              value={syncMinutes}
              onChange={(e) => setSyncMinutes(Number(e.target.value))}
              onBlur={async () => {
                try {
                  const r = await api.adminSetSyncMinutes(syncMinutes);
                  setSyncMinutes(r.syncMinutes);
                  notify(`设备将每 ${r.syncMinutes} 分钟同步一次`);
                } catch (e) {
                  notify(e instanceof Error ? e.message : "改不了");
                  void load();
                }
              }}
              title="设备默认按这个间隔拉取计划；Android 最低 15 分钟"
            />
            <label className="hint">分钟</label>
            <label className="hint">上限</label>
            <input
              className="control num-input"
              type="number"
              min={users.length || 1}
              max={100}
              value={maxUsers}
              onChange={(e) => setMaxUsers(Number(e.target.value))}
              onBlur={async () => {
                try {
                  const r = await api.adminSetMaxUsers(maxUsers);
                  setMaxUsers(r.maxUsers);
                  notify(`上限改为 ${r.maxUsers}`);
                } catch (e) {
                  notify(e instanceof Error ? e.message : "改不了");
                  void load();
                }
              }}
            />
            <button className="primary sm" onClick={() => setCreating(true)}>
              <Plus size={13} />
              新建用户
            </button>
          </div>
        </div>

        {loading && users.length === 0 ? (
          <div className="empty">加载中…</div>
        ) : (
          <div className="user-table">
            <div className="user-row head">
              <span>用户名</span>
              <span>角色</span>
              <span>任务</span>
              <span>设备</span>
              <span>最后登录</span>
              <span>操作</span>
            </div>
            {users.map((u) => (
              <div key={u.id} className={`user-row${u.status === "disabled" ? " off" : ""}`}>
                <span className="user-name">
                  {u.username}
                  {u.username === me?.username && <em className="badge">我</em>}
                  {u.status === "disabled" && <em className="badge muted">已停用</em>}
                </span>
                <span>
                  <em className={`badge${u.role === "admin" ? " high" : ""}`}>{u.role === "admin" ? "管理员" : "成员"}</em>
                </span>
                <span className="num">{u.tasks}</span>
                <span className="num">{u.devices}</span>
                <span className="muted">{when(u.lastLoginAt)}</span>
                <span className="user-actions">
                  <button className="ghost sm" disabled={busy || u.username === me?.username} onClick={() => void toggle(u)}>
                    {u.status === "active" ? "停用" : "恢复"}
                  </button>
                  <button className="ghost sm" onClick={() => setPwdFor(u)}>
                    改密码
                  </button>
                  <button
                    className="ghost sm danger"
                    disabled={u.username === me?.username}
                    onClick={() => setDelFor(u)}
                  >
                    删除
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}

        <p className="hint mt10">
          停用的账号会立刻踢掉所有登录态和设备令牌，但数据保留，恢复后可继续用。删除是彻底删除，数据不可恢复。
        </p>
      </section>

      <section className="admin-audit">
        <div className="admin-head">
          <h3>操作审计</h3>
          <span className="hint">最近 {audit.length} 条（管理员操作与账号安全变更，最多保留 5000 条）</span>
        </div>
        {audit.length === 0 ? (
          <div className="empty sm">还没有审计记录。</div>
        ) : (
          <div className="audit-list">
            {audit.map((a) => (
              <div className="audit-row" key={a.id}>
                <div>
                  <em className="badge">{a.action}</em>
                  <span className="audit-detail">{a.detail}</span>
                </div>
                <span className="hint">
                  {a.actorName ?? "系统/已注销"}
                  {a.ip ? ` · ${a.ip}` : ""} ·{" "}
                  {new Date(a.createdAt).toLocaleString("zh-CN", { hour12: false })}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {creating && <CreateUserDialog onClose={() => setCreating(false)} onDone={() => void load()} />}
      {pwdFor && <PasswordDialog user={pwdFor} onClose={() => setPwdFor(null)} />}
      {delFor && <DeleteDialog user={delFor} onClose={() => setDelFor(null)} onDone={() => void load()} />}
    </div>
  );
}

function CreateUserDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { notify } = useStore();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<"member" | "admin">("member");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError("");
    try {
      await api.adminCreateUser({ username: username.trim(), password, role });
      notify(`已创建 ${username.trim()}`);
      onDone();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div className="proj-card" onMouseDown={(e) => e.stopPropagation()}>
        <h3>新建用户</h3>
        <label className="auth-label">用户名</label>
        <input
          className="control"
          autoFocus
          value={username}
          maxLength={32}
          onChange={(e) => setUsername(e.target.value)}
        />
        <label className="auth-label">初始密码</label>
        <input
          className="control"
          type="text"
          value={password}
          placeholder="至少 8 位，告诉对方后请他自行修改"
          onChange={(e) => setPassword(e.target.value)}
        />
        <label className="auth-label">角色</label>
        <div className="chips">
          <button className={`chip${role === "member" ? " on" : ""}`} onClick={() => setRole("member")}>
            成员
          </button>
          <button className={`chip${role === "admin" ? " on" : ""}`} onClick={() => setRole("admin")}>
            管理员
          </button>
        </div>
        {error && <div className="field-error">{error}</div>}
        <div className="proj-foot">
          <span />
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              取消
            </button>
            <button className="primary sm" disabled={busy || !username.trim() || password.length < 8} onClick={() => void submit()}>
              创建
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function PasswordDialog({ user, onClose }: { user: ApiAdminUser; onClose: () => void }) {
  const { notify } = useStore();
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  async function submit() {
    try {
      await api.adminResetPassword(user.id, password);
      notify(`已重置 ${user.username} 的密码，他的设备已退出登录`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "重置失败");
    }
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div className="proj-card" onMouseDown={(e) => e.stopPropagation()}>
        <h3>重置 {user.username} 的密码</h3>
        <input
          className="control"
          autoFocus
          value={password}
          placeholder="至少 8 位"
          onChange={(e) => setPassword(e.target.value)}
        />
        <p className="hint mt8">重置后该用户所有设备会退出登录，需要用新密码重新登录。</p>
        {error && <div className="field-error">{error}</div>}
        <div className="proj-foot">
          <span />
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              取消
            </button>
            <button className="primary sm" disabled={password.length < 8} onClick={() => void submit()}>
              重置
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function DeleteDialog({ user, onClose, onDone }: { user: ApiAdminUser; onClose: () => void; onDone: () => void }) {
  const { notify } = useStore();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const ok = typed.trim() === user.username;

  async function submit() {
    try {
      await api.adminDeleteUser(user.id);
      notify(`已删除 ${user.username}`);
      onDone();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败");
    }
  }

  return (
    <div className="modal-wrap" onMouseDown={onClose}>
      <div className="proj-card" onMouseDown={(e) => e.stopPropagation()}>
        <h3>彻底删除 {user.username}？</h3>
        <p className="hint">
          会删掉他的 {user.tasks} 个任务、{user.instances} 条实例、{user.projects} 个项目和所有设备。
          <strong>不可恢复</strong>，只能从备份整库回滚。
        </p>
        <label className="auth-label">输入用户名确认</label>
        <input className="control" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={user.username} />
        {error && <div className="field-error">{error}</div>}
        <div className="proj-foot">
          <span />
          <div className="inline">
            <button className="ghost sm" onClick={onClose}>
              取消
            </button>
            <button className="ghost sm danger" disabled={!ok} onClick={() => void submit()}>
              永久删除
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
