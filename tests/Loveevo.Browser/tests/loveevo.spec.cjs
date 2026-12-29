const { test, expect } = require('@playwright/test');
const path = require('node:path');

async function skipOnboarding(page) {
  await page.goto('/');
  await expect(page.locator('.lv-onboarding, .lv-timeline-page')).toBeVisible();
  const skip = page.getByRole('button', { name: '暂时跳过' });
  if (await skip.isVisible()) await skip.click();
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
}

async function openWorkspace(page) {
  await page.getByRole('link', { name: '工作台', exact: true }).click();
  await expect(page.locator('.lv-workspace, .lv-mobile-app')).toBeVisible();
}

async function returnToTimeline(page) {
  await expect(page.locator('.lv-workspace, .lv-mobile-app')).toBeVisible();
  const link = page.getByRole('link', { name: '时间线', exact: true });
  if (await link.isVisible()) await link.click();
  else await page.getByRole('button', { name: '时间线', exact: true }).click();
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
}

async function createEvent(page, title) {
  await page.goto('/');
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
  const first = page.getByRole('button', { name: '写下第一条回忆' });
  if (await first.isVisible()) await first.click();
  else await page.getByRole('button', { name: '记录新的回忆' }).click();
  await expect(page.getByRole('heading', { name: '记录这一刻' })).toBeVisible();
  await page.getByLabel('事件标题').fill(title);
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
}

test('timeline is standalone and has only one create action', async ({ page }) => {
  await skipOnboarding(page);
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
  await expect(page.locator('.lv-workspace')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /写下第一条回忆|记录新的回忆/ })).toHaveCount(1);

  await openWorkspace(page);
  const sideTabs = page.locator('.atlas-v2-toolbar [role="tab"]');
  await expect(sideTabs).toHaveCount(2);
  await expect(sideTabs.nth(0)).toHaveText('阶段');
  await expect(sideTabs.nth(1)).toHaveText('筛选');
  const documentTabs = page.locator('.atlas-v2-group-document [role="tab"]');
  await expect(documentTabs.filter({ hasText: '关系总览' })).toHaveCount(1);
  await expect(documentTabs.filter({ hasText: '备份与设置' })).toHaveCount(1);
  await expect(documentTabs.filter({ hasText: '我们的时间线' })).toHaveCount(0);

  await page.locator('.lv-topbar').getByRole('button', { name: '关系总览' }).click();
  await expect(page.locator('.lv-document-page .overview-panel')).toBeVisible();
  await page.locator('.lv-topbar').getByRole('button', { name: '备份与设置' }).click();
  await expect(page.locator('.lv-document-page .settings-panel')).toBeVisible();
});

test('onboarding, event lifecycle, photo upload and persistence', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
  });
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: '先认识一下你们。' })).toBeVisible();
  await page.getByLabel('我的称呼').fill('小林');
  await page.getByLabel('对方的称呼').fill('小周');
  await page.getByLabel('你们在一起的日子').fill('2026-01-01');
  await page.getByRole('button', { name: /继续/ }).click();

  await expect(page.getByRole('heading', { name: '记录第一个瞬间。' })).toBeVisible();
  await page.getByLabel('标题').fill('第一次见面');
  await page.getByRole('button', { name: '开始我们的故事' }).click();

  await expect(page.getByRole('heading', { name: '一起走过的时光' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '第一次见面' })).toBeVisible();

  await page.getByRole('button', { name: '记录新的回忆' }).click();
  await expect(page.getByRole('heading', { name: '记录这一刻' })).toBeVisible();
  await page.getByLabel('事件标题').fill('一起看海');
  await page.getByLabel('地点').fill('海边');
  await page.getByRole('textbox', { name: /^回忆/ }).fill('风吹过来，我们聊了很久。');
  await page.locator('summary').filter({ hasText: '心情与收藏' }).click();
  await page.getByRole('button', { name: /心动/ }).click();
  await page.locator('input[type=file]').setInputFiles(path.resolve(__dirname, '../../../src/Loveevo.App/wwwroot/icons/icon-192.png'));
  await expect(page.getByAltText('待保存照片')).toBeVisible();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();

  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
  await page.getByRole('heading', { name: '一起看海' }).click();
  await expect(page.getByText('风吹过来，我们聊了很久。')).toBeVisible();

  await page.reload();
  await returnToTimeline(page);
  await expect(page.getByRole('heading', { name: '一起看海' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '第一次见面' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('mobile keeps timeline and workspace on separate screens', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '先认识一下你们。' })).toBeVisible();
  await page.getByRole('button', { name: '暂时跳过' }).click();
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
  await expect(page.locator('.lv-mobile-app')).toHaveCount(0);

  await page.getByRole('link', { name: '工作台', exact: true }).click();
  await expect(page.locator('.lv-mobile-app')).toBeVisible();
  await expect(page.locator('.lv-mobile-nav')).toBeVisible();
  await expect(page.locator('.lv-workspace')).toHaveCount(0);
  await expect(page.locator('.lv-mobile-content .lv-timeline')).toHaveCount(0);
});

test('unsaved editor close guard supports cancel and discard', async ({ page }) => {
  await skipOnboarding(page);
  await page.getByRole('button', { name: '写下第一条回忆' }).click();
  await page.getByLabel('事件标题').fill('未保存的回忆');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.getByRole('heading', { name: '未保存的修改' })).toBeVisible();
  await page.getByRole('button', { name: '继续编辑' }).click();
  await expect(page.getByLabel('事件标题')).toHaveValue('未保存的回忆');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '放弃修改' }).click();
  await expect(page.getByRole('heading', { name: '未保存的回忆' })).toHaveCount(0);
});

test('complete ZIP backup can be exported and restored after clearing data', async ({ page }) => {
  await skipOnboarding(page);
  await createEvent(page, '备份测试');
  await openWorkspace(page);
  await page.locator('.lv-topbar').getByRole('button', { name: '备份与设置' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出备份' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^loveevo-backup-.*\.zip$/);
  const backupPath = await download.path();

  await page.getByRole('button', { name: '清除全部数据' }).click();
  await page.getByLabel('请输入“删除全部”以确认').fill('删除全部');
  await page.getByRole('button', { name: '确认清除全部数据' }).click();
  await expect(page.getByRole('heading', { name: '先认识一下你们。' })).toBeVisible();
  await page.getByRole('button', { name: '暂时跳过' }).click();
  await page.locator('.lv-topbar').getByRole('button', { name: '备份与设置' }).click();
  const picker = page.getByLabel("导入备份", {exact:true});
  await picker.setInputFiles(backupPath);
  const preview = page.getByRole('alertdialog', { name: '确认合并备份' });
  await expect(preview).toContainText('新增 1 条回忆');
  await expect(preview.getByRole('button', { name: '取消' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByText(/已取消导入/)).toBeVisible();
  await picker.setInputFiles(backupPath);
  await preview.getByRole('button', { name: '确认导入' }).click();
  await expect(page.getByText(/已导入 1 条回忆/)).toBeVisible();
  await returnToTimeline(page);
  await expect(page.getByRole('heading', { name: '备份测试' })).toBeVisible();
});

test('changes propagate between browser tabs', async ({ context, page }) => {
  await skipOnboarding(page);
  const second = await context.newPage();
  await skipOnboarding(second);
  await createEvent(page, '跨标签页同步');
  await expect(second.getByRole('heading', { name: '跨标签页同步' })).toBeVisible();
  await second.close();
});

test('embedded browsers without PWA APIs can still load and save', async ({ context, page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addInitScript(() => {
    delete window.BroadcastChannel;
    Object.defineProperty(navigator, 'serviceWorker', { value: undefined, configurable: true });
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
  });
  await skipOnboarding(page);
  await createEvent(page, '内置浏览器记录');
  await expect(page.getByRole('heading', { name: '内置浏览器记录' })).toBeVisible();
});

test('custom stages can be created, selected and used for filtering', async ({ page }) => {
  await skipOnboarding(page);
  await openWorkspace(page);
  await page.getByRole('button', { name: '新增阶段' }).click();
  await page.getByLabel('阶段名称').fill('旅行');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('button', { name: /旅行 0 条/ })).toBeVisible();

  await returnToTimeline(page);
  await page.getByRole('button', { name: '写下第一条回忆' }).click();
  await page.getByLabel('事件标题').fill('第一次旅行');
  await page.getByLabel('所属阶段').selectOption({ label: '旅行' });
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
  await page.locator('.lv-timeline-stage-strip').getByRole('button', { name: '旅行', exact: true }).click();
  await expect(page.getByRole('heading', { name: '第一次旅行' })).toBeVisible();
});

test('privacy mode removes sensitive content and photo bytes from view', async ({ page }) => {
  await skipOnboarding(page);
  await page.getByRole('button', { name: '写下第一条回忆' }).click();
  await page.getByLabel('事件标题').fill('隐私测试');
  await page.getByRole('textbox', { name: /^回忆/ }).fill('这段内容不应该在隐私模式中显示。');
  await page.locator('input[type=file]').setInputFiles(path.resolve(__dirname, '../../../src/Loveevo.App/wwwroot/icons/icon-192.png'));
  await expect(page.getByAltText('待保存照片')).toBeVisible();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
  await page.getByRole('heading', { name: '隐私测试' }).click();

  await page.getByRole('button', { name: '切换隐私模式' }).click();
  await expect(page.getByRole('tab', { name: '隐私测试' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: '回忆已隐藏' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '隐私测试' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '回忆已隐藏' })).toBeVisible();
  await expect(page.getByText('这段内容不应该在隐私模式中显示。')).toHaveCount(0);
  await expect(page.locator('.lv-event-detail img')).toHaveCount(0);
  await returnToTimeline(page);
  await expect(page.locator('.lv-event-card img')).toHaveCount(0);

  await openWorkspace(page);
  await page.reload();
  await expect(page.getByRole('tab', { name: '隐私测试' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: '回忆已隐藏' })).toBeVisible();
  await expect(page.getByText('这段内容不应该在隐私模式中显示。')).toHaveCount(0);
});

test('mobile filters, keyboard creation and saved record focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await skipOnboarding(page);
  await expect(page.getByText('我们的故事', { exact: true })).toBeVisible();
  await createEvent(page, '见面的日子');
  await page.getByRole('button', { name: '牵手', exact: true }).click();
  await expect(page.getByText('没有符合条件的回忆')).toBeVisible();
  await page.getByRole('button', { name: '记录新的回忆' }).press('Enter');
  await expect(page.getByLabel('所属阶段')).toHaveValue('preset-hand');
  await page.getByLabel('事件标题').fill('一起散步');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.locator('.lv-event-card')).toBeFocused();
  await page.getByRole('button', { name: '筛选与排序' }).click();
  await page.getByLabel('结束日期').fill('2000-01-01');
  await expect(page.getByText('没有符合条件的回忆')).toBeVisible();
  await page.getByRole('button', { name: '重置', exact: true }).click();
  await expect(page.locator('.lv-event-card')).toHaveCount(2);
  await page.getByRole('button', { name: '甜蜜', exact: true }).click();
  await expect(page.locator('.lv-event-card')).toHaveCount(0);
  await page.getByRole('button', { name: '从晚到早' }).click();
  await expect(page.getByRole('button', { name: '从晚到早' })).toHaveClass(/active/);
  await page.reload();
  await expect(page.locator('.lv-event-card').first()).toContainText('一起散步');
  await page.locator('.lv-event-card').first().press('Enter');
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
});

test('browser back protects unsaved text', async ({ page }) => {
  await skipOnboarding(page);
  await page.getByText('写下第一条回忆').click();
  await page.getByLabel('事件标题').fill('还没有写完');
  await page.evaluate(() => history.back());
  await page.getByRole('button', { name: '继续编辑' }).click();
  await expect(page.getByLabel('事件标题')).toHaveValue('还没有写完');
  await page.evaluate(() => history.back());
  await page.getByRole('button', { name: '保存并关闭' }).click();
  await expect(page.getByRole('heading', { name: '还没有写完' })).toBeVisible();
});

test('mobile stages can be reordered without dragging', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await skipOnboarding(page);
  await openWorkspace(page);
  await page.getByRole('button', { name: '编辑 牵手' }).press('Enter');
  await page.getByLabel('显示顺序').selectOption('0');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.lv-stage-nav-row').first()).toContainText('牵手');
  await page.reload();
  await expect(page.locator('.lv-stage-nav-row').first()).toContainText('牵手');
});

test('saving waits for photo compression', async ({ page }) => {
  await skipOnboarding(page);
  await page.getByText('写下第一条回忆').click();
  await page.getByLabel('事件标题').fill('与照片一同保存');
  await page.evaluate(() => {
    const compress = window.loveevo.compressImage;
    window.loveevo.compressImage = async (...args) => {
      await new Promise(resolve => window.finishCompression = resolve);
      return compress(...args);
    };
  });
  await page.locator('input[type=file]').setInputFiles(path.resolve(__dirname, '../../../src/Loveevo.App/wwwroot/icons/icon-192.png'));
  await page.waitForFunction(() => typeof window.finishCompression === 'function');
  const save = page.getByRole('button', { name: '保存', exact: true });
  await expect(save).toBeDisabled();
  await page.evaluate(() => window.finishCompression());
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.locator('.lv-event-card img')).toBeVisible();
});

test('search combines with filters and is cleared by privacy mode', async ({ page }) => {
  await skipOnboarding(page);
  await createEvent(page, '一起去咖啡店');
  await createEvent(page, '一起去湖边');
  const search = page.getByRole('searchbox', { name: '搜索回忆' });
  await search.fill('湖边');
  await expect(page.locator('.lv-event-card')).toHaveCount(1);
  await expect(page.locator('.lv-event-card')).toContainText('一起去湖边');
  await page.getByRole('button', { name: '牵手', exact: true }).click();
  await expect(page.getByText('没有符合条件的回忆')).toBeVisible();
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(search).toHaveValue('');
  await search.fill('咖啡');
  const privacy = page.getByRole('button', { name: '切换隐私模式' });
  await privacy.click();
  await expect(search).toHaveCount(0);
  await expect(page.locator('.lv-event-card, .lv-timeline-stage-strip, .lv-hero-stats')).toHaveCount(0);
  await page.getByRole('button', { name: '退出隐私模式', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(page.locator('.lv-event-card')).toHaveCount(2);
});

test('anniversaries can be created, reopened and hidden on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await skipOnboarding(page);
  await page.getByRole('link', { name: '纪念日' }).click();
  await page.getByRole('link', { name: '添加纪念日' }).click();
  await expect(page.getByRole('checkbox', { name: /每年纪念/ })).toBeChecked();
  await page.getByLabel('事件标题').fill('第一次旅行');
  await page.getByLabel('发生日期').fill('2020-02-29');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page).toHaveURL(/\/anniversaries$/);
  await page.reload();
  await expect(page.getByRole('heading', { name: '第一次旅行' })).toBeVisible();
  const privacy = page.getByRole('button', { name: '切换隐私模式' });
  await privacy.click();
  await expect(page.getByText('纪念日已隐藏')).toBeVisible();
  await expect(page.getByText('第一次旅行')).toHaveCount(0);
  await privacy.click();
  await page.getByRole('button', { name: '查看回忆 第一次旅行' }).click();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByRole('checkbox', { name: /每年纪念/ }).uncheck();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page).toHaveURL(/\/anniversaries$/);
  await expect(page.getByText('记住一个特别的日子')).toBeVisible();
});

test('album groups photos, supports preview keys and hides images across tabs', async ({ context, page }) => {
  await skipOnboarding(page);
  const photo = path.resolve(__dirname, '../../../src/Loveevo.App/wwwroot/icons/icon-192.png');
  for (const [date, title] of [['2022-05-01', '夏天'], ['2022-01-01', '冬天']]) {
    await page.getByRole('button', { name: /写下第一条回忆|记录新的回忆/ }).click();
    await page.getByLabel('事件标题').fill(title);
    await page.getByLabel('发生日期').fill(date);
    await page.locator('input[type=file]').setInputFiles(photo);
    await expect(page.getByAltText('待保存照片')).toBeVisible();
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByText('已保存到本机。')).toBeVisible();
    await page.getByRole('button', { name: '关闭', exact: true }).click();
  }
  await page.getByRole('link', { name: '相册' }).press('Enter');
  const tiles = page.locator('.lv-album-tile');
  await expect(tiles).toHaveCount(2);
  await expect(tiles.first()).toContainText('夏天');
  await page.getByLabel('照片月份').selectOption({ index: 2 });
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toContainText('冬天');
  await page.getByLabel('照片月份').selectOption({ index: 0 });
  await tiles.first().press('Enter');
  const preview = page.getByRole('dialog', { name: '相册预览' });
  await expect(preview.locator('img')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(preview).toContainText('冬天');
  await page.keyboard.press('Escape');
  await expect(preview).not.toBeVisible();
  await tiles.first().click();
  const second = await context.newPage();
  await skipOnboarding(second);
  await second.getByRole('button', { name: '切换隐私模式' }).click();
  await expect(page.getByText('相册已隐藏')).toBeVisible();
  await expect(page.locator('.lv-collection img')).toHaveCount(0);
  await expect(page.getByText('夏天')).toHaveCount(0);
  await second.close();
  await page.getByRole('button', { name: '切换隐私模式' }).click();
  await tiles.first().click();
  await preview.getByText('查看回忆').click();
  await expect(page.locator('.lv-event-detail h1')).toHaveText('夏天');
});

test('draft photos support drag, keyboard preview, cover and saved order', async ({ page }) => {
  await skipOnboarding(page);
  await page.getByText('写下第一条回忆').click();
  await page.getByLabel('事件标题').fill('三张相片');
  const buffer = require('node:fs').readFileSync(path.resolve(__dirname, '../../../src/Loveevo.App/wwwroot/icons/icon-192.png'));
  const files = ['a', 'b', 'c'].map(name => ({ name: name + '.png', mimeType: 'image/png', buffer }));
  const input = page.locator('input[type=file]');
  await input.setInputFiles(files);
  const photos = page.locator('.lv-photo-item');
  await expect(photos).toHaveCount(3);
  await photos.first().dragTo(photos.last());
  await expect(photos.last().locator('.lv-photo-open')).toHaveAccessibleName(/a\.png/);
  await photos.first().locator('.lv-photo-open').press('Enter');
  const dialog = page.getByRole('dialog', { name: '照片预览' });
  await expect(dialog).toContainText('b.png');
  await page.keyboard.press('ArrowRight');
  await expect(dialog).toContainText('c.png');
  await dialog.getByRole('button', { name: '设为封面' }).click();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(photos.first().locator('.lv-photo-open')).toBeFocused();
  await expect(photos.nth(1)).toHaveClass(/is-cover/);
  await photos.first().getByRole('button', { name: '移除待保存照片' }).click();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await input.setInputFiles(files[1]);
  await expect(photos).toHaveCount(3);
  await photos.last().getByRole('button', { name: '向前移动' }).press('Enter');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.reload();
  await page.getByRole('heading', { name: '三张相片' }).click();
  await expect(photos).toHaveCount(3);
  await expect(photos.first()).toHaveClass(/is-cover/);
  for (const [index, name] of ['c.png', 'b.png', 'a.png'].entries()) {
    await expect(photos.nth(index).locator('img')).toHaveAttribute('alt', name);
  }
  await photos.last().locator('.lv-photo-open').press('Enter');
  await page.keyboard.press('ArrowRight');
  await expect(dialog).toContainText('c.png');
  await dialog.getByRole('button', { name: '关闭预览' }).click();
  await expect(dialog).toHaveCount(0);
});

test('atomic writes and cross-tab privacy work with legacy storage and no Web Locks or BroadcastChannel', async ({ context, page }) => {
  await context.addInitScript(() => {
    delete window.BroadcastChannel;
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
  });
  await page.goto('/');
  await expect(page.getByText('先认识一下你们。')).toBeVisible();
  await page.evaluate(async () => {
    const db = await new Promise(resolve => {
      const request = indexedDB.open('loveevo', 1);
      request.onsuccess = () => resolve(request.result);
    });
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({
      schemaVersion: 1, revision: 12, profile: {}, stages: [{id: 'meet', name: '旧版阶段'}],
      preferences: { onboardingCompleted: true },
      events: [{ id: 'legacy', stageId: 'meet', title: '旧版回忆', occurredOn: '2020-01-01' }]
    }, 'app-data');
    await new Promise(resolve => tx.oncomplete = resolve);
    db.close();
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: '旧版回忆' })).toBeVisible();
  const other = await context.newPage();
  await skipOnboarding(other);
  const changes = await Promise.all([page, other].map(tab => tab.evaluate(() => window.loveevo.loadData())));
  const results = await Promise.all([page, other].map((tab, i) => tab.evaluate(data =>
    window.loveevo.commitData(data, [], [], false, data.revision, null), changes[i])));
  expect(results).toContain('conflict');
  expect(results).toContain(13);
  await page.getByRole('button', { name: '切换隐私模式' }).click();
  await expect(other.getByRole('heading', { name: '时间线已隐藏' })).toBeVisible();
  await other.getByRole('button', { name: '退出隐私模式' }).click();
  await expect(page.getByRole('heading', { name: '旧版回忆' })).toBeVisible();
});

test('settings preserve local edits and privacy removes sensitive tools in both tabs', async ({ page, context }) => {
  await skipOnboarding(page);
  const other = await context.newPage();
  await skipOnboarding(other);
  for (const tab of [page, other]) {
    await tab.setViewportSize({ width: 390, height: 844 });
    await openWorkspace(tab);
    await tab.getByRole('button', { name: '设置', exact: true }).click();
  }
  await other.getByLabel('我的称呼').fill('本页未保存');
  await page.getByLabel('我的称呼').fill('另一个标签页');
  await page.getByRole('button', { name: '保存资料' }).click();
  await expect(other.getByRole('alert')).toContainText('已保留当前输入');
  await expect(other.getByLabel('我的称呼')).toHaveValue('本页未保存');
  await other.getByRole('button', { name: '载入最新资料' }).click();
  await expect(other.getByLabel('我的称呼')).toHaveValue('另一个标签页');
  await page.getByRole('button', { name: '深色' }).click();
  await expect(other.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: '切换隐私模式' }).click();
  await expect(other.getByText('资料、备份和回收站已隐藏')).toBeVisible();
  await expect(other.getByRole('button', { name: '导出备份' })).toHaveCount(0);
  await other.getByRole('button', { name: '总览', exact: true }).click();
  await expect(other.getByText('关系总览已隐藏')).toBeVisible();
  await expect(other.locator('canvas')).toHaveCount(0);
  await other.getByRole('button', { name: '阶段', exact: true }).click();
  await expect(other.getByText('阶段已隐藏')).toBeVisible();
  await expect(other.getByText('牵手')).toHaveCount(0);
});

test('autosaved draft recovers compressed photos and text after tab loss and disappears on save', async ({ page, context }) => {
  await skipOnboarding(page);
  await page.getByText('写下第一条回忆').click();
  await page.getByLabel('事件标题').fill('没写完的信');
  await page.getByLabel('发生日期').fill('2023-05-20');
  await page.getByRole('checkbox', { name: /每年纪念/ }).check();
  await page.locator('input[type=file]').setInputFiles(path.resolve(__dirname, '../../../src/Loveevo.App/wwwroot/icons/icon-192.png'));
  await expect(page.getByAltText('待保存照片')).toBeVisible();
  await expect(page.getByText('草稿已保存在本机')).toBeVisible();
  await page.getByRole('textbox', { name: /^回忆/ }).fill('今天看到一棵开花的树');
  await expect(page.getByText('草稿已保存在本机')).toBeVisible();
  const next = await context.newPage();
  await page.close();
  await next.setViewportSize({ width: 390, height: 844 });
  await skipOnboarding(next);
  const shelf = next.getByRole('region', { name: '本机草稿' });
  await expect(shelf).toContainText('没写完的信');
  await expect(next.locator('.lv-event-card')).toHaveCount(0);
  await next.getByRole('button', { name: '切换隐私模式' }).click();
  await expect(shelf).toHaveCount(0);
  await expect(next.getByText('没写完的信')).toHaveCount(0);
  await next.getByRole('button', { name: '退出隐私模式' }).click();
  await shelf.getByRole('link', { name: '继续编辑' }).press('Enter');
  await expect(next.getByLabel('事件标题')).toHaveValue('没写完的信');
  await expect(next.getByRole('textbox', { name: /^回忆/ })).toHaveValue('今天看到一棵开花的树');
  await expect(next.getByRole('checkbox', { name: /每年纪念/ })).toBeChecked();
  await expect(next.getByAltText('待保存照片')).toBeVisible();
  await next.getByRole('button', { name: '保存', exact: true }).click();
  await expect(next.getByText('已保存到本机。')).toBeVisible();
  await next.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(next.locator('.lv-event-card img')).toBeVisible();
  await next.reload();
  await expect(next.locator('.lv-event-card img')).toBeVisible();
  await expect(shelf).toHaveCount(0);
});

test('two tabs cannot overwrite or discard a newer revision of a recovered draft', async ({ page, context }) => {
  await skipOnboarding(page);
  await page.getByText('写下第一条回忆').click();
  await page.getByLabel('事件标题').fill('共同草稿');
  await expect(page.getByText('草稿已保存在本机')).toBeVisible();
  const second = await context.newPage();
  await skipOnboarding(second);
  await second.getByRole('link', { name: '继续编辑' }).click();
  await expect(second.getByLabel('事件标题')).toHaveValue('共同草稿');
  await page.getByLabel('事件标题').fill('第一页的更新');
  await expect(page.getByText('草稿已保存在本机')).toBeVisible();
  await second.getByLabel('事件标题').fill('过期版本');
  await expect(second.getByText(/其他页面已更改草稿/)).toBeVisible();
  await second.getByRole('button', { name: '保存', exact: true }).click();
  await expect(second.getByRole('alert')).toContainText('草稿或本机数据已在其他页面更改');
  await second.getByRole('button', { name: '关闭', exact: true }).click();
  await second.getByText('放弃修改').click();
  await expect(second.locator('.lv-draft-row')).toContainText('第一页的更新');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByText('放弃修改').click();
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
  await expect(second.locator('.lv-draft-row')).toHaveCount(0);
});

test('stale permanent delete confirmation cannot delete a restored memory', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await skipOnboarding(page);
  await createEvent(page, '保留这条');
  await page.getByRole('heading', { name: '保留这条' }).click();
  await page.getByRole('button', { name: '删除', exact: true }).click();
  await page.getByRole('button', { name: '移到回收站' }).click();
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
  const other = await context.newPage();
  await other.setViewportSize({ width: 390, height: 844 });
  await skipOnboarding(other);
  for (const tab of [page, other]) {
    await openWorkspace(tab);
    await tab.getByRole('button', { name: '设置', exact: true }).click();
  }
  await page.getByRole('button', { name: '永久删除 保留这条' }).click();
  await other.getByRole('button', { name: '恢复 保留这条' }).click();
  await expect(other.getByText('已恢复到时间线。')).toBeVisible();
  await page.getByRole('alertdialog').getByRole('button', { name: '永久删除' }).click();
  await expect(page.getByText(/状态已改变/)).toBeVisible();
  await returnToTimeline(page);
  await expect(page.getByRole('heading', { name: '保留这条' })).toBeVisible();
});

test('replacement preview protects local changes and clears obsolete drafts on confirmed retry', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await skipOnboarding(page);
  await createEvent(page, '备份里的回忆');
  await openWorkspace(page);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出备份' }).click();
  const zip = await (await pending).path();
  const other = await context.newPage();
  await skipOnboarding(other);
  const replace = page.getByLabel('导入时替换现有全部数据');
  await replace.check();
  await page.getByLabel("导入备份", {exact:true}).setInputFiles(zip);
  const preview = page.getByRole('alertdialog', { name: '确认替换全部数据' });
  await expect(preview).toContainText('本机 1 条回忆');
  await createEvent(other, '刚写下的新内容');
  await preview.getByRole('button', { name: '替换全部数据' }).click();
  await expect(page.getByText(/本机数据已更改，导入已停止/)).toBeVisible();
  await expect(other.getByText('刚写下的新内容')).toBeVisible();
  await other.getByRole('button', { name: '记录新的回忆' }).click();
  await other.getByLabel('事件标题').fill('不该复活的草稿');
  await expect(other.getByText('草稿已保存在本机')).toBeVisible();
  await replace.check();
  await page.getByLabel("导入备份", {exact:true}).setInputFiles(zip);
  await expect(preview).toContainText('本机 2 条回忆');
  await preview.getByRole('button', { name: '替换全部数据' }).press('Enter');
  await expect(page.getByRole('alertdialog', { name:'核对安全副本' })).toBeVisible();
  await other.getByLabel('事件标题').fill('核对时刚更新的草稿');
  await expect(other.getByText('草稿已保存在本机')).toBeVisible();
  await page.getByRole('button', { name: '已核对，继续替换' }).click();
  await expect(page.getByText(/本机数据已更改，导入已停止/)).toBeVisible();
  await replace.check();
  await page.getByLabel("导入备份", {exact:true}).setInputFiles(zip);
  await expect(preview).toContainText('1 份草稿将替换为 0 份');
  await preview.getByRole('button', { name: '替换全部数据' }).click();
  await page.getByRole('button', { name: '已核对，继续替换' }).click();
  await expect(page.getByText(/已导入 1 条回忆/)).toBeVisible();
  await other.getByRole('button', { name: '保存', exact: true }).click();
  await expect(other.getByRole('alert')).toContainText('草稿或本机数据已在其他页面更改');
  await returnToTimeline(page);
  await expect(page.locator('.lv-event-card')).toHaveCount(1);
  await expect(page.locator('.lv-drafts')).toHaveCount(0);
});

test('encrypted backup recovers drafts with photos and rejects incorrect passwords', async ({ page, context }) => {
  await skipOnboarding(page);
  await page.getByText('写下第一条回忆').click();
  await page.getByLabel('事件标题').fill('密码保护的草稿');
  await page.locator('input[type=file]').setInputFiles(path.resolve(__dirname, '../../../src/Loveevo.App/wwwroot/icons/icon-192.png'));
  await expect(page.getByAltText('待保存照片')).toBeVisible();
  await expect(page.getByText('草稿已保存在本机')).toBeVisible();
  const tab = await context.newPage();
  await page.close();
  await tab.setViewportSize({ width: 390, height: 844 });
  await skipOnboarding(tab);
  await openWorkspace(tab);
  await tab.getByRole('button', { name: '设置', exact: true }).click();
  await tab.getByLabel(/导出时包含本机草稿/).check();
  await tab.getByLabel(/密码保护/).check();
  const password = tab.getByLabel('备份密码', { exact: true });
  await password.fill('test-passphrase-01');
  await tab.getByLabel(/再次输入密码/).fill('test-passphrase-01');
  const pending = tab.waitForEvent('download');
  await tab.getByRole('button', { name: '导出备份' }).click();
  const file = await pending;
  expect(file.suggestedFilename()).toMatch(/[.]loveevo$/);
  const archive = await file.path();
  const picker = tab.getByLabel("导入备份", {exact:true});
  await password.fill('wrong-password');
  await picker.setInputFiles(archive);
  await expect(tab.getByText(/密码错误或备份已损坏/)).toBeVisible();
  await expect(password).toHaveValue('');
  await returnToTimeline(tab);
  await tab.getByRole('button', { name: /删除草稿/ }).click();
  await tab.getByRole('alertdialog').getByText('删除草稿', {exact: true}).last().click();
  await expect(tab.locator('.lv-drafts')).toHaveCount(0);
  await openWorkspace(tab);
  await tab.getByRole('button', { name: '设置', exact: true }).click();
  await tab.getByLabel(/密码保护/).check();
  await password.fill('test-passphrase-01');
  await tab.getByLabel('导入时替换现有全部数据').check();
  await picker.setInputFiles(archive);
  await expect(tab.getByRole('alertdialog')).toContainText('0 份草稿将替换为 1 份');
  await tab.getByRole('button', { name: '替换全部数据', exact: true }).click();
  await tab.getByRole('button', { name: '已核对，继续替换' }).click();
  await expect(tab.getByText(/已导入 0 条回忆/)).toBeVisible();
  await returnToTimeline(tab);
  await tab.getByRole('link', { name: '继续编辑' }).click();
  await expect(tab.getByLabel('事件标题')).toHaveValue('密码保护的草稿');
  await expect(tab.getByAltText('待保存照片')).toBeVisible();
});

test('batch favorites, pinning and location filters survive navigation', async ({page}) => {
  await skipOnboarding(page);
  await createEvent(page, '普通回忆');
  await page.getByText('记录新的回忆').click();
  await page.getByLabel('事件标题').fill('特别回忆');
  await page.getByLabel('地点').fill('海边');
  await page.locator('summary').filter({hasText:'心情与收藏'}).click();
  await page.getByLabel('置顶到时间线').check();
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  const cards = page.locator('.lv-event-card');
  await expect(cards.first()).toContainText('特别回忆');
  await page.getByText('多选', {exact:true}).click();
  await cards.first().press('Enter');
  await expect(cards.first()).toHaveAttribute('aria-checked','true');
  await page.getByRole('button',{name:'收藏',exact:true}).click();
  await expect(cards.first()).toContainText('收藏');
  await page.reload();
  await page.getByText('筛选与排序').click();
  await page.getByLabel('只看收藏').check();
  await expect(cards).toHaveCount(1);
  await page.getByLabel('按地点筛选').fill('湖边');
  await expect(cards).toHaveCount(0);
  await page.getByLabel('按地点筛选').fill('海边');
  await expect(cards).toHaveCount(1);
  await page.getByLabel('只看有照片的回忆').check();
  await expect(cards).toHaveCount(0);
});

test('photo gestures, duplicate filter, batch download and album return', async ({page}) => {
  await page.setViewportSize({width:390,height:844});
  await skipOnboarding(page);
  await page.getByText('写下第一条回忆').click();
  await page.getByLabel('事件标题').fill('看海');
  const photo = path.resolve(__dirname, '../../../src/Loveevo.App/wwwroot/icons/icon-192.png');
  await page.locator('input[type=file]').setInputFiles([photo, photo]);
  await expect(page.getByAltText('待保存照片')).toHaveCount(2);
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await page.getByRole('button',{name:'关闭',exact:true}).click();
  await page.getByRole('link',{name:'相册'}).click();
  await page.getByLabel('照片月份').selectOption({index:1});
  const month = await page.getByLabel('照片月份').inputValue();
  await page.getByLabel(/只看重复照片/).check();
  await page.getByText('选择照片').click();
  const tiles = page.locator('.lv-album-tile');
  await expect(tiles.first().locator('img')).toHaveAttribute('src', /^data:image/);
  await tiles.first().press('Enter');
  await tiles.last().click();
  const download = page.waitForEvent('download');
  await page.getByText('下载所选（2）').click();
  expect((await download).suggestedFilename()).toBe('loveevo-photos.zip');
  await page.getByText('退出多选').click();
  await tiles.first().click();
  await page.getByText('全屏').click();
  const area = page.locator('.lv-preview-image');
  await expect(area.locator('img')).toBeVisible();
  const box = await area.boundingBox();
  await page.mouse.move(box.x + 270, box.y + 140);
  await page.mouse.down();
  await page.mouse.move(box.x + 70, box.y + 140, {steps:4});
  await page.mouse.up();
  await expect(page.getByRole('dialog')).toContainText('2 / 2');
  const touch = await page.context().newCDPSession(page);
  const point = (x, id) => ({ x:box.x + x, y:box.y + 140, id });
  await touch.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[point(140,1), point(220,2)] });
  await touch.send('Input.dispatchTouchEvent', { type:'touchMove', touchPoints:[point(80,1), point(300,2)] });
  await touch.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
  await expect.poll(() => area.evaluate(el => el.style.getPropertyValue('--photo-transform'))).toMatch(/scale[(][23]/);
  await page.getByText('缩放').click();
  await page.getByText('缩放').click();
  await expect.poll(() => area.evaluate(el => el.style.getPropertyValue('--photo-transform'))).toContain('scale(2)');
  await page.getByText('查看回忆').click();
  await page.getByRole('button',{name:'返回'}).click();
  await expect(page.getByLabel('照片月份')).toHaveValue(month);
});

test('copying a conflicting draft preserves both versions', async ({page,context}) => {
  await skipOnboarding(page);
  await page.getByText('写下第一条回忆').click();
  await page.getByLabel('事件标题').fill('最初版本');
  await expect(page.getByText('草稿已保存在本机')).toBeVisible();
  const second = await context.newPage();
  await skipOnboarding(second);
  await second.getByRole('link', { name:'继续编辑' }).click();
  await expect(second.getByLabel('事件标题')).toHaveValue('最初版本');
  await page.getByLabel('事件标题').fill('甲的草稿');
  await expect(page.getByText('草稿已保存在本机')).toBeVisible();
  await second.getByLabel('事件标题').fill('乙的回忆');
  await second.getByRole('button', { name:'另存为新回忆' }).click();
  await second.getByRole('alertdialog').getByRole('button', { name:'另存为新回忆' }).click();
  await expect(second.getByText('已保存到本机。')).toBeVisible();
  await second.getByRole('button', {name:'关闭',exact:true}).click();
  await expect(second.locator('.lv-event-card')).toContainText('乙的回忆');
  await expect(second.locator('.lv-draft-row')).toContainText('甲的草稿');
});
