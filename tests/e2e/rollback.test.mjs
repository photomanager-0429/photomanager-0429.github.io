// @ts-check
/**
 * ロールバックの E2E（Phase 1A-6。手順は docs/ROLLBACK.md）。
 *
 * 不具合のある版を戻すときは、古い版を出し直すのではなく、正常な内容を「新しい版番号」で出し直す（Service Worker の
 * キャッシュ名は版番号ごとなので、版番号を上げれば、どの端末も新しいキャッシュに切り替わる）。衣装データ
 * （data/events-add.json）には触れない。ここでは、一時ディレクトリに作った版の複製を、テスト用サーバーで切り替えて確かめる。
 * 追加する衣装の ID は pm-test- で始まるものだけを使い、実データには入れない。
 */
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

const ADDITIONS = path.join('data', 'events-add.json');

/** 公開ファイルだけを一時ディレクトリへ複製する（skip に挙げたファイルは複製しない）。 @param {string} root @param {string} [into] @param {string[]} [skip] */
function copyPublic(root, into, skip = []) {
  const dir = into || fs.mkdtempSync(path.join(os.tmpdir(), 'pm-rollback-'));
  if (!into) temps.push(dir);
  for (const rel of collectPublicFiles(root).files) {
    if (skip.includes(rel)) continue;
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(path.join(root, rel), path.join(dir, rel));
  }
  return dir;
}

/** 一時ディレクトリの追加データに、衣装を1件足す（pm-test- の ID だけ）。 @param {string} dir @param {string} id */
function addCostume(dir, id) {
  assert.ok(id.startsWith('pm-test-'));
  const file = path.join(dir, ADDITIONS);
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  const data = loadMasterData(dir);
  const last = json.events[json.events.length - 1];
  const sort = Math.max(...[...data.events, ...data.additions].map((e) => Number(e.sort) || 0)) + 1;
  const entry = { ...last, id, sort, work: `ロールバック試験の衣装（${id}）`, officialName: `ロールバック試験（${id}）`, excludeMemberIds: [] };
  json.events.push(entry);
  fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
  return entry;
}

/** 不具合版の目印（index.html に meta を1つ入れる。表示・動作には影響しない）。 @param {string} dir */
function markDefect(dir) {
  const file = path.join(dir, 'index.html');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('<head>', '<head><meta name="pm-test-defect" content="1">'));
}

/** @param {import('playwright').Page} page */
const cacheNames = (page) => page.evaluate(() => caches.keys());
/** @param {import('playwright').Page} page */
const hasDefect = (page) => page.evaluate(() => !!document.querySelector('meta[name="pm-test-defect"]'));
/** @param {import('playwright').Page} page @param {string} version */
const shows = (page, version) => page.evaluate((v) => document.documentElement.outerHTML.includes(v), version);
/** @param {string} version */
const cacheOf = (version) => `equal-love-photo-manager-public-v${version.replace(/\./g, '')}`;

/** @param {import('playwright').Page} page */
async function waitControlled(page) {
  await pollPage(page, async () => !!navigator.serviceWorker.controller || (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated', { timeout: 15000, message: 'Service Worker が有効にならなかった' });
  await page.reload();
  await waitReady(page);
  await pollPage(page, () => !!navigator.serviceWorker.controller, { timeout: 10000, message: 'ページが Service Worker の制御下に入らなかった' });
}

/** @param {import('playwright').Page} page */
const bannerShown = (page) => page.evaluate(() => !document.getElementById('updateBanner')?.classList.contains('hidden'));
/** @param {import('playwright').Page} page */
async function tapUpdate(page) {
  await Promise.all([page.waitForNavigation({ timeout: 15000 }).catch(() => null), page.locator('#applyUpdateButton').click()]);
  await waitReady(page);
}
/** @param {import('playwright').Page} page @param {number} ms */
async function bannerWithin(page, ms) {
  try {
    await pollPage(page, () => !document.getElementById('updateBanner')?.classList.contains('hidden'), { timeout: ms, message: '' });
    return true;
  } catch { return false; }
}

/**
 * 新しい版を検知させ、更新バナーから更新する（利用者の操作と同じ経路）。
 * 既知の不具合 KI-007: 更新した直後に、同じ内容の更新（登録 URL の ?v= が変わったため）がもう一度待機に入り、
 * バナーが2回出る。ここでは利用者と同じく、出たらもう一度押す。最後に、待機中の更新もバナーも無いことを確かめる。
 * @param {import('playwright').Page} page
 */
async function applyUpdate(page) {
  await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); await reg?.update(); });
  await pollPage(page, () => !document.getElementById('updateBanner')?.classList.contains('hidden'), { timeout: 15000, message: '更新バナーが表示されなかった' });
  await tapUpdate(page);
  if (await bannerWithin(page, 5000)) await tapUpdate(page); // KI-007（2回目のバナー）
  await pollPage(page, async () => !(await navigator.serviceWorker.getRegistration())?.waiting, { timeout: 10000, message: '更新が待機したまま残っている' });
  assert.equal(await bannerShown(page), false, '更新を終えても更新バナーが残っている');
}

/** 現役メンバーと、そのメンバーが対象のマスターのセット */
function memberAndEvent() {
  const data = loadMasterData(env.root);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const event = /** @type {NonNullable<typeof data.events[number]>} */ ([...data.events].reverse().find((e) => !(e.excludeMemberIds || []).includes(member.id)));
  return { member, event };
}

/** @param {import('playwright').Page} page @param {string} eventId @param {string} pos */
async function plusOne(page, eventId, pos) {
  const target = slot(page, eventId, pos);
  await target.row.scrollIntoViewIfNeeded();
  await target.plus.click();
  await page.waitForTimeout(600);
}

test('ロールバック: 正常版 → 不具合版 → 新しい版番号で復旧しても、追加した衣装・保存データが残り、キャッシュが切り替わり、オフラインで動く', async () => {
  const original = currentVersion(env.root);
  const dir = copyPublic(env.root);
  env.server.setRoot(dir);
  try {
    const s = await env.newSession();
    const { page } = await openApp(s);
    await waitControlled(page);
    const { member, event } = memberAndEvent();

    // 1) 正常版 → 不具合版（1.01.97）への更新
    writeVersion(dir, '1.01.97');
    markDefect(dir);
    await applyUpdate(page);
    assert.ok(await shows(page, '1.01.97'), '不具合版に切り替わっていない');
    assert.ok(await hasDefect(page), '不具合版の目印が無い');

    // 2) 不具合版の間に衣装を追加し、利用者データを登録する（追加した衣装とマスターのセット）
    const added = addCostume(dir, 'pm-test-rollback');
    await page.reload();
    await waitReady(page);
    await openMemberByName(page, member.name);
    await plusOne(page, added.id, 'yori');
    await plusOne(page, event.id, 'chuu');
    const keyAdded = keyOf(added.id, member.id, 'yori');
    const keyEvent = keyOf(event.id, member.id, 'chuu');
    const before = (await readSnapshot(page)).counts;
    assert.equal(before[keyAdded], 1, '追加した衣装に登録できていない');
    assert.equal(before[keyEvent], 1);

    // 3) 復旧: 正常版の公開ファイルを戻す（衣装データは戻さない）→ 新しい版番号（1.01.98）
    copyPublic(env.root, dir, [ADDITIONS]);
    writeVersion(dir, '1.01.98');
    await applyUpdate(page);
    assert.ok(await shows(page, '1.01.98'), '復旧版に切り替わっていない');
    assert.equal(await hasDefect(page), false, '不具合版の内容が残っている');

    // 4) 最新の衣装データと保存データが残っている
    const after1 = (await readSnapshot(page)).counts;
    assert.equal(after1[keyAdded], 1, '復旧で、追加した衣装の保存データが失われた');
    assert.equal(after1[keyEvent], 1, '復旧で、保存データが失われた');
    await openMemberByName(page, member.name);
    assert.equal(await slot(page, added.id, 'yori').count(), 1, '復旧後に、追加した衣装が表示されない');

    // 5) キャッシュは新しい版のものだけ（不具合版・元の版のキャッシュは消えている）
    const names = await cacheNames(page);
    assert.ok(names.includes(cacheOf('1.01.98')), `復旧版のキャッシュが無い: ${names}`);
    assert.ok(!names.includes(cacheOf('1.01.97')), `不具合版のキャッシュが残っている: ${names}`);
    assert.ok(!names.includes(cacheOf(original)), `元の版のキャッシュが残っている: ${names}`);

    // 6) 復旧後のオフライン動作（アプリ・追加した衣装・保存データ）
    await s.context.setOffline(true);
    await page.reload();
    await waitReady(page);
    assert.ok(await shows(page, '1.01.98'));
    assert.equal(await hasDefect(page), false);
    assert.equal((await readSnapshot(page)).counts[keyAdded], 1);
    await openMemberByName(page, member.name);
    assert.equal(await slot(page, added.id, 'yori').count(), 1, 'オフラインで、追加した衣装が表示されない');
    await s.context.setOffline(false);
  } finally {
    env.server.setRoot(env.root);
  }
});

test('R-22: 更新時に追加データを取得できず、そのままオフラインになっても、追加した衣装の保存データは消えない（別の登録で保存が走っても）', async () => {
  const dir = copyPublic(env.root);
  env.server.setRoot(dir);
  const file = path.join(dir, ADDITIONS);
  try {
    const s = await env.newSession();
    const { page } = await openApp(s);
    await waitControlled(page);
    const { member, event } = memberAndEvent();
    const added = addCostume(dir, 'pm-test-r22');
    await page.reload();
    await waitReady(page);
    await openMemberByName(page, member.name);
    await plusOne(page, added.id, 'yori');
    const keyAdded = keyOf(added.id, member.id, 'yori');
    assert.equal((await readSnapshot(page)).counts[keyAdded], 1);

    // 新しい版を配信するが、追加データだけ取得できない（インストール時の取得が失敗し、新しいキャッシュに入らない）
    const saved = fs.readFileSync(file);
    fs.rmSync(file);
    writeVersion(dir, '1.01.99');
    await applyUpdate(page);
    await s.context.setOffline(true);
    await page.reload();
    await waitReady(page);

    // 追加した衣装は表示されない（空として扱われる）が、保存データのキーは残る
    assert.equal((await readSnapshot(page)).counts[keyAdded], 1, '追加データが無い間に、保存データが消えた');
    // オフラインのまま別のセットを登録して保存を走らせても、追加した衣装のキーは消えない
    await openMemberByName(page, member.name);
    await plusOne(page, event.id, 'chuu');
    const offline = (await readSnapshot(page)).counts;
    assert.equal(offline[keyOf(event.id, member.id, 'chuu')], 1, 'オフラインで登録できていない');
    assert.equal(offline[keyAdded], 1, '別の登録で保存が走ったときに、追加した衣装の保存データが消えた');

    // 通信と追加データが戻れば、表示も元どおり
    fs.writeFileSync(file, saved);
    await s.context.setOffline(false);
    await page.reload();
    await waitReady(page);
    await openMemberByName(page, member.name);
    assert.equal(await slot(page, added.id, 'yori').count(), 1, '追加データが戻っても、追加した衣装の登録が表示されない');
  } finally {
    env.server.setRoot(env.root);
  }
});

test('KI-007（既知の不具合）: 更新ボタンを1回押せば、同じ版の更新バナーはもう出ない', { todo: 'Phase 1B で修正（docs/phase0/KNOWN_ISSUES.md KI-007）。現状は、更新直後に登録 URL（?v=）が変わるため、同じ内容の更新がもう一度待機し、バナーが2回出る' }, async () => {
  const dir = copyPublic(env.root);
  env.server.setRoot(dir);
  try {
    const s = await env.newSession();
    const { page } = await openApp(s);
    await waitControlled(page);
    writeVersion(dir, '1.01.99');
    await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); await reg?.update(); });
    await pollPage(page, () => !document.getElementById('updateBanner')?.classList.contains('hidden'), { timeout: 15000, message: '更新バナーが表示されなかった' });
    await tapUpdate(page);
    assert.equal(await bannerWithin(page, 5000), false, '更新した直後に、同じ版の更新バナーがもう一度出た');
  } finally {
    env.server.setRoot(env.root);
  }
});
