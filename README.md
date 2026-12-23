# eToe · 自托管个人执行与时间管理系统

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)

eToe 是一个自托管的个人任务、日历与提醒工具：数据只保存在自己的服务器，提供 **Web 管理端**、**Android 原生 App** 与 **Windows 桌面客户端**，覆盖任务规划、日程、提醒、专注、复盘、自动化集成、协作共享与 BYOK AI。

**线上实例：<https://etoe.pidexe.eu.org>**

> 部署、服务器维护、排障与交接说明见 **[接手.md](接手.md)**；本地凭据放在 `凭据.md`（已 gitignore，不会进入仓库）。

## 功能概览

### 任务与时间管理
- **任务**：一次性 / 每天 / 每 N 天 / 每周几 / 每月几号循环，支持结束日期、暂停、暂停到指定日期、跳过本次、归档与恢复；优先级、标签、备注、检查清单、子任务、预计时长、计划日期与截止日期分离。
- **收集箱**：速记与未归类任务统一管理，支持编辑、删除、离线新增，以及按自然语言解析转为任务。
- **快速记**：自然语言解析日期、时间、项目（`@项目`）、标签（`#标签`）、提醒提前量、优先级、循环与预计时长；支持「记到收集箱」。
- **每日规划与日终收尾**：每日容量对比、最多 3 件今日重点、早间意图、日终未完成待办移到明天 / 跳过 / 重点延续、收尾记录与历史回顾，支持离线保存。
- **模板与保存视图**：任务存为模板、模板搜索 / 编辑 / 覆盖更新 / 一键创建；关键词、项目、标签、优先级、状态、截止日期与排序可组合成保存视图。
- **日历与时间块**：日 / 周 / 月视图，桌面拖拽改期；时间块支持跨午夜、冲突提示、拖拽移动与快捷调整时长；待安排任务按预计时长一键排入日程。
- **目标、专注与复盘**：数值目标与进度；番茄钟 / 正计时并可按任务 / 项目汇总；7 / 14 / 30 / 90 天统计、复盘报告（Markdown / JSON）、历史记录。
- **任务版本历史与回收站**：任务保存快照并支持恢复；任务、项目、目标、时间块、速记统一进入回收站，可按保留天数自动清理。

### 提醒、同步与离线
- **本地提醒**：客户端本地闹钟触发，服务端只计算计划与次数；支持提前量（最多 5 档）、每日提醒上限、稍后提醒、逾期催促、免打扰、静默模式与早间 / 晚间汇总。
- **多端同步**：WebSocket（Web / Windows / Android 前台）+ SSE（Android 后台常驻服务）+ 响前核对 + 兜底轮询；多端提醒路由支持「全部设备 / 主设备优先」。
- **离线可用**：Web PWA 离线壳与本地操作队列，支持离线完成 / 跳过 / 推迟 / 改期 / 批量操作、任务与收集箱增删改、时间块、每日规划、专注记录及模板创建；联网后按序补交。
- **外观与时区**：Web / Android 支持跟随系统 / 浅色 / 深色主题；支持 IANA 时区切换与登录时自动跟随设备时区。

### 自动化与集成
- **API 令牌**：个人 API 令牌（细粒度权限、有效期、只存哈希、可撤销）与 Webhook 收集令牌。
- **出站 Webhook**：任务创建 / 完成 / 跳过与速记捕获事件，HMAC-SHA256 签名、自定义请求头、按项目 / 优先级 / 标签过滤、持久化重试队列、投递历史与失败重投，历史可导出 JSON。
- **日历订阅与外部日历**：生成含令牌的 ICS 订阅；最多 10 个外部 ICS 订阅只读聚合到日历，支持 `RDATE`、`EXDATE` 与每月第 N 个周几，后台定时刷新并带 SSRF 防护。
- **CalDAV 双向同步**：通过 WebDAV 提供 `eToe 任务（VTODO）` 与 `eToe 日程（VEVENT）` 集合，支持 ETag / If-Match、增量同步与 `X-ETOE-*` 扩展属性映射。

### 协作与 AI
- **协作共享清单**：账号对账号共享轻量清单，拥有者可邀请用户名、管理成员角色（可编辑 / 只读）、改名与删除；受邀者接受后实时协作，变更通过 WebSocket 同步，不进入个人导出备份。
- **BYOK AI 助手**：自带 OpenAI 兼容接口，默认关闭，API Key 服务端 AES-256-GCM 加密且只返回掩码；仅在用户显式点击时调用，先预览再应用：
  - 快速记「AI 解析」
  - 任务抽屉「AI 拆解子任务」
  - 复盘弹窗「AI 润色草稿」

### 账号、安全与数据治理
- 多用户与管理员后台；修改用户名 / 密码、TOTP 两步验证、Passkeys（WebAuthn，Web 与 Android 原生登录）。
- 设备令牌管理、自助注销账号、管理员操作与敏感操作审计日志（保留最近 5000 条）。
- JSON 全量导出 / 合并或覆盖导入、ICS 导出、自动备份与管理员只读备份校验。

## 技术栈与组成

| 部分 | 目录 | 技术 |
|---|---|---|
| 服务端 API | `apps/api` | Fastify 5 + `node:sqlite`，单进程、单文件 SQLite，无 ORM |
| Web 管理端 | `apps/web` | React 19 + Vite 7 + TypeScript，PWA |
| Android 客户端 | `apps/web/android` | 原生 Java + Android Views（无 WebView / 热更新）、WorkManager、前台服务、本地闹钟与桌面小部件 |
| Windows 客户端 | `apps/windows` | .NET 8 WinForms，托盘常驻 + Toast + 悬浮面板 + 完整主窗口 |
| 设计规格 | `docs/spec/` | 已锁版 v1.0（领域模型、循环与提醒、接口、界面、客户端、验收清单） |

## 快速开始

需要 **Node 24** + **pnpm 10**。

```powershell
pnpm install
pnpm seed          # 仅空库时执行：创建演示账号 etoe / etoe12345 与示例数据
pnpm dev           # API(3000) + Web(5177)
```

打开 <http://127.0.0.1:5177>，演示账号 **etoe / etoe12345**（也可在首次启动时自行创建账号）。

| 服务 | 地址 |
|---|---|
| Web | <http://127.0.0.1:5177> |
| API 健康检查 | <http://127.0.0.1:3000/api/v1/health> |
| 本地数据库 | `apps/api/data/app.db`（删除该目录即可重置） |

## 客户端构建与发布

### Windows

```powershell
cd apps/windows
dotnet build -c Release --nologo
dotnet run --project eToe.csproj -c Release --no-build -- --self-test   # 37 条自检断言
.\publish.ps1 -Mode framework    # dist\eToe.exe（需要 .NET 8 Desktop Runtime）
.\publish.ps1 -Mode standalone   # dist-standalone\eToe.exe（免运行时便携版）
```

当前版本 **2.3.0**；需要 .NET 8 SDK（含 Desktop Runtime）。支持可选的 `signtool` 代码签名参数，详见 `apps/windows/README.md`。

### Android

Android 为纯原生工程，**不依赖 WebView / Capacitor / Web 构建产物**。需要 **JDK 21** 与 Android SDK（`minSdk 24`、`compileSdk/targetSdk 36`）：

```powershell
cd apps/web/android
./gradlew assembleRelease        # Windows 下使用 .\gradlew.bat
```

发布签名材料（`keystore.properties`、`*.jks`）不入库，签名与发版流程见 [apps/web/android/SIGNING.md](apps/web/android/SIGNING.md) 与 [接手.md §3.4](接手.md)。当前发布版本 **2.1.0（versionCode 24）**；发布新 APK 后需同步更新服务器 `/opt/etoe/apk/android-update.json`。

## 发布物

| 端 | 下载 |
|---|---|
| Android APK（release 签名，v2.1.0） | <https://etoe.pidexe.eu.org/download/etoe-release.apk> |
| Android 更新元数据 | <https://etoe.pidexe.eu.org/download/android-update.json> |
| Windows 客户端（v2.3.0，标准版需要 .NET 8 Desktop Runtime） | <https://etoe.pidexe.eu.org/download/eToe.exe> |
| Windows 便携版（免运行时） | <https://etoe.pidexe.eu.org/download/eToe-standalone.exe> |

## 目录结构

```
apps/
  api/                 Fastify + node:sqlite 服务端（路由、实例生成、实时通道、备份）
  web/                 React + Vite 前端；android/ 是原生 Android 工程
  windows/             .NET 8 托盘客户端与完整主窗口
docs/
  spec/                锁版设计规格与决策记录（DR-01…DR-16）
  设计文档.md          架构取舍
  运维.md              备份 / 校验 / 恢复 / 日志
  screens/             界面截图
deploy/                部署说明、Caddyfile、host-caddy-site.caddy、.env.example
tools/                 verify-backup.mjs、ws-check.mjs、conflict-check.mjs、make-logo.py
tests/                 API 回归测试
docker-compose.yml           干净机器（自带 Caddy，占 80/443）
docker-compose.hostproxy.yml 宿主机已有 Caddy 时使用（线上采用）
接手.md                交接与部署手册（必读）
LICENSE                GNU General Public License v3.0
凭据.md                本机凭据（gitignore，不随仓库发布）
```

## 测试与 CI

```powershell
pnpm --filter api typecheck
pnpm --filter web test          # Web 单元测试
pnpm --filter web test:e2e      # Playwright（需要 Chrome）
pnpm --filter web build
pnpm test                       # API 回归测试：临时数据库 + 随机端口
```

Windows 自检：

```powershell
dotnet build apps/windows/eToe.csproj -c Release --nologo
dotnet run --project apps/windows/eToe.csproj -c Release --no-build -- --self-test
```

[.github/workflows/ci.yml](.github/workflows/ci.yml) 在每次推送到 `master` 时运行 API 类型检查、Web 单测与构建、Web E2E、API 回归测试，以及 Windows 构建与自检。

## 文档导航

| 文档 | 内容 |
|---|---|
| [接手.md](接手.md) | **接手先看**：线上环境、部署与发布、架构、提醒语义、排障、限制与后续 |
| [docs/运维.md](docs/运维.md) | 备份周期、校验脚本、恢复步骤、日志 |
| [docs/spec/README.md](docs/spec/README.md) | 锁版规格索引与决策表（DR-01…DR-16） |
| [docs/设计文档.md](docs/设计文档.md) | 为什么这么设计（架构取舍、省电论证） |
| [deploy/README.md](deploy/README.md) | 首次部署与拓扑 |
| [apps/web/android/SIGNING.md](apps/web/android/SIGNING.md) | Android 签名密钥与证书指纹 |
| [apps/windows/README.md](apps/windows/README.md) | Windows 客户端构建、功能与预览 |
| [docs/screens/](docs/screens/) | 界面截图 |

## 已知限制

- 多端实时依赖 Android 前台常驻服务；Android 无 WebView / 热更新，功能更新需发布新 APK 并同步更新更新元数据。
- Windows 客户端尚未代码签名（需要 OV / EV 证书），首次运行可能触发 SmartScreen 提示。
- 邮件提醒 / 复盘邮件需要 SMTP 配置；异地备份需要目标存储与凭据；备份与数据库同盘，尚无异地副本。
- 单机 SQLite 部署；共享清单与 AI 界面目前在 Web 端使用，CalDAV 写入与管理后台的高级操作也在 Web 端完成。
- 完整清单与理由见 [接手.md §7](接手.md#7-已知限制与后续未做的事)。

## 开发小技巧

- 重置本地数据：停掉 API → 删除 `apps/api/data/` → `pnpm seed`。
- 只跑后端 `pnpm dev:api` / 只跑前端 `pnpm dev:web`。
- 仅开发环境：`/?u=账号&p=密码` 自动登录（生产构建会剔除）；`&demo=settings|admin|stats|...` 切换演示状态，方便截图。

## 许可证

本项目以 **GNU General Public License v3.0（GPL-3.0-only）** 开源，完整许可证文本见 [LICENSE](LICENSE)。

- 你可以按 GPLv3 条款自由使用、研究、修改与分发本项目。
- 分发本项目或其修改版本时，需要保留版权与许可声明，并按 GPLv3 要求向接收者提供对应源代码。
- 本项目不提供任何担保，详见许可证正文。
- 第三方依赖（如 React、Fastify、AndroidX 等）分别遵循其各自的许可证；Android App 内「设置 → 关于 → 开源许可」列出了移动端使用的主要开源组件。

Copyright (C) 2026 eToe contributors
