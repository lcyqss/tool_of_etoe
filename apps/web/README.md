# apps/web

React 管理端。运行方式、演示账号、已打通的功能见根目录 [README](../../README.md)。

## 结构

```
src/
├─ App.tsx            路由/布局：今日、项目、标签、归档、设置 + 抽屉/浮层
├─ store.tsx          全应用状态：认证、加载、乐观更新、Toast
├─ lib/api.ts         接口封装 + 字段适配（rrule ↔ Repeat、实例）
├─ lib/recurrence.ts  纯展示逻辑：下次时间、今日分组、逾期判定
├─ lib/date.ts        日期与时区
├─ lib/quickparse.ts  快速添加的自然语言解析
└─ components/        Auth / TaskRow / TaskDrawer / QuickAdd / NotifyPreview / Toast
```

## 和规格的对应

| 界面 | 规格 |
|---|---|
| 今日三组 + 逾期待处理卡片 | `docs/spec/04` §3.3 |
| 任务抽屉字段与「今天/明天生效」 | `docs/spec/04` §3.5 |
| 通知三按钮样式 | `docs/spec/02` §3、`docs/spec/04` §4.4 |
| 手机端布局 | `docs/spec/04` §4 |

改界面之前先改规格，再改这里。
