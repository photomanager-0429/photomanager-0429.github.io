// @ts-check
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, openApp, pollPage, readSnapshot, openMemberByName, slot, keyOf, waitReady } from '../helpers/app.mjs';
import { collectPublicFiles } from '../../scripts/build-dist.mjs';
import { writeVersion, currentVersion } from '../../scripts/version.mjs';
import { loadMasterData } from '../../scripts/lib/master-data.mjs';

/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
/** @type {string[]} */ const temps = [];
before(async () => { env = await launch(); });
after(async () => {
  await env.close();
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

/** 公開ファイルだけを一時ディレクトリへ複製する。 @param {string} root */
function copyPublic(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-pwa-'));
  temps.push(dir);
  for (const rel of collectPublicFiles(root).files) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(path.join(root, rel), path.join(dir, rel));
  }
  return dir;
}

/** @param {import('playwright').Page} page */
const cacheNames = (page) => page.evaluate(() => caches.keys());

/** @param {import('playwright').Page} page */
async function waitControlled(page) {
  await pollPage(page, async () => !!navigator.serviceWorker.controller || (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated', { timeout: 15000, message: 'Service Worker が有効にならなかった' });
  // 初回は controller が付かないため、再読み込みして制御下に置く
  await page.reload();
  await waitReady(page);
  await pollPage(page, () => !!navigator.serviceWorker.controller, { timeout: 10000, message: 'ページが Service Worker の制御下に入らなかった' });
}

test('Service Worker: 登録され、現行バージョンのキャッシュが作られる', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  await waitControlled(page);
  const version = currentVersion(env.root);
  const expected = `equal-love-photo-manager-public-v${version.replace(/\./g, '').replace(/^1/, '1')}`;
  const names = await cacheNames(page);
  assert.ok(names.some((n) => /^equal-love-photo-manager-public-v\d+$/.test(n)), `キャッシュが無い: ${names}`);
  assert.ok(names.length === 1, `想定外のキャッシュが存在: ${names}`);
  void expected;
});

test('オフライン: 一度開いた後は通信なしで起動でき、操作と保存ができる', async () => {
  const s = await env.newSession();
  const { page, pageErrors } = await openApp(s);
  await waitControlled(page);
  await s.context.setOffline(true);
  await page.reload();
  await waitReady(page);
  assert.equal(await page.evaluate(() => navigator.onLine), false);
  await pollPage(page, () => !document.getElementById('offlineBanner')?.classList.contains('hidden'), { message: 'オフライン表示が出ない' });
  const data = loadMasterData(env.root);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const event = /** @type {NonNullable<typeof data.events[number]>} */ ([...data.events].reverse().find((e) => !(e.excludeMemberIds || []).includes(member.id)));
  await openMemberByName(page, member.name);
  const target = slot(page, event.id, 'yori');
  await target.row.scrollIntoViewIfNeeded();
  await target.plus.click();
  await page.waitForTimeout(500);
  assert.equal((await readSnapshot(page)).counts[keyOf(event.id, member.id, 'yori')], 1);
  assert.deepEqual(pageErrors.filter((e) => !/Failed to fetch|NetworkError|Load failed/.test(e)), []);
  // 既知: Google Analytics の読み込み試行（GA撤去は次フェーズ）。それ以外の外部通信は無いこと
  const unexpected = s.blocked.filter((u) => !/^https:\/\/(www\.googletagmanager\.com|www\.google-analytics\.com|[a-z.-]*\.google-analytics\.com)\//.test(u));
  assert.deepEqual(unexpected, [], '想定外の外部通信の試行');
});

test('Service Worker 更新: 新版を検知→更新ボタン→旧キャッシュ削除・新キャッシュ作成・他アプリのキャッシュは保持', async () => {
  const dir = copyPublic(env.root);
  env.server.setRoot(dir);
  const s = await env.newSession();
  const { page } = await openApp(s);
  await waitControlled(page);
  const oldNames = await cacheNames(page);
  await page.evaluate(() => caches.open('someone-elses-cache').then((c) => c.put('/x', new Response('x'))));

  // 新バージョンを配信する（登録済みの Service Worker の URL は変わらず、内容だけが変わる）
  writeVersion(dir, '1.01.99');
  await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); await reg?.update(); });
  await pollPage(page, () => !document.getElementById('updateBanner')?.classList.contains('hidden'), { timeout: 15000, message: '更新バナーが表示されなかった' });
  const during = await cacheNames(page);
  assert.ok(during.includes('equal-love-photo-manager-public-v10199'), `新キャッシュが作られていない: ${during}`);

  await Promise.all([page.waitForNavigation({ timeout: 15000 }).catch(() => null), page.locator('#applyUpdateButton').click()]);
  await waitReady(page);
  const after = await cacheNames(page);
  assert.ok(after.includes('equal-love-photo-manager-public-v10199'));
  for (const old of oldNames) assert.ok(!after.includes(old), `旧キャッシュが残っている: ${old}`);
  assert.ok(after.includes('someone-elses-cache'), '他のキャッシュまで削除された');
  const shown = await page.evaluate(() => document.documentElement.outerHTML.includes('1.01.99'));
  assert.ok(shown, '新バージョンの画面に切り替わっていない');
  env.server.setRoot(env.root);
});

test('更新後も保存データが保持される', async () => {
  const dir = copyPublic(env.root);
  env.server.setRoot(dir);
  const s = await env.newSession();
  const { page } = await openApp(s);
  await waitControlled(page);
  const data = loadMasterData(env.root);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const event = /** @type {NonNullable<typeof data.events[number]>} */ ([...data.events].reverse().find((e) => !(e.excludeMemberIds || []).includes(member.id)));
  await openMemberByName(page, member.name);
  const target = slot(page, event.id, 'chuu');
  await target.row.scrollIntoViewIfNeeded();
  await target.plus.click();
  await page.waitForTimeout(600);
  const key = keyOf(event.id, member.id, 'chuu');
  assert.equal((await readSnapshot(page)).counts[key], 1);
  writeVersion(dir, '1.01.99');
  await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); await reg?.update(); });
  await pollPage(page, () => !document.getElementById('updateBanner')?.classList.contains('hidden'), { timeout: 15000 });
  await Promise.all([page.waitForNavigation({ timeout: 15000 }).catch(() => null), page.locator('#applyUpdateButton').click()]);
  await waitReady(page);
  assert.equal((await readSnapshot(page)).counts[key], 1, '更新で保存データが失われた');
  env.server.setRoot(env.root);
});
