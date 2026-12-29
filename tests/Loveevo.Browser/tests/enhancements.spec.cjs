const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const fs = require('node:fs');
const path = require('node:path');

async function start(page) {
  await page.goto('/');
  await page.getByText('暂时跳过').click();
  await expect(page.locator('.lv-timeline-page')).toBeVisible();
}

async function scan(page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(results.violations).toEqual([]);
}

test('legacy data, paging, filtered draws, favorite, year export and privacy', async ({ page }) => {
  await start(page);
  await page.evaluate(async () => {
    const data = await loveevo.loadData();
    delete data.preferences.book;
    data.events = Array.from({length: 40}, (_, i) => ({
      id: String(i), title: '海边' + i, stageId: data.stages[0].id,
      occurredOn: '2024-02-29', isPinned: i === 39, location: '青岛'
    }));
    await loveevo.commitData(data, [], [], false, data.revision, null);
  });
  await page.reload();
  const cards = page.locator('.lv-event-card');
  await expect(cards).toHaveCount(36);
  await expect(cards.first()).toContainText('海边39');
  await page.getByText(/继续浏览 ·/).press('Enter');
  await expect(cards).toHaveCount(40);
  await page.getByLabel('搜索回忆').fill('海边3');
  await expect(cards).toHaveCount(11);
  await page.getByText('重温一刻').click();
  const title = page.locator('.lv-year-intro h2');
  const first = await title.innerText();
  await page.getByText('再抽一次').click();
  await expect(title).not.toHaveText(first);
  await page.getByRole('button', { name: '收藏', exact: true }).click();
  await expect(page.getByText('取消收藏')).toBeVisible();
  await page.getByText('年度报告').click();
  await page.getByLabel('报告年份').selectOption('2024');
  await expect(page.getByText(/年度收藏 · 1/)).toBeVisible();
  await scan(page);
  await page.setViewportSize({width: 360, height: 760});
  await page.emulateMedia({colorScheme: 'dark', reducedMotion: 'reduce'});
  await scan(page);
  const download = page.waitForEvent('download');
  await page.getByText('导出高清长图').click();
  const png = fs.readFileSync(await (await download).path());
  expect(png.readUInt32BE(16)).toBe(1800);
  await page.getByRole('button', { name: '切换隐私模式' }).click();
  await expect(page.getByText('年度报告已隐藏')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('青岛');
});

test('personal cover, saved download confirmation and failure recovery', async ({page}) => {
  await start(page);
  await page.getByText('个性化设置').click();
  await page.getByText('纪念册个性化').click();
  await page.getByLabel('纪念册名称').fill('晴天手记');
  await page.getByLabel('首页封面').setInputFiles(path.resolve(__dirname, '../../../src/Loveevo.App/wwwroot/icons/icon-192.png'));
  await expect(page.getByLabel('裁剪缩放')).toBeVisible();
  await page.getByText('松林').click();
  await page.getByText('保存个性化').click();
  await expect(page.getByText('个性化已保存。')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByText('导出备份', {exact:true}).click();
  await download;
  await expect.poll(() => page.evaluate(() => loveevo.backupTime())).toBeNull();
  await page.getByText('已检查下载并确认保存').click();
  await expect.poll(() => page.evaluate(() => loveevo.backupTime())).not.toBeNull();
  await page.getByLabel('导入时替换现有全部数据').check();
  await page.getByLabel('导入备份', {exact:true}).setInputFiles({name:'bad.zip',mimeType:'application/zip',buffer:Buffer.from('PKbad')});
  await expect(page.getByText(/导入失败/)).toBeVisible();
  await page.goto('/');
  await expect(page.getByRole('heading', {name:'晴天手记'})).toBeVisible();
  await expect(page.locator('.lv-book-cover')).toBeVisible();
  await page.getByRole('button', {name:'切换隐私模式'}).click();
  await expect(page.locator('.lv-book-cover')).toHaveCount(0);
});

test('stale Atlas layouts cannot overwrite the current layout and inspection preserves orphans', async ({page, context}) => {
  await start(page);
  const tab = await context.newPage();
  await tab.goto('/');
  await expect(tab.locator('.lv-timeline-page')).toBeVisible();
  const old = await tab.evaluate(() => loveevo.getLayout());
  expect(await page.evaluate(old => loveevo.saveLayout('<layout/>', old), old)).toBe(true);
  expect(await tab.evaluate(old => loveevo.saveLayout('stale', old), old)).toBe(false);
  expect(await tab.evaluate(() => loveevo.getLayout())).toBe('<layout/>');
  const reports = await tab.evaluate(async () => {
    const db = await openDatabase();
    db.transaction('photos', 'readwrite').objectStore('photos').put({id:'unused',blob:new Blob(['test'])});
    return [await loveevo.inspectPhotos(), await loveevo.inspectPhotos()];
  });
  expect(reports[0]).toContain('未关联 1 张');
  expect(reports[1]).toEqual(reports[0]);
});

test('calendar separates past plans, keyboard reveals selected date and privacy removes titles', async ({page}) => {
  await start(page);
  await page.evaluate(async () => {
    const d = await loveevo.loadData();
    d.specialDates = [
      { id: '1'.repeat(32), title: '已结束旅行', date:'2021-01-01', annual:false },
      { id: '2'.repeat(32), title: '春日计划', date:'2024-03-21', annual:true }
    ];
    await loveevo.commitData(d, [], [], false, d.revision, null);
  });
  await page.goto('/anniversaries');
  await expect(page.getByText('已过去的计划')).toBeVisible();
  await page.getByText('日历视图').press('Enter');
  await page.setViewportSize({width:320,height:740});
  await scan(page);
  await page.getByRole('button', {name:'春日计划'}).press('Enter');
  await expect(page.getByText('下载日历提醒')).toBeVisible();
  await page.getByRole('button', {name:'切换隐私模式'}).click();
  await expect(page.locator('body')).not.toContainText('春日计划');
});

test('injected quota error rolls back metadata and photo in the same transaction', async ({page}) => {
  await start(page);
  const outcome = await page.evaluate(async () => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'photos') throw new DOMException('quota', 'QuotaExceededError');
      return put.apply(this, args);
    };
    const data = await loveevo.loadData();
    data.profile.partnerOneName = '写入失败';
    let message = '';
    try {
      await loveevo.commitData(data, [{id:'no-space',data:new Uint8Array(32)}], [], false, data.revision, null);
    } catch (error) { message = error.message; }
    finally { IDBObjectStore.prototype.put = put; }
    const latest = await loveevo.loadData();
    return [message, data.revision === latest.revision, latest.profile.partnerOneName, await loveevo.getPhotoBytes('no-space')];
  });
  expect(outcome).toEqual([expect.stringContaining('空间不足'), true, '', null]);
});

test('download exceptions and stale replacement leave confirmation and layout intact', async ({page}) => {
  await start(page);
  await page.getByText('个性化设置').click();
  await page.evaluate(() => { loveevo.downloadFile = () => { throw Error('模拟下载失败'); }; });
  await page.getByText('导出备份', {exact:true}).click();
  await expect(page.getByText(/导出失败/)).toBeVisible();
  expect(await page.evaluate(() => loveevo.backupTime())).toBeNull();
  await expect(page.getByText('已检查下载并确认保存')).toHaveCount(0);
  const result = await page.evaluate(async () => {
    const data = await loveevo.loadData();
    const old = await loveevo.getLayout();
    await loveevo.saveLayout('new', old);
    const reply = await loveevo.commitData(data, [], [], true, data.revision, 'replacement', null,
        {checkLayout:true, expectedLayout:old, items:[]});
    return [reply, await loveevo.getLayout()];
  });
  expect(result).toEqual(['conflict','new']);
});

test('optional file picker verifies a real sandbox file before updating the backup time', async ({ page }) => {
  await page.addInitScript(() => {
    window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('demo.zip', { create:true });
  });
  await start(page);
  await page.getByText('个性化设置').click();
  await page.getByText('选择位置保存并校验').click();
  await expect(page.getByText('文件已保存，回读校验通过。')).toBeVisible();
  const saved = await page.evaluate(async () => {
    const file = await (await window.showSaveFilePicker()).getFile();
    return [await file.slice(0,2).text(), !!(await loveevo.backupTime())];
  });
  expect(saved).toEqual(['PK', true]);
});
