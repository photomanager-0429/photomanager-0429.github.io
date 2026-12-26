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
import { launch, openApp, pollPage, readSnapshot, writeSnapshot, openMemberByName, slot, keyOf, waitReady } from '../helpers/app.mjs';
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

/** アプリのキャッシュの一覧（名前順）。 @param {import('playwright').Page} page */
const cacheNames = async (page) => (await page.evaluate(() => caches.keys())).filter((n) => n.startsWith('equal-love-photo-manager-')).sort();
/**
 * 比べる表示設定: 画面の移動では変わらない並び順（不足一覧・クイック入力・一覧表）だけ。既定と違う値を保存して確かめる。
 * 収集画面の sort は、メンバーを開くと既定に戻るため（アプリの仕様）、比べない。
 */
const PREF_KEYS = /** @type {const} */ (['missingEventOrder', 'quickOrder', 'matrixOrder']);
const PREFS = { missingEventOrder: 'asc', quickOrder: 'desc', matrixOrder: 'desc' };
/** 利用者データ（所持・直筆・欲しい・メモ・推し）と、表示設定のうち並び順だけを取り出す。 @param {any} snap */
const userData = (snap) => ({
  counts: snap?.counts || {}, signs: snap?.signs || {}, wants: snap?.wants || {}, notes: snap?.notes || {}, oshis: snap?.oshis || {},
  prefs: Object.fromEntries(PREF_KEYS.map((k) => [k, snap?.preferences?.[k]])),
});
/** Service Worker の登録の状態。 @param {import('playwright').Page} page */
const swState = (page) => page.evaluate(async () => {
  const reg = await navigator.serviceWorker.getRegistration();
  return { active: reg?.active?.scriptURL || null, waiting: !!reg?.waiting, installing: !!reg?.installing, controlled: !!navigator.serviceWorker.controller };
});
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
 * 待機中・動作中の Service Worker に、版（キャッシュ名）を尋ねる。
 * @param {import('playwright').Page} page @param {'active'|'waiting'} which
 * @returns {Promise<string>} 無ければ空文字
 */
const workerCacheName = (page, which) => page.evaluate(async (w) => {
  const worker = (await navigator.serviceWorker.getRegistration())?.[/** @type {'active'} */ (w)];
  if (!worker) return '';
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (e) => resolve(String(e.data?.cacheName || ''));
    setTimeout(() => resolve('（答えが無い）'), 3000);
    worker.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
  });
}, which);

/**
 * 新しい版を検知させ、更新バナーから1回だけ更新する（利用者の操作と同じ経路）。
 * 更新した直後は、登録 URL の ?v= が変わるため、同じ版の Service Worker がもう一度待機に入る。Ver1.01.15 からは、
 * 同じ版ならバナーを出さない（KI-007）。待機しているのが同じ版であることと、バナーが無いことを確かめる。
 * @param {import('playwright').Page} page @param {string} version 更新後の版
 */
async function applyUpdate(page, version) {
  await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); await reg?.update(); });
  try {
    await pollPage(page, () => !document.getElementById('updateBanner')?.classList.contains('hidden'), { timeout: 20000, message: '更新バナーが表示されなかった' });
  } catch (error) {
    // 失敗したときの Service Worker・キャッシュの状態を添える（原因を追えるように）
    const state = await swState(page).catch((e) => String(e));
    const caches = await cacheNames(page).catch((e) => String(e));
    throw new Error(`${error instanceof Error ? error.message : String(error)}（Service Worker: ${JSON.stringify(state)}・キャッシュ: ${JSON.stringify(caches)}）`);
  }
  await tapUpdate(page);
  await pollPage(page, async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    return !!reg && !reg.installing && !!reg.waiting && !!navigator.serviceWorker.controller;
  }, { timeout: 10000, message: '登録し直した Service Worker が待機に入らないか、ページが Service Worker の制御下に無い（この試験の前提が変わった）' });
  assert.equal(await bannerWithin(page, 4000), false, '更新した直後に、同じ版の更新バナーがもう一度出た（KI-007）');
  assert.equal(await workerCacheName(page, 'waiting'), cacheOf(version), '待機しているのが、同じ版ではない');
  assert.equal(await workerCacheName(page, 'active'), cacheOf(version), '動いているのが、更新後の版ではない');
}

/** 現役メンバーと、そのメンバーが対象のマスターのセット */
function memberAndEvent() {
  const data = loadMasterData(env.root);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const other = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active' && m.id !== member.id));
  const event = /** @type {NonNullable<typeof data.events[number]>} */ ([...data.events].reverse().find((e) => !(e.excludeMemberIds || []).includes(member.id)));
  return { member, other, event };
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
    const { member, other, event } = memberAndEvent();
    assert.deepEqual(await cacheNames(page), [cacheOf(original)], '開始時のキャッシュが想定と違う');

    // 0) 正常版で、所持・直筆・欲しい・メモ・推し・表示設定（並び順）を保存しておく（正常版のデータが、不具合版・復旧版へ引き継がれることを確かめる）
    const kHiki = keyOf(event.id, member.id, 'hiki');
    const kYori = keyOf(event.id, member.id, 'yori');
    const base = await readSnapshot(page);
    await writeSnapshot(page, {
      ...(base || { format: 1, revision: 0, countVersions: {}, countEpoch: 0, history: [], signNotesDone: true, preferences: {}, oshis: {}, notes: {}, counts: {}, signs: {}, wants: {} }),
      revision: Number(base?.revision || 0) + 1,
      counts: { ...(base?.counts || {}), [kHiki]: 2 },
      signs: { ...(base?.signs || {}), [kHiki]: true },
      wants: { ...(base?.wants || {}), [kYori]: true },
      notes: { ...(base?.notes || {}), [`${event.id}__${member.id}`]: 'ロールバック試験のメモ' },
      oshis: { ...(base?.oshis || {}), [member.id]: 'oshi', [other.id]: 'interest' },
      preferences: { ...(base?.preferences || {}), ...PREFS },
    });
    await page.reload();
    await waitReady(page);
    await openMemberByName(page, member.name);
    await plusOne(page, event.id, 'hiki'); // 正常版の画面からも1枚登録する（2 → 3）
    const good = userData(await readSnapshot(page));
    assert.equal(good.counts[kHiki], 3, '正常版での登録ができていない');
    assert.equal(good.signs[kHiki], true);
    assert.equal(good.wants[kYori], true);
    assert.equal(good.notes[`${event.id}__${member.id}`], 'ロールバック試験のメモ');
    assert.deepEqual({ [member.id]: good.oshis[member.id], [other.id]: good.oshis[other.id] }, { [member.id]: 'oshi', [other.id]: 'interest' }, '正常版で推し設定を保存できていない');
    assert.deepEqual(good.prefs, PREFS, '正常版で表示設定（並び順）を保存できていない');

    // 1) 正常版 → 不具合版（1.01.97）への更新
    writeVersion(dir, '1.01.97');
    markDefect(dir);
    await applyUpdate(page, '1.01.97');
    assert.ok(await shows(page, '1.01.97'), '不具合版に切り替わっていない');
    assert.ok(await hasDefect(page), '不具合版の目印が無い');
    assert.deepEqual(userData(await readSnapshot(page)), good, '不具合版への更新で、正常版の保存データが変わった');
    assert.deepEqual(await cacheNames(page), [cacheOf('1.01.97')], '不具合版への更新後のキャッシュが想定と違う');

    // 2) 不具合版の間に衣装を追加し、利用者データを登録する（追加した衣装とマスターのセット）
    const added = addCostume(dir, 'pm-test-rollback');
    await page.reload();
    await waitReady(page);
    await openMemberByName(page, member.name);
    await plusOne(page, added.id, 'yori');
    await plusOne(page, event.id, 'chuu');
    const keyAdded = keyOf(added.id, member.id, 'yori');
    const keyEvent = keyOf(event.id, member.id, 'chuu');
    const expected = { ...good, counts: { ...good.counts, [keyAdded]: 1, [keyEvent]: (good.counts[keyEvent] || 0) + 1 } };
    assert.deepEqual(userData(await readSnapshot(page)), expected, '不具合版の間の登録が想定と違う');

    // 3) 復旧: 正常版の公開ファイルを戻す（衣装データは戻さない）→ 新しい版番号（1.01.98）
    copyPublic(env.root, dir, [ADDITIONS]);
    writeVersion(dir, '1.01.98');
    await applyUpdate(page, '1.01.98');
    assert.ok(await shows(page, '1.01.98'), '復旧版に切り替わっていない');
    assert.equal(await hasDefect(page), false, '不具合版の内容が残っている');

    // 4) 最新の衣装データと保存データ（正常版のもの・不具合版の間のもの。所持・直筆・欲しい・メモのすべて）が残っている
    assert.deepEqual(userData(await readSnapshot(page)), expected, '復旧で、保存データが変わった・失われた');
    await openMemberByName(page, member.name);
    assert.equal(await slot(page, added.id, 'yori').count(), 1, '復旧後に、追加した衣装が表示されない');

    // 5) キャッシュは新しい版のものだけ（不具合版・元の版のキャッシュは消えている）。動いているのも待機しているのも復旧版（applyUpdate で確認）
    assert.deepEqual(await cacheNames(page), [cacheOf('1.01.98')], '復旧後のキャッシュが、復旧版のものだけになっていない');
    const sw = await swState(page);
    assert.deepEqual({ installing: sw.installing, controlled: sw.controlled }, { installing: false, controlled: true }, JSON.stringify(sw));

    // 6) 復旧後のオフライン動作（アプリ・追加した衣装・保存データ）
    await s.context.setOffline(true);
    await page.reload();
    await waitReady(page);
    assert.ok(await shows(page, '1.01.98'));
    assert.equal(await hasDefect(page), false);
    assert.deepEqual(userData(await readSnapshot(page)), expected, 'オフラインで、保存データが想定と違う');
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
    await applyUpdate(page, '1.01.99');
    assert.deepEqual(await cacheNames(page), [cacheOf('1.01.99')], '更新後のキャッシュが新しい版のものだけになっていない');
    await s.context.setOffline(true);
    await page.reload();
    await waitReady(page);

    // 追加した衣装は表示されない（空として扱われる）が、保存データのキーは残る
    assert.equal((await readSnapshot(page)).counts[keyAdded], 1, '追加データが無い間に、保存データが消えた');
    await openMemberByName(page, member.name);
    assert.equal(await page.locator(`#eventList .event-card[data-event-id="${added.id}"]`).count(), 0, '追加データが無いのに、追加した衣装が表示されている（想定と違う状態）');
    assert.equal(await slot(page, event.id, 'chuu').row.count(), 1, 'マスターのセットが表示されない');
    // オフラインのまま別のセットを登録して保存を走らせても、追加した衣装のキーは消えない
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

test('KI-007: 更新ボタンを1回押せば、同じ版の更新バナーはもう出ない。アプリを閉じて開き直すと、待機も無くなる。その次の本当の更新ではバナーが出る', async () => {
  const dir = copyPublic(env.root);
  env.server.setRoot(dir);
  try {
    const s = await env.newSession();
    const { page, pageErrors } = await openApp(s);
    await waitControlled(page);
    writeVersion(dir, '1.01.96');
    await applyUpdate(page, '1.01.96');
    // 再読み込みしても出ない
    await page.reload();
    await waitReady(page);
    assert.equal(await bannerWithin(page, 4000), false, '再読み込みで、同じ版の更新バナーが出た');

    // 同じ版が待機したままでも、本当の更新（URL は同じ ?v=1.01.96 で、中身が 1.01.97）は見落とさない
    writeVersion(dir, '1.01.97');
    await applyUpdate(page, '1.01.97');
    assert.ok(await shows(page, '1.01.97'));
    assert.deepEqual(await cacheNames(page), [cacheOf('1.01.97')]);

    // アプリを閉じて開き直すと、待機していたものに静かに切り替わる（URL も新しい版になり、待機は残らない）
    await page.close();
    const again = (await openApp(s)).page;
    await pollPage(again, async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      return !!reg?.active?.scriptURL.endsWith('?v=1.01.97') && !reg.waiting && !reg.installing;
    }, { timeout: 15000, message: '開き直しても、待機中の Service Worker が残っている' });
    assert.equal(await bannerWithin(again, 3500), false);
    assert.deepEqual(pageErrors, []);
  } finally {
    env.server.setRoot(env.root);
  }
});

test('KI-007 の安全側: 版を答えない Service Worker（Ver1.01.14 以前の内容を戻した場合など）が待機したら、今までどおりバナーを出す', async () => {
  const dir = copyPublic(env.root);
  env.server.setRoot(dir);
  try {
    const s = await env.newSession();
    const { page } = await openApp(s);
    await waitControlled(page);
    writeVersion(dir, '1.01.98');
    const worker = path.join(dir, 'service-worker.js');
    const text = fs.readFileSync(worker, 'utf8');
    const silent = text.split('\n').filter((line) => !line.includes('GET_VERSION')).join('\n');
    assert.notEqual(silent, text, '試験の前提: GET_VERSION の行が無い');
    fs.writeFileSync(worker, silent);
    await page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration(); await reg?.update(); });
    assert.equal(await bannerWithin(page, 15000), true, '答えない Service Worker の更新を見落とした');
    await tapUpdate(page);
    assert.ok(await shows(page, '1.01.98'));
  } finally {
    env.server.setRoot(env.root);
  }
});

test('KI-008: 更新の確認が失敗しても、例外を出さず、アプリは普段どおり動く', async () => {
  const s = await env.newSession();
  await s.context.addInitScript(() => {
    ServiceWorkerRegistration.prototype.update = () => { /** @type {any} */ (window).__updateCalls = (/** @type {any} */ (window).__updateCalls || 0) + 1; return Promise.reject(new DOMException('load failed', 'SecurityError')); };
  });
  const { page, pageErrors, consoleErrors } = await openApp(s);
  await pollPage(page, () => /** @type {any} */ (window).__updateCalls >= 1, { timeout: 10000, message: '更新の確認が呼ばれていない（空振り）' });
  await page.waitForTimeout(500);
  assert.deepEqual(pageErrors, [], '更新の確認の失敗が、受け止められていない例外になった');
  assert.deepEqual(consoleErrors, []);
  await openMemberByName(page, memberAndEvent().member.name);
});
