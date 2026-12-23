# apps/web — Web 管理端

React 19 + Vite 7 + TypeScript。运行方式、演示账号、功能说明见根目录 [README](../../README.md)；部署与交接见 [接手.md](../../接手.md)。

## 结构

```
src/
├─ App.tsx              布局、路由、设置、管理入口与各页面组装
├─ store.tsx            全应用状态：认证、同步、乐观更新、离线队列、实时通道
├─ styles.css           暖白纸感 + 墨绿强调；含浅色/深色主题覆盖
├─ lib/
│  ├─ api.ts            接口封装与类型
│  ├─ quickparse.ts     快速记自然语言解析
│  ├─ recurrence.ts     循环与提醒展示
│  ├─ date.ts           日期与 IANA 时区工具
│  ├─ theme.ts          主题偏好（system / light / dark）
│  ├─ outbox.ts         离线操作队列
│  ├─ offlineTask.ts    离线任务合成与映射
│  ├─ offlineBlocks.ts  离线时间块缓存与映射
│  ├─ savedView.ts      保存视图筛选
│  └─ focusBus.ts       专注计时事件总线
├─ components/          任务、日历、收集箱、规划、复盘、共享清单、AI、设置等组件
└─ lib/logic.test.ts    Vitest 单元测试
```

## 常用命令

```powershell
pnpm --filter web dev          # 本地开发（127.0.0.1:5177）
pnpm --filter web test         # Vitest 单元测试
pnpm --filter web test:e2e     # Playwright E2E（Chrome）
pnpm --filter web build        # 类型检查 + 构建 + web-bundle
```

## 相关工程

- `android/`：原生 Android 工程（Java + Android Views，无 WebView / Capacitor 运行依赖）。
- `public/`：PWA manifest、Service Worker 与图标。
- `e2e/`：Playwright 端到端测试与测试服务器。

## 许可证

本项目以 GNU GPL v3（`GPL-3.0-only`）开源，完整许可证见仓库根目录 [LICENSE](../../LICENSE)。
