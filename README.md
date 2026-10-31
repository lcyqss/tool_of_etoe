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

## 还没做

- Android / Windows 客户端（本地闹钟、通知）
- 服务端真正"发"通知（现在只算计划；单条提醒由客户端本地闹钟执行）
- 失联检测邮件、备份定时任务、Docker/Caddy 部署
- 拖拽排序、搜索高亮、右键菜单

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
