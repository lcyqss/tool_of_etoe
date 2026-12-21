/**
 * E2E 测试服务器：临时 SQLite 启动真实 API + 静态托管 apps/web/dist 并反代 /api。
 * 由 Playwright 的 webServer 启动，退出时清理子进程和临时数据库。
 */
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, "../../..");
const dist = path.join(root, "apps/web/dist");
const apiEntry = path.join(root, "apps/api/src/index.ts");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "etoe-e2e-"));
const WEB_PORT = 4179;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

const apiPort = await freePort();
const api = spawn(
  process.execPath,
  ["--disable-warning=ExperimentalWarning", apiEntry],
  {
    cwd: root,
    env: {
      ...process.env,
      ETOE_DB: path.join(tmpDir, "app.db"),
      ETOE_BACKUP_DIR: path.join(tmpDir, "backup"),
      PORT: String(apiPort),
      HOST: "127.0.0.1",
      ETOE_TRUST_PROXY: "0",
      ETOE_CALENDAR_ALLOW_PRIVATE: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let apiLogs = "";
api.stdout.on("data", (d) => (apiLogs += d.toString()));
api.stderr.on("data", (d) => (apiLogs += d.toString()));

const deadline = Date.now() + 15_000;
let up = false;
while (Date.now() < deadline) {
  try {
    const r = await fetch(`http://127.0.0.1:${apiPort}/api/v1/health`);
    if (r.ok) {
      up = true;
      break;
    }
  } catch {
    /* 等启动 */
  }
  await new Promise((r) => setTimeout(r, 100));
}
if (!up) {
  console.error(apiLogs);
  process.exit(1);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const web = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${WEB_PORT}`);
  if (url.pathname.startsWith("/api/") || url.pathname === "/api") {
    const upstream = http.request(
      {
        host: "127.0.0.1",
        port: apiPort,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, host: `127.0.0.1:${apiPort}` },
      },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    upstream.on("error", () => {
      res.writeHead(502);
      res.end("bad gateway");
    });
    req.pipe(upstream);
    return;
  }
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/") rel = "/index.html";
  let file = path.normalize(path.join(dist, rel));
  if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(dist, "index.html");
  }
  const ext = path.extname(file);
  res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

web.listen(WEB_PORT, "127.0.0.1", () => {
  console.log(`e2e server ready http://127.0.0.1:${WEB_PORT}`);
});

function cleanup() {
  try {
    api.kill();
  } catch {
    /* 忽略 */
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch {
    /* 忽略 */
  }
  process.exit(0);
}
process.on("SIGTERM", cleanup);
process.on("SIGINT", cleanup);
process.on("exit", () => {
  try {
    api.kill();
  } catch {
    /* 忽略 */
  }
});
