/**
 * 协作共享清单（MVP）：
 * - 账号对账号共享轻量清单（不走项目/任务模型），拥有者邀请已有用户名，受邀者接受后可见；
 * - 角色：owner（管理成员/改名/删除/编辑条目）、editor（查看 + 增改删条目）、viewer（只读）；
 * - 条目支持勾选完成、改文字、删除；所有变更 bump 参与者的 planVersion，复用 WebSocket 实时同步；
 * - 共享清单不进入个人 JSON 导出/导入备份；删除账号时清理其拥有的共享清单与成员关系。
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { db, bumpPlan, type UserRow } from "./db.ts";
import { currentUser } from "./session.ts";
import { ApiError, str, boolField } from "./domain.ts";
import { nowIso } from "./time.ts";

interface SharedListRow {
  id: number;
  owner_id: number;
  name: string;
  color: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface SharedMemberRow {
  list_id: number;
  user_id: number;
  role: "editor" | "viewer";
  status: "invited" | "accepted";
  invited_by: number;
  created_at: string;
  updated_at: string;
}

interface SharedItemRow {
  id: number;
  list_id: number;
  text: string;
  done: number;
  position: number;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

function requireUser(req: FastifyRequest): UserRow {
  const user = currentUser(req);
  if (!user) throw new ApiError(401, "UNAUTHENTICATED", "请先登录");
  return user;
}

function colorField(v: unknown, fallback = "#3B6FD4"): string {
  if (v === undefined || v === null || v === "") return fallback;
  if (typeof v !== "string" || !/^#[0-9a-fA-F]{6}$/.test(v.trim())) {
    throw new ApiError(400, "VALIDATION_FAILED", "颜色格式应为 #RRGGBB", "color");
  }
  return v.trim().toLowerCase();
}

function memberRole(v: unknown): "editor" | "viewer" {
  if (v === "viewer") return "viewer";
  if (v === "editor" || v === undefined || v === null) return "editor";
  throw new ApiError(400, "VALIDATION_FAILED", "角色只能是 editor 或 viewer", "role");
}

function itemText(v: unknown): string {
  if (typeof v !== "string") throw new ApiError(400, "VALIDATION_FAILED", "条目内容必须是文字", "text");
  const text = v.trim();
  if (!text) throw new ApiError(400, "VALIDATION_FAILED", "条目内容不能为空", "text");
  if (text.length > 120) throw new ApiError(400, "VALIDATION_FAILED", "条目内容最多 120 个字", "text");
  return text;
}

export function registerSharedListRoutes(
  app: FastifyInstance,
  recordAudit: (actorId: number | null, userId: number | null, action: string, detail: string, req?: FastifyRequest) => void,
): void {
  function listById(id: number): SharedListRow | undefined {
    return db
      .prepare("SELECT * FROM shared_list WHERE id = ? AND deleted_at IS NULL")
      .get(id) as unknown as SharedListRow | undefined;
  }

  function memberOf(listId: number, userId: number): SharedMemberRow | undefined {
    return db
      .prepare("SELECT * FROM shared_list_member WHERE list_id = ? AND user_id = ?")
      .get(listId, userId) as unknown as SharedMemberRow | undefined;
  }

  function requireOwner(listId: number, user: UserRow): SharedListRow {
    const list = listById(listId);
    if (!list) throw new ApiError(404, "NOT_FOUND", "共享清单不存在");
    if (list.owner_id !== user.id) throw new ApiError(403, "FORBIDDEN", "只有清单拥有者可以执行此操作");
    return list;
  }

  function requireReadable(listId: number, user: UserRow): { list: SharedListRow; role: "owner" | "editor" | "viewer" } {
    const list = listById(listId);
    if (!list) throw new ApiError(404, "NOT_FOUND", "共享清单不存在");
    if (list.owner_id === user.id) return { list, role: "owner" };
    const member = memberOf(listId, user.id);
    if (!member || member.status !== "accepted") throw new ApiError(404, "NOT_FOUND", "共享清单不存在");
    return { list, role: member.role };
  }

  function requireWritable(listId: number, user: UserRow): { list: SharedListRow; role: "owner" | "editor" } {
    const access = requireReadable(listId, user);
    if (access.role === "viewer") throw new ApiError(403, "FORBIDDEN", "只读成员不能修改共享清单");
    return { list: access.list, role: access.role };
  }

  function itemsOf(listId: number) {
    const rows = db
      .prepare(
        `SELECT i.*, u.username AS creator_name
           FROM shared_list_item i
           LEFT JOIN user u ON u.id = i.created_by
          WHERE i.list_id = ?
          ORDER BY i.done, i.position, i.id`,
      )
      .all(listId) as unknown as (SharedItemRow & { creator_name: string | null })[];
    return rows.map((r) => ({
      id: r.id,
      text: r.text,
      done: r.done === 1,
      createdBy: r.created_by ?? null,
      createdByName: r.creator_name ?? null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  function snapshotForUser(userId: number) {
    const ownedRows = db
      .prepare("SELECT * FROM shared_list WHERE owner_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC, id DESC")
      .all(userId) as unknown as SharedListRow[];
    const sharedRows = db
      .prepare(
        `SELECT l.*, m.role AS member_role, o.username AS owner_name
           FROM shared_list_member m
           JOIN shared_list l ON l.id = m.list_id
           JOIN user o ON o.id = l.owner_id
          WHERE m.user_id = ? AND m.status = 'accepted' AND l.deleted_at IS NULL
          ORDER BY l.updated_at DESC, l.id DESC`,
      )
      .all(userId) as unknown as (SharedListRow & { member_role: "editor" | "viewer"; owner_name: string })[];

    const lists = [
      ...ownedRows.map((l) => ({
        id: l.id,
        name: l.name,
        color: l.color,
        ownerId: l.owner_id,
        ownerName: null as string | null,
        role: "owner" as const,
        createdAt: l.created_at,
        updatedAt: l.updated_at,
        items: itemsOf(l.id),
        members: (
          db
            .prepare(
              `SELECT m.user_id, m.role, m.status, m.created_at, u.username
                 FROM shared_list_member m JOIN user u ON u.id = m.user_id
                WHERE m.list_id = ? ORDER BY m.status, m.created_at, m.user_id`,
            )
            .all(l.id) as unknown as {
            user_id: number;
            role: "editor" | "viewer";
            status: "invited" | "accepted";
            created_at: string;
            username: string;
          }[]
        ).map((m) => ({
          userId: m.user_id,
          username: m.username,
          role: m.role,
          status: m.status,
          createdAt: m.created_at,
        })),
      })),
      ...sharedRows.map((l) => ({
        id: l.id,
        name: l.name,
        color: l.color,
        ownerId: l.owner_id,
        ownerName: l.owner_name,
        role: l.member_role,
        createdAt: l.created_at,
        updatedAt: l.updated_at,
        items: itemsOf(l.id),
        members: null,
      })),
    ];

    const invites = db
      .prepare(
        `SELECT l.id AS list_id, l.name AS list_name, l.color, o.username AS owner_name, m.role, m.created_at
           FROM shared_list_member m
           JOIN shared_list l ON l.id = m.list_id
           JOIN user o ON o.id = l.owner_id
          WHERE m.user_id = ? AND m.status = 'invited' AND l.deleted_at IS NULL
          ORDER BY m.created_at DESC`,
      )
      .all(userId) as unknown as {
      list_id: number;
      list_name: string;
      color: string;
      owner_name: string;
      role: "editor" | "viewer";
      created_at: string;
    }[];

    return {
      lists,
      invitations: invites.map((i) => ({
        listId: i.list_id,
        listName: i.list_name,
        color: i.color,
        ownerName: i.owner_name,
        role: i.role,
        createdAt: i.created_at,
      })),
    };
  }

  function bumpParticipants(listId: number): void {
    const ids = new Set<number>();
    const list = db.prepare("SELECT owner_id FROM shared_list WHERE id = ?").get(listId) as
      | { owner_id: number }
      | undefined;
    if (list) ids.add(list.owner_id);
    const members = db
      .prepare("SELECT user_id FROM shared_list_member WHERE list_id = ? AND status = 'accepted'")
      .all(listId) as unknown as { user_id: number }[];
    for (const m of members) ids.add(m.user_id);
    for (const id of ids) bumpPlan(id);
  }

  app.get("/api/v1/shared-lists", async (req) => {
    const user = requireUser(req);
    return snapshotForUser(user.id);
  });

  app.post("/api/v1/shared-lists", async (req, reply) => {
    const user = requireUser(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = str(body.name, "name", 1, 40);
    const color = colorField(body.color);
    const count = (
      db.prepare("SELECT COUNT(*) AS n FROM shared_list WHERE owner_id = ? AND deleted_at IS NULL").get(user.id) as {
        n: number;
      }
    ).n;
    if (count >= 30) throw new ApiError(400, "LIST_LIMIT", "最多创建 30 个共享清单");
    const ts = nowIso();
    db.prepare("INSERT INTO shared_list(owner_id, name, color, created_at, updated_at) VALUES(?,?,?,?,?)").run(
      user.id,
      name,
      color,
      ts,
      ts,
    );
    bumpPlan(user.id);
    return reply.status(201).send(snapshotForUser(user.id));
  });

  app.patch("/api/v1/shared-lists/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const list = requireOwner(id, user);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = body.name !== undefined ? str(body.name, "name", 1, 40) : list.name;
    const color = body.color !== undefined ? colorField(body.color, list.color) : list.color;
    db.prepare("UPDATE shared_list SET name = ?, color = ?, updated_at = ? WHERE id = ?").run(
      name,
      color,
      nowIso(),
      id,
    );
    bumpParticipants(id);
    return snapshotForUser(user.id);
  });

  app.delete("/api/v1/shared-lists/:id", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const list = requireOwner(id, user);
    const participantIds = new Set<number>([user.id]);
    const members = db.prepare("SELECT user_id FROM shared_list_member WHERE list_id = ?").all(id) as unknown as {
      user_id: number;
    }[];
    for (const m of members) participantIds.add(m.user_id);
    db.prepare("DELETE FROM shared_list_item WHERE list_id = ?").run(id);
    db.prepare("DELETE FROM shared_list_member WHERE list_id = ?").run(id);
    db.prepare("DELETE FROM shared_list WHERE id = ? AND owner_id = ?").run(id, user.id);
    for (const pid of participantIds) bumpPlan(pid);
    recordAudit(user.id, user.id, "sharedList.delete", `删除共享清单「${list.name}」`, req);
    return snapshotForUser(user.id);
  });

  app.post("/api/v1/shared-lists/:id/invite", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const list = requireOwner(id, user);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = str(body.username, "username", 1, 64).trim();
    const role = memberRole(body.role);
    const target = db.prepare("SELECT * FROM user WHERE username = ?").get(username) as unknown as
      | UserRow
      | undefined;
    if (!target) throw new ApiError(404, "USER_NOT_FOUND", "找不到这个用户名", "username");
    if (target.id === user.id) throw new ApiError(400, "CANNOT_INVITE_SELF", "不能邀请自己", "username");
    if (target.status !== "active") throw new ApiError(400, "USER_DISABLED", "对方账号已停用", "username");
    const existing = memberOf(id, target.id);
    if (existing?.status === "accepted") {
      throw new ApiError(409, "ALREADY_MEMBER", "对方已经是清单成员", "username");
    }
    const ts = nowIso();
    if (existing) {
      db.prepare(
        "UPDATE shared_list_member SET role = ?, status = 'invited', invited_by = ?, updated_at = ? WHERE list_id = ? AND user_id = ?",
      ).run(role, user.id, ts, id, target.id);
    } else {
      db.prepare(
        "INSERT INTO shared_list_member(list_id, user_id, role, status, invited_by, created_at, updated_at) VALUES(?,?,?,?,?,?,?)",
      ).run(id, target.id, role, "invited", user.id, ts, ts);
    }
    bumpPlan(target.id);
    recordAudit(user.id, target.id, "sharedList.invite", `邀请 ${target.username} 协作清单「${list.name}」(${role})`, req);
    return snapshotForUser(user.id);
  });

  app.patch("/api/v1/shared-lists/:id/members/:userId", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const targetId = Number((req.params as { userId: string }).userId);
    requireOwner(id, user);
    const member = memberOf(id, targetId);
    if (!member) throw new ApiError(404, "NOT_FOUND", "成员不存在");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const role = memberRole(body.role);
    db.prepare("UPDATE shared_list_member SET role = ?, updated_at = ? WHERE list_id = ? AND user_id = ?").run(
      role,
      nowIso(),
      id,
      targetId,
    );
    bumpPlan(targetId);
    return snapshotForUser(user.id);
  });

  app.delete("/api/v1/shared-lists/:id/members/:userId", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const targetId = Number((req.params as { userId: string }).userId);
    const list = listById(id);
    if (!list) throw new ApiError(404, "NOT_FOUND", "共享清单不存在");
    if (targetId !== user.id) requireOwner(id, user);
    const member = memberOf(id, targetId);
    if (!member) throw new ApiError(404, "NOT_FOUND", "成员不存在");
    db.prepare("DELETE FROM shared_list_member WHERE list_id = ? AND user_id = ?").run(id, targetId);
    bumpPlan(list.owner_id);
    bumpPlan(targetId);
    if (targetId !== user.id) {
      const target = db.prepare("SELECT username FROM user WHERE id = ?").get(targetId) as
        | { username: string }
        | undefined;
      recordAudit(user.id, targetId, "sharedList.removeMember", `移除 ${target?.username ?? `#${targetId}`} 出清单「${list.name}」`, req);
    }
    return snapshotForUser(user.id);
  });

  app.post("/api/v1/shared-lists/:id/leave", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const list = listById(id);
    if (!list) throw new ApiError(404, "NOT_FOUND", "共享清单不存在");
    const info = db
      .prepare("DELETE FROM shared_list_member WHERE list_id = ? AND user_id = ?")
      .run(id, user.id);
    if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "你不在这个共享清单中");
    bumpPlan(list.owner_id);
    bumpPlan(user.id);
    return snapshotForUser(user.id);
  });

  app.post("/api/v1/shared-lists/:id/respond", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const list = listById(id);
    if (!list) throw new ApiError(404, "NOT_FOUND", "共享清单不存在");
    const member = memberOf(id, user.id);
    if (!member || member.status !== "invited") {
      throw new ApiError(404, "NOT_FOUND", "没有待处理的邀请");
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const accept = boolField(body.accept, "accept");
    if (accept) {
      db.prepare(
        "UPDATE shared_list_member SET status = 'accepted', updated_at = ? WHERE list_id = ? AND user_id = ?",
      ).run(nowIso(), id, user.id);
      bumpPlan(list.owner_id);
    } else {
      db.prepare("DELETE FROM shared_list_member WHERE list_id = ? AND user_id = ?").run(id, user.id);
    }
    bumpPlan(user.id);
    return snapshotForUser(user.id);
  });

  app.post("/api/v1/shared-lists/:id/items", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    requireWritable(id, user);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const text = itemText(body.text);
    const count = (
      db.prepare("SELECT COUNT(*) AS n FROM shared_list_item WHERE list_id = ?").get(id) as { n: number }
    ).n;
    if (count >= 300) throw new ApiError(400, "ITEM_LIMIT", "每个共享清单最多 300 条");
    const ts = nowIso();
    const pos = (
      db.prepare("SELECT COALESCE(MAX(position), 0) AS p FROM shared_list_item WHERE list_id = ?").get(id) as {
        p: number;
      }
    ).p;
    db.prepare(
      "INSERT INTO shared_list_item(list_id, text, done, position, created_by, created_at, updated_at) VALUES(?,?,0,?,?,?,?)",
    ).run(id, text, pos + 1, user.id, ts, ts);
    db.prepare("UPDATE shared_list SET updated_at = ? WHERE id = ?").run(ts, id);
    bumpParticipants(id);
    return snapshotForUser(user.id);
  });

  app.patch("/api/v1/shared-lists/:id/items/:itemId", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const itemId = Number((req.params as { itemId: string }).itemId);
    requireWritable(id, user);
    const item = db
      .prepare("SELECT * FROM shared_list_item WHERE id = ? AND list_id = ?")
      .get(itemId, id) as unknown as SharedItemRow | undefined;
    if (!item) throw new ApiError(404, "NOT_FOUND", "条目不存在");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const text = body.text !== undefined ? itemText(body.text) : item.text;
    const done = body.done !== undefined ? boolField(body.done, "done") : item.done === 1;
    const ts = nowIso();
    db.prepare("UPDATE shared_list_item SET text = ?, done = ?, updated_at = ? WHERE id = ? AND list_id = ?").run(
      text,
      done ? 1 : 0,
      ts,
      itemId,
      id,
    );
    db.prepare("UPDATE shared_list SET updated_at = ? WHERE id = ?").run(ts, id);
    bumpParticipants(id);
    return snapshotForUser(user.id);
  });

  app.delete("/api/v1/shared-lists/:id/items/:itemId", async (req) => {
    const user = requireUser(req);
    const id = Number((req.params as { id: string }).id);
    const itemId = Number((req.params as { itemId: string }).itemId);
    requireWritable(id, user);
    const info = db.prepare("DELETE FROM shared_list_item WHERE id = ? AND list_id = ?").run(itemId, id);
    if (Number(info.changes) === 0) throw new ApiError(404, "NOT_FOUND", "条目不存在");
    db.prepare("UPDATE shared_list SET updated_at = ? WHERE id = ?").run(nowIso(), id);
    bumpParticipants(id);
    return snapshotForUser(user.id);
  });
}
