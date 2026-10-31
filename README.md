# eToe · 当前可用版本

界面 + 真后端已经接起来了：**React 管理端** ↔ **Fastify + SQLite API**。数据存在服务器上，不再是假数据。

## 跑起来

```bash
pnpm install

# 第一次：造一个演示账号和数据（只在空库时执行）
pnpm seed

# 同时起 API(3000) 和 Web(5177)
pnpm dev
```

打开 <http://127.0.0.1:5177>，演示账号：**etoe / etoe12345**。也可以在首次启动时自己建账号。

| 服务 | 地址 |
|---|---|
| Web | http://127.0.0.1:5177 |
| API | http://127.0.0.1:3000/api/v1/health |
| 数据库 | `apps/api/data/app.db`（SQLite，删掉即重置） |

Web 通过 Vite 代理把 `/api` 转到 3000 端口，所以浏览器里是同源，Cookie 正常。

## 已经打通的

| 功能 | 位置 |
|---|---|
| 首次初始化 / 登录 / 退出 | `/setup` → 自动跳转，Cookie 会话 7 天 |
| 项目 CRUD | `POST/GET/PATCH/DELETE /projects`，删除时任务转收件箱 |
| 任务 CRUD | 循环规则、提醒偏移、标签、优先级、备注 |
| 实例生成 | 服务端每 30 秒补齐未来 14 天；一次性任务不会被窗口漏掉 |
| 今日视图 | 逾期 / 今天 / 已完成，逾期满 7 天弹「顺延 / 放弃」 |
| 勾选完成 | 乐观更新 + 服务端幂等，失败自动回滚 |
| 跳过 / 稍后 | 稍后最多 3 次，第 4 次返回 409 |
| 提醒计划 | `GET /plan`，带 ETag，未变返回 304 |
| 设置 | 免打扰、汇总时间、全部存进 `setting` 表 |
| 导出 | `GET /export.json` |

## 部署（VPS）

两种拓扑，按机器情况选：

| 场景 | 用哪个 compose |
|---|---|
| 干净的机器，80/443 空闲 | `docker-compose.yml`，Caddy 在容器里签证书 |
| 机器上已经有 Caddy 管着别的站 | `docker-compose.hostproxy.yml`，容器只听 `127.0.0.1:8088` |

```bash
cp deploy/.env.example .env      # 把 ETOE_DOMAIN 改成你的域名
docker compose up -d --build
```

**当前线上实例：<https://etoe.pidexe.eu.org>**（走 hostproxy 模式，拓扑和运维命令见
[deploy/README.md](deploy/README.md)）。

备份（建议加进 crontab）：

```bash
docker compose exec -T api node --disable-warning=ExperimentalWarning src/backup.ts
# → data/backup/app-YYYY-MM-DD.db，默认留 14 份
```

完整步骤（DNS、防火墙、cron、恢复演练、排障）见 [deploy/README.md](deploy/README.md)。

本地验证过：两个镜像能构建、容器起来 healthy、`https://localhost/api/v1/health` 通、登录 Cookie 往返正常、备份落在挂载卷里。

## 还没做

- Android 桌面小部件、权限引导页（当前 App 只申请通知权限）
- release 签名（现在装的是 debug 包，换机器重签会导致覆盖安装失败）
- Windows 客户端（托盘 + Toast）
- 服务端真正"发"通知（现在只算计划；单条提醒由客户端本地闹钟执行）
- 失联检测邮件、备份定时任务的系统化（现在是 crontab）
- 拖拽排序、搜索高亮、右键菜单

## Android

`apps/web/android` 是 Capacitor 壳。App 里没有 Cookie，登录走**设备令牌（Bearer）**，之后
`GET /plan` 拿到未来 14 天的提醒计划，用原生 `AlarmManager`（`setAlarmClock`）排成本地闹钟，
通知上带「完成 / 10 分钟后」两个动作；另有 WorkManager 每 15 分钟后台同步。

构建方式（含两个坑）见 [deploy/README.md](deploy/README.md#构建-android-apk)。

当前 debug 包：<https://etoe.pidexe.eu.org/download/etoe-debug.apk>

## Windows

`apps/windows` 是 .NET 8 托盘程序：常驻、每 15 分钟同步、到点弹 Toast（带「完成 / 10 分钟后」）。

```powershell
cd apps/windows
dotnet publish -c Release -r win-x64 --self-contained false /p:PublishSingleFile=true -o dist
```

当前包：<https://etoe.pidexe.eu.org/download/eToe.exe>（需要 .NET 8 Desktop Runtime）

规格都在 [`docs/spec/`](../../docs/spec/README.md)，按 `06-验收清单.md` 逐条验。

## 目录

```
apps/
├─ api/            Fastify + node:sqlite（零原生依赖）
│  └─ src/{index,routes,db,materialize,recurrence,time,auth,seed}.ts
└─ web/            React + Vite
   └─ src/{App,store,components,lib}
```

## 开发小技巧

- 重置数据：停掉 API → 删 `apps/api/data/` → `pnpm seed`
- 只跑后端：`pnpm dev:api`；只跑前端：`pnpm dev:web`
- 仅开发环境：`/?u=账号&p=密码` 自动登录，方便截图和联调（生产构建里这段会被剔除）
- API 类型检查：`pnpm --filter api typecheck`
