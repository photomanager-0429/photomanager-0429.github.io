// @ts-check
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { launch, openApp, pollPage } from '../helpers/app.mjs';
import { makePng } from '../helpers/png.mjs';

/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
before(async () => { env = await launch(); });
after(async () => { await env.close(); });

/** @param {import('playwright').Page} page */
const summary = (page) =>
  page.evaluate(() => ['enclosedItemCount', 'enclosedPhotoCount'].map((id) => Number((document.getElementById(id)?.textContent || '').trim())));

/** 封入生写真の記録を1件作り、yori スロットに画像を登録する。 @param {import('playwright').Page} page @param {string} title */
async function addEnclosedWithPhoto(page, title) {
  await page.locator('[data-home-page="enclosed"]').click();
  await page.locator('#enclosedAddButton').click();
  await page.locator('#enclosedMemberInput').selectOption('hana');
  await page.locator('#enclosedTitleInput').fill(title);
  await page.locator('#saveEnclosedEditButton').click();
  const slotButton = page.locator('#enclosedList [data-enclosed-slot="yori"]').first();
  await slotButton.waitFor();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), slotButton.click()]);
  await chooser.setFiles({ name: 'p.png', mimeType: 'image/png', buffer: makePng(64, 48, [10, 160, 90]) });
  await pollPage(page, () => Number(document.getElementById('enclosedPhotoCount')?.textContent) >= 1, { message: '写真が登録されなかった' });
}

test('写真付きバックアップ: 登録→保存→全削除→読み込みで記録と写真が戻る', async () => {
  const s = await env.newSession();
  const { page, pageErrors } = await openApp(s);
  await addEnclosedWithPhoto(page, '写真テスト記録');
  assert.deepEqual(await summary(page), [1, 1]);

  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#enclosedExportButton').click()]);
  const text = fs.readFileSync(/** @type {string} */ (await download.path()), 'utf8');
  const parsed = JSON.parse(text);
  assert.ok(JSON.stringify(parsed).includes('data:image/'), '写真データがバックアップに含まれていない');

  page.removeAllListeners('dialog');
  page.on('dialog', (d) => void (d.type() === 'prompt' ? d.accept('全削除') : d.accept()));
  await page.locator('#enclosedDeleteAllButton').click();
  await pollPage(page, () => Number(document.getElementById('enclosedItemCount')?.textContent) === 0, { message: '全削除されなかった' });

  await page.locator('#enclosedImportInput').setInputFiles({ name: 'enclosed.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await pollPage(page, () => Number(document.getElementById('enclosedItemCount')?.textContent) === 1, { timeout: 10000, message: '読み込みで記録が戻らなかった' });
  assert.deepEqual(await summary(page), [1, 1]);
  assert.deepEqual(pageErrors, []);
});

test('写真付きバックアップの拒否: 壊れた/偽装された内容は読み込まず、既存の記録を保持する', async () => {
  const s = await env.newSession();
  const { page, dialogs } = await openApp(s);
  await addEnclosedWithPhoto(page, '保持確認');
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#enclosedExportButton').click()]);
  const good = JSON.parse(fs.readFileSync(/** @type {string} */ (await download.path()), 'utf8'));

  /** @type {[string, string][]} */
  const bad = [
    ['JSON構文エラー', '{oops'],
    ['空の配列', JSON.stringify({})],
    ['写真がSVGの偽装', JSON.stringify(JSON.parse(JSON.stringify(good).replace(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/g, `data:image/png;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')}`)))],
    ['写真がHTMLの偽装', JSON.stringify(JSON.parse(JSON.stringify(good).replace(/data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/g, `data:image/png;base64,${Buffer.from('<html><script>1</script></html>').toString('base64')}`)))],
  ];
  for (const [label, content] of bad) {
    const before = dialogs.length;
    await page.locator('#enclosedImportInput').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from(content) });
    await page.waitForTimeout(900);
    const now = await page.evaluate(() => (document.getElementById('actionToast')?.textContent || ''));
    const newDialogs = dialogs.slice(before).join(' | ');
    assert.match(`${now} ${newDialogs}`, /中止|読み込め|形式|不正|失敗|できません|確認できません/, `${label}: 拒否の通知が見つからない（toast=${now} dialogs=${newDialogs}）`);
    assert.deepEqual(await summary(page), [1, 1], `${label}: 既存の記録が変化した`);
  }
});

test('画像形式の偽装: SVG・HTML・テキストを PNG と偽ってもメンバー画像に設定されない', async () => {
  const s = await env.newSession();
  const { page, dialogs, pageErrors } = await openApp(s);
  /** @type {[string, Buffer][]} */
  const fakes = [
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="window.__pwned=1"><script>window.__pwned=1</script></svg>')],
    ['HTML', Buffer.from('<html><body onload="window.__pwned=1"><script>window.__pwned=1</script></body></html>')],
    ['テキスト', Buffer.from('plain text pretending to be an image')],
    ['切り詰めたPNG', makePng(64, 48).subarray(0, 40)],
  ];
  for (const [label, buffer] of fakes) {
    await page.locator('#openSettingsButton').click();
    await page.locator('[data-settings-page="memberImages"]').click();
    const choose = page.locator('[data-image-select="emiri"]');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), choose.click()]);
    const before = dialogs.length;
    await chooser.setFiles({ name: 'evil.png', mimeType: 'image/png', buffer });
    await page.waitForTimeout(900);
    assert.ok(dialogs.length > before, `${label}: 拒否の通知（alert）が出なかった`);
    assert.match(dialogs.slice(before).join(' '), /設定できません|形式|確認できません/, label);
    assert.equal(await page.evaluate(() => /** @type {any} */ (window).__pwned), undefined, `${label}: スクリプトが実行された`);
    assert.equal(await page.locator('#imageAdjustSheetOverlay').evaluate((e) => !e.classList.contains('hidden')).catch(() => false), false, `${label}: 調整画面が開いた`);
    await page.reload();
    await pollPage(page, () => !!document.getElementById('eventMatrixDashboardButton')?.onclick);
  }
  assert.deepEqual(pageErrors, []);
});

test('画像: 正しい PNG は受け付けられる（拒否が過剰でないことの対照）', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  await page.locator('#openSettingsButton').click();
  await page.locator('[data-settings-page="memberImages"]').click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-image-select="emiri"]').click()]);
  await chooser.setFiles({ name: 'ok.png', mimeType: 'image/png', buffer: makePng(200, 200, [30, 90, 200]) });
  await pollPage(page, () => !document.getElementById('imageAdjustSheetOverlay')?.classList.contains('hidden'), { timeout: 8000, message: '正常なPNGで調整画面が開かなかった' });
});

test('画像の確認: 本物の PNG・JPEG・WebP の大きさを読め、種類の食い違いと、大きすぎる画像を断る（旧 browser_audit.py から引き継ぎ）', async () => {
  const { page } = await openApp(await env.newSession());
  const result = await page.evaluate(async () => {
    const { PhotoImageSafety } = /** @type {any} */ (window), types = ['image/png', 'image/jpeg', 'image/webp'], out = [];
    const canvas = document.createElement('canvas'); canvas.width = 32; canvas.height = 24;
    for (const type of types) {
      const blob = /** @type {Blob} */ (await new Promise((resolve) => { canvas.toBlob(resolve, type); }));
      const bytes = new Uint8Array(await blob.arrayBuffer()), size = PhotoImageSafety.checkDimensions(bytes, blob.type);
      out.push([blob.type, size.width, size.height, ...types.map((t) => PhotoImageSafety.headerMatches(bytes, t))]);
      if (type !== 'image/png') continue;
      new DataView(bytes.buffer).setUint32(16, 30000);
      try { PhotoImageSafety.checkDimensions(bytes, type); out.push('大きすぎる画像を通した'); } catch { /* 断るのが正しい */ }
    }
    return out;
  });
  assert.deepEqual(result, [['image/png', 32, 24, true, false, false], ['image/jpeg', 32, 24, false, true, false], ['image/webp', 32, 24, false, false, true]]);
});
