const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;

async function skipOnboarding(page) {
  await page.goto('/');
  await expect(page.locator('.lv-onboarding, .lv-timeline-page')).toBeVisible();
  const skip = page.getByRole('button', { name: '暂时跳过' });
  if (await skip.isVisible()) await skip.click();
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
}

async function openWorkspace(page) {
  await skipOnboarding(page);
  await page.getByRole('link', { name: '工作台', exact: true }).click();
  await expect(page.locator('.lv-workspace')).toBeVisible();
}

async function scan(page) {
  return new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
}

test('desktop workspace meets automated WCAG 2.2 AA checks', async ({ page }) => {
  await openWorkspace(page);
  const overview = page.getByRole('region', { name: '统计图表与存储', exact: true });
  await overview.focus();
  await expect(overview).toBeFocused();
  expect((await scan(page)).violations).toEqual([]);
});

test('mobile timeline and workspace meet automated WCAG 2.2 AA checks', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await skipOnboarding(page);
  expect((await scan(page)).violations).toEqual([]);
  await page.getByRole('link', { name: '工作台', exact: true }).click();
  await expect(page.locator('.lv-mobile-app')).toBeVisible();
  expect((await scan(page)).violations).toEqual([]);
});

test('event editor and unsaved-change dialog meet automated WCAG checks', async ({ page }) => {
  await skipOnboarding(page);
  await page.getByRole('button', { name: '写下第一条回忆' }).click();
  await expect(page.getByRole('heading', { name: '记录这一刻' })).toBeVisible();
  expect((await scan(page)).violations).toEqual([]);

  await page.getByLabel('事件标题').fill('可访问性检查');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.getByRole('heading', { name: '未保存的修改' })).toBeVisible();
  await page.locator('.lv-dialog').evaluate(async element => {
    await Promise.all(element.getAnimations({ subtree: true }).map(animation => animation.finished));
  });
  expect((await scan(page)).violations).toEqual([]);
});

test('mobile filters and saved memory meet automated WCAG checks', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await skipOnboarding(page);
  await page.getByText('写下第一条回忆').click();
  await page.getByLabel('事件标题').fill('一起散步');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '筛选与排序' }).press('Enter');
  await expect(page.getByLabel('开始日期')).toBeVisible();
  expect((await scan(page)).violations).toEqual([]);
});

test('album and anniversary screens meet automated WCAG checks', async ({ page }) => {
  await skipOnboarding(page);
  await page.getByRole('link', { name: '纪念日', exact: true }).click();
  await page.getByRole('link', { name: '添加纪念日' }).click();
  await page.getByLabel('事件标题').fill('第一次一起看展');
  await page.locator('input[type=file]').setInputFiles(require('node:path').resolve(__dirname, '../../../src/Loveevo.App/wwwroot/icons/icon-192.png'));
  await expect(page.getByAltText('待保存照片')).toBeVisible();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  for (const width of [1366, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const name of ['纪念日', '相册']) {
      await page.getByRole('link', { name, exact: true }).click();
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
      expect(await page.locator('.lv-timeline-page').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      if (width !== 320) expect((await scan(page)).violations).toEqual([]);
    }
  }
  await page.locator('.lv-album-tile').press('Enter');
  await expect(page.getByRole('dialog').locator('img')).toBeVisible();
  expect((await scan(page)).violations).toEqual([]);
});

test('month archive and long search excerpts support keyboard, mobile and WCAG', async ({ page }) => {
  await skipOnboarding(page);
  for (const [day, title] of [['2024-02-29', '雨后的散步'], ['2025-01-01', '雪地里的散步']]) {
    await page.getByRole('button', { name: /写下第一条回忆|记录新的回忆/ }).click();
    await page.getByLabel('事件标题').fill(title);
    await page.getByLabel('发生日期').fill(day);
    await page.getByLabel('地点').fill('湖边');
    await page.getByRole('textbox', { name: /^回忆/ }).fill('🌿'.repeat(70) + '<b>Lake</b> 沿着湖边散步');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByText('已保存到本机。')).toBeVisible();
    await page.getByRole('button', { name: '关闭', exact: true }).click();
  }
  const search = page.getByRole('searchbox');
  await search.fill(' lake ');
  const cards = page.locator('.lv-event-card');
  await expect(cards.locator('mark')).toHaveText(['Lake', 'Lake']);
  await expect(cards.first().locator('p')).toContainText('<b>Lake</b>');
  await expect(cards.locator('b')).toHaveCount(0);
  await page.getByRole('button', { name: /2024 年 2 月/ }).press('Enter');
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('雨后的散步');
  expect((await scan(page)).violations).toEqual([]);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect((await scan(page)).violations).toEqual([]);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 320, height: 740 });
  const months = page.getByLabel('回忆月份', { exact: true });
  await expect(months).toHaveValue('2024-02-01');
  await months.selectOption('2025-01-01');
  await expect(cards).toContainText('雪地里的散步');
  await page.getByRole('button', { name: '筛选与排序' }).click();
  await expect(page.getByLabel('开始日期')).toHaveValue('2025-01-01');
  await page.getByLabel('结束日期').fill('2024-01-01');
  await expect(page.getByRole('alert')).toContainText('开始日期晚于结束日期');
  await page.getByRole('button', { name: '交换日期' }).click();
  await expect(cards).toHaveCount(2);
  await page.getByRole('button', { name: '清除日期筛选' }).click();
  await expect(search).toHaveValue(' lake ');
  await expect(months).toHaveValue('');
  await search.fill('湖边');
  await expect.poll(async () => (await search.boundingBox()).y).toBeGreaterThanOrEqual(116);
  await expect(cards.locator('.lv-location mark')).toHaveCount(2);
  await expect(cards.locator('p mark')).toHaveCount(2);
  expect(await page.locator('.lv-timeline-page').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect((await scan(page)).violations).toEqual([]);
  await page.getByRole('button', { name: '切换隐私模式' }).click();
  await expect(page.locator('mark, .lv-months, .lv-active-filters, .lv-event-date')).toHaveCount(0);
});

test('mobile photo controls and native preview meet automated WCAG checks', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await skipOnboarding(page);
  await page.getByText('写下第一条回忆').click();
  const photo = require('node:path').resolve(__dirname, '../../../src/Loveevo.App/wwwroot/icons/icon-192.png');
  await page.locator('input[type=file]').setInputFiles([photo, photo]);
  await expect(page.locator('.lv-photo-item')).toHaveCount(2);
  expect(await page.locator('.lv-create-page').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect((await scan(page)).violations).toEqual([]);
  await page.locator('.lv-photo-open').last().press('Enter');
  await expect(page.getByRole('dialog', { name: '照片预览' })).toBeVisible();
  expect((await scan(page)).violations).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.locator('.lv-photo-open').last()).toBeFocused();
  await page.getByRole('button', { name: '移除待保存照片' }).first().click();
  await expect(page.locator('.lv-photo-item')).toHaveClass(/is-cover/);
  await page.locator('input[type=file]').setInputFiles(Array(9).fill(photo));
  await expect(page.getByRole('alert')).toContainText('还可添加 8 张照片');
  await expect(page.locator('.lv-photo-item')).toHaveCount(1);
});

test('local drafts, discard confirmation and settings work at narrow widths and meet WCAG', async ({ page, context }) => {
  await skipOnboarding(page);
  await page.getByRole('button', { name: '写下第一条回忆' }).click();
  await page.getByLabel('事件标题').fill('这是非常长的草稿标题'.repeat(6));
  await expect(page.getByText('草稿已保存在本机')).toBeVisible();
  const next = await context.newPage();
  await page.close();
  await skipOnboarding(next);
  for (const width of [1366, 320]) {
    await next.setViewportSize({ width, height: 800 });
    await expect(next.getByRole('region', { name: '本机草稿' })).toBeVisible();
    expect(await next.locator('.lv-timeline-page').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect((await scan(next)).violations).toEqual([]);
  }
  const remove = next.getByRole('button', { name: /删除草稿 这是/ });
  await remove.press('Enter');
  const dialog = next.getByRole('alertdialog');
  await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
  await next.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(remove).toBeFocused();
  await remove.press('Enter');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '删除草稿' }).press('Enter');
  await expect(next.locator('.lv-drafts')).toHaveCount(0);
  await next.getByRole('link', { name: '工作台' }).click();
  await next.getByRole('button', { name: '设置', exact: true }).press('Enter');
  await expect(next.getByRole('heading', { name: '完整备份' })).toBeVisible();
  expect(await next.locator('.lv-mobile-content').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect((await scan(next)).violations).toEqual([]);
  await next.getByRole('button', { name: '切换隐私模式' }).press('Enter');
  await expect(next.getByText('资料、备份和回收站已隐藏')).toBeVisible();
  expect((await scan(next)).violations).toEqual([]);
});

test('custom dates, calendar alarms and history are accessible and private', async ({ page }) => {
  await skipOnboarding(page);
  await page.getByText('写下第一条回忆').click();
  const day = await page.getByLabel('发生日期').inputValue();
  await page.getByLabel('事件标题').fill('那年今天');
  await page.getByLabel('发生日期').fill('2000' + day.slice(4));
  await page.getByRole('button', {name:'保存',exact:true}).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await page.getByRole('button', {name:'关闭',exact:true}).click();
  await page.getByRole('link', {name:'纪念日'}).press('Enter');
  await expect(page.getByText('历史上的今天')).toBeVisible();
  await page.getByRole('button', { name:'自定义日期' }).press('Enter');
  await expect(page.getByLabel('日期名称')).toBeFocused();
  await page.getByLabel('日期名称').fill('旅行计划');
  await page.getByLabel('目标日期').fill('2040-02-29');
  await page.getByRole('button', { name:'保存日期' }).press('Enter');
  await expect(page.getByRole('heading', { name:'旅行计划' })).toBeVisible();
  await page.reload();
  await page.getByRole('button', {name:'提醒我 旅行计划'}).click();
  await page.getByLabel('日历提醒时间').selectOption('3');
  for (const width of [1366,320]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.locator('.lv-timeline-page').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect((await scan(page)).violations).toEqual([]);
  }
  const download = page.waitForEvent('download');
  await page.getByText('下载日历提醒').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('loveevo-20400229.ics');
  expect(require('node:fs').readFileSync(await file.path(), 'utf8')).toContain('TRIGGER:-P3D');
  await page.getByRole('button',{name:'切换隐私模式'}).click();
  await expect(page.getByText('纪念日已隐藏')).toBeVisible();
  await expect(page.getByText(/那年今天|旅行计划/)).toHaveCount(0);
});
