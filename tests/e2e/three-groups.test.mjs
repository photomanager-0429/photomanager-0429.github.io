// @ts-check
/**
 * 3グループ対応（Phase 3・第2回・Ver.1.02.00）。トップの選択画面・≠ME と ≒JOY の画面・切り替え・混在・バックアップ・ロールバック。
 * tests/fixtures/release-1.01.17.zip は、公開した 1.01.17 の公開物（要約 91e48c71f5c4…795738）。
 * tests/fixtures/release-1.02.00.zip は、公開した 1.02.00 の公開物（要約 b4b14401eb54…58ed6b）。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, openApp, openBackupPage, openMemberByName, waitReady, waitTop, pollPage, slot, keyOf, seedLocalStorage } from '../helpers/app.mjs';
import { extractZip } from '../helpers/zip.mjs';
import { makePng } from '../helpers/png.mjs';
import { REPO_ROOT } from '../../scripts/lib/paths.mjs';
import { collectPublicFiles } from '../../scripts/build-dist.mjs';
import { computeExpectations, eventAvailableForMember, loadMasterData, positionIdsOf } from '../../scripts/lib/master-data.mjs';

/** @typedef {import('playwright').Page} Page */
const LOVE = 'equal-love', ME = 'not-equal-me', JOY = 'nearly-equal-joy';
const GROUPS = [LOVE, ME, JOY];
const NAME = /** @type {Record<string, string>} */ ({ [LOVE]: '＝LOVE', [ME]: '≠ME', [JOY]: '≒JOY' });
const IDB = 'equal-love-photo-manager-collection';
const url = (/** @type {string} */ g) => `/?group=${g}`;

/** グループごとの、試験に使うメンバーと新しい順の衣装 */
const pick = Object.fromEntries(GROUPS.map((g) => {
  const data = loadMasterData(REPO_ROOT, g);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const events = [...data.events].sort((a, b) => b.sort - a.sort).filter((e) => eventAvailableForMember(member, e));
  return [g, { data, member, events, key: (/** @type {number} */ i, p = 'yori') => keyOf(events[i].id, member.id, p) }];
}));

/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
/** @type {string} */ let old17;
/** @type {string} */ let old20;
/** @type {string[]} */ const temps = [];
const temp = (/** @type {string} */ name) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), name)); temps.push(d); return d; };
before(async () => { old17 = temp('pm-1.01.17-'); extractZip(path.join(REPO_ROOT, 'tests/fixtures/release-1.01.17.zip'), old17); old20 = temp('pm-1.02.00-'); extractZip(path.join(REPO_ROOT, 'tests/fixtures/release-1.02.00.zip'), old20); env = await launch(); });
after(async () => { await env.close(); for (const d of temps) fs.rmSync(d, { recursive: true, force: true }); });

/** 全部のデータベースの中身。履歴の日時なども含めてそのまま比べる。 @param {Page} page @returns {Promise<Record<string, any>>} */
const dump = (page) => page.evaluate(async () => {
  /** @type {any} */ const out = {};
  const text = async (/** @type {any} */ v) => { if (v instanceof Blob) return `blob:${v.type}:${[...new Uint8Array(await v.arrayBuffer())].join()}`; if (v && typeof v === 'object') { /** @type {any} */ const o = Array.isArray(v) ? [] : {}; for (const k of Object.keys(v).sort()) o[k] = await text(v[k]); return o; } return v; };
  for (const { name } of await indexedDB.databases()) {
    /** @type {IDBDatabase} */ const db = await new Promise((resolve) => { const r = indexedDB.open(String(name)); r.onsuccess = () => resolve(r.result); });
    for (const store of db.objectStoreNames) {
      const box = db.transaction(store).objectStore(store);
      const [keys, values] = await Promise.all([box.getAllKeys(), box.getAll()].map((r) => new Promise((resolve) => { r.onsuccess = () => resolve(r.result); })));
      for (const [i, k] of keys.entries()) out[`${name}|${store}|${k}`] = JSON.stringify(await text(values[i]));
    }
    db.close();
  }
  return out;
});
/** そのグループの保存データだけを取り出す。 @param {Record<string, any>} all @param {string} group */
const part = (all, group) => Object.fromEntries(Object.entries(all).filter(([k]) => {
  const [db, , key] = k.split('|');
  const owner = db === IDB ? (key === 'collection' ? LOVE : key.split(':')[1]) : (db.split(':')[1] || LOVE);
  return owner === group;
}));
/** @param {Record<string, any>} all @param {string} group */
const recordOf = (all, group) => JSON.parse(all[`${IDB}|snapshots|${group === LOVE ? 'collection' : `collection:${group}`}`] || 'null');
const FIELDS = ['counts', 'signs', 'wants', 'oshis', 'notes', 'preferences'];
/** @param {any} r */
const content = (r) => r && Object.fromEntries(FIELDS.map((f) => [f, r[f]]));
/** 記録を、アプリを通さずに書く。 @param {Page} page @param {Record<string, any>} entries */
const seed = (page, entries) => page.evaluate(([name, list]) => new Promise((resolve, reject) => {
  const r = indexedDB.open(/** @type {string} */ (name), 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('snapshots'); };
  r.onsuccess = () => { const db = r.result, tx = db.transaction('snapshots', 'readwrite'); for (const [g, v] of Object.entries(list)) tx.objectStore('snapshots').put(v, g === 'equal-love' ? 'collection' : `collection:${g}`); tx.oncomplete = () => { db.close(); resolve(true); }; tx.onabort = () => reject(tx.error); };
}), /** @type {[string, any]} */ ([IDB, entries]));
/** @param {string} g @param {Record<string, number>} counts @param {any} [over] */
const record = (g, counts, over = {}) => ({ revision: 3, format: 1, countVersions: {}, countEpoch: 0, history: [], signNotesDone: true, preferences: {}, oshis: { [pick[g].member.id]: 'favorite' }, notes: { [`${pick[g].events[0].id}__${pick[g].member.id}`]: `${g} のメモ` }, counts, signs: {}, wants: {}, ...(g === LOVE ? {} : { group: g }), ...over });
const ALL = () => Object.fromEntries(GROUPS.map((g, i) => [g, record(g, { [pick[g].key(0)]: i + 2, [pick[g].key(1, 'hiki')]: 1 })]));
/** @param {Page} page @param {(m: string) => boolean} [accept] */
function answer(page, accept = () => true) {
  page.removeAllListeners('dialog');
  /** @type {string[]} */ const seen = [];
  page.on('dialog', (d) => { seen.push(d.message()); void (accept(d.message()) ? (d.type() === 'prompt' ? d.accept('全削除') : d.accept()) : d.dismiss()); });
  return seen;
}
/** 記録を仕込んで、指定したアドレスで開く。 @param {string} to @param {Record<string, any>} [entries] @param {any} [options] */
async function start(to, entries = {}, options = { serviceWorkers: 'block' }) {
  env.server.setRoot(env.root);
  const s = await env.newSession(options);
  const app = await openApp(s, { path: '/manifest.webmanifest', wait: false });
  const seen = answer(app.page);
  if (Object.keys(entries).length) await seed(app.page, entries);
  await go(app.page, s.origin, to);
  return { s, seen, ...app };
}
/** @param {Page} page @param {string} origin @param {string} to */
async function go(page, origin, to) { await page.goto(`${origin}${to}`); if (to.includes('group=')) await waitReady(page); else await waitTop(page); }
/** @param {Page} page @param {string} selector */
async function download(page, selector) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator(selector).click()]);
  return { name: file.suggestedFilename(), text: fs.readFileSync(/** @type {string} */ (await file.path()), 'utf8') };
}
/** @param {Page} page @param {string} text */
async function choose(page, text) {
  await page.locator('#backupMessage').evaluate((e) => { e.textContent = ''; });
  await page.locator('#importBackupInput').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await pollPage(page, () => (document.getElementById('backupMessage')?.textContent || '').length > 0, { timeout: 15000, message: '読み込みの結果が出ない' });
  return page.evaluate(() => ({ text: document.getElementById('backupMessage')?.textContent || '', ok: !!document.getElementById('restoreBackupButton'), preview: document.getElementById('backupPreview')?.textContent || '' }));
}
/** @param {Page} page */
async function restore(page) { await Promise.all([page.waitForEvent('load'), page.locator('#restoreBackupButton').click()]); await waitReady(page); }
/** @param {Page} page */
async function deleteAll(page) { if (!await page.locator('#openSettingsButton').isVisible()) { await page.reload(); await waitReady(page); } await openBackupPage(page); await Promise.all([page.waitForEvent('load'), page.locator('#deleteAllDataButton').click()]); await waitReady(page); }
/** その文が出るのを待つ。出なければ、今の文を示して失敗にする。 @param {Page} page @param {string} selector @param {string} text */
async function says(page, selector, text) {
  let now = '';
  for (let i = 0; i < 100; i++) { now = (await page.locator(selector).count()) ? (await page.locator(selector).first().textContent()) || '' : ''; if (now.includes(text)) return; await page.waitForTimeout(50); }
  assert.fail(`「${text}」が出ない: ${now}`);
}
/** @param {Page} page @param {string} group */
const cardStats = (page, group) => page.locator(`.group-card[data-group="${group}"] .group-card-stats`).innerText();
/** @param {Page} page @param {import('playwright').Locator} button */
async function pickImage(page, button) { const [c] = await Promise.all([page.waitForEvent('filechooser'), button.click()]); await c.setFiles({ name: 'p.png', mimeType: 'image/png', buffer: makePng(64, 48, [10, 160, 90]) }); }

test('トップ: 3グループの名前・所持枚数・コンプ率が、別に計算した値と一致する。見るだけでは記録を作らず、変えない', async () => {
  const fresh = await start('/');
  assert.equal(await fresh.page.locator('h1').first().innerText(), 'イコノイジョイ PhotoManager');
  assert.deepEqual(await fresh.page.locator('.group-card').evaluateAll((l) => l.map((e) => [e.dataset.group, e.getAttribute('href')])), GROUPS.map((g) => [g, `./?group=${g}`]));
  for (const g of GROUPS) assert.match(await cardStats(fresh.page, g), /所持 0枚\s*コンプ率 0%/);
  assert.deepEqual(Object.keys(await dump(fresh.page)), [], '選ぶだけの画面で、記録を作った');
  assert.deepEqual([fresh.pageErrors, fresh.consoleErrors.filter((m) => !/Service Worker registration blocked by Playwright/.test(m)), fresh.s.blocked], [[], [], []]);

  // 半分のセットを2枚ずつ。一覧に無い衣装の記録は、枚数にも率にも入れない
  /** @type {Record<string, any>} */ const entries = {}, want = /** @type {any} */ ({});
  for (const g of GROUPS) {
    const { data } = pick[g]; /** @type {Record<string, number>} */ const counts = {};
    data.events.filter((_, i) => i % 2 === 0).forEach((e) => data.members.filter((m) => eventAvailableForMember(m, e)).forEach((m) => positionIdsOf(e, data.positions).forEach((p) => { counts[keyOf(e.id, m.id, p)] = 2; })));
    const types = Object.keys(counts).length;
    want[g] = [types * 2, Math.round((types / computeExpectations(data).allTypes) * 100)];
    const prefix = g === ME ? 'nme-' : g === JOY ? 'njy-' : '';
    entries[g] = record(g, { ...counts, [`${prefix}gone-event__${prefix}gone-member__yori`]: 9 });
  }
  const { page } = await start('/', entries);
  const before = await dump(page);
  for (const g of GROUPS) assert.equal((await cardStats(page, g)).replace(/\s+/g, ' '), `所持 ${want[g][0].toLocaleString('ja-JP')}枚 コンプ率 ${want[g][1]}%`, g);
  await page.reload(); await waitTop(page);
  assert.deepEqual(await dump(page), before);
});

test('背景の色: 白・黒を選べ、開き直しても残り、グループの画面にも使う。設定から使い方・注意・版の情報、下のボタンからバックアップを開ける', async () => {
  const { page, s, pageErrors } = await start('/');
  const theme = () => page.locator('#groupTop').evaluate((e) => [document.documentElement.dataset.theme, getComputedStyle(e).backgroundColor]);
  assert.deepEqual(await theme(), ['light', 'rgb(250, 247, 249)']);
  await page.locator('#topSettingsButton').click(); await page.locator('#topSettingsOverlay [data-app-theme="dark"]').click();
  assert.deepEqual(await theme(), ['dark', 'rgb(23, 19, 26)']);
  await page.keyboard.press('Escape'); assert.equal(await page.locator('#topSettingsOverlay').isVisible(), false);
  await page.reload(); await waitTop(page); assert.equal((await theme())[0], 'dark');
  await page.locator('.group-card[data-group="not-equal-me"]').click(); await waitReady(page);
  // 1.03.00 から、背景の色は全部の画面に使う（設定は3グループ共通）
  assert.deepEqual(await page.evaluate(() => [document.documentElement.dataset.theme, getComputedStyle(document.body).backgroundColor]), ['dark', 'rgb(12, 22, 19)']);
  for (const [open, id] of [['help', '#helpPage'], ['legal', '#legalPage'], ['about', '#aboutPage']]) {
    await go(page, s.origin, '/'); await page.locator('#topSettingsButton').click(); await page.locator(`[data-top-page="${open}"]`).click();
    await waitReady(page); await page.locator(id).waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).hash, '');
  }
  await go(page, s.origin, '/'); await page.locator('#topBackupLink').click(); await waitReady(page); await page.locator('#backupPage').waitFor({ state: 'visible' });
  assert.deepEqual(pageErrors, []);
});

test('旧版の記録が残る端末: トップでは移さず「開くと集計します」と出し、＝LOVE を開くと移る', async () => {
  const { page, s } = await start('/');
  await page.goto(`${s.origin}/manifest.webmanifest`); await page.evaluate(() => localStorage.clear());
  await seedLocalStorage(page, { 'equal-love-photo-manager-counts-v03': { [pick[LOVE].key(0)]: 4 } });
  await go(page, s.origin, '/');
  assert.equal(await cardStats(page, LOVE), '開くと集計します');
  await page.locator('.group-card[data-group="equal-love"]').click(); await waitReady(page);
  assert.equal(recordOf(await dump(page), LOVE).counts[pick[LOVE].key(0)], 4);
  await go(page, s.origin, '/'); assert.match(await cardStats(page, LOVE), /所持 4枚/);
});

for (const group of [ME, JOY]) {
  test(`${NAME[group]}: 主な操作（枚数・取り消し・メモ・推し・クイック入力・表・写真・書き出し・復元・履歴・全削除）が動き、ほかの2グループの記録と写真は変わらない`, async () => {
    const { page, s, seen, pageErrors } = await start(url(group), ALL());
    const { member, events, key } = pick[group];
    const first = await dump(page), others = GROUPS.filter((g) => g !== group);
    /** 自分の記録だけが変わったこと。 @param {string} name */
    const check = async (name) => { const now = await dump(page); for (const g of others) assert.deepEqual(part(now, g), part(first, g), `${name}: ${g} が変わった`); return recordOf(now, group); };
    assert.equal(await page.locator('#homeGroupName').innerText(), NAME[group]);
    assert.match(await page.title(), new RegExp(NAME[group]));

    await openMemberByName(page, member.name);
    assert.equal(await page.locator('#managerGroupName').innerText(), NAME[group]);
    const cell = slot(page, events[2].id, 'yori'); await cell.row.scrollIntoViewIfNeeded(); await cell.plus.click();
    await pollPage(page, () => !!document.querySelector('.undo-snack.has-undo.open')); assert.equal((await check('追加')).counts[key(2)], 1);
    await page.locator('.undo-snack-button').click(); await page.waitForTimeout(500); assert.equal((await check('取り消し')).counts[key(2)], undefined);
    const card = page.locator(`.set-card[data-event-id="${events[2].id}"]`);
    await card.locator('.card-front .card-flip-head').click(); await card.locator('.set-note').fill('メモを書く'); await card.locator('.set-note').blur(); await page.waitForTimeout(700);
    assert.equal((await check('メモ')).notes[`${events[2].id}__${member.id}`], 'メモを書く');
    await pickImage(page, card.locator('.set-photo-area button').first()); await pollPage(page, () => !!document.querySelector('.set-photo-area img'));
    await check('カードの裏の写真');

    await page.goto(`${s.origin}${url(group)}`); await waitReady(page);
    await page.locator('#openSettingsButton').click(); await page.locator('[data-settings-page="oshi"]').click();
    await page.locator('.oshi-rank-select').first().selectOption('interest'); await page.waitForTimeout(500);
    assert.ok(Object.values((await check('推し')).oshis).includes('interest'));
    await page.reload(); await waitReady(page); await page.locator('#eventMatrixDashboardButton').click();
    await page.locator(`.matrix-plus[data-member="${member.id}"][data-position="chuu"]`).first().click(); await page.waitForTimeout(500);
    assert.equal(Object.keys((await check('表')).counts).filter((k) => k.endsWith('__chuu')).length, 1);
    await page.reload(); await waitReady(page); await page.locator('#quickInputDashboardButton').click(); await page.locator('#memberGrid > *', { hasText: member.name }).first().click();
    const total = (/** @type {any} */ r) => Object.values(r.counts).reduce((a, b) => a + Number(b), 0), n = total(await check('クイック入力の前'));
    await page.locator('#quickPage .plus').first().click(); await page.waitForTimeout(500); assert.equal(total(await check('クイック入力')), n + 1);

    // 封入生写真（形式2・グループつき）
    await page.reload(); await waitReady(page); await page.locator('[data-home-page="enclosed"]').click(); await page.locator('#enclosedAddButton').click();
    await page.locator('#enclosedMemberInput').selectOption(member.id); await page.locator('#enclosedTitleInput').fill('封入の試験'); await page.locator('#saveEnclosedEditButton').click();
    await pickImage(page, page.locator('#enclosedList [data-enclosed-slot="yori"]').first()); await pollPage(page, () => Number(document.getElementById('enclosedPhotoCount')?.textContent) >= 1);
    const enclosed = await download(page, '#enclosedExportButton'), photosOf = (/** @type {any} */ all) => Object.fromEntries(Object.entries(part(all, group)).filter(([k]) => !k.startsWith(`${IDB}|`)));
    assert.match(enclosed.name, new RegExp(`^photo-manager-enclosed-backup-${group}-`));
    assert.deepEqual([JSON.parse(enclosed.text).backupVersion, JSON.parse(enclosed.text).group], [2, group]);
    await page.locator('#enclosedDeleteAllButton').click(); await pollPage(page, () => Number(document.getElementById('enclosedItemCount')?.textContent) === 0);
    await page.locator('#enclosedImportInput').setInputFiles({ name: 'e.json', mimeType: 'application/json', buffer: Buffer.from(enclosed.text) });
    await pollPage(page, () => Number(document.getElementById('enclosedItemCount')?.textContent) === 1); await check('封入生写真');

    // 書き出し → 全削除 → 履歴 → ファイルから復元
    await page.reload(); await waitReady(page); const saved = await check('書き出しの前'); await openBackupPage(page);
    const photos = await download(page, '#setPhotoExportButton'), file = await download(page, '#exportBackupButton');
    assert.deepEqual([JSON.parse(photos.text).backupVersion, JSON.parse(photos.text).group], [2, group]);
    assert.deepEqual(Object.keys(JSON.parse(file.text).groups), GROUPS); assert.match(file.name, /^photo-manager-backup-all-/);
    await deleteAll(page); assert.deepEqual((await check('全削除')).counts, {});
    assert.ok(seen.some((m) => m.startsWith(`${NAME[group]}の所持枚数`) && m.includes(`消えるのは${NAME[group]}の記録だけです`)), seen.join('\n'));
    assert.ok(photosOf(await dump(page)) && Object.keys(photosOf(await dump(page))).length >= 2, '全削除で写真まで消えた');
    await openBackupPage(page); await Promise.all([page.waitForEvent('load'), page.locator('[data-restore-history]').first().click()]); await waitReady(page);
    assert.deepEqual(content(await check('履歴の復元')), content(saved)); assert.ok(seen.some((m) => m.startsWith(`${NAME[group]}の自動バックアップ`)));
    await deleteAll(page); await openBackupPage(page);
    const only = JSON.parse(file.text); only.groups = { [group]: only.groups[group] };
    assert.ok((await choose(page, JSON.stringify(only))).ok); await restore(page); assert.deepEqual(content(await check('ファイルの復元')), content(saved));
    // 写真を消して戻す
    await openBackupPage(page); const beforePhotos = photosOf(await dump(page));
    await page.locator('#setPhotoDeleteAllButton').click(); await page.waitForTimeout(500);
    assert.notDeepEqual(photosOf(await dump(page)), beforePhotos);
    await page.locator('#setPhotoImportInput').setInputFiles({ name: 'p.json', mimeType: 'application/json', buffer: Buffer.from(photos.text) }); await page.waitForTimeout(900);
    assert.deepEqual(Object.keys(photosOf(await dump(page))), Object.keys(beforePhotos)); await check('写真の復元');
    assert.deepEqual([pageErrors, s.blocked], [[], []]);
  });
}

test('写真のファイル・以前のバックアップは、グループが違えば断って、どの画面で読めばよいかを伝える。＝LOVE の写真のファイルは今までと同じ形式1', async () => {
  const { page, s, seen } = await start(url(LOVE), ALL());
  await openMemberByName(page, pick[LOVE].member.name);
  const card = page.locator(`.set-card[data-event-id="${pick[LOVE].events[0].id}"]`); await card.locator('.card-front .card-flip-head').click();
  await pickImage(page, card.locator('.set-photo-area button').first()); await pollPage(page, () => !!document.querySelector('.set-photo-area img'));
  await page.reload(); await waitReady(page); await openBackupPage(page);
  const love = await download(page, '#setPhotoExportButton');
  assert.match(love.name, /^equal-love-card-photos-/); assert.deepEqual([JSON.parse(love.text).backupVersion, 'group' in JSON.parse(love.text)], [1, false]);
  await go(page, s.origin, url(ME)); await openBackupPage(page); const before = await dump(page);
  const load = async (/** @type {any} */ body) => { const n = seen.length; await page.locator('#setPhotoImportInput').setInputFiles({ name: 'p.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(body)) }); await page.waitForTimeout(600); return seen.slice(n).join('\n'); };
  const body = JSON.parse(love.text);
  assert.match(await load(body), /これは＝LOVEのファイルです。＝LOVEの画面で読み込んでください/);
  assert.match(await load({ ...body, backupVersion: 2, group: JOY }), /これは≒JOYのファイルです/);
  assert.match(await load({ ...body, backupVersion: 2, group: ME }), /別のグループのデータが混ざっています/); // 中身が ＝LOVE の ID
  for (const wrong of [{ ...body, backupVersion: 2 }, { ...body, backupVersion: 2, group: LOVE }, { ...body, group: ME }, { ...body, backupVersion: 3, group: ME }, { ...body, backupVersion: 2, group: 'other' }]) assert.match(await load(wrong), /対応していないバックアップの形式です/);
  const v2 = { app: 'equal-love-photo-manager', backupVersion: 2, schemaVersion: 2, reason: 'manual', exportedAt: '2026-01-01T00:00:00.000Z', sourceVersion: '1.01.16', dataVersion: 'x', data: { counts: { [pick[LOVE].key(0)]: 1 }, signs: {}, wants: {}, oshis: {}, notes: {}, preferences: {} } };
  const refused = await choose(page, JSON.stringify(v2)); assert.equal(refused.ok, false); assert.match(refused.text, /＝LOVEの画面で読み込んでください/);
  assert.deepEqual(await dump(page), before);
  await go(page, s.origin, url(LOVE)); await openBackupPage(page); assert.ok((await choose(page, JSON.stringify(v2))).ok);
});

test('保存の入口: カードの裏の写真・封入生写真も、別のグループの ID なら書く前に止まる', async () => {
  const { page } = await start(url(ME));
  const result = await page.evaluate(() => { const { PhotoGroups } = /** @type {any} */ (window); return [['not-equal-me', 'nme-001', 'nme-ogi-hana'], ['not-equal-me', 'nme-001', 'hana'], ['not-equal-me', 'nme-'], ['equal-love', 'njy-0001'], ['equal-love', '2026-01-01', 'hana'], ['x', 'a']].map(([g, ...v]) => { try { PhotoGroups.assertOwns(g, ...v); return 'OK'; } catch (error) { return /** @type {Error} */ (error).message; } }); });
  const stop = '別のグループのデータが混ざっています。中止しました。';
  assert.deepEqual(result, ['OK', stop, stop, stop, 'OK', 'グループの指定が正しくありません']);
});

test('切り替え: 保存が遅れている間に「グループ」を押しても、終わるまで待ち、書き込みは元のグループだけに入る。書きかけのメモは確かめる', async () => {
  const { page, s, seen } = await start(url(ME), ALL());
  const first = await dump(page), { member, events, key } = pick[ME];
  await openMemberByName(page, member.name);
  const card = page.locator(`.set-card[data-event-id="${events[3].id}"]`); await card.scrollIntoViewIfNeeded();
  // 保存庫を1.5秒ふさいで、保存を遅らせる
  await page.evaluate((name) => new Promise((resolve) => { const r = indexedDB.open(name, 1); r.onsuccess = () => { const tx = r.result.transaction('snapshots', 'readwrite'), box = tx.objectStore('snapshots'), end = Date.now() + 1500; const spin = () => { if (Date.now() < end) box.get('x').onsuccess = spin; }; box.get('x').onsuccess = () => { spin(); resolve(true); }; tx.oncomplete = () => r.result.close(); }; }), IDB);
  await slot(page, events[3].id, 'yori').plus.click();
  await page.evaluate(() => /** @type {any} */ (document.getElementById('backToGroupsLink')).click());
  await page.waitForTimeout(500); assert.equal(new URL(page.url()).search, '?group=not-equal-me', '保存を待たずに移った');
  await page.waitForURL(`${s.origin}/`); await waitTop(page);
  const now = await dump(page);
  assert.equal(recordOf(now, ME).counts[key(3)], 1); for (const g of [LOVE, JOY]) assert.deepEqual(part(now, g), part(first, g));
  await go(page, s.origin, url(ME)); await openMemberByName(page, member.name); await card.locator('.card-front .card-flip-head').click(); await card.locator('.set-note').waitFor();
  let ok = false; const asked = answer(page, () => ok);
  const leave = () => page.evaluate(() => { const note = /** @type {HTMLTextAreaElement} */ (document.querySelector('.set-note')); note.value = '書きかけ'; note.dispatchEvent(new Event('input')); /** @type {any} */ (document.getElementById('backToGroupsLink')).click(); });
  await leave(); await page.waitForTimeout(300); assert.match(asked[0], /保存されていないメモがあります/); assert.equal(new URL(page.url()).search, '?group=not-equal-me');
  await page.waitForTimeout(700); ok = true; await leave(); await page.waitForURL(`${s.origin}/`); assert.ok(seen);
});

test('「戻る」「進む」と複数のタブ: 画面・最新の記録・書き込み先が一致し、合計が合う', async () => {
  const { page, s, pageErrors } = await start('/', ALL());
  /** @param {Page} p @param {string} g @param {number} i */
  const add = async (p, g, i) => { const c = slot(p, pick[g].events[i].id, 'yori'); await c.row.scrollIntoViewIfNeeded(); await c.plus.click(); await p.waitForTimeout(350); };
  const count = async (/** @type {string} */ g, /** @type {number} */ i) => recordOf(await dump(page), g).counts[pick[g].key(i)];
  await page.locator('.group-card[data-group="not-equal-me"]').click(); await waitReady(page); await openMemberByName(page, pick[ME].member.name); await add(page, ME, 4);
  await go(page, s.origin, url(JOY)); await openMemberByName(page, pick[JOY].member.name); await add(page, JOY, 4);
  for (let i = 0; i < 6 && !/not-equal-me/.test(page.url()); i++) { await page.goBack(); await page.waitForTimeout(250); }
  assert.match(page.url(), /not-equal-me/); await waitReady(page); assert.equal(await page.locator('#homeGroupName').textContent(), '≠ME');
  await go(page, s.origin, url(ME)); await openMemberByName(page, pick[ME].member.name); await add(page, ME, 4);
  assert.deepEqual([await count(ME, 4), await count(JOY, 4)], [2, 1]);

  const love = (await openApp(s, { path: url(LOVE) })).page, me2 = (await openApp(s, { path: url(ME) })).page;
  await openMemberByName(love, pick[LOVE].member.name); await openMemberByName(me2, pick[ME].member.name);
  for (let i = 0; i < 3; i++) { await add(page, ME, 5); await add(love, LOVE, 5); await add(me2, ME, 5); }
  await page.waitForTimeout(500);
  assert.deepEqual([await count(ME, 5), await count(LOVE, 5)], [6, 3]);
  for (const p of [page, me2]) assert.equal(await slot(p, pick[ME].events[5].id, 'yori').count(), 6);
  const top = (await openApp(s, { path: '/', wait: false })).page; await waitTop(top); assert.match(await cardStats(top, ME), /所持 12枚/); // 3＋1＋2＋6
  assert.deepEqual(pageErrors, []);
});

test('バックアップ: どのグループの画面からでも3グループをまとめて保存し、全部を消した後に、別のグループの画面から元に戻せる', async () => {
  const { page, s } = await start(url(ME), ALL());
  const before = await dump(page);
  await openBackupPage(page); const file = await download(page, '#exportBackupButton');
  const keys = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('last-export')).length); assert.equal(keys, 3);
  for (const g of GROUPS) { await go(page, s.origin, url(g)); await deleteAll(page); }
  for (const g of GROUPS) assert.deepEqual(recordOf(await dump(page), g).counts, {});
  await openBackupPage(page); const result = await choose(page, file.text);
  assert.ok(result.ok, result.text); for (const g of GROUPS) assert.ok(result.preview.includes(NAME[g]));
  await restore(page);
  for (const g of GROUPS) assert.deepEqual(content(recordOf(await dump(page), g)), content(recordOf(before, g)), g);
});

test('記録が見つからないグループ: そのグループの画面だけが止まって知らせ、空から始めた後にバックアップで戻せる。ほかのグループは使える', async () => {
  const { page, s, seen } = await start(url(ME), ALL());
  await openBackupPage(page); const file = await download(page, '#exportBackupButton'); const before = await dump(page);
  await page.goto(`${s.origin}/manifest.webmanifest`);
  await page.evaluate((name) => new Promise((resolve) => { const r = indexedDB.open(name, 1); r.onsuccess = () => { const tx = r.result.transaction('snapshots', 'readwrite'); tx.objectStore('snapshots').delete('collection:not-equal-me'); tx.oncomplete = () => { r.result.close(); resolve(true); }; }; }), IDB);
  await go(page, s.origin, '/'); assert.equal(await cardStats(page, ME), '保存した記録が見つかりません'); assert.match(await cardStats(page, JOY), /所持 5枚/);
  await page.goto(`${s.origin}${url(ME)}`); const button = page.locator('.fatal-error button', { hasText: '空の保存領域を作る' }); await button.waitFor(); assert.equal(await page.locator('.fatal-error h1').innerText(), '≠MEの記録が見つかりません');
  assert.equal(recordOf(await dump(page), ME), null, '知らせる前に、空の記録を作った');
  await go(page, s.origin, url(LOVE));
  await page.goto(`${s.origin}${url(ME)}`); await button.waitFor(); await Promise.all([page.waitForEvent('load'), button.click()]); await waitReady(page);
  assert.ok(seen.some((m) => /≠MEの保存領域が見つからないため/.test(m)), seen.join('\n'));
  await openBackupPage(page); assert.ok((await choose(page, file.text)).ok); await restore(page);
  for (const g of GROUPS) assert.deepEqual(content(recordOf(await dump(page), g)), content(recordOf(before, g)), g);
});

test('まだ記録の無いグループはファイルに入れない（復元先の記録を、空で消さないため）。開いただけのグループでも同じ', async () => {
  const { page, s } = await start(url(ME), { [LOVE]: ALL()[LOVE] });
  await go(page, s.origin, url(JOY)); await openBackupPage(page);
  const file = await download(page, '#exportBackupButton'); assert.deepEqual(Object.keys(JSON.parse(file.text).groups), [LOVE]);
  await seed(page, { [ME]: ALL()[ME] }); await page.reload(); await waitReady(page); const before = part(await dump(page), ME);
  await openBackupPage(page); assert.match((await choose(page, file.text)).preview, /変わらないグループ：≠ME・≒JOY/); await restore(page);
  assert.deepEqual(part(await dump(page), ME), before);
});

test('P3-R2-M01: 表示設定だけを変えたグループもバックアップに入り、復元で戻る。一覧を開いただけのグループは入れない。どれも空なら、ファイルを作らない', async () => {
  const { page, s, seen } = await start(url(ME));
  await openBackupPage(page); await page.locator('#exportBackupButton').click();
  await says(page, '#backupMessage', '保存する記録がまだありません。ファイルは作っていません');
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('last-export'))), [], '作っていないのに、保存済みになった');
  // ≠ME は、メンバーの一覧を開いただけ（初期値と、最後に見たメンバーが保存される）
  await page.reload(); await waitReady(page); await openMemberByName(page, pick[ME].member.name); await page.waitForTimeout(500);
  assert.ok(Object.keys(recordOf(await dump(page), ME).preferences).length > 0, '試験の前提（開くだけで保存される）が変わった');
  // ≒JOY は、表の並び順を変える
  await go(page, s.origin, url(JOY)); await page.locator('#eventMatrixDashboardButton').click(); await page.locator('#matrixYearFilter').selectOption('2025'); await page.waitForTimeout(500);
  const before = await dump(page); assert.equal(recordOf(before, JOY).preferences.matrixYear, '2025');
  await page.reload(); await waitReady(page); await openBackupPage(page); await says(page, `[data-scope-group="${JOY}"]`, '表示設定あり');
  assert.match(await page.locator(`[data-scope-group="${ME}"]`).innerText(), /まだ記録がありません/);
  const file = await download(page, '#exportBackupButton'); assert.deepEqual(Object.keys(JSON.parse(file.text).groups), [JOY]);
  await deleteAll(page); assert.deepEqual(recordOf(await dump(page), JOY).preferences, {});
  await openBackupPage(page); assert.match((await choose(page, file.text)).preview, /復元後：所持 0件.*・表示設定あり/); await restore(page);
  assert.deepEqual(recordOf(await dump(page), JOY).preferences, recordOf(before, JOY).preferences);
  // 復元で、今ある記録・表示設定が空になる時は、もう一度確かめる
  for (const [now, counts, what] of /** @type {[any, any, RegExp][]} */ ([[ALL()[JOY], {}, /≒JOYは、ファイルの中の記録が空です/], [record(JOY, {}, { oshis: {}, notes: {}, preferences: { sort: 'asc' } }), {}, /≒JOYは、ファイルの中の表示設定が空です/],
    // 記録はファイルにもあるが、表示設定だけが空になる（P3-R2-F1-L01）
    [{ ...ALL()[JOY], preferences: { sort: 'asc' } }, ALL()[JOY].counts, /≒JOYは、ファイルの中の表示設定が空です/]])) {
    await seed(page, { [JOY]: { ...now, revision: 90 } }); await page.reload(); await waitReady(page); await openBackupPage(page);
    const empty = JSON.parse(file.text); empty.groups[JOY].data.counts = counts; empty.groups[JOY].data.preferences = {};
    await choose(page, JSON.stringify(empty)); const n = seen.length; answer(page, (m) => { seen.push(m); return !/本当に続けますか/.test(m); });
    await page.locator('#restoreBackupButton').click(); await page.waitForTimeout(500); assert.ok(seen.slice(n).some((m) => what.test(m)), seen.slice(n).join('|'));
  }
});

test('P3-R2-F1-L01: 知らない表示設定は、値が空でもバックアップに入る。未所持の一覧で選んだメンバーも入る。最後に見た場所だけなら入れない', async () => {
  for (const [preferences, kept] of /** @type {[any, boolean][]} */ ([[{ future: false }, true], [{ future: '' }, true], [{ future: null }, true], [{ missingMemberId: pick[JOY].member.id }, true], [{ memberId: pick[JOY].member.id, pageMemberId: pick[JOY].member.id, sort: 'desc', search: '', oshiOnly: false }, false]])) {
    const { page } = await start(url(ME)); await seed(page, { [ME]: ALL()[ME], [JOY]: record(JOY, {}, { oshis: {}, notes: {}, preferences }) }); await page.reload(); await waitReady(page); await openBackupPage(page);
    const groups = JSON.parse((await download(page, '#exportBackupButton')).text).groups; assert.deepEqual(Object.keys(groups), kept ? [ME, JOY] : [ME], JSON.stringify(preferences));
    if (kept) assert.deepEqual(groups[JOY].data.preferences, preferences);
  }
});

test('P3-R2-M02: 旧版の記録が残っている端末で ≠ME を先に開いても、＝LOVE を見落とさない。まとめた書き出しと ＝LOVE の復元は止めて知らせ、＝LOVE を開いた後は全部できる', async () => {
  const whole = JSON.stringify({ app: 'equal-love-photo-manager', backupVersion: 3, schemaVersion: 3, reason: 'manual', exportedAt: '2026-12-01T00:00:00.000Z', sourceVersion: '1.02.00', groups: { [LOVE]: { dataVersion: '', signNotesDone: true, data: { counts: { [pick[LOVE].key(1)]: 9 }, signs: {}, wants: {}, oshis: {}, notes: {}, preferences: {} } } } });
  // 枚数が無く、メモだけ・中身が壊れている時も「残っている」。空の記録だけなら「残っていない」
  for (const [legacy, waiting] of /** @type {[Record<string, unknown>, boolean][]} */ ([[{ 'equal-love-photo-manager-counts-v03': { [pick[LOVE].key(0)]: 4 } }, true], [{ 'equal-love-photo-manager-notes-v110': { [`${pick[LOVE].events[0].id}__${pick[LOVE].member.id}`]: 'x' } }, true], [{ 'equal-love-photo-manager-counts-v03': '{壊れた' }, true],
    // 空でも、形が違えば「残っている」（P3-R2-F1-L02）
    [{ 'equal-love-photo-manager-counts-v03': [] }, true], [{ 'equal-love-photo-manager-auto-backups-v102': {} }, true], [{ 'equal-love-photo-manager-counts-v03': {}, 'equal-love-photo-manager-auto-backups-v102': [] }, false]])) {
    env.server.setRoot(env.root);
    const s = await env.newSession({ serviceWorkers: 'block' }), { page } = await openApp(s, { path: '/manifest.webmanifest', wait: false }); answer(page);
    await seedLocalStorage(page, legacy); await seed(page, { [ME]: ALL()[ME] });
    await go(page, s.origin, '/'); assert.equal((await cardStats(page, LOVE)) === '開くと集計します', waiting, JSON.stringify(legacy));
    await go(page, s.origin, url(ME)); await openBackupPage(page); await page.locator(`[data-scope-group="${LOVE}"]`).waitFor();
    assert.equal(/以前の版の記録が残っています/.test(await page.locator(`[data-scope-group="${LOVE}"]`).innerText()), waiting);
    if (!waiting) { assert.deepEqual(Object.keys(JSON.parse((await download(page, '#exportBackupButton')).text).groups), [ME]); continue; }
    await page.locator('#exportBackupButton').click(); await says(page, '#backupMessage', 'まとめて保存できません');
    assert.match(await page.locator('#backupMessage').innerText(), /＝LOVEに、以前の版の記録が残っています。先に＝LOVEの画面を一度開いて/);
    assert.equal(await page.locator(`[data-backup-group="${LOVE}"]`).count(), 0);
    const only = await download(page, `[data-backup-group="${ME}"]`); assert.deepEqual(Object.keys(JSON.parse(only.text).groups), [ME]);
    const refused = await choose(page, whole); assert.equal(refused.ok, false); assert.match(refused.text, /＝LOVEに、以前の版の記録が残っています.*上書きしないように中止/);
    assert.equal(recordOf(await dump(page), LOVE), null, '知らせる前に、＝LOVE の記録を作った');
    const mine = await choose(page, only.text); assert.ok(mine.ok, mine.text); assert.match(mine.preview, /以前の版の記録が残っているグループ：＝LOVE/); await restore(page);
    if (typeof Object.values(legacy)[0] === 'string' || Array.isArray(Object.values(legacy)[0]) || !('equal-love-photo-manager-counts-v03' in legacy)) continue;
    await go(page, s.origin, url(LOVE)); await go(page, s.origin, url(ME)); await openBackupPage(page);
    const all = JSON.parse((await download(page, '#exportBackupButton')).text); assert.deepEqual(Object.keys(all.groups), [LOVE, ME]); assert.deepEqual(all.groups[LOVE].data.counts, { [pick[LOVE].key(0)]: 4 });
    assert.ok((await choose(page, whole)).ok);
  }
});

test('P3-R2-M03: 1つのグループに復元できない値があって全体が救出専用になっても、正常なグループは1つずつ、復元できるファイルで保存できる', async () => {
  const bad = ALL(); bad[ME].counts[pick[ME].key(2)] = -1;
  const { page, seen } = await start(url(LOVE), bad); const before = await dump(page); await openBackupPage(page);
  const rescue = await download(page, '#exportBackupButton'); assert.match(rescue.name, /^rescue-only-/); assert.ok(seen.some((m) => /救出専用ファイル/.test(m)));
  assert.deepEqual(Object.keys(JSON.parse(rescue.text).groups), GROUPS, '救出専用ファイルから、記録が欠けた');
  await says(page, '#backupMessage', '。＝LOVE・≒JOYは、「〜だけを保存」で、復元できるファイルとして保存できます');
  assert.deepEqual(await page.locator('[data-backup-group]').evaluateAll((l) => l.map((e) => /** @type {HTMLElement} */ (e).dataset.backupGroup)), [LOVE, JOY]);
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('last-export'))), [], '救出専用なのに、保存済みになった');
  for (const g of [LOVE, JOY]) {
    const file = await download(page, `[data-backup-group="${g}"]`); assert.match(file.name, new RegExp(`^photo-manager-backup-${g}-`));
    const result = await choose(page, file.text); assert.ok(result.ok, result.text); assert.deepEqual(JSON.parse(file.text).groups[g].data.counts, bad[g].counts);
  }
  assert.deepEqual(part(await dump(page), ME), part(before, ME));
});

test('P3-R2-L02: まとめたバックアップの全部のグループに、一覧の版が入る', async () => {
  const { page } = await start(url(JOY), ALL()); await openBackupPage(page);
  const { groups } = JSON.parse((await download(page, '#exportBackupButton')).text), want = JSON.parse(fs.readFileSync(path.join(env.root, 'data/config.json'), 'utf8')).dataVersion;
  assert.ok(want); assert.deepEqual(GROUPS.map((g) => groups[g].dataVersion), GROUPS.map(() => want));
});

test('一覧の取り違え: 別のグループの衣装・メンバーのファイルが返ってきたら、画面を開かずに止め、記録を作らない', async () => {
  for (const [file, from] of [['events.json', 'data/events.json'], ['members.json', 'data/nearly-equal-joy/members.json']]) {
    const s = await env.newSession({ serviceWorkers: 'block' });
    env.server.override(`/data/not-equal-me/${file}`, { status: 200, headers: { 'content-type': 'application/json' }, body: fs.readFileSync(path.join(env.root, from), 'utf8') });
    try {
      const { page } = await openApp(s, { path: url(ME), wait: false });
      assert.ok(await pollPage(page, () => !!document.querySelector('.fatal-error')).catch(() => false), '別のグループの一覧のまま、画面を開いた'); assert.match((await page.locator('.fatal-error code').textContent()) || '', /別のグループのデータが混ざっています/);
      assert.deepEqual(Object.keys(await dump(page)), []);
    } finally { env.server.clearOverride(`/data/not-equal-me/${file}`); }
  }
});

/** 公開ファイルの複製を作る。 */
function copyPublic() {
  const dir = temp('pm-3g-');
  for (const rel of collectPublicFiles(env.root).files) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.copyFileSync(path.join(env.root, rel), path.join(dir, rel)); }
  return dir;
}

test('公開の停止（ロールバックの手段2）: ≠ME の公開だけを止めると、選べず・開けなくなるが、記録は残り、バックアップにも入る', async () => {
  const { page, s } = await start(url(LOVE), ALL());
  const before = await dump(page), dir = copyPublic(), file = path.join(dir, 'js/groups.js'), text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, text.replace('prefix:"nme-",published:true', 'prefix:"nme-",published:false')); assert.notEqual(fs.readFileSync(file, 'utf8'), text);
  env.server.setRoot(dir);
  try {
    await go(page, s.origin, '/'); assert.deepEqual(await page.locator('.group-card').evaluateAll((l) => l.map((e) => e.dataset.group)), [LOVE, JOY]);
    await page.goto(`${s.origin}${url(ME)}`); await waitTop(page); await page.locator('#actionToast', { hasText: '開けません' }).waitFor(); assert.equal(new URL(page.url()).search, '');
    await go(page, s.origin, url(JOY)); await openBackupPage(page); await page.locator(`[data-scope-group="${ME}"]`).waitFor();
    assert.match(await page.locator(`[data-scope-group="${ME}"]`).innerText(), /所持 2件.*今は画面で使えませんが、ファイルには入ります/);
    const all = await download(page, '#exportBackupButton'); assert.deepEqual(Object.keys(JSON.parse(all.text).groups), GROUPS);
    assert.match((await choose(page, all.text)).preview, /≠ME（今は画面で使えません/);
  } finally { env.server.setRoot(env.root); }
  await go(page, s.origin, url(ME)); assert.deepEqual(content(recordOf(await dump(page), ME)), content(recordOf(before, ME)));
});

test('ロールバック: 1.02.00 → 1.01.17 → 1.02.00 で、3グループの記録と写真に差が無い。1.01.17 で書いた ＝LOVE の続きから使え、互いのバックアップを復元できる', async () => {
  const { page, s } = await start(url(ME), ALL());
  await openMemberByName(page, pick[ME].member.name); const card = page.locator(`.set-card[data-event-id="${pick[ME].events[0].id}"]`);
  await card.locator('.card-front .card-flip-head').click(); await pickImage(page, card.locator('.set-photo-area button').first()); await pollPage(page, () => !!document.querySelector('.set-photo-area img'));
  await page.reload(); await waitReady(page); await openBackupPage(page);
  const file = await download(page, '#exportBackupButton'), before = await dump(page);

  env.server.setRoot(old17);
  try {
    // ≠ME のリンクは、＝LOVE と誤解しないように案内が出る
    await page.goto(`${s.origin}${url(ME)}`); await waitReady(page); assert.match(await page.locator('#versionLabel').innerText(), /1\.01\.17/); await page.locator('#actionToast', { hasText: '開けません' }).waitFor();
    await openMemberByName(page, pick[LOVE].member.name); await slot(page, pick[LOVE].events[2].id, 'yori').plus.click(); await page.waitForTimeout(500);
    await page.reload(); await waitReady(page); await openBackupPage(page);
    const rescue = await download(page, '#exportAllGroupsButton'); assert.deepEqual(Object.keys(JSON.parse(rescue.text).groups), GROUPS);
    const middle = await dump(page); for (const g of [ME, JOY]) assert.deepEqual(part(middle, g), part(before, g), `1.01.17 の操作で ${g} が変わった`);
    // 1.02.00 が書いたファイルを、公開した 1.01.17 そのもので復元する
    assert.ok((await choose(page, file.text)).ok); await restore(page);
    for (const g of GROUPS) assert.deepEqual(content(recordOf(await dump(page), g)), content(recordOf(before, g)), `1.01.17 での復元: ${g}`);

    env.server.setRoot(env.root); await go(page, s.origin, url(ME));
    const now = await dump(page); for (const g of GROUPS) assert.deepEqual(content(recordOf(now, g)), content(recordOf(before, g)), g);
    for (const k of Object.keys(before)) if (!k.startsWith(`${IDB}|`)) assert.equal(now[k], before[k], `写真: ${k}`);
    await openMemberByName(page, pick[ME].member.name); await card.locator('.card-front .card-flip-head').click(); await pollPage(page, () => !!document.querySelector('.set-photo-area img'), { message: '戻した後に、写真が画面に出ない' });
    // 1.01.17 の救出用バックアップを、1.02.00 で復元する
    for (const g of GROUPS) { await go(page, s.origin, url(g)); await deleteAll(page); }
    await openBackupPage(page); assert.ok((await choose(page, rescue.text)).ok); await restore(page);
    const last = await dump(page); for (const g of [ME, JOY]) assert.deepEqual(content(recordOf(last, g)), content(recordOf(before, g)));
    assert.equal(recordOf(last, LOVE).counts[pick[LOVE].key(2)], 1);
  } finally { env.server.setRoot(env.root); }
});

test('オフライン: トップを一度開いただけで、3グループとも開いて登録できる', async () => {
  const { page, s, pageErrors } = await start('/', {}, {});
  await pollPage(page, async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated', { timeout: 20000 }); await page.reload(); await waitTop(page);
  await pollPage(page, () => !!navigator.serviceWorker.controller, { timeout: 10000 });
  await s.context.setOffline(true);
  await page.reload(); await waitTop(page);
  for (const g of GROUPS) {
    await go(page, s.origin, '/'); await page.locator(`.group-card[data-group="${g}"]`).click(); await waitReady(page); await openMemberByName(page, pick[g].member.name);
    const c = slot(page, pick[g].events[0].id, 'yori'); await c.row.scrollIntoViewIfNeeded(); await c.plus.click(); await page.waitForTimeout(500);
    assert.equal(recordOf(await dump(page), g).counts[pick[g].key(0)], 1, g);
  }
  await go(page, s.origin, '/'); for (const g of GROUPS) assert.match(await cardStats(page, g), /所持 1枚/);
  assert.deepEqual(pageErrors, []);
});

test('大きなデータ: 3グループの全カードに枚数・直筆・欲しいを付けても、1つのファイルに収まり、復元で元に戻る。1グループの大きさは2MB以下', async () => {
  /** @type {Record<string, any>} */ const entries = {};
  for (const g of GROUPS) {
    const { data } = pick[g]; /** @type {any} */ const counts = {}, signs = /** @type {any} */ ({}), wants = /** @type {any} */ ({});
    for (const e of [...data.events, ...data.additions]) for (const m of data.members) if (eventAvailableForMember(m, e)) for (const p of positionIdsOf(e, data.positions)) { const k = keyOf(e.id, m.id, p); counts[k] = 12; signs[k] = true; wants[k] = true; }
    entries[g] = record(g, counts, { signs, wants });
  }
  const { page } = await start(url(JOY), entries);
  const before = await dump(page); await openBackupPage(page);
  const file = await download(page, '#exportBackupButton'), json = JSON.parse(file.text);
  assert.deepEqual(Object.keys(json.groups), GROUPS); assert.ok(Buffer.byteLength(file.text) < 5 * 1024 * 1024);
  const sizes = GROUPS.map((g) => Buffer.byteLength(JSON.stringify(json.groups[g]))); console.log(`  全カードに枚数・直筆・欲しい: 全体 ${Buffer.byteLength(file.text)} バイト・グループ別 ${sizes.join(' / ')}`);
  assert.ok(sizes.every((n) => n < 2 * 1024 * 1024), String(sizes));
  await deleteAll(page); await openBackupPage(page); const result = await choose(page, file.text); assert.ok(result.ok, result.text); await restore(page);
  for (const g of GROUPS) assert.deepEqual(content(recordOf(await dump(page), g)), content(recordOf(before, g)), g);
});

test('1.02.00 → 1.03.00 → 1.02.00: 見て回るだけなら3グループの記録は変わらない。1.03.00 で足した枚数は、1.02.00 に戻しても残る', async () => {
  assert.equal(JSON.parse(fs.readFileSync(path.join(old20, 'data/config.json'), 'utf8')).version, '1.02.00');
  env.server.setRoot(old20); const { page, s } = await start(url(LOVE)); await seed(page, ALL()); await page.reload(); await waitReady(page);
  for (const g of GROUPS) { await go(page, s.origin, url(g)); await openMemberByName(page, pick[g].member.name); await page.waitForTimeout(400); }
  const before = await dump(page), keep = (/** @type {any} */ all, /** @type {string} */ g) => { const { preferences, ...rest } = content(recordOf(all, g)); return rest; };
  env.server.setRoot(env.root);
  for (const g of GROUPS) { await go(page, s.origin, url(g)); assert.equal(await page.evaluate(() => !!document.getElementById('quickInputDashboardButton')?.closest('.bottom-nav')), true, '1.03.00 の画面ではない'); for (const x of ['missing', 'stats', 'collection', 'home']) await page.locator(`.bottom-nav [data-page="${x}"]`).click(); }
  await page.waitForTimeout(400); const seen = await dump(page); for (const g of GROUPS) assert.deepEqual(keep(seen, g), keep(before, g), g);
  for (const g of GROUPS) { await go(page, s.origin, url(g)); await openMemberByName(page, pick[g].member.name); const { plus } = slot(page, pick[g].events[0].id, 'yori'); await plus.click(); await page.waitForTimeout(400); }
  env.server.setRoot(old20);
  for (const [i, g] of GROUPS.entries()) { await go(page, s.origin, url(g)); await openMemberByName(page, pick[g].member.name); assert.equal(recordOf(await dump(page), g).counts[pick[g].key(0)], i + 3, g); assert.equal(await slot(page, pick[g].events[0].id, 'yori').count(), i + 3); }
  env.server.setRoot(env.root);
});
