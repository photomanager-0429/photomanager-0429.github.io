// @ts-check
/**
 * WebKit で Service Worker を有効にした試験（Phase 1 第5回。KI-008 を直したので加えた）。CI でだけ動く。
 *
 * 登録・制御・キャッシュと、更新の確認が再読み込みで中断されても例外を出さないこと（KI-008）、
 * 更新のお知らせが1回で済むこと（KI-007）を確かめる。オフラインの切り替えは対象外
 * （Playwright の WebKit では、Service Worker とオフラインの組み合わせの扱いが限られるため。iPhone の実機で確かめる）。
 */
process.env.PM_BROWSER = 'webkit';
const { test, before, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const fs = (await import('node:fs')).default;
const os = (await import('node:os')).default;
const path = (await import('node:path')).default;
const { launch, openApp, pollPage, waitReady } = await import('../helpers/app.mjs');
const { collectPublicFiles } = await import('../../scripts/build-dist.mjs');
const { writeVersion, currentVersion } = await import('../../scripts/version.mjs');

/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
/** @type {string} */ let dir;
/** @type {string[]} */ const temps = [];
/** 公開ファイルの複製を作る（dir に覚える）。 */
function copy() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-webkit-sw-'));
  temps.push(dir);
  for (const rel of collectPublicFiles(env.root).files) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(path.join(env.root, rel), path.join(dir, rel));
  }
  return dir;
}
before(async () => { env = await launch(); });
after(async () => { await env.close(); for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });

const cacheOf = (/** @type {string} */ version) => `equal-love-photo-manager-public-v${version.replace(/\./g, '')}`;
/** @param {import('playwright').Page} page */
const cacheNames = (page) => page.evaluate(() => caches.keys());
/** @param {import('playwright').Page} page */
const bannerShown = (page) => page.evaluate(() => !document.getElementById('updateBanner')?.classList.contains('hidden'));

test('WebKit（P1-R5-M01）: 初めて開いたまま再読み込みしていないタブでも、更新の後に再読み込みされて新しい版になる', async () => {
  env.server.setRoot(copy());
  const { page, pageErrors } = await openApp(await env.newSession());
  let loads = 0;
  page.on('domcontentloaded', () => { loads++; });
  await pollPage(page, () => !!navigator.serviceWorker.controller, { timeout: 20000, message: 'Service Worker の制御下に入らなかった' });
  await page.waitForTimeout(1500);
  assert.equal(loads, 0, '初めて制御が始まっただけで、画面が読み込み直された');
  writeVersion(dir, '1.01.98');
  await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); await reg?.update(); });
  await pollPage(page, () => !document.getElementById('updateBanner')?.classList.contains('hidden'), { timeout: 20000, message: '更新のお知らせが出なかった' });
  await page.locator('#applyUpdateButton').click();
  await pollPage(page, () => !!document.querySelector('script[src*="bootstrap.js"]')?.getAttribute('src')?.endsWith('?v=1.01.98'), { timeout: 20000, message: '更新の後に、新しい版へ再読み込みされない' });
  assert.deepEqual(pageErrors, []);
});

test('WebKit: Service Worker が登録・制御され、再読み込みを続けても例外が出ない（KI-008）。更新のお知らせは1回で済む（KI-007）', async () => {
  env.server.setRoot(copy());
  const { page, pageErrors } = await openApp(await env.newSession());
  await pollPage(page, async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated', { timeout: 20000, message: 'Service Worker が有効にならなかった' });
  // 更新の確認と再読み込みを重ねる
  for (let i = 0; i < 5; i++) { await page.reload(); await waitReady(page); }
  await pollPage(page, () => !!navigator.serviceWorker.controller, { timeout: 15000, message: 'Service Worker の制御下に入らなかった' });
  assert.deepEqual(await cacheNames(page), [cacheOf(currentVersion(env.root))]);
  assert.deepEqual(pageErrors, []);

  writeVersion(dir, '1.01.99');
  await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); await reg?.update(); });
  await pollPage(page, () => !document.getElementById('updateBanner')?.classList.contains('hidden'), { timeout: 20000, message: '更新のお知らせが出なかった' });
  await Promise.all([page.waitForNavigation({ timeout: 20000 }).catch(() => null), page.locator('#applyUpdateButton').click()]);
  await waitReady(page);
  assert.ok(await page.evaluate(() => document.documentElement.outerHTML.includes('1.01.99')), '新しい版に切り替わっていない');
  await page.waitForTimeout(5000);
  assert.equal(await bannerShown(page), false, '同じ版のお知らせがもう一度出た');
  assert.deepEqual(pageErrors, []);
});
