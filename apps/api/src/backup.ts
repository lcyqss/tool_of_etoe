/**
 * 每日备份：VACUUM INTO 出一个一致性快照，比 cp 安全（WAL 模式下 cp 可能拿到半截数据）。
 *
 *   node --disable-warning=ExperimentalWarning src/backup.ts
 *
 * 容器里：docker compose exec -T api node ... src/backup.ts
 */
import { mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { db, dbFile } from "./db.ts";

// 备份放在数据库文件旁边：容器里就是挂载出来的 /data/backup，重建镜像也不会丢
const dir = process.env.ETOE_BACKUP_DIR ?? join(dirname(dbFile), "backup");
const keep = Number(process.env.ETOE_BACKUP_KEEP ?? 14);
mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().slice(0, 10);
const file = join(dir, `app-${stamp}.db`);

rmSync(file, { force: true });
db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);

const files = readdirSync(dir)
  .filter((f) => /^app-\d{4}-\d{2}-\d{2}\.db$/.test(f))
  .sort();
for (const old of files.slice(0, Math.max(0, files.length - keep))) {
  rmSync(join(dir, old), { force: true });
}

const mb = (statSync(file).size / 1024 / 1024).toFixed(2);
console.log(`backup ok → ${file} (${mb} MB)，保留最近 ${keep} 份`);
