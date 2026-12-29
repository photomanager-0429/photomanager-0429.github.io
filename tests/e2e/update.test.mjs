// @ts-check
/**
 * 更新のお知らせと再読み込みを、実際のブラウザ・複数のタブで確かめる（Phase 1 第5回 fix1。第三者監査 P1-R5-M01・M02・L01）。
 * 順番を細かく決めた試験は tests/scripts/bootstrap-update.test.mjs（模擬の環境）。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, openApp, pollPage, waitReady, readSnapshot, writeSnapshot } from '../helpers/app.mjs';
import { collectPublicFiles } from '../../scripts/build-dist.mjs';
import { writeVersion, currentVersion } from '../../scripts/version.mjs';

/** @typedef {import('playwright').Page} Page */
/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
/** @type {string[]} */ const temps = [];
before(async () => { env = await launch(); });
after(async () => { await env.close(); for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true }); });

/** 公開ファイルの複製を作り、テスト用サーバーで配信する。 */
function serveCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-update-'));
  temps.push(dir);
  for (const rel of collectPublicFiles(env.root).files) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(path.join(env.root, rel), path.join(dir, rel));
  }
  env.server.setRoot(dir);
  return dir;
}
const controlled = (/** @type {Page} */ page) => pollPage(page, () => !!navigator.serviceWorker.controller, { timeout: 15000, message: 'Service Worker の制御下に入らなかった' });
const checkUpdate = (/** @type {Page} */ page) => page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration())?.update(); });
const shown = (/** @type {Page} */ page) => page.evaluate(() => !document.getElementById('updateBanner')?.classList.contains('hidden'));
const waitBanner = (/** @type {Page} */ page) => pollPage(page, () => !document.getElementById('updateBanner')?.classList.contains('hidden'), { timeout: 20000, message: '更新のお知らせが出なかった' });
const waitVersion = (/** @type {Page} */ page, /** @type {string} */ version) => page.waitForFunction((v) => document.querySelector('script[src*="bootstrap.js"]')?.getAttribute('src')?.endsWith(`?v=${v}`), version, { timeout: 20000 });
/** ページの読み込みの回数を数える。 @param {Page} page */
function countLoads(page) { let n = 0; page.on('domcontentloaded', () => { n++; }); return () => n; }
/** 保存データの目印を1件書く。 @param {Page} page */
async function seed(page) {
  const base = await readSnapshot(page);
  await writeSnapshot(page, { ...base, revision: Number(base?.revision || 0) + 1, notes: { 'pm-test__memo': '更新しても残る' } });
}

test('更新（P1-R5-M01）: 初めて開いたまま再読み込みしていないタブ。初回の余分な再読み込みは無く、本当の更新の後は1回だけ再読み込みして新しい版になる', async () => {
  const dir = serveCopy();
  const s = await env.newSession();
  const { page, pageErrors } = await openApp(s);
  const loads = countLoads(page);
  await controlled(page);
  await page.waitForTimeout(1500);
  assert.equal(loads(), 0, '初めて制御が始まっただけで、画面が読み込み直された');
  assert.equal(await shown(page), false);
  await seed(page);
  writeVersion(dir, '1.01.96');
  await checkUpdate(page);
  await waitBanner(page);
  await page.locator('#applyUpdateButton').click();
  await waitVersion(page, '1.01.96');
  await waitReady(page);
  await page.waitForTimeout(4500);
  assert.equal(loads(), 1, '更新後の再読み込みは1回だけ');
  assert.equal(await shown(page), false, '同じ版のお知らせがもう一度出た');
  assert.equal((await readSnapshot(page)).notes['pm-test__memo'], '更新しても残る');
  assert.deepEqual(pageErrors, []);
});

test('更新（P1-R5-M02）: インストールの途中で開いた別のタブにもお知らせが出て、どちらかで更新すれば、両方のタブが新しい版になる', async () => {
  const dir = serveCopy();
  const s = await env.newSession();
  const { page: a } = await openApp(s);
  await controlled(a);
  await seed(a);
  writeVersion(dir, '1.01.96');
  // インストールに時間のかかる新しい版
  const worker = path.join(dir, 'service-worker.js');
  const text = fs.readFileSync(worker, 'utf8');
  const slow = text.replace('self.addEventListener("install", event => {', 'self.addEventListener("install", event => {\n  event.waitUntil(new Promise(resolve => setTimeout(resolve, 4000)));');
  assert.notEqual(slow, text);
  fs.writeFileSync(worker, slow);
  await a.evaluate(async () => { void (await navigator.serviceWorker.getRegistration())?.update(); });
  await pollPage(a, async () => !!(await navigator.serviceWorker.getRegistration())?.installing, { timeout: 5000, message: 'インストールが始まらない' });
  const { page: b } = await openApp(s);
  assert.equal(await b.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.installing), true, '試験の前提: 2つ目のタブを開いた時点で、まだインストール中ではない');
  await waitBanner(b);
  await waitBanner(a);
  await b.locator('#applyUpdateButton').click();
  for (const page of [a, b]) { await waitVersion(page, '1.01.96'); await waitReady(page); }
  await b.waitForTimeout(4500);
  assert.deepEqual([await shown(a), await shown(b)], [false, false]);
  assert.equal((await readSnapshot(a)).notes['pm-test__memo'], '更新しても残る');
});

test('更新（P1-R5-L01）: 待機中の版が置き換わったら、お知らせも合わせて変わる（もっと新しい版 → そちらに更新・同じ版 → お知らせが消える）', async () => {
  const dir = serveCopy();
  const s = await env.newSession();
  const { page } = await openApp(s);
  await controlled(page);
  const loads = countLoads(page);
  writeVersion(dir, '1.01.96');
  await checkUpdate(page);
  await waitBanner(page);
  // 公開を取りやめ、今の画面と同じ版（中身だけ少し違う）に戻った
  const back = serveCopy();
  fs.appendFileSync(path.join(back, 'service-worker.js'), '// 中身だけ違う\n');
  assert.equal(currentVersion(back), currentVersion(env.root));
  await checkUpdate(page);
  await pollPage(page, () => document.getElementById('updateBanner')?.classList.contains('hidden'), { timeout: 10000, message: '同じ版に置き換わったのに、古いお知らせが残っている' });
  await page.waitForTimeout(4000);
  assert.equal(await shown(page), false);
  assert.equal(await page.evaluate(() => document.getElementById('applyUpdateButton')?.onclick), null, '古いボタンの動作が残っている');
  assert.equal(loads(), 0);
  // その後の新しい版は見落とさず、押せば一番新しい版になる
  writeVersion(back, '1.01.97');
  await checkUpdate(page);
  await waitBanner(page);
  writeVersion(back, '1.01.98');
  await checkUpdate(page);
  await pollPage(page, async () => { const w = (await navigator.serviceWorker.getRegistration())?.waiting; return !!w && await new Promise((resolve) => { setTimeout(() => resolve(false), 1000); /* 置き換わって消えた版は返事をしない。待ち続けない */ const c = new MessageChannel(); c.port1.onmessage = (e) => resolve(e.data.cacheName.endsWith('-v10198')); w.postMessage({ type: 'GET_VERSION' }, [c.port2]); }); }, { timeout: 15000, message: '1.01.98 が待機に入らない' });
  await waitBanner(page);
  await page.locator('#applyUpdateButton').click();
  await waitVersion(page, '1.01.98');
});

test('更新（P1-R5-M01）: 制御の無いタブ（強制的に再読み込みした直後など）でも、別のタブで更新すれば新しい版になる', async () => {
  const dir = serveCopy();
  const s = await env.newSession();
  const { page: a } = await openApp(s);
  await controlled(a);
  const { page: b } = await openApp(s);
  const cdp = await s.context.newCDPSession(b);
  await Promise.all([b.waitForEvent('domcontentloaded'), cdp.send('Page.reload', { ignoreCache: true })]);
  await waitReady(b);
  assert.equal(await b.evaluate(() => !!navigator.serviceWorker.controller), false, '試験の前提: 制御の無いタブになっていない');
  writeVersion(dir, '1.01.96');
  await checkUpdate(a);
  await waitBanner(a);
  await waitBanner(b);
  await a.locator('#applyUpdateButton').click();
  for (const page of [a, b]) await waitVersion(page, '1.01.96');
});
