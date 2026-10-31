# apps/windows — Windows 托盘客户端

只做三件事：**常驻托盘、定时同步、弹 Toast**。任务管理仍在浏览器里做。

## 为什么是 .NET 8 而不是 Tauri

规格里两个方案是等价的（`docs/spec/05` §2）。实际选 .NET 的原因：

- 这台机器有 .NET 8 SDK，没有 Rust 工具链（装一套约 1 GB）
- Windows 端不需要复杂界面，React 复用带来的收益很小
- 单文件发布 22 MB，托盘常驻内存约 25 MB

如果以后要复用 Web 界面，再换 Tauri 也不影响服务端。

## 构建

```powershell
cd apps/windows
dotnet publish -c Release -r win-x64 --self-contained false /p:PublishSingleFile=true -o dist
# → dist/eToe.exe
```

需要 **.NET 8 Desktop Runtime**（装了 SDK 就有了）。如果目标机器没有，改用
`--self-contained true` 发布，体积约 70 MB。

## 运行

双击 `eToe.exe` → 第一次弹登录框（服务器已预填 `https://etoe.pidexe.eu.org`）→
登录后缩到托盘。常见操作：

| 操作 | 效果 |
|---|---|
| 双击托盘图标 | 用浏览器打开今日页 |
| 右键 → 立即同步 | 立刻拉一次计划 |
| 右键 → 开机自启 | 写 `HKCU\...\Run` |
| 右键 → 退出 | 关掉 |

## 行为

- 每 **30 秒**检查一次到点项，每 **15 分钟**同步一次 `/plan`
- 到点弹 Toast，带「完成 / 10 分钟后」两个按钮；点按钮会启动一个短进程直接调接口，不打开界面
- 睡眠唤醒后先同步再补发；一次错过多条时**合并成一条**，不连环弹
- 登录态失效（401）会清掉令牌并提示重新登录

## 没做的

- 设置窗口（现在只有托盘菜单）
- 自定义提示音
- 代码签名 → 首次运行会有 SmartScreen 提示，点「更多信息 → 仍要运行」
