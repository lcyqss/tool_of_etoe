import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { broadcastPlan } from "./realtime.ts";
import { snapshotFromTaskRow } from "./revisionSnapshot.ts";

const file = process.env.ETOE_DB ?? resolve(process.cwd(), "data/app.db");
/** 数据库文件的绝对路径，备份脚本按它推导备份目录 */
export const dbFile = file;
mkdirSync(dirname(file), { recursive: true });

const schema = readFileSync(fileURLToPath(new URL("./schema.sql", import.meta.url)), "utf8");

export const db = new DatabaseSync(file);
db.exec(schema);

/**
 * 版本化数据库迁移。
 * schema.sql 只负责建表（CREATE TABLE IF NOT EXISTS）；老库补列、索引、触发器/虚拟表等都登记在这里，
 * 每个版本只执行一次并记入 schema_migration，后续升级按版本顺序追加即可。
 */
function baselineLegacyFixes(): void {
  const cols = db.prepare("PRAGMA table_info(user)").all() as unknown as { name: string }[];
  const has = (name: string) => cols.some((c) => c.name === name);

  if (!has("role")) db.exec("ALTER TABLE user ADD COLUMN role TEXT NOT NULL DEFAULT 'member'");
  if (!has("status")) db.exec("ALTER TABLE user ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  if (!has("disabled_at")) db.exec("ALTER TABLE user ADD COLUMN disabled_at TEXT");
  if (!has("last_login_at")) db.exec("ALTER TABLE user ADD COLUMN last_login_at TEXT");
  if (!has("totp_recovery_hash")) db.exec("ALTER TABLE user ADD COLUMN totp_recovery_hash TEXT");

  // 没有管理员时，把最早创建的那个用户升为管理员，否则没人能进管理页
  const admins = (db.prepare("SELECT COUNT(*) AS n FROM user WHERE role = 'admin'").get() as { n: number }).n;
  if (admins === 0) {
    db.exec("UPDATE user SET role = 'admin' WHERE id = (SELECT MIN(id) FROM user)");
  }

  // 顺延过的实例要记住"原来在哪一天"，否则补齐实例时会把它又生成一遍
  const instCols = db.prepare("PRAGMA table_info(task_instance)").all() as unknown as { name: string }[];
  if (!instCols.some((c) => c.name === "moved_from")) {
    db.exec("ALTER TABLE task_instance ADD COLUMN moved_from TEXT");
  }
  // 实例级"今天不再提醒"：任务仍然待办，只是今天不再弹
  if (!instCols.some((c) => c.name === "mute_until")) {
    db.exec("ALTER TABLE task_instance ADD COLUMN mute_until TEXT");
  }
  // 真正响过多少次（含推迟后的提醒和逾期催促），只用于显示，不参与每日额度
  if (!instCols.some((c) => c.name === "fire_count")) {
    db.exec("ALTER TABLE task_instance ADD COLUMN fire_count INTEGER NOT NULL DEFAULT 0");
  }
  // 本轮提醒的首次处置（done/skip/snooze），用于「首次选择优先」的仲裁
  if (!instCols.some((c) => c.name === "acted_kind")) {
    db.exec("ALTER TABLE task_instance ADD COLUMN acted_kind TEXT");
  }
}

/** 任务全文索引：FTS5 trigram 支持中文子串匹配，触发器保持与 task 表同步 */
function initTaskFts(): void {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS task_fts USING fts5(
      title, notes, tags, tokenize='trigram'
    );
    CREATE TRIGGER IF NOT EXISTS task_fts_ai AFTER INSERT ON task BEGIN
      INSERT INTO task_fts(rowid, title, notes, tags)
      VALUES (new.id, new.title, COALESCE(new.notes, ''), new.tags);
    END;
    CREATE TRIGGER IF NOT EXISTS task_fts_ad AFTER DELETE ON task BEGIN
      DELETE FROM task_fts WHERE rowid = old.id;
    END;
    CREATE TRIGGER IF NOT EXISTS task_fts_au AFTER UPDATE OF title, notes, tags ON task BEGIN
      DELETE FROM task_fts WHERE rowid = old.id;
      INSERT INTO task_fts(rowid, title, notes, tags)
      VALUES (new.id, new.title, COALESCE(new.notes, ''), new.tags);
    END;
  `);
  // 迁移前已有的任务补建索引
  db.exec(`
    INSERT INTO task_fts(rowid, title, notes, tags)
    SELECT t.id, t.title, COALESCE(t.notes, ''), t.tags
      FROM task t
     WHERE NOT EXISTS (SELECT 1 FROM task_fts f WHERE f.rowid = t.id);
  `);
}

function initInboxTable(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inbox_item (
      id           INTEGER PRIMARY KEY,
      user_id      INTEGER NOT NULL,
      content      TEXT NOT NULL,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      converted_at TEXT,
      deleted_at   TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_inbox_user ON inbox_item(user_id, deleted_at, created_at);
  `);
}

function initGoalTable(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS goal (
      id            INTEGER PRIMARY KEY,
      user_id       INTEGER NOT NULL,
      title         TEXT NOT NULL,
      notes         TEXT,
      target_value  REAL NOT NULL DEFAULT 1,
      current_value REAL NOT NULL DEFAULT 0,
      unit          TEXT,
      due_date      TEXT,
      project_id    INTEGER,
      status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','done')),
      sort          INTEGER NOT NULL DEFAULT 0,
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL,
      completed_at  TEXT,
      deleted_at    TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_goal_user ON goal(user_id, deleted_at, status, sort);
  `);
}

function initFocusTable(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS focus_session (
      id               INTEGER PRIMARY KEY,
      user_id          INTEGER NOT NULL,
      task_id          INTEGER,
      title            TEXT NOT NULL,
      mode             TEXT NOT NULL DEFAULT 'pomodoro' CHECK (mode IN ('pomodoro','stopwatch')),
      target_minutes   INTEGER,
      started_at       TEXT NOT NULL,
      ended_at         TEXT NOT NULL,
      duration_seconds INTEGER NOT NULL,
      created_at       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_focus_user_time ON focus_session(user_id, started_at);
  `);
}

function initBlockTable(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS time_block (
      id         INTEGER PRIMARY KEY,
      user_id    INTEGER NOT NULL,
      title      TEXT NOT NULL,
      notes      TEXT,
      date       TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time   TEXT NOT NULL,
      project_id INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_block_user_date ON time_block(user_id, deleted_at, date, start_time);
  `);
}

function initApiTokenTable(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS api_token (
      id           INTEGER PRIMARY KEY,
      user_id      INTEGER NOT NULL REFERENCES user(id),
      name         TEXT NOT NULL,
      kind         TEXT NOT NULL DEFAULT 'api' CHECK (kind IN ('api','webhook')),
      token_hash   TEXT NOT NULL UNIQUE,
      created_at   TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at   TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_api_token_user ON api_token(user_id, revoked_at);
  `);
}

function initWebhookTable(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_endpoint (
      id               INTEGER PRIMARY KEY,
      user_id          INTEGER NOT NULL REFERENCES user(id),
      name             TEXT NOT NULL,
      url              TEXT NOT NULL,
      secret           TEXT NOT NULL,
      events           TEXT NOT NULL DEFAULT '[]',
      created_at       TEXT NOT NULL,
      updated_at       TEXT NOT NULL,
      last_delivery_at TEXT,
      last_status      INTEGER,
      last_error       TEXT,
      deleted_at       TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_webhook_user ON webhook_endpoint(user_id, deleted_at);
  `);
}

function initCalendarSubscriptionTable(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS calendar_subscription (
      user_id          INTEGER PRIMARY KEY REFERENCES user(id),
      token            TEXT NOT NULL UNIQUE,
      created_at       TEXT NOT NULL,
      updated_at       TEXT NOT NULL,
      last_accessed_at TEXT
    );
  `);
}

function initReminderReliability(): void {
  const cols = db.prepare("PRAGMA table_info(device)").all() as unknown as { name: string }[];
  if (!cols.some((c) => c.name === "is_primary")) {
    db.exec("ALTER TABLE device ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS reminder_claim (
      user_id     INTEGER NOT NULL,
      instance_id INTEGER NOT NULL,
      slot        TEXT NOT NULL,
      device_id   INTEGER,
      claimed_at  TEXT NOT NULL,
      PRIMARY KEY (user_id, instance_id, slot)
    );
    CREATE TABLE IF NOT EXISTS reminder_event (
      id          INTEGER PRIMARY KEY,
      user_id     INTEGER NOT NULL,
      instance_id INTEGER,
      task_title  TEXT,
      device_id   INTEGER,
      device_name TEXT,
      event       TEXT NOT NULL,
      detail      TEXT,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_reminder_event_user_time ON reminder_event(user_id, created_at);
  `);
}

function initWebhookDeliveryQueue(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_delivery (
      id              INTEGER PRIMARY KEY,
      user_id         INTEGER NOT NULL REFERENCES user(id),
      endpoint_id     INTEGER NOT NULL,
      delivery_id     TEXT NOT NULL,
      event           TEXT NOT NULL,
      payload         TEXT NOT NULL,
      status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','success','failed')),
      attempts        INTEGER NOT NULL DEFAULT 0,
      max_attempts    INTEGER NOT NULL DEFAULT 5,
      last_status     INTEGER,
      last_error      TEXT,
      next_attempt_at TEXT NOT NULL,
      finished_at     TEXT,
      created_at      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_webhook_delivery_user ON webhook_delivery(user_id, id);
    CREATE INDEX IF NOT EXISTS ix_webhook_delivery_due ON webhook_delivery(status, next_attempt_at);
  `);
}

function initTokenScopesExpiry(): void {
  const cols = db.prepare("PRAGMA table_info(api_token)").all() as unknown as { name: string }[];
  if (!cols.some((c) => c.name === "scopes")) {
    db.exec("ALTER TABLE api_token ADD COLUMN scopes TEXT NOT NULL DEFAULT '[]'");
  }
  if (!cols.some((c) => c.name === "expires_at")) {
    db.exec("ALTER TABLE api_token ADD COLUMN expires_at TEXT");
  }
  // 已存在的令牌补全权限，保持升级前完整能力；webhook 令牌固定只有 inbox（仅能 capture）
  db.exec(`
    UPDATE api_token
       SET scopes = CASE
         WHEN kind = 'webhook' THEN '["inbox"]'
         WHEN EXISTS (SELECT 1 FROM user u WHERE u.id = api_token.user_id AND u.role = 'admin')
           THEN '["read","write","inbox","account","admin"]'
         ELSE '["read","write","inbox","account"]'
       END
     WHERE scopes IS NULL OR scopes = '' OR scopes = '[]';
  `);
}

function initTaskEstimateAndBlockLink(): void {
  const taskCols = db.prepare("PRAGMA table_info(task)").all() as unknown as { name: string }[];
  if (!taskCols.some((c) => c.name === "estimate_minutes")) {
    db.exec("ALTER TABLE task ADD COLUMN estimate_minutes INTEGER");
  }
  const blockCols = db.prepare("PRAGMA table_info(time_block)").all() as unknown as { name: string }[];
  if (!blockCols.some((c) => c.name === "task_id")) {
    db.exec("ALTER TABLE time_block ADD COLUMN task_id INTEGER");
  }
}

function initTaskDueDateAndSavedViews(): void {
  const taskCols = db.prepare("PRAGMA table_info(task)").all() as unknown as { name: string }[];
  if (!taskCols.some((c) => c.name === "due_date")) {
    db.exec("ALTER TABLE task ADD COLUMN due_date TEXT");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS saved_view (
      id         INTEGER PRIMARY KEY,
      user_id    INTEGER NOT NULL REFERENCES user(id),
      name       TEXT NOT NULL,
      icon       TEXT,
      filters    TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_saved_view_user ON saved_view(user_id, id);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_saved_view_name ON saved_view(user_id, name COLLATE NOCASE);
  `);
}

function initDailyPlan(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_plan (
      user_id        INTEGER NOT NULL REFERENCES user(id),
      date           TEXT NOT NULL,
      focus_task_ids TEXT NOT NULL DEFAULT '[]',
      plan_note      TEXT NOT NULL DEFAULT '',
      planned_at     TEXT,
      shutdown_at    TEXT,
      shutdown_note  TEXT NOT NULL DEFAULT '',
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL,
      PRIMARY KEY (user_id, date)
    );
  `);
}

function initSubtasksTemplatesExternalCalendars(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_subtask (
      id         INTEGER PRIMARY KEY,
      user_id    INTEGER NOT NULL,
      task_id    INTEGER NOT NULL,
      title      TEXT NOT NULL,
      done       INTEGER NOT NULL DEFAULT 0,
      sort       INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_template (
      id         INTEGER PRIMARY KEY,
      user_id    INTEGER NOT NULL,
      name       TEXT NOT NULL,
      data       TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS external_calendar (
      id              INTEGER PRIMARY KEY,
      user_id         INTEGER NOT NULL REFERENCES user(id),
      name            TEXT NOT NULL,
      url             TEXT NOT NULL,
      color           TEXT NOT NULL DEFAULT '#7c5cd6',
      enabled         INTEGER NOT NULL DEFAULT 1,
      events          TEXT NOT NULL DEFAULT '[]',
      last_fetched_at TEXT,
      last_status     INTEGER,
      last_error      TEXT,
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_task_subtask_task ON task_subtask(task_id, sort, id);
    CREATE INDEX IF NOT EXISTS ix_task_subtask_user ON task_subtask(user_id);
    CREATE INDEX IF NOT EXISTS ix_task_template_user ON task_template(user_id, id);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_task_template_name ON task_template(user_id, name COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS ix_external_calendar_user ON external_calendar(user_id, id);
  `);
}

function initTaskPauseUntil(): void {
  const cols = db.prepare("PRAGMA table_info(task)").all() as unknown as { name: string }[];
  if (!cols.some((c) => c.name === "pause_until")) {
    db.exec("ALTER TABLE task ADD COLUMN pause_until TEXT");
  }
}

function initTaskClientKey(): void {
  const cols = db.prepare("PRAGMA table_info(task)").all() as unknown as { name: string }[];
  if (!cols.some((c) => c.name === "client_key")) {
    db.exec("ALTER TABLE task ADD COLUMN client_key TEXT");
  }
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ux_task_client_key ON task(user_id, client_key) WHERE client_key IS NOT NULL");
}

function initWebhookHeaders(): void {
  const cols = db.prepare("PRAGMA table_info(webhook_endpoint)").all() as unknown as { name: string }[];
  if (!cols.some((c) => c.name === "headers")) {
    db.exec("ALTER TABLE webhook_endpoint ADD COLUMN headers TEXT NOT NULL DEFAULT '{}'");
  }
}

function initWebhookFiltersAndResponse(): void {
  const epCols = db.prepare("PRAGMA table_info(webhook_endpoint)").all() as unknown as { name: string }[];
  if (!epCols.some((c) => c.name === "filters")) {
    db.exec("ALTER TABLE webhook_endpoint ADD COLUMN filters TEXT NOT NULL DEFAULT '{}'");
  }
  const deliveryCols = db.prepare("PRAGMA table_info(webhook_delivery)").all() as unknown as { name: string }[];
  if (!deliveryCols.some((c) => c.name === "last_response")) {
    db.exec("ALTER TABLE webhook_delivery ADD COLUMN last_response TEXT");
  }
}

function initAuditLog(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id         INTEGER PRIMARY KEY,
      actor_id   INTEGER,
      user_id    INTEGER,
      action     TEXT NOT NULL,
      detail     TEXT NOT NULL DEFAULT '',
      ip         TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_audit_created ON audit_log(created_at);
  `);
}

function initSharedLists(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS shared_list (
      id         INTEGER PRIMARY KEY,
      owner_id   INTEGER NOT NULL,
      name       TEXT NOT NULL,
      color      TEXT NOT NULL DEFAULT '#3B6FD4',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT
    );
    CREATE TABLE IF NOT EXISTS shared_list_member (
      list_id    INTEGER NOT NULL,
      user_id    INTEGER NOT NULL,
      role       TEXT NOT NULL DEFAULT 'editor',
      status     TEXT NOT NULL DEFAULT 'invited',
      invited_by INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (list_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS shared_list_item (
      id         INTEGER PRIMARY KEY,
      list_id    INTEGER NOT NULL,
      text       TEXT NOT NULL,
      done       INTEGER NOT NULL DEFAULT 0,
      position   INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_shared_list_owner ON shared_list(owner_id, deleted_at);
    CREATE INDEX IF NOT EXISTS ix_shared_list_member_user ON shared_list_member(user_id, status);
    CREATE INDEX IF NOT EXISTS ix_shared_list_item_list ON shared_list_item(list_id, position, id);
  `);
}

function initAiConfig(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_config (
      user_id        INTEGER PRIMARY KEY,
      enabled        INTEGER NOT NULL DEFAULT 0,
      base_url       TEXT NOT NULL DEFAULT '',
      model          TEXT NOT NULL DEFAULT '',
      api_key_cipher TEXT NOT NULL DEFAULT '',
      updated_at     TEXT NOT NULL
    );
  `);
}

function initPasskeys(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS passkey (
      id            INTEGER PRIMARY KEY,
      user_id       INTEGER NOT NULL,
      credential_id TEXT NOT NULL UNIQUE,
      public_key    TEXT NOT NULL,
      counter       INTEGER NOT NULL DEFAULT 0,
      device_type   TEXT NOT NULL DEFAULT 'singleDevice',
      backed_up     INTEGER NOT NULL DEFAULT 0,
      transports    TEXT NOT NULL DEFAULT '[]',
      name          TEXT NOT NULL DEFAULT '',
      created_at    TEXT NOT NULL,
      last_used_at  TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_passkey_user ON passkey(user_id);
    CREATE TABLE IF NOT EXISTS passkey_challenge (
      id         TEXT PRIMARY KEY,
      user_id    INTEGER,
      challenge  TEXT NOT NULL,
      purpose    TEXT NOT NULL,
      redirect   TEXT NOT NULL DEFAULT '',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS passkey_login_code (
      code_hash  TEXT PRIMARY KEY,
      user_id    INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      used_at    TEXT,
      created_at TEXT NOT NULL
    );
  `);
}

function initCalDav(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS caldav_state (
      user_id      INTEGER NOT NULL,
      collection   TEXT NOT NULL,
      plan_version INTEGER NOT NULL DEFAULT -1,
      sync_rev     INTEGER NOT NULL DEFAULT 0,
      snapshot     TEXT NOT NULL DEFAULT '{}',
      updated_at   TEXT NOT NULL,
      PRIMARY KEY (user_id, collection)
    );
    CREATE TABLE IF NOT EXISTS caldav_change (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL,
      collection TEXT NOT NULL,
      rev        INTEGER NOT NULL,
      resource   TEXT NOT NULL,
      deleted    INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS caldav_link (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL,
      collection TEXT NOT NULL,
      resource   TEXT NOT NULL,
      uid        TEXT NOT NULL,
      entity_id  INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (user_id, collection, resource),
      UNIQUE (user_id, collection, uid)
    );
    CREATE INDEX IF NOT EXISTS ix_caldav_change_lookup ON caldav_change(user_id, collection, rev);
    CREATE INDEX IF NOT EXISTS ix_caldav_link_entity ON caldav_link(user_id, collection, entity_id);
  `);
}

function initTaskRevisions(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS task_revision (
      id         INTEGER PRIMARY KEY,
      user_id    INTEGER NOT NULL,
      task_id    INTEGER NOT NULL,
      version    INTEGER NOT NULL,
      snapshot   TEXT NOT NULL,
      summary    TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_task_revision_task ON task_revision(task_id, id);
  `);
  // 已有任务回填一份当前版本作为起点（之后每次编辑/恢复再追加）
  const tasks = db.prepare("SELECT * FROM task").all() as unknown as TaskRow[];
  const insert = db.prepare(
    "INSERT INTO task_revision(user_id, task_id, version, snapshot, summary, created_at) VALUES(?,?,?,?,?,?)",
  );
  const count = db.prepare("SELECT COUNT(*) AS n FROM task_revision WHERE task_id = ?");
  for (const t of tasks) {
    if ((count.get(t.id) as { n: number }).n > 0) continue;
    insert.run(
      t.user_id,
      t.id,
      t.version,
      JSON.stringify(snapshotFromTaskRow(t)),
      "初始版本",
      t.updated_at || t.created_at || new Date().toISOString(),
    );
  }
}

function runMigrations(): void {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migration (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
  const appliedRows = db.prepare("SELECT version FROM schema_migration").all() as unknown as { version: number }[];
  const applied = new Set(appliedRows.map((r) => r.version));
  const migrations: { version: number; name: string; up: () => void }[] = [
    { version: 1, name: "baseline-legacy-fixes", up: baselineLegacyFixes },
    { version: 2, name: "task-fts5", up: initTaskFts },
    { version: 3, name: "inbox-items", up: initInboxTable },
    { version: 4, name: "goals", up: initGoalTable },
    { version: 5, name: "focus-sessions", up: initFocusTable },
    { version: 6, name: "time-blocks", up: initBlockTable },
    { version: 7, name: "api-tokens", up: initApiTokenTable },
    { version: 8, name: "webhooks", up: initWebhookTable },
    { version: 9, name: "calendar-subscriptions", up: initCalendarSubscriptionTable },
    { version: 10, name: "reminder-reliability", up: initReminderReliability },
    { version: 11, name: "webhook-delivery-queue", up: initWebhookDeliveryQueue },
    { version: 12, name: "token-scopes-expiry", up: initTokenScopesExpiry },
    { version: 13, name: "task-revisions", up: initTaskRevisions },
    { version: 14, name: "caldav-sync", up: initCalDav },
    { version: 15, name: "webhook-custom-headers", up: initWebhookHeaders },
    { version: 16, name: "task-estimate-block-task-link", up: initTaskEstimateAndBlockLink },
    { version: 17, name: "task-due-date-saved-views", up: initTaskDueDateAndSavedViews },
    { version: 18, name: "daily-plan-ritual", up: initDailyPlan },
    { version: 19, name: "subtasks-templates-external-calendars", up: initSubtasksTemplatesExternalCalendars },
    { version: 20, name: "task-pause-until", up: initTaskPauseUntil },
    { version: 21, name: "task-client-key", up: initTaskClientKey },
    { version: 22, name: "webhook-filters-response", up: initWebhookFiltersAndResponse },
    { version: 23, name: "audit-log", up: initAuditLog },
    { version: 24, name: "passkeys", up: initPasskeys },
    { version: 25, name: "shared-lists", up: initSharedLists },
    { version: 26, name: "ai-config", up: initAiConfig },
  ];
  for (const m of migrations) {
    if (applied.has(m.version)) continue;
    db.exec("BEGIN");
    try {
      m.up();
      db.prepare("INSERT INTO schema_migration(version, name, applied_at) VALUES(?, ?, ?)").run(
        m.version,
        m.name,
        new Date().toISOString(),
      );
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}

runMigrations();

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  totp_secret: string | null;
  totp_recovery_hash: string | null;
  timezone: string;
  all_day_remind_at: string;
  created_at: string;
  role: "admin" | "member";
  status: "active" | "disabled";
  disabled_at: string | null;
  last_login_at: string | null;
}

export interface TaskRow {
  id: number;
  user_id: number;
  project_id: number | null;
  title: string;
  notes: string | null;
  priority: number;
  tags: string;
  checklist: string;
  kind: "once" | "recurring";
  start_date: string;
  due_date: string | null;
  due_time: string | null;
  remind_at: string | null;
  rrule: string | null;
  remind_offsets: string;
  remind_max: number;
  estimate_minutes: number | null;
  pause_until: string | null;
  client_key: string | null;
  status: string;
  version: number;
  effective_from: string;
  sort: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface InstanceRow {
  id: number;
  task_id: number;
  user_id: number;
  due_date: string;
  due_at: string;
  is_overridden: number;
  title_snapshot: string;
  status: string;
  done_at: string | null;
  done_by: string | null;
  skip_reason: string | null;
  snooze_until: string | null;
  snooze_count: number;
  mute_until: string | null;
  /** 本轮提醒的首次处置：done / skip / snooze；下一条提醒触发时清空 */
  acted_kind: string | null;
  fire_count: number;
  remind_count: number;
  last_reminded_at: string | null;
  prompted_at: string | null;
  /** 顺延来源日期（逗号分隔，例如 "2026-11-01,2026-11-02"） */
  moved_from: string | null;
  created_at: string;
}

export function getState(key: string, fallback: string): string {
  const row = db.prepare("SELECT value FROM server_state WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? fallback;
}

export function setState(key: string, value: string): void {
  db.prepare(
    "INSERT INTO server_state(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
}

/** 全局变更计数器：仅用于健康检查/运维观测 */
export function globalPlanVersion(): number {
  return Number(getState("plan_version", "1"));
}

/**
 * 每个用户各自的计划版本号：别人改了数据不该让所有在线设备全量重拉。
 * 老库还没有 per-user 键时以当前全局值为起点并立即落盘固定，
 * 之后别的用户再改数据也不会影响这个用户的版本号。
 */
export function planVersion(userId: number): number {
  const key = `plan_version:${userId}`;
  const row = db.prepare("SELECT value FROM server_state WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  if (row) return Number(row.value);
  const initial = globalPlanVersion();
  setState(key, String(initial));
  return initial;
}

export function bumpPlan(userId: number): number {
  const next = Math.max(globalPlanVersion(), planVersion(userId)) + 1;
  // 注意：planVersion 会先把缺失的 per-user 键固定下来，再参与取大
  setState("plan_version", String(next));
  setState(`plan_version:${userId}`, String(next));
  // 实时通道：只推给这个用户的在线设备「你的计划变了」
  broadcastPlan(userId, next);
  return next;
}

/** 全局设置（如同步间隔）变化时，所有用户都需要重拉计划 */
export function bumpAllPlans(): void {
  const users = db.prepare("SELECT id FROM user").all() as unknown as { id: number }[];
  for (const u of users) bumpPlan(u.id);
}
