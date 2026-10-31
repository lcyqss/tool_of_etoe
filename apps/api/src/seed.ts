/**
 * 演示数据：建一个账号 + 若干项目/任务，并把今天该完成的标成已完成。
 * 只在空库时执行。
 *
 *   pnpm --filter api seed
 */
import { db, type UserRow } from "./db.ts";
import { hashPassword } from "./auth.ts";
import { materialize } from "./materialize.ts";
import { addDays, localDate, nowIso, zonedToUtc } from "./time.ts";

const TZ = "Asia/Shanghai";
const USERNAME = process.env.ETOE_DEMO_USER ?? "etoe";
const PASSWORD = process.env.ETOE_DEMO_PASS ?? "etoe12345";

function main() {
  const count = (db.prepare("SELECT COUNT(*) AS n FROM user").get() as { n: number }).n;
  if (count > 0) {
    console.log("数据库里已经有用户了，跳过演示数据");
    return;
  }

  const today = localDate(TZ);
  const ts = nowIso();

  db.prepare(
    "INSERT INTO user(username, password_hash, timezone, all_day_remind_at, created_at) VALUES(?,?,?,?,?)",
  ).run(USERNAME, hashPassword(PASSWORD), TZ, "09:00", ts);
  const user = db.prepare("SELECT * FROM user WHERE username = ?").get(USERNAME) as unknown as UserRow;

  const projects: [string, string, string][] = [
    ["工作", "#3b6fd4", "💼"],
    ["学习", "#7c5cd6", "📚"],
    ["健康", "#1f8a6d", "🌱"],
    ["家里", "#d97706", "🏠"],
  ];
  const pid = new Map<string, number>();
  const insertProject = db.prepare(
    "INSERT INTO project(user_id, name, color, icon, sort, created_at, updated_at) VALUES(?,?,?,?,?,?,?)",
  );
  projects.forEach(([name, color, icon], i) => {
    const info = insertProject.run(user.id, name, color, icon, i * 100, ts, ts);
    pid.set(name, Number(info.lastInsertRowid));
  });

  interface Seed {
    title: string;
    project: string;
    kind: "once" | "recurring";
    start: string;
    time: string;
    rrule?: unknown;
    offsets?: number[];
    priority?: number;
    tags?: string[];
    notes?: string;
  }

  const seeds: Seed[] = [
    { title: "交周报", project: "工作", kind: "once", start: addDays(today, -9), time: "17:00", offsets: [-10, 0], priority: 2, tags: ["汇报"], notes: "本周进度 + 下周计划，发到组里。" },
    { title: "回复客户邮件", project: "工作", kind: "once", start: today, time: "15:00", tags: ["等回复"] },
    { title: "整理下周计划", project: "工作", kind: "once", start: addDays(today, 1), time: "10:00" },
    { title: "吃维生素 B", project: "健康", kind: "recurring", start: addDays(today, -30), time: "08:00", rrule: { type: "daily", interval: 1 }, tags: ["身体"] },
    { title: "晨跑 3km", project: "健康", kind: "recurring", start: addDays(today, -30), time: "06:45", rrule: { type: "weekly", days: [1, 2, 3, 4, 5] }, offsets: [-10, 0] },
    { title: "背 20 个单词", project: "学习", kind: "recurring", start: addDays(today, -20), time: "20:30", rrule: { type: "daily", interval: 1 }, tags: ["英语"] },
    { title: "读书 30 页", project: "学习", kind: "recurring", start: addDays(today, -10), time: "22:00", rrule: { type: "daily", interval: 1 }, priority: 0 },
    { title: "给妈妈打电话", project: "家里", kind: "recurring", start: addDays(today, -14), time: "21:00", rrule: { type: "weekly", days: [7] } },
    { title: "交房租", project: "家里", kind: "recurring", start: addDays(today, -60), time: "10:00", rrule: { type: "monthly", day: 1 }, priority: 2 },
    { title: "体检预约", project: "健康", kind: "once", start: addDays(today, 5), time: "09:30", notes: "记得空腹。" },
  ];

  const insertTask = db.prepare(
    `INSERT INTO task(user_id, project_id, title, notes, priority, tags, checklist, kind, start_date,
                      due_time, remind_at, rrule, remind_offsets, remind_max, status, version,
                      effective_from, sort, created_at, updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'active', 1, ?, 0, ?, ?)`,
  );

  seeds.forEach((s, i) => {
    insertTask.run(
      user.id,
      pid.get(s.project) ?? null,
      s.title,
      s.notes ?? null,
      s.priority ?? 1,
      JSON.stringify(s.tags ?? []),
      "[]",
      s.kind,
      s.start,
      s.time,
      null,
      s.rrule ? JSON.stringify(s.rrule) : null,
      JSON.stringify(s.offsets ?? [0]),
      3,
      s.start,
      ts,
      ts,
    );
  });

  materialize(user);

  // 把今天该做的两条标成已完成，顺便把历史日常补成已完成，免得一屏全是逾期
  const doneTitles = new Set(["吃维生素 B", "回复客户邮件"]);
  const rows = db
    .prepare("SELECT i.id, i.due_date, t.title FROM task_instance i JOIN task t ON t.id = i.task_id")
    .all() as unknown as { id: number; due_date: string; title: string }[];
  for (const r of rows) {
    const shouldDone = r.due_date === today ? doneTitles.has(r.title) : r.due_date < today && r.title !== "交周报";
    if (shouldDone) {
      db.prepare("UPDATE task_instance SET status='done', done_at=?, done_by='android' WHERE id=?").run(
        zonedToUtc(r.due_date, "12:00", TZ),
        r.id,
      );
    }
  }

  console.log(`演示数据已生成：用户 ${USERNAME} / ${PASSWORD}，${seeds.length} 条任务，今天 ${today}`);
}

main();
