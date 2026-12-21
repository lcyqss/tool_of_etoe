/**
 * 提醒策略统一出口、多端响铃认领与通知事件记录。
 * 客户端仍兼容 /plan.client 的旧扁平字段；reminderPolicy 是新的一站式策略对象。
 */
import { db } from "./db.ts";
import { getSettings, snoozeMinutesFor, type Settings } from "./domain.ts";
import { nowIso } from "./time.ts";

export function getPrimaryDeviceId(userId: number): number | null {
  try {
    const row = db
      .prepare(
        "SELECT id FROM device WHERE user_id = ? AND is_primary = 1 AND revoked_at IS NULL ORDER BY id LIMIT 1",
      )
      .get(userId) as { id: number } | undefined;
    return row?.id ?? null;
  } catch {
    return null;
  }
}

export function getReminderPolicy(userId: number, timezone: string, settings?: Settings) {
  const current = settings ?? getSettings(userId);
  const primaryDeviceId = getPrimaryDeviceId(userId);
  const mode = current.reminderRouting === "primary" ? "primary" : "all";
  return {
    version: 1,
    timezone,
    quietHours: current.quietHours,
    snooze: {
      defaultMinutes: snoozeMinutesFor(userId),
      options: current.snoozeOptions,
    },
    digest: {
      morning: current.digestMorning,
      evening: current.digestEvening,
    },
    allDayRemindAt: current.allDayRemindAt,
    overdueNudge: current.overdueNudge,
    overduePromptDays: current.overduePromptDays,
    globalMuteUntil: current.muteUntil ?? null,
    routing: {
      mode,
      primaryDeviceId,
      deferMs: 1500,
      claimWindowSeconds: 300,
    },
    localAlarmFirst: true,
  };
}

export function logReminderEvent(
  userId: number,
  ev: {
    instanceId?: number | null;
    title?: string | null;
    deviceId?: number | null;
    event: "fired" | "suppressed" | "action";
    detail?: string | null;
  },
): void {
  try {
    let deviceName: string | null = null;
    if (ev.deviceId) {
      const d = db.prepare("SELECT name FROM device WHERE id = ?").get(ev.deviceId) as
        | { name: string }
        | undefined;
      deviceName = d?.name ?? null;
    }
    db.prepare(
      `INSERT INTO reminder_event(user_id, instance_id, task_title, device_id, device_name, event, detail, created_at)
       VALUES(?,?,?,?,?,?,?,?)`,
    ).run(
      userId,
      ev.instanceId ?? null,
      ev.title ? ev.title.slice(0, 80) : null,
      ev.deviceId ?? null,
      deviceName,
      ev.event,
      ev.detail ? ev.detail.slice(0, 200) : null,
      nowIso(),
    );
    db.prepare(
      `DELETE FROM reminder_event
        WHERE user_id = ? AND id NOT IN (
          SELECT id FROM reminder_event WHERE user_id = ? ORDER BY id DESC LIMIT 2000
        )`,
    ).run(userId, userId);
  } catch {
    /* 事件记录失败不影响提醒主流程 */
  }
}

export function claimReminder(
  userId: number,
  deviceId: number | null,
  instanceId: number,
  slot: string,
  deferred: boolean,
  title: string,
): {
  allowed: boolean;
  deferMs: number;
  reason: string;
  routing: "all" | "primary";
  primaryDeviceId: number | null;
} {
  const settings = getSettings(userId);
  const mode = settings.reminderRouting === "primary" ? "primary" : "all";
  const primaryDeviceId = getPrimaryDeviceId(userId);
  if (!deviceId || mode !== "primary" || !primaryDeviceId) {
    return { allowed: true, deferMs: 0, reason: "", routing: mode, primaryDeviceId };
  }
  const cleanSlot = (slot || "default").slice(0, 60) || "default";
  const now = Date.now();
  const row = db
    .prepare(
      "SELECT device_id, claimed_at FROM reminder_claim WHERE user_id = ? AND instance_id = ? AND slot = ?",
    )
    .get(userId, instanceId, cleanSlot) as { device_id: number | null; claimed_at: string } | undefined;
  const fresh = !!row && now - Date.parse(row.claimed_at) <= 300_000;
  if (fresh && row!.device_id !== deviceId) {
    let otherName = "其它设备";
    if (row!.device_id) {
      const other = db.prepare("SELECT name FROM device WHERE id = ?").get(row!.device_id) as
        | { name: string }
        | undefined;
      if (other?.name) otherName = other.name;
    }
    logReminderEvent(userId, {
      instanceId,
      title,
      deviceId,
      event: "suppressed",
      detail: `主设备优先：已由「${otherName}」响铃`,
    });
    return {
      allowed: false,
      deferMs: 0,
      reason: "claimed_by_other",
      routing: "primary",
      primaryDeviceId,
    };
  }
  if (deviceId !== primaryDeviceId && !deferred) {
    // 非主设备先等一小会儿，让主设备有机会先认领；主设备离线时二次请求后自己补位
    return {
      allowed: false,
      deferMs: 1500,
      reason: "wait_primary",
      routing: "primary",
      primaryDeviceId,
    };
  }
  db.prepare(
    `INSERT INTO reminder_claim(user_id, instance_id, slot, device_id, claimed_at)
     VALUES(?,?,?,?,?)
     ON CONFLICT(user_id, instance_id, slot) DO UPDATE SET
       device_id = excluded.device_id,
       claimed_at = excluded.claimed_at`,
  ).run(userId, instanceId, cleanSlot, deviceId, new Date(now).toISOString());
  return { allowed: true, deferMs: 0, reason: "", routing: "primary", primaryDeviceId };
}
