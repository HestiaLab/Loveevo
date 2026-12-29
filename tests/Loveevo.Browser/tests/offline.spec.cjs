const { test, expect } = require('@playwright/test');

const publishedUrl = process.env.PUBLISHED_URL || 'http://127.0.0.1:5174/';

test('published PWA opens and records events offline', async ({ page, context }) => {
  await page.goto(publishedUrl);
  await expect(page.locator('.lv-onboarding, .lv-timeline-page')).toBeVisible();
  const skip = page.getByRole('button', { name: '暂时跳过' });
  if (await skip.isVisible()) await skip.click();
  await expect(page.locator('.lv-timeline-page')).toBeVisible();

  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));

  await page.getByRole('button', { name: '写下第一条回忆' }).click();
  await expect(page).toHaveURL(new URL('workspace?new=1', publishedUrl).href);
  await page.getByLabel('事件标题').fill('离线记录');
  await page.getByRole('checkbox', { name: /每年纪念/ }).check();
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page).toHaveURL(publishedUrl);
  await page.getByRole('link', { name: '工作台', exact: true }).click();
  await expect(page.locator('.lv-workspace')).toBeVisible();
  await page.getByRole('link', { name: '时间线', exact: true }).click();
  await expect(page).toHaveURL(publishedUrl);

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
  await expect(page.getByRole('heading', { name: '离线记录' })).toBeVisible();

  for (const [name, route] of [['相册', 'album'], ['纪念日', 'anniversaries']]) {
    await page.getByRole('link', { name, exact: true }).click();
    await expect(page).toHaveURL(new URL(route, publishedUrl).href);
    await page.reload();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('heading', { name: '离线记录' })).toBeVisible();
  await page.getByRole('link', { name: '时间线', exact: true }).click();
  await page.getByRole('button', { name: '记录新的回忆' }).click();
  await page.getByLabel('事件标题').fill('断网也能写');
  await expect(page.getByText('草稿已保存在本机')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('link', { name: '继续编辑' }).press('Enter');
  await expect(page.getByLabel('事件标题')).toHaveValue('断网也能写');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByText('已保存到本机。')).toBeVisible();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByText("年度报告").click();
  await page.reload();
  await expect(page.getByText("十二个月的足迹")).toBeVisible();
  const image = page.waitForEvent("download");
  await page.getByText("导出高清长图").click();
  expect((await image).suggestedFilename()).toMatch(/Loveevo-\d{4}\.png/);
  await context.setOffline(false);
});
