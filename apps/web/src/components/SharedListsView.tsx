import { useState } from "react";
import { api } from "../lib/api";
import { useStore } from "../store";
import type { SharedList, SharedListsSnapshot } from "../types";

const COLORS = ["#3B6FD4", "#1F6F5C", "#D97706", "#7C5CD6", "#DC2626", "#0EA5E9"];

const roleLabel = (role: "owner" | "editor" | "viewer") =>
  role === "owner" ? "拥有者" : role === "editor" ? "可编辑" : "只读";

/** 协作共享清单：账号对账号分享轻量清单，支持邀请接受、角色、条目增删改与实时同步 */
export function SharedListsView() {
  const { sharedLists, sharedInvitations, setSharedData, notify } = useStore();
  const [newName, setNewName] = useState("");
  const [newColor, setNewColor] = useState(COLORS[0]);
  const [busy, setBusy] = useState(false);

  async function apply(promise: Promise<SharedListsSnapshot>, okMsg?: string) {
    if (busy) return;
    setBusy(true);
    try {
      const snap = await promise;
      setSharedData(snap);
      if (okMsg) notify(okMsg);
    } catch (e) {
      notify(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    const name = newName.trim();
    if (!name) return;
    await apply(api.createSharedList({ name, color: newColor }), "已创建共享清单");
    setNewName("");
  }

  return (
    <div className="shared-view">
      <div className="shared-head">
        <div>
          <h2>共享清单</h2>
          <p className="hint">
            把清单分享给同一服务器上的其他账号（需对方接受）：拥有者可管理成员与角色，编辑者可增改条目，只读成员仅查看。所有改动通过实时通道同步，不进入个人 JSON 导出备份。
          </p>
        </div>
        <div className="shared-create">
          <input
            className="control"
            maxLength={40}
            value={newName}
            placeholder="新清单名称，例如：周末采购 / 旅行准备"
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void create();
            }}
          />
          <div className="chips">
            {COLORS.map((c) => (
              <button
                key={c}
                className={`shared-color${newColor === c ? " on" : ""}`}
                style={{ background: c }}
                aria-label={`颜色 ${c}`}
                onClick={() => setNewColor(c)}
              />
            ))}
          </div>
          <button className="primary sm" disabled={busy || !newName.trim()} onClick={() => void create()}>
            新建清单
          </button>
        </div>
      </div>

      {sharedInvitations.length > 0 && (
        <section className="shared-invites">
          <div className="section-title">待处理邀请 · {sharedInvitations.length}</div>
          {sharedInvitations.map((inv) => (
            <div className="shared-invite" key={inv.listId}>
              <div>
                <div className="shared-name">
                  <i className="shared-dot" style={{ background: inv.color }} />
                  {inv.listName}
                  <em className="badge">{roleLabel(inv.role)}</em>
                </div>
                <div className="hint">来自 {inv.ownerName} 的邀请 · {new Date(inv.createdAt).toLocaleString("zh-CN", { hour12: false })}</div>
              </div>
              <div className="inline">
                <button
                  className="primary sm"
                  disabled={busy}
                  onClick={() => void apply(api.respondSharedInvite(inv.listId, true), "已接受共享清单")}
                >
                  接受
                </button>
                <button
                  className="ghost sm"
                  disabled={busy}
                  onClick={() => void apply(api.respondSharedInvite(inv.listId, false), "已拒绝邀请")}
                >
                  拒绝
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      {sharedLists.length === 0 ? (
        <div className="shared-empty">
          <strong>还没有共享清单</strong>
          <p className="hint">新建一个清单并邀请同一服务器上的用户名，或者等待别人邀请你协作。</p>
        </div>
      ) : (
        <div className="shared-grid">
          {sharedLists.map((list) => (
            <SharedListCard key={list.id} list={list} busy={busy} apply={apply} />
          ))}
        </div>
      )}
    </div>
  );
}

function SharedListCard({
  list,
  busy,
  apply,
}: {
  list: SharedList;
  busy: boolean;
  apply: (promise: Promise<SharedListsSnapshot>, okMsg?: string) => Promise<void>;
}) {
  const [itemText, setItemText] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteRole, setInviteRole] = useState<"editor" | "viewer">("editor");
  const canWrite = list.role !== "viewer";
  const isOwner = list.role === "owner";
  const doneCount = list.items.filter((i) => i.done).length;

  async function addItem() {
    const text = itemText.trim();
    if (!text) return;
    await apply(api.createSharedItem(list.id, text));
    setItemText("");
  }

  async function invite() {
    const username = inviteName.trim();
    if (!username) return;
    await apply(api.inviteSharedList(list.id, username, inviteRole), `已邀请 ${username}`);
    setInviteName("");
  }

  return (
    <section className="shared-card">
      <div className="shared-card-head">
        <div className="shared-title-row">
          <i className="shared-dot" style={{ background: list.color }} />
          <strong className="shared-name">{list.name}</strong>
          <em className={`badge${list.role === "owner" ? " high" : list.role === "viewer" ? " muted" : " ok"}`}>
            {roleLabel(list.role)}
          </em>
          {!isOwner && list.ownerName && <span className="hint">来自 {list.ownerName}</span>}
          <span className="hint shared-progress">
            {doneCount}/{list.items.length} 已完成
          </span>
        </div>
        <div className="inline">
          {isOwner && (
            <>
              <button
                className="ghost sm"
                disabled={busy}
                onClick={() => {
                  const next = window.prompt("重命名清单", list.name);
                  if (next === null || !next.trim() || next.trim() === list.name) return;
                  void apply(api.updateSharedList(list.id, { name: next.trim() }), "已重命名");
                }}
              >
                重命名
              </button>
              <button
                className="ghost sm danger"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(`删除共享清单「${list.name}」？所有成员都将看不到它。`)) return;
                  void apply(api.deleteSharedList(list.id), "已删除共享清单");
                }}
              >
                删除清单
              </button>
            </>
          )}
          {!isOwner && (
            <button
              className="ghost sm"
              disabled={busy}
              onClick={() => {
                if (!window.confirm(`退出共享清单「${list.name}」？`)) return;
                void apply(api.leaveSharedList(list.id), "已退出清单");
              }}
            >
              退出清单
            </button>
          )}
        </div>
      </div>

      <div className="shared-items">
        {list.items.length === 0 ? (
          <div className="hint shared-empty-inline">{canWrite ? "还没有条目，在下方添加第一条。" : "还没有条目。"}</div>
        ) : (
          list.items.map((it) => (
            <div className={`shared-item${it.done ? " done" : ""}`} key={it.id}>
              <input
                type="checkbox"
                checked={it.done}
                disabled={!canWrite || busy}
                aria-label={it.done ? "标记为未完成" : "标记为完成"}
                onChange={(e) => void apply(api.updateSharedItem(list.id, it.id, { done: e.target.checked }))}
              />
              <div className="shared-item-main">
                <span className="shared-item-text">{it.text}</span>
                <span className="hint">
                  {it.createdByName ? `${it.createdByName} · ` : ""}
                  {new Date(it.createdAt).toLocaleString("zh-CN", { hour12: false })}
                </span>
              </div>
              {canWrite && (
                <div className="inline shared-item-actions">
                  <button
                    className="ghost sm"
                    disabled={busy}
                    title="编辑条目文字"
                    onClick={() => {
                      const next = window.prompt("编辑条目", it.text);
                      if (next === null || !next.trim() || next.trim() === it.text) return;
                      void apply(api.updateSharedItem(list.id, it.id, { text: next.trim() }), "已保存");
                    }}
                  >
                    编辑
                  </button>
                  <button
                    className="ghost sm danger"
                    disabled={busy}
                    title="删除条目"
                    onClick={() => void apply(api.deleteSharedItem(list.id, it.id))}
                  >
                    删除
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>

      {canWrite && (
        <div className="shared-add-row">
          <input
            className="control"
            maxLength={120}
            value={itemText}
            placeholder="添加条目（最多 120 字）"
            onChange={(e) => setItemText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void addItem();
            }}
          />
          <button className="primary sm" disabled={busy || !itemText.trim()} onClick={() => void addItem()}>
            添加
          </button>
        </div>
      )}

      {isOwner && (
        <div className="shared-members">
          <div className="shared-members-head">
            <span className="hint">成员 · {(list.members ?? []).length}</span>
          </div>
          {(list.members ?? []).map((m) => (
            <div className="shared-member" key={m.userId}>
              <span className="shared-member-name">
                {m.username}
                <em className={`badge${m.status === "accepted" ? " ok" : ""}`}>
                  {m.status === "accepted" ? "已加入" : "待接受"}
                </em>
              </span>
              <div className="inline">
                <button
                  className="ghost sm"
                  disabled={busy}
                  onClick={() =>
                    void apply(
                      api.updateSharedMember(list.id, m.userId, m.role === "editor" ? "viewer" : "editor"),
                      m.role === "editor" ? `已把 ${m.username} 改为只读` : `已把 ${m.username} 改为可编辑`,
                    )
                  }
                >
                  {m.role === "editor" ? "可编辑 → 只读" : "只读 → 可编辑"}
                </button>
                <button
                  className="ghost sm danger"
                  disabled={busy}
                  onClick={() => void apply(api.removeSharedMember(list.id, m.userId), `已移除 ${m.username}`)}
                >
                  移除
                </button>
              </div>
            </div>
          ))}
          <div className="shared-add-row">
            <input
              className="control"
              maxLength={64}
              value={inviteName}
              placeholder="邀请用户名（需对方接受）"
              onChange={(e) => setInviteName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void invite();
              }}
            />
            <div className="chips">
              {(["editor", "viewer"] as const).map((r) => (
                <button
                  key={r}
                  className={`chip${inviteRole === r ? " on" : ""}`}
                  onClick={() => setInviteRole(r)}
                >
                  {r === "editor" ? "可编辑" : "只读"}
                </button>
              ))}
            </div>
            <button className="primary sm" disabled={busy || !inviteName.trim()} onClick={() => void invite()}>
              邀请
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
