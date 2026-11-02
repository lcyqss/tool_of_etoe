/**
 * 备份校验：确认最近一次 VACUUM INTO 出来的备份真的能打开、能读、数据对得上。
 *
 * 用法（在 api 容器里跑，容器自带 node 和 node:sqlite）：
 *   node /tmp/verify-backup.mjs /data
 *
 * 只读打开备份文件，不会碰主库，也不会写任何东西。
 */
import { readdirSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const dataDir = process.argv[2] ?? "/data";
const livePath = `${dataDir}/app.db`;
const backupDir = `${dataDir}/backup`;

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

function open(path) {
  // readonly 打开，避免误改
  return new DatabaseSync(path, { readOnly: true });
}

function counts(db) {
  const out = {};
  for (const t of ["user", "project", "task", "task_instance", "setting"]) {
    try {
      out[t] = db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    } catch {
      out[t] = null;
    }
  }
  return out;
}

const files = readdirSync(backupDir)
  .filter((f) => f.endsWith(".db"))
  .map((f) => ({ f, mtime: statSync(`${backupDir}/${f}`).mtimeMs, size: statSync(`${backupDir}/${f}`).size }))
  .sort((a, b) => b.mtime - a.mtime);
if (!files.length) fail(`${backupDir} 里没有备份文件`);

const latest = files[0];
console.log(`最新备份: ${latest.f}  ${(latest.size / 1024).toFixed(1)} KB  ${new Date(latest.mtime).toISOString()}`);

const bk = open(`${backupDir}/${latest.f}`);
const integrity = bk.prepare("PRAGMA integrity_check").get();
const ok = Object.values(integrity)[0];
if (ok !== "ok") fail(`完整性检查失败: ${ok}`);
console.log("完整性检查: ok");

const bCounts = counts(bk);
const live = open(livePath);
const lCounts = counts(live);

console.log("表           备份      主库     差值");
let drift = 0;
for (const t of Object.keys(bCounts)) {
  if (bCounts[t] === null) continue;
  const diff = lCounts[t] - bCounts[t];
  if (diff !== 0) drift += 1;
  console.log(`${t.padEnd(13)} ${String(bCounts[t]).padStart(6)}  ${String(lCounts[t]).padStart(7)}  ${diff > 0 ? "+" : ""}${diff}`);
}

// 备份比主库少是正常的（备份是过去某一刻）；多出来才是问题
if (bCounts.task > lCounts.task || bCounts.user > lCounts.user) {
  fail("备份里的任务/用户比主库还多，可能拿到了错误的文件");
}

// 抽查一条任务能不能正常读出来
const sample = bk.prepare("SELECT title, rrule FROM task ORDER BY id DESC LIMIT 1").get();
if (!sample) fail("备份里读不出任何任务");
console.log(`抽查任务: ${sample.title}`);

console.log(drift ? `⚠ 有 ${drift} 张表数量不同（备份更旧，正常）` : "✓ 与主库完全一致");
console.log("✓ 备份可用");
