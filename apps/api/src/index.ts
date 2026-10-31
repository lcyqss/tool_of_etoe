import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { db, setState, type UserRow } from "./db.ts";
import { registerRoutes } from "./routes.ts";
import { materialize } from "./materialize.ts";
import { nowIso } from "./time.ts";

const app = Fastify({ logger: true, bodyLimit: 1_000_000 });

await app.register(cookie);
await registerRoutes(app);

/** 调度 tick：补齐实例 + 心跳时间（docs/spec/02 §2.1） */
function tick() {
  try {
    const users = db.prepare("SELECT * FROM user").all() as unknown as UserRow[];
    for (const user of users) materialize(user);
    setState("last_tick_at", nowIso());
  } catch (err) {
    app.log.error({ err }, "tick failed");
  }
}

tick();
const timer = setInterval(tick, 30_000);
timer.unref();

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";

await app.listen({ port, host });
app.log.info(`eToe API → http://${host}:${port}/api/v1/health`);
