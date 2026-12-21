import { test, expect } from "@playwright/test";
import { createServer } from "node:http";

test("核心日常流程：初始化 → 快记 → 单次改期 → 完成 → 搜索 → 回顾", async ({ page }) => {
  // 1. 首次初始化管理员
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "先建个账号" })).toBeVisible();
  const authInputs = page.locator(".auth-card input");
  await authInputs.nth(0).fill("e2eadmin");
  await authInputs.nth(1).fill("password123");
  await authInputs.nth(2).fill("password123");
  await page.locator(".auth-card button[type=submit]").click();
  await expect(page.locator(".sidebar")).toBeVisible();
  const dateKeys = await page.evaluate(() => {
    const fmt = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const now = new Date();
    const offset = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
    return {
      today: fmt(now),
      tomorrow: fmt(offset(1)),
      day2: fmt(offset(2)),
      day5: fmt(offset(5)),
      yesterday: fmt(offset(-1)),
    };
  });

  // 2. 收集箱：速记一条，再一键转为任务；快记弹窗也可直接「记到收集箱」
  await page.locator(".sidebar .nav", { hasText: "收集箱" }).click();
  await expect(page.locator(".inbox-capture")).toBeVisible();
  await page.locator(".inbox-capture textarea").fill("收件箱速记测试");
  await page.locator(".inbox-capture button", { hasText: "记下" }).click();
  const inboxItem = page.locator(".inbox-item", { hasText: "收件箱速记测试" });
  await expect(inboxItem).toBeVisible();
  await inboxItem.getByRole("button", { name: "转为任务" }).click();
  await expect(inboxItem).toBeHidden();
  await expect(page.locator(".line-title", { hasText: "收件箱速记测试" })).toBeVisible();
  await page.locator(".quick-btn").click();
  await page.locator(".quick input").fill("快记收集箱测试");
  await page.getByRole("button", { name: "记到收集箱" }).click();
  await expect(page.locator(".quick")).toBeHidden();
  const quickInboxItem = page.locator(".inbox-item", { hasText: "快记收集箱测试" });
  await expect(quickInboxItem).toBeVisible();
  await quickInboxItem.getByRole("button", { name: "删除" }).click();
  await expect(quickInboxItem).toBeHidden();

  // 3. 顶栏可见「快记」：创建明天的任务
  await page.locator(".quick-btn").click();
  await expect(page.locator(".quick")).toBeVisible();
  await page.locator(".quick input").fill("明天 9点 测试任务 #工作 90分钟");
  await expect(page.locator(".quick")).toContainText("预计 1 小时 30 分钟");
  await page.locator(".quick input").press("Enter");
  await expect(page.locator(".quick")).toBeHidden();

  // 3. 今日页「接下来 7 天」标签能看到明天任务（含预计时长）
  await page.locator(".sidebar .nav", { hasText: "今日" }).click();
  await page.locator(".page-tabs button", { hasText: "接下来 7 天" }).click();
  await expect(page.locator(".row-title", { hasText: "测试任务" })).toBeVisible();
  await expect(page.locator('.row:has-text("测试任务")')).toContainText("预计 1 小时 30 分钟");

  // 4. 行尾操作菜单 →「改期（只改这一次）」，改到今天
  await page.locator('.row:has-text("测试任务") button[aria-label="更多操作"]').click();
  await expect(page.locator(".row-menu")).toBeVisible();
  await page.locator(".row-menu").getByRole("menuitem", { name: "改期（只改这一次）" }).click();
  await expect(page.getByRole("heading", { name: "仅改这一次" })).toBeVisible();
  await page.getByRole("button", { name: "改到今天" }).click();
  await expect(page.getByRole("heading", { name: "仅改这一次" })).toBeHidden();

  // 5. 今日页出现该任务，再快速添加一条今天的任务并勾选完成
  await page.locator(".sidebar .nav", { hasText: "今日" }).click();
  await expect(page.locator(".row-title", { hasText: "测试任务" })).toBeVisible();
  // 5.0 任务版本历史：改标题并设置截止日期后查看历史与恢复旧版本
  await page.locator('.row:has-text("测试任务") .row-body').click();
  await expect(page.locator(".drawer")).toBeVisible();
  await expect(page.locator(".drawer .estimate-input")).toHaveValue("90");
  await page.locator(".drawer .field-due .chip", { hasText: "明天" }).click();
  await expect(page.locator(".drawer .due-input")).toHaveValue(dateKeys.tomorrow);
  await page.locator(".drawer .title-input").fill("测试任务-版本改");
  await page.locator(".drawer-foot button.primary").click();
  await expect(page.locator(".drawer")).toBeHidden({ timeout: 10_000 });
  await expect(page.locator(".row-title", { hasText: "测试任务-版本改" })).toBeVisible();
  await expect(page.locator('.row:has-text("测试任务-版本改")')).toContainText("明天截止");
  await page.locator('.row:has-text("测试任务-版本改") .row-body').click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.getByRole("button", { name: /更多选项/ }).click();
  await page.getByRole("button", { name: "查看历史版本" }).click();
  await expect(page.locator(".task-history-list")).toBeVisible();
  await expect(page.locator(".task-revision", { hasText: "修改：标题、截止日期" })).toBeVisible();
  // 找到非“当前”的初始版本并二次确认恢复
  const initialRevision = page.locator(".task-revision").filter({ hasNotText: "当前" }).last();
  await expect(initialRevision).toContainText("测试任务");
  await initialRevision.getByRole("button", { name: "恢复" }).click();
  await expect(initialRevision.getByRole("button", { name: "确认恢复？" })).toBeVisible();
  await initialRevision.getByRole("button", { name: "确认恢复？" }).click();
  await expect(page.locator(".drawer")).toBeHidden({ timeout: 10_000 });
  await expect(page.locator(".row-title", { hasText: "测试任务" })).toBeVisible();
  await expect(page.locator(".row-title", { hasText: "测试任务-版本改" })).toBeHidden();
  await expect(page.locator('.row:has-text("测试任务")')).not.toContainText("明天截止");
  await page.keyboard.press("Control+K");
  await expect(page.locator(".quick")).toBeVisible();
  await page.locator(".quick input").fill("今天 10点 今日任务");
  await page.locator(".quick input").press("Enter");
  const todayRow = page.locator('.row:has-text("今日任务")');
  await expect(todayRow).toBeVisible();
  await todayRow.locator("button.circle").click();
  await expect(todayRow).toHaveClass(/is-done/);

  // 5.1 日历视图：月/周切换、拖拽待办到另一天完成单次改期
  await page.locator(".sidebar .nav", { hasText: "日历" }).click();
  await expect(page.locator(".cal-grid")).toBeVisible();
  await page.locator(".cal-mode button", { hasText: "周" }).click();
  await expect(page.locator(".cal-grid-week")).toBeVisible();
  const calChip = page.locator('.cal-item:has-text("收件箱速记测试")');
  await expect(calChip).toBeVisible();
  await calChip.dragTo(page.locator(`.cal-cell[data-date="${dateKeys.tomorrow}"]`));
  await expect(
    page.locator(`.cal-cell[data-date="${dateKeys.tomorrow}"] .cal-item`, { hasText: "收件箱速记测试" }),
  ).toBeVisible();
  // 通过「⋯」打开精确改期弹窗，再取消回到日历
  await page
    .locator(`.cal-cell[data-date="${dateKeys.tomorrow}"] .cal-item`, { hasText: "收件箱速记测试" })
    .locator("button.cal-more")
    .click();
  await expect(page.getByRole("heading", { name: "仅改这一次" })).toBeVisible();
  await page.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("heading", { name: "仅改这一次" })).toBeHidden();

  // 5.2 日历时间块：新建后显示在日历上；显示时长并可用快捷按钮设置结束时间
  await page.getByRole("button", { name: "新建时间块" }).click();
  await expect(page.locator(".block-dialog")).toBeVisible();
  await page.locator(".block-dialog input").nth(0).fill("团队周会");
  await expect(page.locator(".block-dialog .block-duration")).toContainText("1 小时");
  await page.locator(".block-dialog .block-duration-presets .chip", { hasText: "2 小时" }).click();
  await expect(page.locator('.block-dialog input[aria-label="结束时间"]')).toHaveValue("11:00");
  await expect(page.locator(".block-dialog .block-duration")).toContainText("2 小时");
  await page.getByRole("button", { name: "创建时间块" }).click();
  await expect(page.locator(".block-dialog")).toBeHidden();
  await expect(page.locator('.cal-item.cal-block:has-text("团队周会")')).toBeVisible();

  // 5.3 时间块增强：跨午夜 23:00–01:00 拆到两天显示；拖拽时间块整体移动到另一天
  await page.getByRole("button", { name: "新建时间块" }).click();
  await expect(page.locator(".block-dialog")).toBeVisible();
  await page.locator(".block-dialog input").nth(0).fill("跨夜发布");
  await page.locator('.block-dialog input[aria-label="开始时间"]').fill("23:00");
  await page.locator('.block-dialog input[aria-label="结束时间"]').fill("01:00");
  await expect(page.locator(".block-dialog")).toContainText("次日 01:00");
  await page.getByRole("button", { name: "创建时间块" }).click();
  await expect(page.locator(".block-dialog")).toBeHidden();
  await expect(page.locator('.cal-item.cal-block:has-text("跨夜发布")')).toHaveCount(2);
  await expect(
    page.locator(`.cal-cell[data-date="${dateKeys.today}"] .cal-item.cal-block`, { hasText: "跨夜发布" }),
  ).toContainText("23:00–24:00");
  await expect(
    page.locator(`.cal-cell[data-date="${dateKeys.tomorrow}"] .cal-item.cal-block`, { hasText: "跨夜发布" }),
  ).toContainText("00:00–01:00");
  const teamBlock = page.locator(`.cal-cell[data-date="${dateKeys.today}"] .cal-item.cal-block`, {
    hasText: "团队周会",
  });
  await expect(teamBlock).toBeVisible();
  await teamBlock.dragTo(page.locator(`.cal-cell[data-date="${dateKeys.tomorrow}"]`));
  await expect(
    page.locator(`.cal-cell[data-date="${dateKeys.tomorrow}"] .cal-item.cal-block`, { hasText: "团队周会" }),
  ).toBeVisible();
  await expect(
    page.locator(`.cal-cell[data-date="${dateKeys.today}"] .cal-item.cal-block`, { hasText: "团队周会" }),
  ).toHaveCount(0);

  // 5.4 日视图时间轴：待安排任务拖到小时格生成关联时间块，时间块可再拖到另一小时
  await expect(page.locator(".cal-plan")).toBeVisible();
  await page.locator(".cal-mode button", { hasText: "日" }).click();
  await expect(page.locator(".day-timeline")).toBeVisible();
  const planItem = page.locator('.cal-plan-item:has-text("收件箱速记测试")');
  await expect(planItem).toBeVisible();
  await planItem.dragTo(page.locator('.tl-hour[data-hour="11"]'));
  const scheduledBlock = page.locator(".tl-block", { hasText: "收件箱速记测试" });
  await expect(scheduledBlock).toBeVisible({ timeout: 10_000 });
  await expect(scheduledBlock).toContainText("任务");
  await expect(scheduledBlock).toContainText("11:00–12:00");
  await expect(page.locator('.cal-plan-item:has-text("收件箱速记测试")')).toHaveCount(0);
  await scheduledBlock.dragTo(page.locator('.tl-hour[data-hour="13"]'));
  await expect(page.locator(".tl-block", { hasText: "收件箱速记测试" })).toContainText("13:00–14:00", {
    timeout: 10_000,
  });
  await page.locator(".tl-block-main", { hasText: "收件箱速记测试" }).click();
  await expect(page.locator(".block-dialog")).toBeVisible();
  await expect(page.locator(".block-dialog select").last()).not.toHaveValue("");
  await page.getByRole("button", { name: "取消" }).click();
  await expect(page.locator(".block-dialog")).toBeHidden();
  await page.locator(".cal-mode button", { hasText: "周" }).click();

  // 5.4.1 触控排期：待安排任务点「安排」选时间；日视图点空白小时格新建时间块并快捷增减 30 分钟
  await page.locator(".quick-btn").click();
  await page.locator(".quick input").fill("今天 18点 触控排期任务");
  await page.locator(".quick input").press("Enter");
  await expect(page.locator(".quick")).toBeHidden();
  await page.locator(".cal-mode button", { hasText: "日" }).click();
  await expect(page.locator(".day-timeline")).toBeVisible();
  const touchPlanItem = page.locator('.cal-plan-item:has-text("触控排期任务")');
  await expect(touchPlanItem).toBeVisible();
  await touchPlanItem.getByRole("button", { name: "安排" }).click();
  const scheduleDialog = page.locator(".schedule-task-dialog");
  await expect(scheduleDialog).toBeVisible();
  await expect(scheduleDialog.locator('input[aria-label="安排开始时间"]')).toHaveValue("18:00");
  await scheduleDialog.getByRole("button", { name: "安排到日历" }).click();
  await expect(scheduleDialog).toBeHidden();
  const touchBlock = page.locator(".tl-block", { hasText: "触控排期任务" });
  await expect(touchBlock).toBeVisible({ timeout: 10_000 });
  await expect(touchBlock).toContainText("18:00–19:00");
  await expect(touchBlock).toContainText("任务");
  await expect(page.locator('.cal-plan-item:has-text("触控排期任务")')).toHaveCount(0);
  await page.locator('.tl-hour[data-hour="20"]').click();
  await expect(page.locator(".block-dialog")).toBeVisible();
  await expect(page.locator('.block-dialog input[aria-label="开始时间"]')).toHaveValue("20:00");
  await expect(page.locator('.block-dialog input[aria-label="结束时间"]')).toHaveValue("21:00");
  await page.locator(".block-dialog").getByRole("button", { name: "延长 30 分钟" }).click();
  await expect(page.locator('.block-dialog input[aria-label="结束时间"]')).toHaveValue("21:30");
  await page.locator(".block-dialog").getByRole("button", { name: "缩短 30 分钟" }).click();
  await expect(page.locator('.block-dialog input[aria-label="结束时间"]')).toHaveValue("21:00");
  await page.locator(".block-dialog").getByRole("button", { name: "取消" }).click();
  await expect(page.locator(".block-dialog")).toBeHidden();

  // 5.5 截止日期与保存的筛选视图：任务抽屉设置截止日期/优先级，保存视图并展示匹配任务
  await page.locator(".quick-btn").click();
  await page.locator(".quick input").fill("今天 15点 截止视图任务");
  await page.locator(".quick input").press("Enter");
  await expect(page.locator(".quick")).toBeHidden();
  await page.locator(".quick-btn").click();
  await page.locator(".quick input").fill("今天 16点 普通任务");
  await page.locator(".quick input").press("Enter");
  await expect(page.locator(".quick")).toBeHidden();
  await page.locator(".sidebar .nav", { hasText: "今日" }).click();
  const dueViewRow = page.locator('.row:has-text("截止视图任务")');
  await expect(dueViewRow).toBeVisible();
  await dueViewRow.locator(".row-body").click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.locator(".drawer .field-due .chip", { hasText: "今天" }).click();
  await expect(page.locator(".drawer .due-input")).toHaveValue(dateKeys.today);
  await page.locator(".drawer .field-priority .seg button", { hasText: "高" }).click();
  await page.locator(".drawer-foot button.primary").click();
  await expect(page.locator(".drawer")).toBeHidden({ timeout: 10_000 });
  await expect(dueViewRow).toContainText("今天截止");
  await dueViewRow.locator(".row-body").click();
  await expect(page.locator(".drawer .due-input")).toHaveValue(dateKeys.today);
  await page.locator('.drawer-head button[aria-label="关闭"]').click();
  await expect(page.locator(".drawer")).toBeHidden();

  await page.locator('.sidebar button[aria-label="新建视图"]').click();
  await expect(page.locator(".view-dialog")).toBeVisible();
  await page.locator(".view-dialog input").nth(0).fill("高优截止");
  const viewSelects = page.locator(".view-dialog select");
  await viewSelects.nth(1).selectOption("2");
  await viewSelects.nth(3).selectOption("today");
  await viewSelects.nth(4).selectOption("priority");
  await expect(page.locator(".view-dialog .view-icon-chips .chip", { hasText: "🔥" })).toBeVisible();
  await page.locator(".view-dialog .view-icon-chips .chip", { hasText: "🔥" }).click();
  await page.getByRole("button", { name: "创建视图" }).click();
  await expect(page.locator(".view-dialog")).toBeHidden();
  const savedPage = page.locator(".saved-view-page");
  await expect(savedPage).toBeVisible();
  await expect(savedPage.locator(".saved-view-title")).toContainText("高优截止");
  await expect(savedPage).toContainText("高优先级");
  await expect(savedPage).toContainText("今天截止");
  await expect(savedPage.locator(".list-count")).toContainText("匹配 1 个任务");
  await expect(savedPage.locator(".line-title", { hasText: "截止视图任务" })).toBeVisible();
  await expect(savedPage.locator(".line-title", { hasText: "普通任务" })).toHaveCount(0);
  // 编辑视图筛选：增加关键词后仍匹配
  await savedPage.getByRole("button", { name: "编辑筛选" }).click();
  await expect(page.locator(".view-dialog")).toBeVisible();
  await page.locator(".view-dialog input").nth(1).fill("截止视图");
  await page.getByRole("button", { name: "保存修改" }).click();
  await expect(page.locator(".view-dialog")).toBeHidden();
  await expect(savedPage).toContainText("关键词「截止视图」");
  await expect(savedPage.locator(".list-count")).toContainText("匹配 1 个任务");
  // 命令面板也能跳转到保存的视图
  await page.keyboard.press("Control+P");
  await page.locator(".palette-input input").fill("高优截止");
  await expect(page.locator(".palette-item", { hasText: "高优截止" }).first()).toBeVisible();
  await page.locator(".palette-input input").press("Escape");
  await expect(page.locator(".palette")).toBeHidden();

  // 5.6 每日规划 / 日终收尾 + 专注联动：选重点 → 自动开番茄钟并完成任务 → 移到明天 → 完成收尾/重开
  await page.locator(".sidebar .nav", { hasText: "今日" }).click();
  const ritualBanner = page.locator(".ritual-banner");
  await expect(ritualBanner).toBeVisible();
  await ritualBanner.getByRole("button", { name: "早间规划" }).click();
  const ritual = page.locator(".ritual-modal");
  await expect(ritual).toBeVisible();
  await expect(ritual.locator(".ritual-tabs button", { hasText: "早间规划" })).toHaveClass(/on/);
  await expect(ritual.locator(".ritual-capacity")).toBeVisible();
  await expect(ritual.locator(".ritual-capacity")).toContainText("今日容量");
  await expect(ritual.locator(".ritual-capacity")).toContainText("可用 8 小时");
  await expect(ritual.locator(".ritual-capacity")).toContainText("时间块已排");
  await ritual.locator(".ritual-candidate", { hasText: "截止视图任务" }).click();
  await ritual.locator(".ritual-candidate", { hasText: "普通任务" }).click();
  await expect(ritual.locator(".ritual-focus-item")).toHaveCount(2);
  await expect(ritual.locator(".ritual-focus-item", { hasText: "截止视图任务" })).toContainText("预计");
  await expect(ritual.locator(".ritual-stat", { hasText: "今日重点" })).toContainText("2/3");
  await ritual.locator('textarea[aria-label="今日规划备注"]').fill("先完成高优截止任务，再处理普通任务");
  await ritual.getByRole("button", { name: "保存规划" }).click();
  await expect(ritual).toContainText("今日已规划");
  await page.locator('.ritual-modal button[aria-label="关闭规划"]').click();
  await expect(ritual).toBeHidden();
  await expect(ritualBanner).toContainText("今日已规划");
  await expect(ritualBanner).toContainText("截止视图任务");
  await expect(ritualBanner).toContainText("普通任务");

  await ritualBanner.getByRole("button", { name: "查看规划" }).click();
  await expect(ritual).toBeVisible();
  await ritual
    .locator(".ritual-focus-item", { hasText: "截止视图任务" })
    .getByRole("button", { name: "专注" })
    .click();
  await expect(ritual).toBeHidden();
  const focusModal = page.locator(".focus-modal");
  await expect(focusModal).toBeVisible();
  await expect(focusModal.locator(".focus-stage")).toContainText("番茄钟 · 25 分钟");
  await expect(focusModal.locator(".focus-stage")).toContainText("截止视图任务");
  await focusModal.getByRole("button", { name: "完成任务" }).click();
  await expect(focusModal.locator(".focus-complete-task")).toHaveCount(0);
  await page.waitForTimeout(1200);
  await page.getByRole("button", { name: "结束并记录" }).click();
  await expect(focusModal.locator(".focus-today")).toContainText("1 次", { timeout: 10_000 });
  await expect(focusModal.locator(".focus-today")).toContainText("截止视图任务");
  await focusModal.locator('button[aria-label="关闭专注"]').click();
  await expect(focusModal).toBeHidden();

  await ritualBanner.getByRole("button", { name: "日终收尾" }).click();
  await expect(ritual).toBeVisible();
  await ritual.locator(".ritual-tabs button", { hasText: "日终收尾" }).click();
  await expect(ritual.locator(".ritual-closed-banner")).toHaveCount(0);
  await expect(ritual.locator(".ritual-stat", { hasText: "今日已完成" })).not.toContainText("0");
  await expect(ritual.locator(".ritual-unfinished-row", { hasText: "截止视图任务" })).toHaveCount(0);
  const normalUnfinished = ritual.locator(".ritual-unfinished-row", { hasText: "普通任务" });
  await expect(normalUnfinished).toBeVisible();
  await normalUnfinished.getByRole("button", { name: "移到明天" }).click();
  await expect(normalUnfinished).toHaveCount(0, { timeout: 10_000 });
  const carryoverCard = ritual.locator(".ritual-carryover");
  await expect(carryoverCard).toBeVisible();
  await expect(carryoverCard).toContainText("普通任务");
  await carryoverCard.getByRole("button", { name: "延续到明日重点" }).click();
  await expect(page.getByRole("status")).toContainText("延续到明天", { timeout: 10_000 });
  await ritual
    .locator('textarea[aria-label="日终收尾备注"]')
    .fill("今天完成高优截止任务，普通任务移到明天");
  await ritual.getByRole("button", { name: "完成今日收尾" }).click();
  await expect(ritual.locator(".ritual-closed-banner")).toBeVisible();
  await expect(ritual).toContainText("今天的收尾已完成");
  await ritual
    .locator('textarea[aria-label="日终收尾备注"]')
    .fill("今天完成高优截止任务，普通任务移到明天，晚上复盘完毕");
  await ritual.getByRole("button", { name: "保存备注" }).click();
  await expect(ritual.locator(".ritual-closed-banner")).toBeVisible();
  await ritual.getByRole("button", { name: "重新打开今日" }).click();
  await expect(ritual.locator(".ritual-closed-banner")).toHaveCount(0);
  await ritual.getByRole("button", { name: "完成今日收尾" }).click();
  await expect(ritual.locator(".ritual-closed-banner")).toBeVisible();
  await page.locator('.ritual-modal button[aria-label="关闭规划"]').click();
  await expect(ritual).toBeHidden();
  await expect(ritualBanner).toContainText("今日已收尾");
  await page.locator(".page-tabs button", { hasText: "接下来 7 天" }).click();
  await expect(page.locator('.row:has-text("普通任务")')).toBeVisible();
  await page.locator(".page-tabs button", { hasText: "今天" }).click();

  // 5.7 子任务、存为模板、复制任务与从模板新建
  await page.locator(".quick-btn").click();
  await page.locator(".quick input").fill("今天 17点 模板子任务任务");
  await page.locator(".quick input").press("Enter");
  await expect(page.locator(".quick")).toBeHidden();
  const tplTaskRow = page.locator('.row:has-text("模板子任务任务")').first();
  await expect(tplTaskRow).toBeVisible();
  await tplTaskRow.locator(".row-body").click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.locator('.drawer input[aria-label="新子任务"]').fill("子步骤一");
  await page.getByRole("button", { name: "添加子任务" }).click();
  await page.locator('.drawer input[aria-label="新子任务"]').fill("子步骤二");
  await page.getByRole("button", { name: "添加子任务" }).click();
  await expect(page.locator(".drawer .subtask-item")).toHaveCount(2);
  await page.locator(".drawer .subtask-item input[type=checkbox]").nth(0).check();
  await page.locator(".drawer-foot button.primary").click();
  await expect(page.locator(".drawer")).toBeHidden({ timeout: 10_000 });
  const savedTplRow = page.locator('.row:has-text("模板子任务任务")').first();
  await expect(savedTplRow).toContainText("子任务 1/2");
  await savedTplRow.locator(".row-body").click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.locator(".drawer-foot").getByRole("button", { name: "存为模板" }).click();
  await expect(page.getByRole("status")).toContainText("已保存为模板");
  await page.locator(".drawer-foot").getByRole("button", { name: "复制", exact: true }).click();
  await expect(page.locator(".drawer")).toBeHidden({ timeout: 10_000 });
  const dupRow = page.locator('.row:has-text("模板子任务任务（副本）")');
  await expect(dupRow).toBeVisible();
  await expect(dupRow).toContainText("子任务 0/2");
  await page.locator(".template-btn").click();
  const templateDialog = page.locator(".template-dialog");
  await expect(templateDialog).toBeVisible();
  const templateRow = templateDialog.locator(".template-row", { hasText: "模板子任务任务" });
  await expect(templateRow).toContainText("子任务 2");
  await templateRow.getByRole("button", { name: "使用模板" }).click();
  await expect(templateDialog).toBeHidden();
  await expect(page.getByRole("status")).toContainText("已从模板创建");
  await expect(page.locator(".row-title", { hasText: /^模板子任务任务$/ })).toHaveCount(2);

  // 5.8 模板搜索、编辑内容与用已有任务覆盖更新
  await page.locator(".template-btn").click();
  const editTemplateDialog = page.locator(".template-dialog");
  await expect(editTemplateDialog).toBeVisible();
  await editTemplateDialog.locator('input[aria-label="搜索模板"]').fill("模板子任务任务");
  const searchTemplateRow = editTemplateDialog.locator(".template-row", { hasText: "模板子任务任务" });
  await expect(searchTemplateRow).toHaveCount(1);
  await searchTemplateRow.getByRole("button", { name: "编辑" }).click();
  const templateEditor = page.locator(".template-edit-dialog");
  await expect(templateEditor).toBeVisible();
  await templateEditor.locator('input[aria-label="模板名称"]').fill("模板子任务任务-改");
  await templateEditor.locator('input[aria-label="模板预计时长"]').fill("45");
  await templateEditor.locator('textarea[aria-label="模板子任务"]').fill("模板步骤甲\n模板步骤乙");
  await templateEditor.getByRole("button", { name: "保存模板" }).click();
  await expect(page.getByRole("status")).toContainText("已更新模板");
  const editedTemplateRow = editTemplateDialog.locator(".template-row", { hasText: "模板子任务任务-改" });
  await expect(editedTemplateRow).toContainText("预计 45 分钟");
  await expect(editedTemplateRow).toContainText("子任务 2");
  await editedTemplateRow.getByRole("button", { name: "编辑" }).click();
  await expect(page.locator(".template-edit-dialog")).toBeVisible();
  await page
    .locator('select[aria-label="选择要覆盖模板的任务"]')
    .selectOption({ label: "模板子任务任务（副本）" });
  await page.getByRole("button", { name: "用所选任务覆盖" }).click();
  await expect(page.getByRole("status")).toContainText("已用所选任务覆盖模板");
  await expect(page.locator(".template-dialog")).toBeVisible();
  await page.locator('.template-dialog button[aria-label="关闭模板"]').click();
  await expect(page.locator(".template-dialog")).toBeHidden();

  // 5.9 循环结束日期校验、跳过某次、暂停到指定日期
  await page.locator(".quick-btn").click();
  await page.locator(".quick input").fill("今天 18点 循环规划任务");
  await page.locator(".quick input").press("Enter");
  await expect(page.locator(".quick")).toBeHidden();
  const recRow = page.locator('.row:has-text("循环规划任务")').first();
  await recRow.locator(".row-body").click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.getByRole("button", { name: /更多选项/ }).click();
  await page.locator(".drawer .field-repeat .seg button", { hasText: "每天" }).click();
  await page.locator('.drawer input[aria-label="循环结束日期"]').fill(dateKeys.yesterday);
  await page.locator(".drawer-foot button.primary").click();
  await expect(page.locator(".drawer .field-error")).toContainText("循环结束日期不能早于计划日期");
  await page.locator('.drawer input[aria-label="循环结束日期"]').fill(dateKeys.day2);
  await page.locator(".drawer-foot button.primary").click();
  await expect(page.locator(".drawer")).toBeHidden({ timeout: 10_000 });
  await recRow.locator(".row-body").click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.getByRole("button", { name: /更多选项/ }).click();
  await expect(page.locator('.drawer input[aria-label="循环结束日期"]')).toHaveValue(dateKeys.day2);
  await page.locator(".drawer").getByRole("button", { name: /跳过下一次/ }).click();
  await expect(page.locator(".drawer")).toBeHidden();
  await expect(page.getByRole("status")).toContainText("已跳过");
  await page.locator(".page-tabs button", { hasText: "接下来 7 天" }).click();
  await expect(page.locator(".row-title", { hasText: "循环规划任务" }).first()).toBeVisible();
  await page.locator(".page-tabs button", { hasText: "今天" }).click();

  await page.locator(".quick-btn").click();
  await page.locator(".quick input").fill("今天 19点 暂停循环任务");
  await page.locator(".quick input").press("Enter");
  await expect(page.locator(".quick")).toBeHidden();
  const pausedRow = page.locator('.row:has-text("暂停循环任务")').first();
  await pausedRow.locator(".row-body").click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.getByRole("button", { name: /更多选项/ }).click();
  await page.locator(".drawer .field-repeat .seg button", { hasText: "每天" }).click();
  await page.locator('.drawer input[aria-label="暂停结束日期"]').fill(dateKeys.day5);
  await page.getByRole("button", { name: "暂停到该日" }).click();
  await expect(page.locator(".drawer")).toBeHidden({ timeout: 10_000 });
  await expect(page.getByRole("status")).toContainText("已暂停到");
  await expect(page.locator('.row-title', { hasText: "暂停循环任务" })).toHaveCount(0);

  // 5.10 批量设置预计时长与截止日期
  await page.getByRole("button", { name: "批量处理" }).click();
  const bulkPickerRows = page.locator('.row:has-text("模板子任务任务")');
  await bulkPickerRows.nth(0).locator(".row-body").click();
  await bulkPickerRows.nth(1).locator(".row-body").click();
  await expect(page.locator(".bulk-count")).toContainText("已选 2 条");
  await page.locator(".bulkbar").getByRole("button", { name: "批量设置" }).click();
  const bulkDialog = page.locator(".bulk-edit-dialog");
  await expect(bulkDialog).toBeVisible();
  await bulkDialog.locator('select[aria-label="批量预计时长"]').selectOption("30");
  await bulkDialog.locator('select[aria-label="批量截止日期模式"]').selectOption("set");
  await bulkDialog.locator('input[aria-label="批量截止日期"]').fill(dateKeys.day2);
  await bulkDialog.getByRole("button", { name: "应用批量设置" }).click();
  await expect(bulkDialog).toBeHidden();
  await expect(page.getByRole("status")).toContainText("已更新 2 个任务");
  const bulkCheckRow = page.locator('.row:has-text("模板子任务任务（副本）")').first();
  await bulkCheckRow.locator(".row-body").click();
  await expect(page.locator(".drawer")).toBeVisible();
  await expect(page.locator(".drawer .estimate-input")).toHaveValue("30");
  await expect(page.locator(".drawer .due-input")).toHaveValue(dateKeys.day2);
  await page.locator('.drawer-head button[aria-label="关闭"]').click();
  await expect(page.locator(".drawer")).toBeHidden();

  // 5.11 日历待安排任务筛选（仅高优先级 / 收件箱）
  await page.locator(".sidebar .nav", { hasText: "日历" }).click();
  await expect(page.locator(".cal-plan-filters")).toBeVisible();
  await page.locator('select[aria-label="优先级筛选"]').selectOption("high");
  await page.locator('select[aria-label="项目筛选"]').selectOption("none");
  await expect(page.locator('select[aria-label="优先级筛选"]')).toHaveValue("high");
  await expect(page.locator('select[aria-label="项目筛选"]')).toHaveValue("none");
  await expect(page.locator(".cal-plan-head .count")).toBeVisible();
  await page.locator(".sidebar .nav", { hasText: "今日" }).click();

  // 6. 全局搜索命令面板（Ctrl+P）
  await page.keyboard.press("Control+P");
  await expect(page.locator(".palette")).toBeVisible();
  await page.locator(".palette-input input").fill("测试任务");
  await expect(page.locator(".palette-item", { hasText: "测试任务" }).first()).toBeVisible();
  await page.locator(".palette-input input").press("Escape");
  await expect(page.locator(".palette")).toBeHidden();

  // 7. 回顾页合并为「复盘报告 / 数据统计 / 历史记录」三个标签
  await page.locator(".sidebar .nav", { hasText: "回顾" }).click();
  await expect(page.locator(".review-landing")).toBeVisible();
  await page.getByRole("button", { name: "生成复盘报告" }).click();
  await expect(page.locator(".review-modal")).toBeVisible();
  await expect(page.locator(".review-md")).toContainText("eToe 复盘报告");
  await expect(page.locator(".review-md")).toContainText("完成清单");
  await expect(page.locator(".review-md")).toContainText("## 专注投入");
  await expect(page.locator(".review-md")).toContainText("## 每日规划与收尾");
  await expect(page.locator(".review-stats")).toContainText("专注投入");
  await expect(page.locator(".review-stats")).toContainText("重点任务完成");
  await expect(page.locator(".review-stats")).toContainText("规划 / 收尾");
  // 复盘范围切换：周报 / 双周报 / 月报 / 季度报
  await expect(page.locator(".review-range")).toBeVisible();
  await page.locator(".review-range .chip", { hasText: "30 天" }).click();
  await expect(page.locator(".review-modal h3")).toContainText("月报");
  await page.locator(".review-range .chip", { hasText: "14 天" }).click();
  await expect(page.locator(".review-modal h3")).toContainText("双周报");
  await page.locator(".review-modal button[aria-label='关闭']").click();
  await expect(page.locator(".review-modal")).toBeHidden();
  await page.locator(".page-tabs button", { hasText: "数据统计" }).click();
  await expect(page.locator(".stats")).toBeVisible();
  await expect(page.locator(".stats")).toContainText("重点任务完成率");
  await expect(page.locator(".stats")).toContainText("连续日终收尾");
  await expect(page.locator(".stats-focus")).toContainText("专注趋势");
  await page.locator(".page-tabs button", { hasText: "历史记录" }).click();
  await expect(page.locator(".day-date", { hasText: "历史记录" })).toBeVisible();
  await expect(page.locator(".row-title", { hasText: "今日任务" }).first()).toBeVisible();

  // 7.5 目标任务：新建目标并 +1 更新进度
  await page.locator(".sidebar .nav", { hasText: "目标" }).click();
  await expect(page.locator(".goals")).toBeVisible();
  await page.getByRole("button", { name: "新建目标" }).click();
  await expect(page.locator(".goal-dialog")).toBeVisible();
  await page.locator(".goal-dialog input").nth(0).fill("读完 12 本书");
  await page.locator(".goal-dialog input[type=number]").nth(0).fill("12");
  await page.locator(".goal-dialog input[type=number]").nth(1).fill("0");
  await page.locator(".goal-dialog input[placeholder='本 / 公里 / 次']").fill("本");
  await page.getByRole("button", { name: "创建目标" }).click();
  await expect(page.locator(".goal-dialog")).toBeHidden();
  const goalCard = page.locator(".goal-card", { hasText: "读完 12 本书" });
  await expect(goalCard).toBeVisible();
  await expect(goalCard).toContainText("0 / 12 本");
  await goalCard.locator('button[aria-label="进度加一"]').click();
  await expect(goalCard).toContainText("1 / 12 本");

  // 7.8 专注计时：正计时开始 → 结束并记录 → 今日汇总累计 2 次（含 5.6 的计划专注）
  await page.locator(".focus-btn").click();
  await expect(page.locator(".focus-modal")).toBeVisible();
  await page.locator(".focus-mode button", { hasText: "正计时" }).click();
  await page.getByRole("button", { name: "开始专注" }).click();
  await expect(page.locator(".focus-time")).toBeVisible();
  await page.waitForTimeout(1200);
  await page.getByRole("button", { name: "结束并记录" }).click();
  await expect(page.locator(".focus-today")).toContainText("2 次", { timeout: 10_000 });
  await page.locator('.focus-modal button[aria-label="关闭专注"]').click();
  await expect(page.locator(".focus-modal")).toBeHidden();

  // 8. 设置页分组：默认「提醒与时间」，时区与本机一致；数据 / 自动化 / 同步分组各自独立
  await page.locator(".sidebar .nav", { hasText: "设置" }).click();
  await expect(page.locator(".settings-tabs")).toBeVisible();
  await expect(page.locator(".settings-tabs button", { hasText: "提醒与时间" })).toHaveClass(/on/);
  await expect(page.locator(".settings")).toContainText("每日可用时长");
  const deviceTz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  await expect(page.locator(".timezone-select")).toHaveValue(deviceTz);
  // 8.0 数据分组：导入恢复与自动备份状态
  await page.locator(".settings-tabs button", { hasText: "数据" }).click();
  await expect(page.getByText("导入恢复")).toBeVisible();
  await expect(page.getByText("自动备份")).toBeVisible();
  // 8.1 自动化与集成：生成 Webhook 令牌并显示一次性地址
  await page.locator(".settings-tabs button", { hasText: "自动化与集成" }).click();
  await expect(page.locator(".settings")).toContainText("自动化与令牌");
  await page.locator(".token-name-input").fill("E2E 快捷指令");
  await page.locator(".token-create .chip", { hasText: "Webhook 收集" }).click();
  await page.getByRole("button", { name: "生成令牌" }).click();
  await expect(page.locator(".token-secret")).toContainText("/api/v1/webhook/capture?token=");
  await expect(page.locator(".token-row", { hasText: "E2E 快捷指令" })).toBeVisible();
  // 8.1.1 API 令牌细粒度 scope 与有效期：只保留只读权限、30 天有效
  await page.locator(".token-name-input").fill("E2E 只读令牌");
  await page.locator(".token-create .chip", { hasText: "API 令牌" }).click();
  await page.locator(".token-scope-chips .chip", { hasText: "写入" }).click();
  await page.locator(".token-scope-chips .chip", { hasText: "速记" }).click();
  await page.locator(".token-expiry-chips .chip", { hasText: "30 天" }).click();
  await page.getByRole("button", { name: "生成令牌" }).click();
  await expect(page.locator(".token-secret")).toContainText("etp_");
  const readTokenRow = page.locator(".token-row", { hasText: "E2E 只读令牌" });
  await expect(readTokenRow).toBeVisible();
  await expect(readTokenRow).toContainText("权限：只读");
  await expect(readTokenRow).toContainText("有效至");
  // 8.2 出站 Webhook：添加一个地址（自定义请求头），并可编辑名称/请求头
  await expect(page.locator(".settings")).toContainText("出站 Webhook");
  await page.locator(".webhook-name-input").fill("E2E 自动化");
  await page.locator(".webhook-url-input").fill("http://127.0.0.1:4179/hook");
  await page.locator(".webhook-create .webhook-headers-input").fill("X-E2E: yes");
  await page.getByRole("button", { name: "添加 Webhook" }).click();
  const webhookRow = page.locator(".webhook-row", { hasText: "E2E 自动化" });
  await expect(webhookRow).toBeVisible();
  await expect(webhookRow).toContainText("X-E2E: yes");
  await webhookRow.getByRole("button", { name: "编辑" }).click();
  await expect(page.locator(".webhook-edit")).toBeVisible();
  await page.locator(".webhook-edit .webhook-headers-input").fill("X-E2E: edited");
  await page.getByRole("button", { name: "保存修改" }).click();
  await expect(page.locator(".webhook-edit")).toBeHidden();
  await expect(webhookRow).toContainText("X-E2E: edited");
  // 测试投递会写入持久队列并出现在投递历史里
  await webhookRow.getByRole("button", { name: "测试" }).click();
  await expect(webhookRow).toContainText("最近投递 HTTP 200", { timeout: 10_000 });
  await webhookRow.getByRole("button", { name: "投递记录" }).click();
  const webhookHistory = page.locator(".webhook-history");
  await expect(webhookHistory).toBeVisible();
  await expect(webhookHistory).toContainText("测试 ping");
  await expect(webhookHistory).toContainText("成功");
  await expect(webhookHistory).toContainText("第 1/1 次");
  // 8.3 日历订阅：生成 ICS 订阅地址；CalDAV 双向同步账户地址
  await expect(page.locator(".settings")).toContainText("日历订阅");
  await expect(page.locator(".settings")).toContainText("CalDAV 双向同步");
  await expect(page.locator(".caldav-url")).toContainText("/api/v1/caldav/");
  await page.getByRole("button", { name: "生成订阅地址" }).click();
  await expect(page.locator(".calendar-sub-url")).toContainText("/api/v1/calendar.ics?token=cal_");
  // 8.3.1 外部日历：添加本地 ICS 订阅并刷新
  await expect(page.locator(".settings")).toContainText("外部日历");
  const nodeNow = new Date();
  const nodeFmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const compactDay = (k: string) => k.replace(/-/g, "");
  const nodeToday = nodeFmt(nodeNow);
  const nodeTomorrow = nodeFmt(new Date(nodeNow.getFullYear(), nodeNow.getMonth(), nodeNow.getDate() + 1));
  const feedIcs = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:e2e-ext-1",
    `DTSTART;VALUE=DATE:${compactDay(nodeToday)}`,
    `DTEND;VALUE=DATE:${compactDay(nodeTomorrow)}`,
    "SUMMARY:外部日历事件E2E",
    "LOCATION:线上会议室",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const feedServer = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/calendar; charset=utf-8" });
    res.end(feedIcs);
  });
  await new Promise<void>((resolve) => feedServer.listen(0, "127.0.0.1", () => resolve()));
  const feedPort = (feedServer.address() as { port: number }).port;
  const feedUrl = `http://127.0.0.1:${feedPort}/e2e.ics`;
  await page.locator(".external-name-input").fill("E2E 外部历");
  await page.locator(".external-url-input").fill(feedUrl);
  await page.getByRole("button", { name: "添加外部日历" }).click();
  const extRow = page.locator(".external-cal-row", { hasText: "E2E 外部历" });
  await expect(extRow).toBeVisible({ timeout: 10_000 });
  await expect(extRow).toContainText("1 个事件");
  await extRow.getByRole("button", { name: "刷新" }).click();
  await expect(page.getByRole("status")).toContainText("已刷新", { timeout: 10_000 });
  await expect(extRow).not.toContainText("刷新失败");
  await page.getByRole("button", { name: "全部刷新" }).click();
  await expect(page.getByRole("status")).toContainText("已刷新全部", { timeout: 10_000 });
  // 8.4 多端提醒路由（提醒与时间）与提醒排障（同步与设备）：切到主设备优先后策略面板同步更新
  await page.locator(".settings-tabs button", { hasText: "提醒与时间" }).click();
  await expect(page.locator(".settings")).toContainText("多端提醒路由");
  await page.locator(".routing-chips").getByRole("button", { name: "主设备优先" }).click();
  await page.locator(".settings-tabs button", { hasText: "同步与设备" }).click();
  await expect(page.locator(".settings")).toContainText("提醒排障");
  await expect(page.locator(".diag-routing")).toContainText("主设备优先", { timeout: 10_000 });
  await page.locator(".settings-tabs button", { hasText: "提醒与时间" }).click();
  await page.locator(".routing-chips").getByRole("button", { name: "全部设备" }).click();
  await page.locator(".settings-tabs button", { hasText: "同步与设备" }).click();
  await expect(page.locator(".diag-routing")).toContainText("全部设备都会提醒", { timeout: 10_000 });

  // 8.4.1 外部日历事件聚合到日历视图（只读）、显隐筛选、详情与转任务/时间块
  await page.locator(".sidebar .nav", { hasText: "日历" }).click();
  await expect(page.locator(".cal-legend")).toContainText("外部日历");
  const extFilter = page.locator(".cal-external-filters .chip", { hasText: "E2E 外部历" });
  await expect(extFilter).toHaveClass(/on/);
  const extCalItem = page.locator(".cal-item.cal-external", { hasText: "外部日历事件E2E" }).first();
  await expect(extCalItem).toBeVisible({ timeout: 10_000 });
  await expect(extCalItem).toHaveAttribute("title", /外部日历（只读/);
  // 隐藏 / 显示单个外部日历
  await extFilter.click();
  await expect(extFilter).not.toHaveClass(/on/);
  await expect(page.locator(".cal-item.cal-external", { hasText: "外部日历事件E2E" })).toHaveCount(0);
  await extFilter.click();
  await expect(extFilter).toHaveClass(/on/);
  await expect(page.locator(".cal-item.cal-external", { hasText: "外部日历事件E2E" }).first()).toBeVisible();
  // 只读详情 → 新建任务
  await page.locator(".cal-item.cal-external", { hasText: "外部日历事件E2E" }).first().click();
  const extDetail = page.locator(".external-event-dialog");
  await expect(extDetail).toBeVisible();
  await expect(extDetail).toContainText("E2E 外部历");
  await expect(extDetail).toContainText("线上会议室");
  await extDetail.getByRole("button", { name: "新建任务" }).click();
  await expect(extDetail).toBeHidden();
  await expect(page.locator(".drawer")).toBeVisible();
  await expect(page.locator(".drawer .title-input")).toHaveValue("外部日历事件E2E");
  await expect(page.locator(".drawer .field-notes textarea")).toHaveValue(/来自外部日历「E2E 外部历」/);
  await page.locator('.drawer-head button[aria-label="关闭"]').click();
  await expect(page.locator(".drawer")).toBeHidden();
  // 只读详情 → 新建时间块
  await page.locator(".cal-item.cal-external", { hasText: "外部日历事件E2E" }).first().click();
  await expect(extDetail).toBeVisible();
  await extDetail.getByRole("button", { name: "新建时间块" }).click();
  await expect(extDetail).toBeHidden();
  await expect(page.locator(".block-dialog")).toBeVisible();
  await expect(page.locator(".block-dialog input").nth(0)).toHaveValue("外部日历事件E2E");
  await expect(page.locator('.block-dialog input[aria-label="开始时间"]')).toHaveValue("09:00");
  await page.locator(".block-dialog").getByRole("button", { name: "取消" }).click();
  await expect(page.locator(".block-dialog")).toBeHidden();

  // 8.5 回收站：任务/项目/目标/时间块/速记统一展示，恢复、彻底删除与清空
  await page.evaluate(async () => {
    type Call = (method: string, path: string, body?: unknown) => Promise<any>;
    const call: Call = async (method, path, body) => {
      const r = await fetch(`/api/v1${path}`, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`${method} ${path} -> ${r.status}`);
      return r.json();
    };
    const boot = await call("GET", "/bootstrap");
    const proj = await call("POST", "/projects", { name: "E2E回收项目", color: "#336699" });
    const goal = await call("POST", "/goals", {
      title: "E2E回收目标",
      targetValue: 5,
      unit: "次",
      projectId: proj.id,
    });
    const task = await call("POST", "/tasks", {
      title: "E2E回收任务",
      startDate: boot.today,
      projectId: proj.id,
    });
    const block = await call("POST", "/blocks", {
      title: "E2E回收时间块",
      date: boot.today,
      startTime: "16:00",
      endTime: "17:00",
      projectId: proj.id,
    });
    const inbox = await call("POST", "/inbox", { content: "E2E回收速记" });
    await call("DELETE", `/goals/${goal.id}`);
    await call("DELETE", `/blocks/${block.id}`);
    await call("DELETE", `/inbox/${inbox.id}`);
    await call("DELETE", `/tasks/${task.id}`);
    await call("DELETE", `/projects/${proj.id}`);
  });
  await page.locator(".sidebar .nav", { hasText: "回收站" }).click();
  await expect(page.locator(".trash-view")).toBeVisible();
  // 先清掉前面验证「快记记到收集箱」时删除的速记，让回收站回到 5 项
  const earlyInboxRow = page.locator(".trash-row", { hasText: "快记收集箱测试" });
  await expect(earlyInboxRow).toBeVisible();
  await earlyInboxRow.getByRole("button", { name: "彻底删除" }).click();
  await earlyInboxRow.getByRole("button", { name: "确认删除" }).click();
  await expect(earlyInboxRow).toBeHidden();
  await expect(page.locator(".trash-view .list-count")).toContainText("回收站共 5 项");
  await expect(page.locator(".trash-row")).toHaveCount(5);
  for (const title of ["E2E回收任务", "E2E回收项目", "E2E回收目标", "E2E回收时间块", "E2E回收速记"]) {
    await expect(page.locator(".trash-row", { hasText: title })).toBeVisible();
  }
  // 类型筛选
  await page.locator(".trash-filter .chip", { hasText: "目标" }).click();
  await expect(page.locator(".trash-row")).toHaveCount(1);
  await expect(page.locator(".trash-row", { hasText: "E2E回收目标" })).toBeVisible();
  await page.locator(".trash-filter .chip", { hasText: "全部" }).click();
  await expect(page.locator(".trash-row")).toHaveCount(5);
  // 关键词搜索（标题/备注/信息）与清除
  await page.locator(".trash-search input").fill("时间块");
  await expect(page.locator(".trash-row")).toHaveCount(1);
  await expect(page.locator(".trash-row", { hasText: "E2E回收时间块" })).toBeVisible();
  await page.locator(".trash-search input").fill("不存在的记录");
  await expect(page.locator(".trash-row")).toHaveCount(0);
  await expect(page.locator(".trash-view")).toContainText("没有匹配的回收站条目");
  await page.locator(".trash-search-clear").click();
  await expect(page.locator(".trash-row")).toHaveCount(5);

  // 恢复目标、项目、任务后从回收站消失，计数同步减少
  const goalRow = page.locator(".trash-row", { hasText: "E2E回收目标" });
  await goalRow.getByRole("button", { name: "恢复" }).click();
  await expect(goalRow).toBeHidden({ timeout: 10_000 });
  await expect(page.locator(".trash-view .list-count")).toContainText("回收站共 4 项");
  const projectRow = page.locator(".trash-row", { hasText: "E2E回收项目" });
  await projectRow.getByRole("button", { name: "恢复" }).click();
  await expect(projectRow).toBeHidden({ timeout: 10_000 });
  await expect(page.locator(".trash-view .list-count")).toContainText("回收站共 3 项");
  const taskRow = page.locator(".trash-row", { hasText: "E2E回收任务" });
  await taskRow.getByRole("button", { name: "恢复" }).click();
  await expect(taskRow).toBeHidden({ timeout: 10_000 });
  await expect(page.locator(".trash-view .list-count")).toContainText("回收站共 2 项");

  // 彻底删除需要二次确认
  const inboxRow = page.locator(".trash-row", { hasText: "E2E回收速记" });
  await inboxRow.getByRole("button", { name: "彻底删除" }).click();
  await expect(inboxRow.getByRole("button", { name: "确认删除" })).toBeVisible();
  await inboxRow.getByRole("button", { name: "确认删除" }).click();
  await expect(inboxRow).toBeHidden({ timeout: 10_000 });
  await expect(page.locator(".trash-view .list-count")).toContainText("回收站共 1 项");

  // 清空回收站需要顶部二次确认
  await page.locator(".trash-bar-actions").getByRole("button", { name: "清空回收站" }).click();
  await expect(page.locator(".trash-confirm-bar")).toBeVisible();
  await page.locator(".trash-confirm-bar").getByRole("button", { name: "确认清空" }).click();
  await expect(page.getByText("回收站是空的")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator(".trash-row")).toHaveCount(0);

  // 恢复的任务回到今日列表
  await page.locator(".sidebar .nav", { hasText: "今日" }).click();
  await expect(page.locator(".row-title", { hasText: "E2E回收任务" })).toBeVisible();

  // 9. PWA 离线：等待 Service Worker 就绪并接管页面，断网刷新仍能打开并显示缓存快照
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => {
        navigator.serviceWorker.addEventListener("controllerchange", () => resolve(true), { once: true });
        setTimeout(() => resolve(false), 3000);
      });
    }
  });
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 10_000 })
    .toBe(true);
  await page.context().setOffline(true);
  await page.reload();
  await expect(page.locator(".sidebar")).toBeVisible();
  await expect(page.locator(".offline-banner")).toBeVisible();

  // 9.1 离线使用模板创建任务：不请求服务器，本地生成待同步任务
  await page.locator(".template-btn").click();
  const offlineTemplateDialog = page.locator(".template-dialog");
  await expect(offlineTemplateDialog).toBeVisible();
  await offlineTemplateDialog.locator('input[aria-label="搜索模板"]').fill("模板子任务任务-改");
  const offlineTemplateRow = offlineTemplateDialog.locator(".template-row", { hasText: "模板子任务任务-改" });
  await expect(offlineTemplateRow).toHaveCount(1);
  await offlineTemplateRow.getByRole("button", { name: "使用模板" }).click();
  await expect(offlineTemplateDialog).toBeHidden();
  await expect(page.getByRole("status")).toContainText("已离线从模板创建任务");
  await expect(page.locator('.row:has-text("待同步")').first()).toBeVisible();

  // 10. 离线写操作队列：断网时编辑并完成一条已有任务，界面乐观更新并进入待同步队列；
  //     恢复网络后自动补交，刷新页面仍然保持已完成
  const offlineRow = page.locator('.row:has-text("测试任务")');
  await expect(offlineRow).toBeVisible();
  await offlineRow.locator(".row-body").click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.locator(".drawer .title-input").fill("测试任务-离线改");
  await page.locator(".drawer-foot button.primary").click();
  await expect(page.locator(".drawer")).toBeHidden();
  const offlineEditedRow = page.locator('.row:has-text("测试任务-离线改")');
  await expect(offlineEditedRow).toBeVisible();
  await offlineEditedRow.locator("button.circle").click();
  await expect(offlineEditedRow).toHaveClass(/is-done/);
  await expect(page.locator(".offline-banner")).toContainText("待同步");

  // 10.1 离线收集箱：新增两条（本地临时 ID 标记待同步）、编辑、删除未同步条目，并把离线速记直接转为任务
  await page.locator(".sidebar .nav", { hasText: "收集箱" }).click();
  await expect(page.locator(".inbox-capture")).toBeVisible();
  await page.locator(".inbox-capture textarea").fill("离线速记甲");
  await page.locator(".inbox-capture button", { hasText: "记下" }).click();
  const offlineInboxA = page.locator(".inbox-item", { hasText: "离线速记甲" });
  await expect(offlineInboxA).toBeVisible();
  await expect(offlineInboxA).toContainText("待同步");
  await page.locator(".inbox-capture textarea").fill("离线速记乙");
  await page.locator(".inbox-capture button", { hasText: "记下" }).click();
  const offlineInboxB = page.locator(".inbox-item", { hasText: "离线速记乙" });
  await expect(offlineInboxB).toBeVisible();
  await offlineInboxA.getByRole("button", { name: "编辑" }).click();
  await page.locator(".inbox-edit").fill("离线速记甲-改");
  await page.locator(".inbox-item.editing").getByRole("button", { name: "保存" }).click();
  const offlineInboxEdited = page.locator(".inbox-item", { hasText: "离线速记甲-改" });
  await expect(offlineInboxEdited).toBeVisible();
  // 离线新条目同步前也能直接转为任务（任务进入待同步队列）
  await offlineInboxEdited.getByRole("button", { name: "转为任务" }).click();
  await expect(offlineInboxEdited).toHaveCount(0);
  await offlineInboxB.getByRole("button", { name: "删除" }).click();
  await expect(offlineInboxB).toBeHidden();

  // 10.1.1 离线快记创建临时任务、编辑临时任务、完成临时实例、删除未同步任务
  await page.locator(".quick-btn").click();
  await expect(page.locator(".quick")).toBeVisible();
  await page.locator(".quick input").fill("今天 11点 离线快记任务");
  await page.locator(".quick input").press("Enter");
  await expect(page.locator(".quick")).toBeHidden();
  await page.locator(".sidebar .nav", { hasText: "今日" }).click();
  const offlineQuickRow = page.locator('.row:has-text("离线速记甲-改")');
  await expect(offlineQuickRow).toBeVisible();
  await expect(offlineQuickRow).toContainText("待同步");
  const offlineQuickTaskRow = page.locator('.row:has-text("离线快记任务")');
  await expect(offlineQuickTaskRow).toBeVisible();
  await expect(offlineQuickTaskRow).toContainText("待同步");
  await offlineQuickTaskRow.locator(".row-body").click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.locator(".drawer .title-input").fill("离线快记任务-改");
  await page.locator(".drawer-foot button.primary").click();
  await expect(page.locator(".drawer")).toBeHidden();
  const offlineQuickEdited = page.locator('.row:has-text("离线快记任务-改")');
  await expect(offlineQuickEdited).toBeVisible();
  await expect(offlineQuickEdited).toContainText("待同步");
  await offlineQuickEdited.locator("button.circle").click();
  await expect(offlineQuickEdited).toHaveClass(/is-done/);
  // 再快记一条并删除（未同步的临时任务直接撤销入队）
  await page.locator(".quick-btn").click();
  await page.locator(".quick input").fill("今天 12点 待删临时任务");
  await page.locator(".quick input").press("Enter");
  await expect(page.locator(".quick")).toBeHidden();
  const offlineDeleteRow = page.locator('.row:has-text("待删临时任务")');
  await expect(offlineDeleteRow).toBeVisible();
  await offlineDeleteRow.locator(".row-body").click();
  await expect(page.locator(".drawer")).toBeVisible();
  await page.locator(".drawer-foot button.danger").click();
  await page.locator(".drawer-foot button.danger").click();
  await expect(page.locator(".drawer")).toBeHidden();
  await expect(offlineDeleteRow).toHaveCount(0);

  // 10.1.2 离线每日规划：本地保存并进入队列，联网后自动补交
  await page.locator(".ritual-btn").click();
  await expect(page.locator(".ritual-modal")).toBeVisible();
  await page
    .locator(".ritual-modal .ritual-tabs button", { hasText: "早间规划" })
    .click();
  await page
    .locator('.ritual-modal textarea[aria-label="今日规划备注"]')
    .fill("离线规划备注测试");
  await page.locator(".ritual-modal").getByRole("button", { name: "保存规划" }).click();
  await expect(page.getByRole("status")).toContainText("已保存今日规划");
  await page.locator('.ritual-modal button[aria-label="关闭规划"]').click();
  await expect(page.locator(".ritual-modal")).toBeHidden();

  // 10.2 离线专注记录：先本地计入今日汇总，联网后补交
  await page.locator(".focus-btn").click();
  await expect(page.locator(".focus-modal")).toBeVisible();
  await page.locator(".focus-mode button", { hasText: "正计时" }).click();
  await page.getByRole("button", { name: "开始专注" }).click();
  await page.waitForTimeout(1100);
  await page.getByRole("button", { name: "结束并记录" }).click();
  await expect(page.locator(".focus-today")).toContainText("1 次", { timeout: 10_000 });
  await page.locator('.focus-modal button[aria-label="关闭专注"]').click();
  await expect(page.locator(".focus-modal")).toBeHidden();

  await page.context().setOffline(false);
  await expect(page.locator(".offline-banner")).toBeHidden({ timeout: 15_000 });
  await page.locator(".sidebar .nav", { hasText: "今日" }).click();
  await expect(page.locator('.row:has-text("测试任务-离线改")')).toHaveClass(/is-done/);
  const syncedQuickRow = page.locator('.row:has-text("离线快记任务-改")');
  await expect(syncedQuickRow).toBeVisible();
  await expect(syncedQuickRow).not.toContainText("待同步");
  await expect(syncedQuickRow).toHaveClass(/is-done/);
  await expect(page.locator('.row:has-text("离线速记甲-改")')).toBeVisible();
  await expect(page.locator('.row:has-text("离线速记甲-改")')).not.toContainText("待同步");
  await expect(page.locator('.row:has-text("待删临时任务")')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.row:has-text("测试任务-离线改")')).toHaveClass(/is-done/, { timeout: 10_000 });
  // 刷新后服务端已有离线收集箱与离线专注记录
  await page.locator(".sidebar .nav", { hasText: "收集箱" }).click();
  await expect(page.locator(".inbox-item", { hasText: "离线速记甲-改" })).toHaveCount(0);
  await expect(page.locator(".inbox-item", { hasText: "离线速记乙" })).toHaveCount(0);
  await page.locator(".focus-btn").click();
  await expect(page.locator(".focus-today")).toContainText("3 次", { timeout: 10_000 });
  await page.locator('.focus-modal button[aria-label="关闭专注"]').click();
  // 离线保存的每日规划已补交到服务端
  await page.locator(".sidebar .nav", { hasText: "今日" }).click();
  await page.locator(".ritual-btn").click();
  await expect(page.locator(".ritual-modal")).toBeVisible();
  await page
    .locator(".ritual-modal .ritual-tabs button", { hasText: "早间规划" })
    .click();
  await expect(page.locator('.ritual-modal textarea[aria-label="今日规划备注"]')).toHaveValue(
    "离线规划备注测试",
  );
  await page.locator('.ritual-modal button[aria-label="关闭规划"]').click();
  await expect(page.locator(".ritual-modal")).toBeHidden();

  // 11. 移动端布局：底部导航替代侧栏抽屉 + 悬浮快记 + 更多底部面板
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".bottom-nav")).toBeVisible();
  await expect(page.locator(".sidebar")).toBeHidden();
  await page.locator(".bottom-nav button", { hasText: "收集箱" }).click();
  await expect(page.locator(".inbox-capture")).toBeVisible();
  await page.locator(".mobile-fab").click();
  await expect(page.locator(".quick")).toBeVisible();
  await page.locator(".quick input").press("Escape");
  await expect(page.locator(".quick")).toBeHidden();
  await page.locator(".bottom-nav button", { hasText: "更多" }).click();
  await expect(page.locator(".more-sheet")).toBeVisible();
  await page.locator(".more-sheet").getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.locator(".settings-tabs")).toBeVisible();
  await page.locator(".settings-tabs button", { hasText: "自动化与集成" }).click();
  await expect(page.locator(".settings")).toContainText("自动化与令牌");

  // 11.1 移动端自定义底部标签：把保存的视图放进底部导航，换下「回顾」
  await page.locator(".settings-tabs button", { hasText: "同步与设备" }).click();
  await expect(page.locator(".mobile-tab-options")).toBeVisible();
  await page.locator(".mobile-tab-options .chip", { hasText: "回顾" }).click();
  await page.locator(".mobile-tab-options .chip", { hasText: "高优截止" }).click();
  await expect(page.locator(".mobile-tab-options .chip", { hasText: "高优截止" })).toHaveClass(/on/);
  await expect(page.locator(".settings")).toContainText("已选 4/4");
  const bottomNav = page.locator(".bottom-nav");
  await expect(bottomNav.locator("button")).toHaveCount(5);
  await expect(bottomNav.locator("button", { hasText: "回顾" })).toHaveCount(0);
  await bottomNav.locator("button", { hasText: "高优截止" }).click();
  await expect(page.locator(".saved-view-page")).toBeVisible();
  await expect(page.locator(".saved-view-title")).toContainText("高优截止");
  await bottomNav.locator("button", { hasText: "更多" }).click();
  await expect(page.locator(".more-sheet")).toBeVisible();
  await expect(page.locator(".more-sheet .chip", { hasText: "高优截止" })).toBeVisible();
  await page.locator('.more-sheet button[aria-label="关闭更多"]').click();
  await expect(page.locator(".more-sheet")).toBeHidden();
  await new Promise<void>((resolve) => feedServer.close(() => resolve()));
});
