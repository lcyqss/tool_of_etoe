-- eToe schema，与 docs/spec/01-领域模型.md §6 对齐
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS user (
  id                 INTEGER PRIMARY KEY,
  username           TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash      TEXT NOT NULL,
  totp_secret        TEXT,
  totp_recovery_hash TEXT,
  timezone           TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  all_day_remind_at  TEXT NOT NULL DEFAULT '09:00',
  created_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES user(id),
  token_hash   TEXT NOT NULL UNIQUE,
  ua           TEXT,
  ip           TEXT,
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  expires_at   TEXT NOT NULL,
  revoked_at   TEXT
);

CREATE TABLE IF NOT EXISTS device (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES user(id),
  name         TEXT NOT NULL,
  platform     TEXT NOT NULL CHECK (platform IN ('android','windows')),
  model        TEXT,
  os_version   TEXT,
  app_version  TEXT,
  token_hash   TEXT NOT NULL UNIQUE,
  plan_version INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT,
  mute_until   TEXT,
  is_primary   INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  revoked_at   TEXT
);

CREATE TABLE IF NOT EXISTS project (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES user(id),
  name       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT '#64748b',
  icon       TEXT,
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS task (
  id             INTEGER PRIMARY KEY,
  user_id        INTEGER NOT NULL REFERENCES user(id),
  project_id     INTEGER REFERENCES project(id),
  title          TEXT NOT NULL,
  notes          TEXT,
  priority       INTEGER NOT NULL DEFAULT 1 CHECK (priority BETWEEN 0 AND 2),
  tags           TEXT NOT NULL DEFAULT '[]',
  checklist      TEXT NOT NULL DEFAULT '[]',
  kind           TEXT NOT NULL DEFAULT 'once' CHECK (kind IN ('once','recurring')),
  start_date     TEXT NOT NULL,
  due_date       TEXT,
  due_time       TEXT,
  remind_at      TEXT,
  rrule          TEXT,
  remind_offsets TEXT NOT NULL DEFAULT '[0]',
  remind_max     INTEGER NOT NULL DEFAULT 3 CHECK (remind_max BETWEEN 1 AND 5),
  estimate_minutes INTEGER,
  pause_until    TEXT,
  client_key     TEXT,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived')),
  version        INTEGER NOT NULL DEFAULT 1,
  effective_from TEXT NOT NULL,
  sort           INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT
);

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

CREATE TABLE IF NOT EXISTS task_revision (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  task_id    INTEGER NOT NULL,
  version    INTEGER NOT NULL,
  snapshot   TEXT NOT NULL,
  summary    TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_instance (
  id               INTEGER PRIMARY KEY,
  task_id          INTEGER NOT NULL REFERENCES task(id),
  user_id          INTEGER NOT NULL,
  due_date         TEXT NOT NULL,
  due_at           TEXT NOT NULL,
  is_overridden    INTEGER NOT NULL DEFAULT 0,
  title_snapshot   TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','skipped')),
  done_at          TEXT,
  done_by          TEXT,
  skip_reason      TEXT,
  snooze_until     TEXT,
  snooze_count     INTEGER NOT NULL DEFAULT 0,
  mute_until       TEXT,
  remind_count     INTEGER NOT NULL DEFAULT 0,
  fire_count       INTEGER NOT NULL DEFAULT 0,
  acted_kind       TEXT,
  last_reminded_at TEXT,
  prompted_at      TEXT,
  created_at       TEXT NOT NULL,
  UNIQUE (task_id, due_date)
);

CREATE TABLE IF NOT EXISTS inbox_item (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL,
  content      TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  converted_at TEXT,
  deleted_at   TEXT
);

CREATE TABLE IF NOT EXISTS saved_view (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES user(id),
  name       TEXT NOT NULL,
  icon       TEXT,
  filters    TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_plan (
  user_id       INTEGER NOT NULL REFERENCES user(id),
  date          TEXT NOT NULL,
  focus_task_ids TEXT NOT NULL DEFAULT '[]',
  plan_note     TEXT NOT NULL DEFAULT '',
  planned_at    TEXT,
  shutdown_at   TEXT,
  shutdown_note TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (user_id, date)
);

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

CREATE TABLE IF NOT EXISTS calendar_subscription (
  user_id          INTEGER PRIMARY KEY REFERENCES user(id),
  token            TEXT NOT NULL UNIQUE,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  last_accessed_at TEXT
);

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

CREATE TABLE IF NOT EXISTS webhook_endpoint (
  id               INTEGER PRIMARY KEY,
  user_id          INTEGER NOT NULL REFERENCES user(id),
  name             TEXT NOT NULL,
  url              TEXT NOT NULL,
  secret           TEXT NOT NULL,
  events           TEXT NOT NULL DEFAULT '[]',
  headers          TEXT NOT NULL DEFAULT '{}',
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  last_delivery_at TEXT,
  last_status      INTEGER,
  last_error       TEXT,
  deleted_at       TEXT
);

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

CREATE TABLE IF NOT EXISTS api_token (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES user(id),
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'api' CHECK (kind IN ('api','webhook')),
  token_hash   TEXT NOT NULL UNIQUE,
  scopes       TEXT NOT NULL DEFAULT '[]',
  expires_at   TEXT,
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at   TEXT
);

CREATE TABLE IF NOT EXISTS time_block (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  title      TEXT NOT NULL,
  notes      TEXT,
  date       TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time   TEXT NOT NULL,
  project_id INTEGER,
  task_id    INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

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

CREATE TABLE IF NOT EXISTS setting (
  user_id INTEGER NOT NULL,
  key     TEXT NOT NULL,
  value   TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE IF NOT EXISTS server_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_instance_task_date ON task_instance(task_id, due_date);
CREATE INDEX IF NOT EXISTS ix_instance_user_date ON task_instance(user_id, due_date, status);
CREATE INDEX IF NOT EXISTS ix_instance_user_due ON task_instance(user_id, status, due_at);
CREATE INDEX IF NOT EXISTS ix_task_user_status ON task(user_id, status, deleted_at);
CREATE INDEX IF NOT EXISTS ix_task_revision_task ON task_revision(task_id, id);
CREATE INDEX IF NOT EXISTS ix_task_subtask_task ON task_subtask(task_id, sort, id);
CREATE INDEX IF NOT EXISTS ix_task_subtask_user ON task_subtask(user_id);
CREATE INDEX IF NOT EXISTS ix_task_template_user ON task_template(user_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_task_template_name ON task_template(user_id, name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS ix_external_calendar_user ON external_calendar(user_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_project_name ON project(user_id, name) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_inbox_user ON inbox_item(user_id, deleted_at, created_at);
CREATE INDEX IF NOT EXISTS ix_goal_user ON goal(user_id, deleted_at, status, sort);
CREATE INDEX IF NOT EXISTS ix_saved_view_user ON saved_view(user_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_saved_view_name ON saved_view(user_id, name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS ix_focus_user_time ON focus_session(user_id, started_at);
CREATE INDEX IF NOT EXISTS ix_block_user_date ON time_block(user_id, deleted_at, date, start_time);
CREATE INDEX IF NOT EXISTS ix_api_token_user ON api_token(user_id, revoked_at);
CREATE INDEX IF NOT EXISTS ix_webhook_user ON webhook_endpoint(user_id, deleted_at);
CREATE INDEX IF NOT EXISTS ix_webhook_delivery_user ON webhook_delivery(user_id, id);
CREATE INDEX IF NOT EXISTS ix_webhook_delivery_due ON webhook_delivery(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS ix_reminder_event_user_time ON reminder_event(user_id, created_at);
CREATE INDEX IF NOT EXISTS ix_caldav_change_lookup ON caldav_change(user_id, collection, rev);
CREATE INDEX IF NOT EXISTS ix_caldav_link_entity ON caldav_link(user_id, collection, entity_id);
