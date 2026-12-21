# eToe · 每日任务与提醒（自托管）

一个自托管的「每日任务 + 提醒」工具，三端齐全：**网页管理端**、**Android App**、**Windows 托盘程序**，数据只存自己的服务器。

**线上：<https://etoe.pidexe.eu.org>**

> 接手先看 **[接手.md](接手.md)** —— 服务器、账号、部署/发布流程、架构、排障、已知限制都在里面。
> 密码与密钥路径在根目录 `凭据.md`（本地文件，已 gitignore，不随仓库走）。

## 组成

| 部分 | 代码 | 技术 |
|---|---|---|
| 服务端 API | `apps/api` | Fastify 5 + `node:sqlite`，单进程、单文件 SQLite，无 ORM |
| 网页管理端 | `apps/web` | React + Vite |
| Android | `apps/web/android` | Capacitor 壳 + 原生闹钟 / 桌面小部件 / 前台常驻实时同步 |
| Windows | `apps/windows` | .NET 8 WinForms 托盘程序（Toast 提醒 + 悬浮面板） |
| 设计规格 | `docs/spec/` | 已锁版 v1.0（领域模型、循环与提醒、接口、界面、客户端、验收清单） |

提醒由**客户端本地闹钟**触发（服务端只算计划和次数），所以断网也能响。

## 已实现的能力

- **任务**：一次性 / 每天 / 每 N 天 / 每周几 / 每月几号；暂停、归档、恢复；标签、优先级、备注、检查清单
- **收集箱**：独立速记不强制立刻变成任务；Web/Android 可随手记下、编辑、删除（进入回收站），稍后一键按自然语言解析转为任务（`Ctrl/⌘+Enter` 保存）；收集箱下方同时展示未归类任务
- **回收站**：任务、项目、目标、时间块、速记删除后统一进入回收站，支持按类型筛选、单条恢复与彻底删除、二次确认清空；恢复同名项目 / 重叠时间块会给出冲突提示；「转为任务」后的速记直接清理不留在回收站
- **任务版本历史**：每次创建、编辑或恢复任务都会保存快照（标题 / 项目 / 备注 / 优先级 / 标签 / 清单 / 循环规则 / 日期时间 / 提醒），任务抽屉「历史版本」展示变更摘要与旧值并支持二次确认一键恢复；旧任务升级时自动回填初始版本；每任务保留最近 50 个版本
- **时区**：首次初始化自动采用当前设备时区，设置页可切换任意 IANA 时区或一键「使用本机时区」；切换后未完成实例按新的本地墙钟时间重排，已完成等历史记录保持不变
- **日常入口**：顶部「快记」按钮 / `Ctrl+K` 自然语言快速添加（`@项目`、`下周三`、`3天后`、`月底`、`提前1小时` 等）；Windows 全局热键 `Ctrl+Alt+N` 快速添加；侧栏「接下来 7 天」提前安排一周
- **日历**：周 / 月视图，合并区间实例、本地状态与超出服务器生成窗口的未来循环推算；桌面拖拽色块到另一天即可只改这一次，点色块打开任务，点「⋯」精确改期或跳过这次（触屏可用）；支持新建 / 编辑 / 删除时间块（标题、日期、起止时间、可选关联项目与备注），同一天内重叠会给出冲突提示
- **目标与复盘**：数值型目标（目标值、当前进度、单位、截止日期、可选关联项目），卡片支持 ±1 进度、编辑、完成 / 重新开始与删除；回顾页可生成周报 / 月报预览，包含概览、每日记录、项目分布、目标任务进度、循环任务 / 习惯连续统计与完成清单，支持复制或下载 Markdown / JSON
- **专注计时**：顶栏「专注」按钮支持番茄钟（25/45/60 或自定义 1–180 分钟，暂停/继续）与正计时，可关联任务或自由专注；刷新/关闭弹窗不中断，番茄到点自动记录耗时，也可手动结束并记录（保存失败可重试）；弹窗显示今日专注汇总与最近记录，统计页新增专注时长卡片
- **提醒**：到点/提前量（最多 5 档）、每日自动提醒上限、推迟（最多 3 次、时长可选）、逾期催促（+30/+90 分钟，23:00 后停）、早间汇总/晚间复盘（本地生成）、免打扰、全局静默（专注模式）、实例级「今天不再提醒」；Android/Windows 通知操作支持离线队列，联网自动补交
- **提醒可靠性**：`/plan` 下发统一 `reminderPolicy`；设置页「多端提醒路由」可选「全部设备」或「主设备优先」（指定主设备后，主设备在线时只让它响铃，主设备离线约 1.5 秒后其它设备自动补位，避免重复/漏提醒）；「提醒排障」面板展示当前策略、设备最后活跃与近 24 小时响铃 / 抑制 / 通知操作事件及任务标题
- **多端同步**：WebSocket（网页/Windows/App 内）+ SSE（Android 后台常驻服务，秒级）+ 响前核对 + 15 分钟兜底轮询；Web 支持 PWA 安装与离线壳缓存；断网时显示上次同步快照，可离线完成/跳过/推迟/静音/改期/批量操作，操作持久化到本地队列，恢复网络后自动按序补交并刷新
- **多端一致性**：通知栏操作遵循「首次选择优先」；任务保存带版本号（If-Match），冲突时让用户选择覆盖
- **账号**：多用户、管理员建号/停用/删除/重置密码；改用户名/密码；设备令牌管理（90 天）
- **自动化令牌**：设置页可生成个人 API 令牌（`Authorization: Bearer` 调用接口，可选细粒度权限 `read / write / inbox / account / admin` 与有效期 7 天 / 30 天 / 90 天 / 1 年 / 永不过期，过期自动失效并在列表标记）或 Webhook 收集令牌（`POST /api/v1/webhook/capture` 向收件箱加速记，支持 URL `?token=` 或 Bearer）；令牌只在生成时显示一次、库里只存哈希，可查看最近使用并撤销，改密码/停用账号会全部吊销
- **出站 Webhook**：设置页可配置接收地址并订阅事件（任务创建 / 完成 / 跳过、收件箱速记，最多 10 个）；事件发生时 POST JSON，请求头带 `X-eToe-Event`、`X-eToe-Delivery` 与 `X-eToe-Signature`（HMAC-SHA256）；事件先写入持久化队列，5 秒超时，失败自动退避重试最多 5 次（30 秒 / 2 分钟 / 8 分钟 / 32 分钟），设置页可展开最近投递历史、查看状态/错误并手动重投失败记录，支持一键测试投递
- **日历订阅**：设置页可生成含令牌的 ICS 订阅地址，Apple / Google 日历等客户端免请求头自动刷新；任务与时间块一并导出（时间块为忙碌事件），全天循环 `UNTIL` 按 RFC 使用 DATE 格式；支持重新生成（旧地址立即失效）与停用
- **其它**：统计（连续天数/按时率/项目分布/时段）、今日页批量操作、ICS / JSON 导出、管理员面板、每 6 小时自动备份
- **Android**：4×2 今日清单小部件 + 2×2 进度小部件；解锁补同步；电池优化白名单引导；界面包支持版本化缓存热更新（下载并校验后下次启动生效，启动异常自动回退内置版本，设置页可查看状态/手动检查）
- **Windows**：托盘文字显示「实时/轮询」连接状态；面板可推迟、完成、静音

## 发布物

| 端 | 下载 |
|---|---|
| Android APK（release 签名） | <https://etoe.pidexe.eu.org/download/etoe-release.apk> |
| Windows exe（标准版需要 .NET 8 Desktop Runtime；也可从网页设置下载免运行时的便携版 `eToe-standalone.exe`） | <https://etoe.pidexe.eu.org/download/eToe.exe> |

## 本地跑起来

需要 Node 24 + pnpm 10。

```powershell
cd D:\code\tool_of_eToe
pnpm install
pnpm seed          # 仅空库时执行：创建演示账号 etoe / etoe12345 和示例数据
pnpm dev           # API(3000) + Web(5177)
pnpm test          # API 回归测试（临时数据库 + 随机端口，不会动本地数据）
```

打开 <http://127.0.0.1:5177>，演示账号 **etoe / etoe12345**（也可在首次启动时自己建账号）。

| 服务 | 地址 |
|---|---|
| Web | <http://127.0.0.1:5177> |
| API | <http://127.0.0.1:3000/api/v1/health> |
| 数据库 | `apps/api/data/app.db`（删掉该目录即重置） |

Windows 客户端：

```powershell
cd apps/windows
dotnet build -c Release          # 本地运行
dotnet publish -c Release -r win-x64 --self-contained false /p:PublishSingleFile=true -o dist
```

Android 需要 JDK 21 + Android SDK；**网页资源必须在本机构建**（构建机 CPU 无 AVX2，vite 会崩），再到服务器/本机跑 Gradle。完整命令见 [接手.md](接手.md) 第 3.4 节。

## 目录

```
apps/
  api/                 Fastify + node:sqlite（路由、实例生成、实时通道、备份）
  web/                 React + Vite 前端；android/ 是 Capacitor 壳
  windows/             .NET 8 托盘客户端
docs/
  spec/                锁版设计规格 + 决策记录（DR-01…DR-16）
  设计文档.md          架构取舍
  运维.md              备份 / 校验 / 恢复 / 日志
  screens/             界面截图
deploy/                首次部署说明、Caddyfile、host-caddy-site.caddy、.env.example
tools/                 verify-backup.mjs、ws-check.mjs、conflict-check.mjs、make-logo.py
docker-compose.yml          干净机器（自带 Caddy，占 80/443）
docker-compose.hostproxy.yml 宿主机已有 Caddy 时用（**线上用的这个**）
接手.md                交接手册（必读）
凭据.md                本机凭据（gitignore）
```

## 文档导航

| 文档 | 内容 |
|---|---|
| [接手.md](接手.md) | **接手先看**：线上环境、部署与发布、架构、提醒语义、排障、限制与后续 |
| [docs/运维.md](docs/运维.md) | 备份周期、校验脚本、恢复步骤、日志 |
| [docs/spec/README.md](docs/spec/README.md) | 锁版规格索引与决策表（DR-01…DR-16） |
| [docs/设计文档.md](docs/设计文档.md) | 为什么这么设计（架构取舍、省电论证） |
| [deploy/README.md](deploy/README.md) | 首次部署与拓扑（部分内容已被 [接手.md](接手.md) 更新） |
| [apps/web/android/SIGNING.md](apps/web/android/SIGNING.md) | Android 签名密钥与证书指纹 |
| [docs/screens/](docs/screens/) | 界面截图 |

## 已知限制

多端实时依赖 Android 前台常驻服务；Android 原生层/权限改动仍需重发 APK，纯网页界面可通过版本化界面包热更新（离线可用，启动失败自动回退内置版本）；exe 未做代码签名；备份与数据库同盘、无异地副本；单机 SQLite。完整清单与理由见 [接手.md §7](接手.md#7-已知限制与后续未做的事)。

## 开发小技巧

- 重置本地数据：停掉 API → 删 `apps/api/data/` → `pnpm seed`
- 只跑后端 `pnpm dev:api` / 只跑前端 `pnpm dev:web`
- 仅开发环境：`/?u=账号&p=密码` 自动登录（生产构建会剔除）；`&demo=settings|admin|stats|...` 切换演示状态，方便截图
- 类型检查：`pnpm --filter api typecheck`；网页构建：`pnpm --filter web build`
