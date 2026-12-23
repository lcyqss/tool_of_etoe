# apps/windows — Windows 桌面客户端

.NET 8 WinForms 单文件程序：**托盘常驻 + Toast 提醒 + 悬浮快速面板 + 完整主窗口**。主窗口覆盖今日、日程/时间块、收集箱、目标、专注、统计与复盘、回收站、设置（备份导出/导入、API 令牌、出站 Webhook），日常任务管理不再必须打开浏览器。

## 为什么是 .NET 8 WinForms

- 目标机器/构建机已有 .NET 8 SDK，不需要额外装 Rust / WebView2 工具链
- 原生 WinForms + 自绘圆角控件（`UiKit.cs`）：暖白纸感 + 墨绿强调，与 Web/Android 同一套视觉语言
- 标准版单文件约 22 MB（依赖 .NET 8 Desktop Runtime）；免运行时便携版约 75 MB
- 托盘常驻时不创建主窗口；主窗口按需创建/关闭，关闭后仅隐藏，不退出托盘

## 构建与发布

```powershell
cd apps/windows
dotnet build -c Release -v q --nologo
dotnet publish -c Release -r win-x64 --self-contained false /p:PublishSingleFile=true -o dist
# → dist/eToe.exe（标准版，需要 .NET 8 Desktop Runtime）

dotnet publish -c Release -r win-x64 --self-contained true /p:PublishSingleFile=true /p:IncludeNativeLibrariesForSelfExtract=true /p:EnableCompressionInSingleFile=true -o dist-standalone
# → dist-standalone/eToe.exe（免运行时便携版）

# 或使用发布脚本（可附带 signtool 代码签名）
.\publish.ps1 -Mode framework
.\publish.ps1 -Mode standalone
```

需要 **.NET 8 SDK**（含 Desktop Runtime）。当前版本 `2.3.0`，支持 `--self-test` 自检（37 条断言）：

```powershell
dotnet run --project eToe.csproj -c Release --no-build -- --self-test
```

发布产物上传到生产服务器（宿主机 Caddy `/download/*` 映射 `/opt/etoe/apk/`）：

- `dist\eToe.exe` → `/opt/etoe/apk/eToe.exe`
- `dist-standalone\eToe.exe` → `/opt/etoe/apk/eToe-standalone.exe`

## 功能

### 主窗口（双击托盘图标 / 托盘菜单「打开主窗口」）

左侧栏：工作台（今日、日程、收集箱）、组织（保存视图、模板、项目与标签）、回顾（目标、专注、统计与复盘）、数据（回收站、设置）；顶栏搜索框 + 右上角「＋ 快速记一条」「新建任务」「刷新」；底部「打开网页版」。

- **今日**：日期/完成度概览、开始专注、统计与复盘入口；逾期 / 今天 / 已完成分组列表；点圆圈完成/恢复，点行编辑任务，行尾 `⋯` 菜单（编辑任务、打开收集箱、在浏览器打开网页版）。
- **日程**：未来 7 天日期条 + 新建时间块；时间块列表（点击编辑/删除）；当日任务列表；外部日历只读事件（点击查看详情）；「待安排任务」按项目/预计时长/高优先级列出，点「安排」按任务标题、时间与预计时长预填时间块。
- **保存视图**：把常用筛选保存为视图（关键词、项目、标签、最低优先级、状态、截止日期、排序与升降序），一键查看匹配任务，可新建/编辑/删除。
- **模板**：列出模板与摘要，支持「使用」按今天创建任务、「用任务覆盖」、改名、删除，以及从现有任务新建模板。
- **项目与标签**：新建/编辑/删除项目（名称与颜色）；标签列表支持查看相关任务、重命名与批量删除。
- **全局搜索**：顶栏搜索框按 Enter 调用 `/search`，展示匹配任务与历史实例，点击结果打开任务编辑器。
- **收集箱**：顶部速记输入（占位提示与 `Ctrl+Enter` 保存），下方速记列表可编辑、一键按快记语法转为任务、删除。
- **目标**：新建/编辑目标（当前进度、目标值、单位、截止日期、备注），卡片上 `−1` / `+1`、完成 / 重新开始、编辑、删除进回收站。
- **专注**：番茄钟（25 / 45 / 60 分钟）与正计时；可关联未归档任务；开始 / 暂停 / 继续 / 完成并记录 / 重置；页面离开后计时继续；下方列出今日专注记录与汇总。
- **统计与复盘**：7 / 14 / 30 / 90 天切换；6 张指标卡（连续完成、累计完成、按时率、专注时长、本周对比上周、当前任务）；每日完成柱状图（浅色应做 + 深色完成，含基线、空白日刻度与首尾日期）；周期复盘 Markdown 报告，可一键复制。
- **回收站**：按任务/项目/目标/时间块/速记分组列出，支持恢复、彻底删除、输入确认清空回收站。
- **设置**：账号与客户端信息、提醒与策略设置弹窗、打开网页版、退出登录；数据与备份（导出 JSON 备份、合并导入、覆盖导入）；API 令牌（API / Webhook 回调令牌，生成后仅明文展示一次并可复制）；出站 Webhook（新增、发送测试、删除）；管理外部日历订阅（新增、编辑、刷新单个/全部、启停、删除）。

### 任务编辑器（新建 / 编辑）

标题、项目、优先级、计划日期、全天提醒时刻、计划时间、截止日期、循环规则（不循环 / 每天 / 每 N 天 / 每周几 / 每月几号 + 结束日期）、提醒提前量（不提醒 / 到点 / 提前 5/10/30 分 / 1/2 小时，最多 5 档）与每天最多提醒次数、标签、备注、检查清单、子任务；编辑已有任务时可暂停（可暂停到指定日期）/ 恢复、归档进回收站。保存带 `If-Match` 版本校验。

### 托盘常驻与悬浮面板

- 每 30 秒检查到点项，每 15 分钟同步一次；WebSocket 实时通道（收件箱速记、任务完成等立即刷新）
- 到点 Toast 通知带「完成 / 推迟」等操作按钮；支持提醒提前量、逾期催促、早间汇总 / 晚间复盘、免打扰、全局静默（多端提醒路由/设备认领）
- 悬浮面板「今天 / 收集箱」两页：完成、快记、编辑任务、仅改这一次（日期/时间或跳过）、删除进回收站、速记编辑/转任务/删除；点任务行编辑走新任务编辑器
- 托盘右键菜单：打开主窗口、在浏览器打开今日、快速添加、静默模式、立即同步、设置、重新登录、开机自启、悬停显示面板、退出
- 全局热键 `Ctrl+Alt+N` 打开快速记一条（自然语言解析日期/时间/项目/标签/优先级/循环/提醒/预计时长，也可直接记到收集箱）
- 设置窗口：提醒 / 账号与提醒策略 / 连接与启动 / 帮助与更新 四个分组

## 开发预览与冒烟测试

```powershell
# 主窗口今日页（假数据）
eToe.exe --main-preview out.png
# 编辑器 / 登录 / 快速添加
eToe.exe --editor-preview editor.png
# 旧版托盘面板 / 设置 / 旧编辑窗预览
eToe.exe --panel-preview panel.png
eToe.exe --settings-preview settings.png
eToe.exe --task-edit-preview task-edit.png
eToe.exe --instance-edit-preview instance-edit.png
```

带真实账号遍历主窗口全部 8 个页面并在屏幕捕获截图（仅开发用，token 走环境变量）：

```powershell
$env:ETOE_SMOKE_TOKEN = "<device token>"
eToe.exe --main-smoke .smoke-win
```

## 已知限制

- 未做代码签名（需 OV/EV 证书）：首次运行会有 SmartScreen 提示，点「更多信息 → 仍要运行」即可
- 外部日历订阅、CalDAV 写入、保存视图/模板的高级编辑与管理后台仍在网页版；Windows 已覆盖外部日历订阅管理、只读事件、视图新建/编辑/查看、模板使用/覆盖/改名/删除与项目标签管理。
- 任务编辑日期/时间选择沿用原生 DateTimePicker 外观（其余控件已统一为自绘圆角风格）
- 邮件提醒 / 复盘邮件、异地备份待配置 SMTP 与目标存储
- 本项目以 GNU GPL v3（`GPL-3.0-only`）开源，完整许可证见仓库根目录 `LICENSE`
