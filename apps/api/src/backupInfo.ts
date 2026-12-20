import { readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { dbFile } from "./db.ts";

/** 备份目录：与 backup.ts 保持一致（容器里是 /data/backup） */
export function backupDir(): string {
  return process.env.ETOE_BACKUP_DIR ?? join(dirname(dbFile), "backup");
}

/** 备份超过这个小时数没更新就视为异常（cron 每 6 小时一次，允许错过一次） */
export const BACKUP_STALE_HOURS = 12;

export interface BackupInfo {
  ok: boolean;
  stale: boolean;
  count: number;
  totalBytes: number;
  latestFile: string | null;
  latestAt: string | null;
  ageHours: number | null;
}

/** 读取备份目录现状；给 /health、/admin/overview 和排查脚本共用 */
export function backupInfo(nowMs: number = Date.now()): BackupInfo {
  const dir = backupDir();
  let latest: { file: string; mtimeMs: number; size: number } | null = null;
  let count = 0;
  let totalBytes = 0;
  try {
    for (const f of readdirSync(dir)) {
      if (!/^app-\d{4}-\d{2}-\d{2}\.db$/.test(f)) continue;
      const st = statSync(join(dir, f));
      if (st.size <= 0) continue;
      count += 1;
      totalBytes += st.size;
      if (!latest || st.mtimeMs > latest.mtimeMs) {
        latest = { file: f, mtimeMs: st.mtimeMs, size: st.size };
      }
    }
  } catch {
    // 目录不存在或没权限：按异常处理
  }
  const ageHours = latest ? Math.max(0, (nowMs - latest.mtimeMs) / 3_600_000) : null;
  const stale = ageHours === null || ageHours > BACKUP_STALE_HOURS;
  return {
    ok: !stale,
    stale,
    count,
    totalBytes,
    latestFile: latest?.file ?? null,
    latestAt: latest ? new Date(latest.mtimeMs).toISOString() : null,
    ageHours,
  };
}
