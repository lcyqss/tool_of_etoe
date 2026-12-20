/**
 * 每日备份：VACUUM INTO 出一个一致性快照，比 cp 安全（WAL 模式下 cp 可能拿到半截数据）。
 *
 *   node --disable-warning=ExperimentalWarning src/backup.ts
 *
 * 容器里：docker compose exec -T api node ... src/backup.ts
 */
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { db, dbFile } from "./db.ts";

// 备份放在数据库文件旁边：容器里就是挂载出来的 /data/backup，重建镜像也不会丢
const dir = process.env.ETOE_BACKUP_DIR ?? join(dirname(dbFile), "backup");
const keep = Number(process.env.ETOE_BACKUP_KEEP ?? 14);
mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().slice(0, 10);
const file = join(dir, `app-${stamp}.db`);

rmSync(file, { force: true });
db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);

// 备份后立刻做一次完整性自检，坏文件不冒充成功备份
const checkDb = new DatabaseSync(file, { readOnly: true });
try {
  const row = checkDb.prepare("PRAGMA integrity_check").get() as { integrity_check?: string } | undefined;
  if (row?.integrity_check !== "ok") {
    rmSync(file, { force: true });
    console.error(`backup integrity_check failed → ${file}`);
    process.exit(1);
  }
} finally {
  checkDb.close();
}

const files = readdirSync(dir)
  .filter((f) => /^app-\d{4}-\d{2}-\d{2}\.db$/.test(f))
  .sort();
for (const old of files.slice(0, Math.max(0, files.length - keep))) {
  rmSync(join(dir, old), { force: true });
}

const mb = (statSync(file).size / 1024 / 1024).toFixed(2);
console.log(`backup ok → ${file} (${mb} MB)，保留最近 ${keep} 份`);

// 可选异地同步：设 ETOE_BACKUP_OFFSITE_CMD（如 rsync/scp/rclone 命令），
// 用环境变量 ETOE_BACKUP_FILE 传当前备份文件路径；失败时以非 0 退出让 cron 日志显眼。
const offsiteCmd = process.env.ETOE_BACKUP_OFFSITE_CMD?.trim();
if (offsiteCmd) {
  const r = spawnSync(offsiteCmd, {
    shell: true,
    stdio: "inherit",
    env: { ...process.env, ETOE_BACKUP_FILE: file },
  });
  if (r.error || r.status !== 0) {
    console.error(`backup offsite sync failed: ${offsiteCmd}`);
    process.exit(1);
  }
  console.log("backup offsite sync ok");
}
