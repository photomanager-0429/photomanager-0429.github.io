// @ts-check
/**
 * グループ別の記録とバックアップ形式3（Phase 2 第1回・Ver.1.01.17）。
 * この版で画面に出るのは ＝LOVE だけ。≠ME・≒JOY の記録は、3グループ対応の版で使った後に戻した時などに端末へ残っているもの。
 * tests/fixtures/release-1.01.16.zip は、公開した 1.01.16 の公開物（要約 adb006358f5f…a45802）。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, openApp, openBackupPage, openMemberByName, readSnapshot, writeSnapshot, keyOf, slot, waitReady, pollPage } from '../helpers/app.mjs';
import { extractZip } from '../helpers/zip.mjs';
import { REPO_ROOT } from '../../scripts/lib/paths.mjs';
import { loadMasterData } from '../../scripts/lib/master-data.mjs';

/** @typedef {import('playwright').Page} Page */
/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
/** @type {string} */ let old;
before(async () => {
  old = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-1.01.16-'));
  extractZip(path.join(REPO_ROOT, 'tests/fixtures/release-1.01.16.zip'), old);
  env = await launch();
});
after(async () => { await env.close(); fs.rmSync(old, { recursive: true, force: true }); });

const ME = 'not-equal-me', JOY = 'nearly-equal-joy', LOVE = 'equal-love';
const FIELDS = ['counts', 'signs', 'wants', 'oshis', 'notes', 'preferences', 'signNotesDone'];
const EXPORT_KEY = 'equal-love-photo-manager-last-export';
const data = loadMasterData(REPO_ROOT);
const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
const costumes = [...data.events].reverse().filter((e) => !(e.excludeMemberIds || []).includes(member.id));
const key = (/** @type {number} */ i, p = 'yori') => keyOf(costumes[i].id, member.id, p);

/** @param {string} prefix @param {number} n @param {string} [group] */
const other = (prefix, n, group = prefix === 'nme-' ? ME : JOY) => ({
  revision: 7, format: 1, countVersions: {}, countEpoch: 0, group, history: [], signNotesDone: true,
  counts: { [`${prefix}2026-01__${prefix}a__yori`]: n }, signs: { [`${prefix}2026-01__${prefix}a__yori`]: true }, wants: {},
  oshis: { [`${prefix}a`]: 'favorite' }, notes: { [`${prefix}2026-01__${prefix}a`]: `メモ${n}` }, preferences: { sort: 'asc', search: 'x' },
});
/** 指定したグループの記録を、アプリを通さずに書く。 @param {Page} page @param {Record<string, any>} records */
const seed = (page, records) => page.evaluate((entries) => new Promise((resolve, reject) => {
  const request = indexedDB.open('equal-love-photo-manager-collection', 1);
  request.onsuccess = () => { const db = request.result, tx = db.transaction('snapshots', 'readwrite'); for (const [id, value] of Object.entries(entries)) tx.objectStore('snapshots').put(value, `collection:${id}`); tx.oncomplete = () => { db.close(); resolve(true); }; tx.onabort = () => reject(tx.error); };
}), records);
/** 全部のデータベースの中身（collection を除く）。 @param {Page} page */
const others = (page) => page.evaluate(async () => {
  /** @type {any} */ const out = {};
  for (const { name, version } of (await indexedDB.databases()).filter((d) => d.name === 'equal-love-photo-manager-collection' || String(d.name).includes(':')).sort((a, b) => String(a.name).localeCompare(String(b.name)))) {
    /** @type {IDBDatabase} */ const db = await new Promise((resolve) => { const r = indexedDB.open(String(name)); r.onsuccess = () => resolve(r.result); });
    for (const store of db.objectStoreNames) {
      const box = db.transaction(store).objectStore(store);
      const [keys, values] = await Promise.all([box.getAllKeys(), box.getAll()].map((r) => new Promise((resolve) => { r.onsuccess = () => resolve(r.result); })));
      out[`${name}/${version}/${store}`] = keys.map((/** @type {any} */ k, /** @type {number} */ i) => [k, values[i]]).filter((/** @type {any} */ [k]) => k !== 'collection');
    }
    db.close();
  }
  return JSON.stringify(out);
});
/** @param {Page} page @returns {Promise<Record<string, any>>} */
const records = async (page) => { const love = await readSnapshot(page); const rest = JSON.parse(await others(page))['equal-love-photo-manager-collection/1/snapshots'] || []; return { [LOVE]: love, ...Object.fromEntries(rest.map((/** @type {any} */ [k, v]) => [String(k).split(':')[1], v])) }; };
/** @param {any} record */
const content = (record) => record && Object.fromEntries(FIELDS.map((f) => [f, typeof record[f] === 'object' ? Object.fromEntries(Object.entries(record[f]).sort()) : record[f]]));
/** @param {Page} page */
const exportKeys = (page) => page.evaluate((k) => Object.keys(localStorage).filter((x) => x.startsWith(k)).sort(), EXPORT_KEY);
/** @param {Page} page @param {string} selector */
async function download(page, selector) {
  // 画面が「できない」と知らせて、ファイルも出ない時は、時間切れを待たずに失敗にする
  const refused = pollPage(page, () => document.querySelector('#backupMessage.error')?.textContent, { timeout: 25000 }).then(async (text) => { await page.waitForTimeout(3000); assert.fail(`保存できなかった: ${text}`); }, () => new Promise(() => {}));
  const [file] = await Promise.all([Promise.race([page.waitForEvent('download'), refused]), page.locator(selector).click()]);
  void refused.catch(() => {});
  return { name: file.suggestedFilename(), text: fs.readFileSync(/** @type {string} */ (await file.path()), 'utf8') };
}
/** @param {Page} page @param {string} text */
async function choose(page, text) {
  await page.locator('#backupMessage').evaluate((e) => { e.textContent = ''; });
  await page.locator('#importBackupInput').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await pollPage(page, () => (document.getElementById('backupMessage')?.textContent || '').length > 0, { message: '読み込みの結果が出ない', timeout: 15000 });
  return page.evaluate(() => ({ text: document.getElementById('backupMessage')?.textContent || '', ok: !!document.getElementById('restoreBackupButton'), preview: document.getElementById('backupPreview')?.textContent || '' }));
}
/** @param {Page} page */
async function restore(page) {
  /** @type {(d: import('playwright').Dialog) => void} */ let listen = () => {};
  const refused = new Promise((_, reject) => { listen = (d) => { if (/復元できませんでした/.test(d.message())) reject(new assert.AssertionError({ message: d.message() })); }; page.on('dialog', listen); });
  await Promise.all([Promise.race([page.waitForEvent('load'), refused]), page.locator('#restoreBackupButton').click()]);
  page.off('dialog', listen);
  await waitReady(page);
}
/** ダイアログの答え方を決める。 @param {Page} page @param {(message: string) => boolean} [accept] */
function answer(page, accept = () => true) {
  page.removeAllListeners('dialog');
  /** @type {string[]} */ const seen = [];
  page.on('dialog', (d) => { seen.push(d.message()); void (accept(d.message()) ? (d.type() === 'prompt' ? d.accept('全削除') : d.accept()) : d.dismiss()); });
  return seen;
}
/** ＝LOVE の記録つきで開く。 @param {any} [love] @param {Record<string, any>} [rest] */
async function start(love = {}, rest = {}) {
  env.server.setRoot(env.root);
  const s = await env.newSession({ serviceWorkers: 'block' });
  const app = await openApp(s);
  const seen = answer(app.page);
  await writeSnapshot(app.page, { ...(await readSnapshot(app.page)), revision: 5, counts: { [key(0)]: 3 }, signs: {}, wants: {}, oshis: { [member.id]: 'favorite' }, notes: { [`${costumes[0].id}__${member.id}`]: 'メモ' }, ...love });
  if (Object.keys(rest).length) await seed(app.page, rest);
  await app.page.reload(); await waitReady(app.page);
  return { s, seen, ...app };
}
const BOTH = () => ({ [ME]: other('nme-', 3), [JOY]: other('njy-', 5) });

test('＝LOVE だけの時は、今までと同じ画面。書き出しは形式2で、保存済みになるのも ＝LOVE だけ', async () => {
  const { page, pageErrors } = await start();
  await openBackupPage(page); await page.waitForTimeout(500);
  assert.equal(await page.locator('#otherGroupsPanel').count(), 0);
  const file = await download(page, '#exportBackupButton');
  assert.match(file.name, /^equal-love-photo-backup-\d{8}-\d{4}\.json$/);
  assert.equal(JSON.parse(file.text).backupVersion, 2);
  assert.deepEqual(await exportKeys(page), [EXPORT_KEY]);
  assert.deepEqual(pageErrors, []);
});

test('＝LOVE の操作（追加・取り消し・メモ・書き出し・復元・履歴・全削除）で、ほかのグループの記録と写真は1バイトも変わらない', async () => {
  const { page, seen, pageErrors } = await start({}, BOTH());
  await page.evaluate(async () => { // ほかのグループの写真も置いておく
    const put = /** @type {any} */ (window).PhotoStore.setPhotos('not-equal-me');
    await put('readwrite', (/** @type {any} */ thumbs, /** @type {any} */ fulls) => { thumbs.put({ key: 'nme-2026-01__all', eventId: 'nme-2026-01', memberId: 'all', thumb: 'data:x', size: 1 }); fulls.put({ key: 'nme-2026-01__all', full: 'data:y' }); });
  });
  const before = await others(page);
  assert.match(before, /set-photos:not-equal-me/);
  const same = async (/** @type {string} */ name) => assert.equal(await others(page), before, name);
  await openMemberByName(page, member.name);
  const cell = slot(page, costumes[1].id, 'yori');
  await cell.plus.click(); await pollPage(page, () => !!document.querySelector('.undo-snack.has-undo.open')); await same('追加');
  await page.locator('.undo-snack-button').click(); await page.waitForTimeout(400); await same('取り消し');
  await page.locator(`.set-card[data-event-id="${costumes[1].id}"] .card-flip-head`).click();
  const note = page.locator(`.set-card[data-event-id="${costumes[1].id}"] textarea`); await note.fill('x'); await note.blur(); await page.waitForTimeout(700); await same('メモ');
  await page.reload(); await waitReady(page); await openBackupPage(page);
  const file = await download(page, '#exportBackupButton'); await same('書き出し');
  assert.doesNotMatch(file.text, /nme-|njy-/);
  assert.ok((await choose(page, file.text)).ok); await restore(page); await same('形式2の復元');
  await openBackupPage(page); await Promise.all([page.waitForEvent('load'), page.locator('#deleteAllDataButton').click()]); await waitReady(page); await same('全削除');
  assert.ok(seen.some((m) => /消えるのは＝LOVEの記録だけです。≠ME・≒JOYの記録は、この端末に残ります/.test(m)), seen.join('\n'));
  await openBackupPage(page); await Promise.all([page.waitForEvent('load'), page.locator('[data-restore-history]').first().click()]); await waitReady(page); await same('履歴の復元');
  assert.equal((await readSnapshot(page)).counts[key(0)], 3);
  assert.deepEqual(pageErrors, []);
});

test('救出用バックアップ（形式3）: 端末のデータを全部消しても、3グループとも記録・メモ・推し・設定が元に戻る', async () => {
  const { page, pageErrors } = await start({ counts: { [key(0)]: 12000, 'gone-event__left-member__yori': 2 }, oshis: { [member.id]: 'favorite', 'left-member': 'oshi' }, notes: { [`${costumes[0].id}__${member.id}`]: '直筆の行を消したメモ' }, signs: { [key(0)]: true }, signNotesDone: true, preferences: { missingEventOrder: 'asc', memberId: 'left-member' } }, BOTH());
  const before = await records(page);
  await openBackupPage(page);
  await page.locator('#otherGroupsPanel').waitFor();
  assert.match(await page.locator('#otherGroupsPanel').innerText(), /≠ME：所持 1件[\s\S]*≒JOY：所持 1件/);
  const file = await download(page, '#exportAllGroupsButton');
  assert.match(file.name, /^photo-manager-backup-all-/);
  assert.deepEqual(Object.keys(JSON.parse(file.text).groups), [LOVE, ME, JOY]);
  assert.deepEqual(await exportKeys(page), [EXPORT_KEY, `${EXPORT_KEY}:${JOY}`, `${EXPORT_KEY}:${ME}`]);
  await page.evaluate(async () => { localStorage.clear(); for (const { name } of await indexedDB.databases()) await new Promise((resolve) => { const r = indexedDB.deleteDatabase(String(name)); r.onsuccess = r.onerror = r.onblocked = () => resolve(true); }); });
  await page.reload(); await waitReady(page);
  assert.deepEqual(Object.keys(await records(page)), [LOVE]);
  await openBackupPage(page);
  const result = await choose(page, file.text);
  assert.match(result.preview, /≠ME（この版では表示できません[\s\S]*今：記録なし[\s\S]*復元後：所持 1件/);
  await restore(page);
  const after = await records(page);
  for (const id of [LOVE, ME, JOY]) assert.deepEqual(content(after[id]), content(before[id]), id);
  await page.reload(); await waitReady(page); // 開き直しても、消した「✍️直筆」の行がメモに戻らない
  assert.deepEqual(content((await records(page))[LOVE]).notes, content(before[LOVE]).notes);
  assert.deepEqual(pageErrors, []);
});

test('形式3の復元は、ファイルに入っているグループだけを書き換え、そのグループだけを保存済みにする。直前の状態は履歴に残る', async () => {
  const { page } = await start({}, BOTH());
  const before = await records(page);
  const file = { app: 'equal-love-photo-manager', backupVersion: 3, schemaVersion: 3, reason: 'manual', exportedAt: '2026-12-01T00:00:00.000Z', sourceVersion: '9.99.99', groups: { [ME]: { dataVersion: '', signNotesDone: true, data: { counts: { 'nme-new__nme-b__hiki': 9 }, signs: {}, wants: {}, oshis: {}, notes: {}, preferences: {} } } } };
  await openBackupPage(page);
  assert.match((await choose(page, JSON.stringify(file))).preview, /変わらないグループ：＝LOVE・≒JOY/);
  await restore(page);
  const now = await records(page);
  assert.deepEqual(now[LOVE], before[LOVE]); assert.deepEqual(now[JOY], before[JOY]);
  assert.deepEqual(now[ME].counts, { 'nme-new__nme-b__hiki': 9 });
  assert.deepEqual(now[ME].history[0].groups[ME].data.counts, before[ME].counts);
  assert.deepEqual(await exportKeys(page), [`${EXPORT_KEY}:${ME}`]);
});

test('形式3の復元: 空のデータで上書きする時はもう一度確かめる。やめれば何も変わらない', async () => {
  const { page } = await start({}, BOTH());
  const before = await records(page);
  const empty = { counts: {}, signs: {}, wants: {}, oshis: {}, notes: {}, preferences: {} };
  const file = JSON.stringify({ app: 'equal-love-photo-manager', backupVersion: 3, schemaVersion: 3, reason: 'manual', exportedAt: '2026-12-01T00:00:00.000Z', sourceVersion: '9', groups: { [LOVE]: { dataVersion: '', signNotesDone: true, data: empty }, [ME]: { dataVersion: '', signNotesDone: true, data: empty } } });
  const seen = answer(page, (m) => !/本当に続けますか/.test(m));
  await openBackupPage(page); await choose(page, file); await page.locator('#restoreBackupButton').click(); await page.waitForTimeout(600);
  assert.ok(seen.some((m) => /＝LOVE・≠MEは、ファイルの中の記録が空です/.test(m)), seen.join('\n'));
  assert.deepEqual(await records(page), before);
  answer(page); await restore(page);
  const now = await records(page);
  assert.deepEqual([now[LOVE].counts, now[ME].counts, now[JOY]], [{}, {}, before[JOY]]);
});

test('形式3の復元が途中で失敗したら、全部のグループが元のまま。最終保存日も変わらない', async () => {
  const { page } = await start({}, BOTH());
  await openBackupPage(page); await page.locator('#otherGroupsPanel').waitFor();
  const file = await download(page, '#exportAllGroupsButton');
  const changed = JSON.parse(file.text); for (const id of [LOVE, ME, JOY]) changed.groups[id].data.counts = {};
  await page.evaluate((k) => { for (const x of Object.keys(localStorage)) if (x.startsWith(k)) localStorage.removeItem(x); }, EXPORT_KEY);
  const before = await records(page);
  await choose(page, JSON.stringify(changed));
  await page.evaluate(() => { const put = IDBObjectStore.prototype.put; let n = 0; IDBObjectStore.prototype.put = function (/** @type {any[]} */ ...args) { if (++n === 3) throw new DOMException('test', 'QuotaExceededError'); return put.apply(this, /** @type {any} */ (args)); }; });
  const seen = answer(page);
  await page.locator('#restoreBackupButton').click(); await page.waitForTimeout(800);
  assert.ok(seen.some((m) => /復元できませんでした。元のデータは保持されています/.test(m)), seen.join('\n'));
  assert.deepEqual(await records(page), before);
  assert.deepEqual(await exportKeys(page), []);
});

test('救出専用ファイル: 1グループで5MBを超える時は、名前も中身も分け、保存済みにしない。読み込みも断る', async () => {
  const notes = Object.fromEntries(Array.from({ length: 9000 }, (_, i) => [`e${i}-x__${member.id}`, 'あ'.repeat(200)]));
  const { page, seen } = await start({ notes });
  await openBackupPage(page);
  const file = await download(page, '#exportBackupButton');
  assert.match(file.name, /^rescue-only-equal-love-photo-backup-/);
  assert.equal(JSON.parse(file.text).app, 'equal-love-photo-manager-rescue-only');
  assert.equal(Object.keys(JSON.parse(file.text).data.notes).length, 9000);
  assert.ok(seen.some((m) => /救出専用ファイル.*アプリで復元できません/s.test(m)), seen.join('\n'));
  assert.match(await page.locator('#backupMessage').innerText(), /アプリで復元できません/);
  assert.deepEqual(await exportKeys(page), []);
  const small = JSON.parse(file.text); small.data.notes = {};
  const result = await choose(page, JSON.stringify(small));
  assert.match(result.text, /救出専用ファイル/); assert.equal(result.ok, false);
});

test('3グループの合計が5MBを超える時は、グループごとに分けて保存でき、それぞれ復元できる', async () => {
  const many = (/** @type {string} */ p, /** @type {string} */ m) => Object.fromEntries(Array.from({ length: 4000 }, (_, i) => [`${p}e${i}-x__${m}`, 'あ'.repeat(200)]));
  const { page } = await start({ notes: many('', member.id) }, { [ME]: { ...other('nme-', 3), notes: many('nme-', 'nme-a') }, [JOY]: { ...other('njy-', 5), notes: many('njy-', 'njy-a') } });
  const before = await records(page);
  await openBackupPage(page); await page.locator('#otherGroupsPanel').waitFor();
  await page.locator('#exportAllGroupsButton').click();
  await page.locator(`[data-backup-group="${ME}"]`).waitFor();
  assert.deepEqual(await exportKeys(page), [], '保存していないのに、保存済みになった');
  const file = await download(page, `[data-backup-group="${ME}"]`);
  assert.deepEqual(Object.keys(JSON.parse(file.text).groups), [ME]);
  assert.deepEqual(await exportKeys(page), [`${EXPORT_KEY}:${ME}`]);
  await seed(page, { [ME]: other('nme-', 1) }); await page.reload(); await waitReady(page); await openBackupPage(page);
  assert.ok((await choose(page, file.text)).ok); await restore(page);
  const now = await records(page);
  assert.deepEqual(content(now[ME]), content(before[ME])); assert.deepEqual(now[JOY], before[JOY]);
});

test('ロールバック: 形式3を復元 → 1.01.16 に戻して操作 → 上げ直しで、≠ME・≒JOY の記録に差が無く、＝LOVE も続きから使える', async () => {
  const { page } = await start();
  const groups = Object.fromEntries(Object.entries(BOTH()).map(([id, r]) => [id, { dataVersion: '', signNotesDone: true, data: Object.fromEntries(FIELDS.slice(0, 6).map((f) => [f, /** @type {any} */ (r)[f]])) }]));
  await openBackupPage(page);
  await choose(page, JSON.stringify({ app: 'equal-love-photo-manager', backupVersion: 3, schemaVersion: 3, reason: 'manual', exportedAt: '2026-12-01T00:00:00.000Z', sourceVersion: '9', groups }));
  await restore(page);
  const before = await others(page);
  env.server.setRoot(old); await page.reload(); await waitReady(page);
  assert.match(await page.locator('#versionLabel').innerText(), /1\.01\.16/);
  await openMemberByName(page, member.name); await slot(page, costumes[1].id, 'yori').plus.click(); await page.waitForTimeout(500);
  await page.reload(); await waitReady(page); await openBackupPage(page);
  const file = await download(page, '#exportBackupButton');
  await choose(page, file.text); await restore(page);
  await openBackupPage(page); await Promise.all([page.waitForEvent('load'), page.locator('#deleteAllDataButton').click()]); await waitReady(page);
  await openBackupPage(page); await Promise.all([page.waitForEvent('load'), page.locator('[data-restore-history]').first().click()]); await waitReady(page);
  assert.equal(await others(page), before, '1.01.16 の操作で、ほかのグループの記録が変わった');
  env.server.setRoot(env.root); await page.reload(); await waitReady(page);
  assert.equal(await others(page), before);
  assert.equal((await readSnapshot(page)).counts[key(1)], 1);
  await openBackupPage(page); await page.locator('#otherGroupsPanel').waitFor();
});

test('1.01.16 のタブと新しい版のタブを同時に使っても、どちらの登録も失われず、ほかのグループの記録も変わらない', async () => {
  const { s, page } = await start({}, BOTH());
  const before = await others(page);
  env.server.setRoot(old);
  const second = (await openApp(s)).page;
  env.server.setRoot(env.root);
  for (const p of [page, second]) await openMemberByName(p, member.name);
  for (let i = 0; i < 3; i++) for (const p of [page, second]) { await slot(p, costumes[2].id, 'yori').plus.click(); await p.waitForTimeout(150); }
  await page.waitForTimeout(800);
  assert.equal((await readSnapshot(page)).counts[key(2)], 6);
  for (const p of [page, second]) assert.equal(await slot(p, costumes[2].id, 'yori').count(), 6);
  assert.equal(await others(page), before);
});

test('別のタブで復元した後の「取り消す」は効かず、復元した内容を上書きしない', async () => {
  const { s, page } = await start({}, BOTH());
  const second = (await openApp(s)).page;
  await openBackupPage(second); await second.locator('#otherGroupsPanel').waitFor();
  const file = JSON.parse((await download(second, '#exportAllGroupsButton')).text); file.groups[LOVE].data.counts = { [key(3)]: 1 };
  await openMemberByName(page, member.name); await slot(page, costumes[3].id, 'yori').plus.click();
  await pollPage(page, () => !!document.querySelector('.undo-snack.has-undo.open'));
  answer(second); await choose(second, JSON.stringify(file)); await restore(second);
  await page.locator('.undo-snack-button').click(); await page.waitForTimeout(600);
  assert.deepEqual((await readSnapshot(page)).counts, { [key(3)]: 1 });
});

test('?group= : 開けないグループの指定は、案内を出してTOPを開く。保存領域は作らない', async () => {
  const { s } = await start();
  for (const [query, notice] of /** @type {[string, boolean][]} */ ([['?group=not-equal-me', true], ['?group=', true], ['?group=equal-love&group=not-equal-me', true], ['?group=equal-love', false], ['?x=1', false]])) {
    const { page, pageErrors } = await openApp(s, { path: `/${query}` });
    assert.equal(new URL(page.url()).search, notice ? '' : query, query);
    assert.equal(/開けません/.test((await page.locator('#actionToast').textContent()) || ''), notice, query);
    assert.doesNotMatch(await others(page), /:not-equal-me|:nearly-equal-joy/);
    assert.deepEqual(pageErrors, []);
    await page.close();
  }
});

test('保存の入口: グループの指定が無ければ止まる。別のグループの記録は書けない。印だけ残って記録が無い時は止まる', async () => {
  const { page } = await start();
  const result = await page.evaluate(async () => {
    const { PhotoStorage, PhotoStore } = /** @type {any} */ (window);
    const fail = async (/** @type {() => any} */ fn) => { try { await fn(); return 'OK'; } catch (error) { return /** @type {any} */ (error).code || /** @type {any} */ (error).message; } };
    const me = PhotoStorage.createStore({ group: 'not-equal-me' });
    const out = [await fail(() => PhotoStorage.createStore()), await fail(() => PhotoStorage.createStore({})), await fail(() => PhotoStorage.createStore({ group: 'x' })), await fail(() => PhotoStore.setPhotos()), await fail(() => me.restoreGroups([], () => {})), await fail(() => me.restoreGroups(['not-equal-me', 'not-equal-me'], () => {}))];
    out.push(await fail(() => me.update((/** @type {any} */ d) => { d.counts['nme-a__nme-b__yori'] = 1; })));
    out.push(await fail(() => me.update((/** @type {any} */ d) => { d.counts['2026-01-01__hana__yori'] = 1; })));
    out.push(await fail(() => PhotoStorage.createStore({ group: 'equal-love' }).update((/** @type {any} */ d) => { d.notes['nme-a__nme-b'] = 'x'; })));
    const mark = 'equal-love-photo-manager-collection-saved-v1:not-equal-me';
    out.push(String(localStorage.getItem(mark)));
    localStorage.removeItem(mark); await me.read(); out.push(String(localStorage.getItem(mark)));
    const area = Object.getPrototypeOf(localStorage), set = area.setItem; localStorage.removeItem(mark); area.setItem = () => { throw new DOMException('test', 'QuotaExceededError'); };
    out.push(await fail(() => me.update((/** @type {any} */ d) => { d.counts['nme-a__nme-b__yori'] = 2; }))); area.setItem = set;
    out.push(String((await me.read()).data.counts['nme-a__nme-b__yori']), String(localStorage.getItem(mark)));
    await new Promise((resolve) => { const r = indexedDB.open('equal-love-photo-manager-collection'); r.onsuccess = () => { const tx = r.result.transaction('snapshots', 'readwrite'); tx.objectStore('snapshots').delete('collection:not-equal-me'); tx.oncomplete = () => { r.result.close(); resolve(true); }; }; });
    out.push(await fail(() => me.read()), await fail(() => me.recoverEmpty()), await fail(() => me.recoverEmpty()));
    return out;
  });
  const stop = 'グループの指定が正しくありません', mixed = '別のグループの記録が混ざっています。保存を中止しました。';
  assert.deepEqual(result, [stop, stop, stop, stop, stop, stop, 'OK', mixed, mixed, '1', '1', 'OK', '2', '1', 'GROUP_DATA_MISSING', 'OK', '既存データが見つかりました。上書きしません。']);
});

test('KI-010: 一覧を開いた直後に枚数を変えても、使い方の案内は「取り消す」を隠さず、帯が消えた後に出る', async () => {
  const { page } = await start();
  await openMemberByName(page, member.name);
  await slot(page, costumes[4].id, 'yori').plus.click();
  await pollPage(page, () => !!document.querySelector('.undo-snack.has-undo.open'));
  await page.waitForTimeout(1500); // 案内は、開いてから 0.7 秒後に出ようとする
  assert.equal(await page.locator('.undo-snack.has-undo.open .undo-snack-button').isVisible(), true, '案内が「取り消す」を隠した');
  await page.locator('.undo-snack-button').click(); await page.waitForTimeout(500);
  assert.equal((await readSnapshot(page)).counts[key(4)], undefined, '取り消した枚数が保存されていない');
  await pollPage(page, () => /長押しで、1枚減らせます/.test(document.querySelector('.undo-snack.open .undo-snack-text b')?.textContent || ''), { timeout: 9000, message: '帯が消えた後に、案内が出ない' });
});

test('KI-006: 増やせるのは 9,999 枚まで。超えている記録は消さず、減らす・取り消すことができる', async () => {
  const { page } = await start({ counts: { [key(0)]: 9998, [key(1)]: 12000 } });
  await openMemberByName(page, member.name);
  const [a, b] = [slot(page, costumes[0].id, 'yori'), slot(page, costumes[1].id, 'yori')];
  await a.plus.click(); await page.waitForTimeout(400); await a.plus.click(); await page.waitForTimeout(400);
  assert.match(await page.locator('.undo-snack').innerText(), /これ以上増やせません[\s\S]*9,999枚まで/);
  await b.plus.click(); await page.waitForTimeout(400);
  assert.deepEqual((await readSnapshot(page)).counts, { [key(0)]: 9999, [key(1)]: 12000 });
  await b.minus.click(); await page.waitForTimeout(400); assert.equal((await readSnapshot(page)).counts[key(1)], 11999);
  await page.locator('.undo-snack-button').click(); await page.waitForTimeout(500);
  assert.equal((await readSnapshot(page)).counts[key(1)], 12000);
  await page.reload(); await waitReady(page); await openBackupPage(page);
  const file = await download(page, '#exportBackupButton'); assert.ok((await choose(page, file.text)).ok); await restore(page);
  assert.equal((await readSnapshot(page)).counts[key(1)], 12000, '上限を超えた枚数が、復元で変わった');
});

test('KI-006: イベント別チェック表・クイック入力の ＋ でも、9,999 枚を超えない', async () => {
  const full = Object.fromEntries(costumes.map((e) => [keyOf(e.id, member.id, 'yori'), 9999]));
  const { page } = await start({ counts: full });
  const limited = () => pollPage(page, () => { const t = document.getElementById('actionToast'); return /9,999枚まで/.test(t?.textContent || '') && !t?.classList.contains('hidden'); }, { message: '上限の案内が出ない' });
  await page.locator('#eventMatrixDashboardButton').click();
  await page.locator(`.matrix-plus[data-member="${member.id}"][data-position="yori"]`).first().click(); await limited();
  await page.reload(); await waitReady(page);
  await page.locator('#quickInputDashboardButton').click(); await page.locator('#memberGrid > *', { hasText: member.name }).first().click();
  await page.locator('#quickPage .plus').first().click(); await limited();
  assert.deepEqual((await readSnapshot(page)).counts, full);
});

test('一覧に無い表示設定（分類・年・並び順・メンバー）が保存されていても、既定の表示で開ける', async () => {
  const wrong = 'この一覧に無い値';
  const { page, pageErrors } = await start({ counts: { [key(0)]: 1 }, preferences: { memberId: wrong, category: wrong, yearFilter: wrong, sort: wrong, ownership: wrong, missingMemberId: wrong, missingCategory: wrong, missingYear: wrong, missingPositionId: wrong, quickYear: wrong, quickEventId: wrong, matrixYear: wrong, matrixEventId: wrong } });
  await page.locator('[data-home-page="missing"]').click();
  assert.ok(await pollPage(page, () => document.querySelectorAll('#missingMemberList > *').length > 0));
  assert.equal(await page.evaluate((text) => document.body.innerHTML.includes(text), wrong), false, '無い値が画面に残っている');
  await page.reload(); await waitReady(page);
  await openMemberByName(page, member.name);
  assert.ok(await pollPage(page, () => document.querySelectorAll('#eventList .event-card').length > 1), '衣装の一覧が空になる');
  assert.deepEqual(pageErrors, []);
});

test('別のグループの記録が壊れていて読めない時は、無いことにせず知らせる。＝LOVE の書き出しは続けられ、壊れた記録も消さない', async () => {
  const { page, seen } = await start({ counts: { [key(0)]: 2 } }, { [ME]: { ...other('nme-', 3), counts: null } });
  const before = await others(page);
  await openBackupPage(page);
  assert.ok(await pollPage(page, () => !!document.getElementById('otherGroupsPanel')), '読めないことを知らせない');
  assert.match(await page.locator('#otherGroupsPanel').innerText(), /読み込めませんでした。記録は消していません/);
  assert.equal(await page.locator('#exportAllGroupsButton').count(), 0);
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#exportBackupButton').click()]);
  assert.match(download.suggestedFilename(), /^equal-love-photo-backup-/);
  await Promise.all([page.waitForEvent('load'), page.locator('#deleteAllDataButton').click()]); await waitReady(page);
  assert.ok(seen.some((m) => /別のグループの記録は、この端末に残ります/.test(m)), seen.join('|'));
  assert.equal(await others(page), before);
});

// ---- 監査 P2-R1（アップロード前の監査）の指摘
/** @param {Page} page */
const lastExport = (page) => page.evaluate((k) => localStorage.getItem(k), EXPORT_KEY);
const EVERY_PREFERENCE = { futureOption: 'x', futureFlag: false, memberId: 'left-member', missingCategory: '無い分類', missingEventOrder: 'asc' };
test('P2-R1-M01: 知らない表示設定と、今の一覧に無い値は、ほかの設定を保存しても残る。利用者が変えた設定だけが変わる', async () => {
  const { page, pageErrors } = await start({ preferences: EVERY_PREFERENCE });
  await page.locator('#eventMatrixDashboardButton').click();
  await page.locator('#matrixYearFilter').selectOption('2024');
  assert.ok(await pollPage(page, () => true)); await page.waitForTimeout(600);
  const saved = (await readSnapshot(page))?.preferences;
  assert.equal(saved.matrixYear, '2024', '操作した設定が保存されていない');
  for (const [name, value] of Object.entries(EVERY_PREFERENCE)) assert.deepEqual(saved[name], value, name);
  await page.reload(); await waitReady(page); await openMemberByName(page, member.name); await page.waitForTimeout(600);
  const after = (await readSnapshot(page))?.preferences;
  assert.equal(after.memberId, member.id, '利用者がメンバーを選んだのに、古い値のまま');
  assert.equal(after.futureOption, 'x');
  assert.deepEqual(pageErrors, []);
});

test('P2-R1-M01: 形式2で戻らない項目がある時は知らせて、形式3で全部を保存・復元できる。無い時は今までの画面のまま', async () => {
  const { page } = await start();
  await openBackupPage(page); await download(page, '#exportBackupButton');
  assert.equal(await page.locator('#exportCompleteButton').count(), 0);
  assert.equal(await page.locator('#backupMessage').innerText(), 'バックアップファイルを保存しました。');
  await writeSnapshot(page, { ...(await readSnapshot(page)), oshis: { [member.id]: 'favorite', 'left-member': 'oshi' }, preferences: EVERY_PREFERENCE });
  await page.reload(); await waitReady(page); const before = content(await readSnapshot(page));
  const marked = await page.evaluate((k) => { localStorage.setItem(k, '2026-01-01T00:00:00.000Z'); return localStorage.getItem(k); }, EXPORT_KEY);
  await openBackupPage(page);
  const simple = await download(page, '#exportBackupButton');
  assert.equal(JSON.parse(simple.text).backupVersion, 2);
  assert.equal(await lastExport(page), marked, '一部が戻らないファイルで、最終保存日を変えた');
  assert.match(await page.locator('#backupMessage').innerText(), /推し設定・表示設定の一部.*復元しても戻りません/);
  const complete = await download(page, '#exportCompleteButton');
  assert.deepEqual([JSON.parse(complete.text).backupVersion, Object.keys(JSON.parse(complete.text).groups)], [3, [LOVE]]);
  assert.notEqual(await lastExport(page), marked, '全部が残るファイルを保存したのに、最終保存日が変わらない');
  await Promise.all([page.waitForEvent('load'), page.locator('#deleteAllDataButton').click()]); await waitReady(page);
  await openBackupPage(page); assert.ok((await choose(page, complete.text)).ok); await restore(page);
  assert.deepEqual(content(await readSnapshot(page)), before);
});

/** 1つのグループの記録だけを消す（端末の側で消えた時の再現。印は残る）。 @param {Page} page @param {string} group */
const lose = (page, group) => page.evaluate((id) => new Promise((resolve) => { const r = indexedDB.open('equal-love-photo-manager-collection', 1); r.onsuccess = () => { const tx = r.result.transaction('snapshots', 'readwrite'); tx.objectStore('snapshots').delete(`collection:${id}`); tx.oncomplete = () => { r.result.close(); resolve(true); }; }; }), group);
test('P2-R1-M02: 印があるのに記録が無いグループは、未使用と区別して知らせる。黙って除いて書き出さない。バックアップからは戻せる', async () => {
  const { page, seen } = await start({}, BOTH());
  await openBackupPage(page); await page.locator('#otherGroupsPanel').waitFor();
  assert.equal(await page.locator('#missingGroupsNote').count(), 0);
  const whole = await download(page, '#exportAllGroupsButton');
  const before = await records(page);
  await lose(page, ME); await page.reload(); await waitReady(page); await openBackupPage(page);
  assert.ok(await pollPage(page, () => !!document.getElementById('missingGroupsNote')), '記録が消えたことを知らせない');
  assert.match(await page.locator('#missingGroupsNote').innerText(), /^≠MEは.*記録が見つかりません/);
  let accept = false; const asked = answer(page, () => accept);
  await page.locator('#exportAllGroupsButton').click(); await page.waitForTimeout(500);
  assert.match(asked[0] || '', /≠MEの記録が見つからないため、このファイルには入りません/);
  accept = true;
  assert.deepEqual(Object.keys(JSON.parse((await download(page, '#exportAllGroupsButton')).text).groups), [LOVE, JOY]);
  const result = await choose(page, whole.text);
  assert.ok(result.ok, result.text); assert.match(result.preview, /≠ME[^]*保存した記録が見つかりません/);
  await restore(page);
  const after = await records(page);
  for (const id of [LOVE, ME, JOY]) assert.deepEqual(content(after[id]), content(before[id]), id);
  await lose(page, ME); await lose(page, JOY); await page.reload(); await waitReady(page); await openBackupPage(page);
  assert.match(await page.locator('#otherGroupsPanel').innerText(), /^≠ME・≒JOYは/); assert.equal(await page.locator('#exportAllGroupsButton').count(), 0);
  assert.ok(seen);
});

test('P2-R1-M03: 衣装かメンバーのどちらかが別のグループなら、書き込みを止める。もともとあった混在は、消さずに残して使い続けられる', async () => {
  const mixedKey = `${costumes[0].id}__nme-old__yori`;
  const { page } = await start({ counts: { [key(0)]: 3, [mixedKey]: 4 } });
  const result = await page.evaluate(async ([event, who]) => {
    const { PhotoStorage } = /** @type {any} */ (window), out = [];
    for (const [group, cases] of Object.entries({ 'equal-love': [[event, 'nme-a'], ['nme-1', who], [event, who]], 'not-equal-me': [['nme-1', who], [event, 'nme-a'], ['nme-1', 'njy-a'], ['nme-1', 'nme-a']] })) {
      const store = PhotoStorage.createStore({ group });
      for (const [e, m] of cases) for (const field of ['counts', 'signs', 'wants', 'notes']) {
        try { await store.update((/** @type {any} */ d) => { d[field][field === 'notes' ? `${e}__${m}` : `${e}__${m}__zz`] = field === 'counts' ? 1 : field === 'notes' ? 'x' : true; }); out.push('OK'); } catch (error) { out.push(/混ざって/.test(/** @type {Error} */ (error).message) ? '止めた' : String(error)); }
      }
    }
    return out;
  }, [costumes[0].id, member.id]);
  const four = (/** @type {string} */ word) => Array(4).fill(word);
  assert.deepEqual(result, [...four('止めた'), ...four('止めた'), ...four('OK'), ...four('止めた'), ...four('止めた'), ...four('止めた'), ...four('OK')]);
  assert.equal((await readSnapshot(page))?.counts[mixedKey], 4, 'もともとあった記録が消えた');
});

test('P2-R1-L01: 形式3の確認の後に別のタブで記録が変わったら、復元せずに確認を出し直す。もう一度確かめれば復元できる', async () => {
  const { s, page } = await start({}, { [ME]: other('nme-', 3) });
  const part = (/** @type {string} */ p, /** @type {Record<string, number>} */ counts) => ({ dataVersion: '', signNotesDone: true, data: { counts, signs: {}, wants: {}, oshis: { [`${p}x`]: 'oshi' }, notes: {}, preferences: {} } });
  const file = JSON.stringify({ app: 'equal-love-photo-manager', backupVersion: 3, schemaVersion: 3, reason: 'manual', exportedAt: '2026-12-01T00:00:00.000Z', sourceVersion: '9', groups: { [LOVE]: part('', { [key(1)]: 7 }), [ME]: part('nme-', {}) } });
  await openBackupPage(page); assert.ok((await choose(page, file)).ok);
  const tab = await s.context.newPage(); await tab.goto(page.url()); await waitReady(tab);
  for (const [group, change] of [[LOVE, key(2)], [ME, 'nme-2__nme-a__yori']]) {
    await tab.evaluate(([id, k]) => /** @type {any} */ (window).PhotoStorage.createStore({ group: id }).update((/** @type {any} */ d) => { d.counts[k] = 1; }), [group, change]);
    const before = await records(page);
    await page.locator('#backupMessage').evaluate((e) => { e.textContent = ''; });
    await page.locator('#restoreBackupButton').click();
    assert.ok(await pollPage(page, () => /記録が変わったため、復元していません/.test(document.getElementById('backupMessage')?.textContent || '')));
    assert.deepEqual(await records(page), before, `${group}: 変わった記録を上書きした`);
  }
  assert.match(await page.locator('#backupPreview').innerText(), /今：所持 2件/, '件数が新しくなっていない');
  await restore(page);
  assert.deepEqual((await readSnapshot(page))?.counts, { [key(1)]: 7 });
});

test('P2-R1-M01（再監査）: 形式2では復元できない記録（推し13人）は、別のグループの記録が壊れていても、形式3で保存・復元できる', async () => {
  const oshis = { ...Object.fromEntries(data.members.map((m) => [String(m?.id), 'oshi'])), 'left-member': 'interest' };
  assert.equal(Object.keys(oshis).length, 13);
  const broken = { ...other('nme-', 3), counts: null };
  const { page } = await start({ oshis, preferences: EVERY_PREFERENCE }, { [ME]: broken });
  const before = content(await readSnapshot(page)), rest = await others(page);
  await openBackupPage(page);
  const file = await download(page, '#exportBackupButton');
  assert.match(file.name, /^photo-manager-backup-equal-love-\d{8}-\d{4}\.json$/);
  assert.deepEqual([JSON.parse(file.text).app, JSON.parse(file.text).backupVersion, Object.keys(JSON.parse(file.text).groups)], ['equal-love-photo-manager', 3, [LOVE]]);
  assert.match(await page.locator('#backupMessage').innerText(), /ふだんの形では復元できないため.*推し設定の件数が多すぎます.*1\.01\.17以降/);
  assert.ok(await lastExport(page), '復元できるファイルなのに、最終保存日が変わらない');
  await Promise.all([page.waitForEvent('load'), page.locator('#deleteAllDataButton').click()]); await waitReady(page);
  assert.deepEqual((await readSnapshot(page))?.oshis, {});
  await openBackupPage(page);
  const result = await choose(page, file.text);
  assert.ok(result.ok, result.text); assert.match(result.preview, /読み込めないグループ：≠ME/);
  await restore(page);
  assert.deepEqual(content(await readSnapshot(page)), before);
  assert.equal(await others(page), rest, '壊れている記録を変えた');
  // 壊れている記録そのものへの復元は、上書きせずに断る
  await openBackupPage(page);
  const both = JSON.parse(file.text); both.groups[ME] = { dataVersion: '', signNotesDone: true, data: { counts: {}, signs: {}, wants: {}, oshis: {}, notes: {}, preferences: {} } };
  const refused = await choose(page, JSON.stringify(both));
  assert.equal(refused.ok, false); assert.match(refused.text, /≠MEの記録を読み込めません。上書きしないように中止/);
  assert.equal(await others(page), rest);
});

test('P2-R1-M01（再監査）: 一部が戻らない時の「全部を残せる形でも保存」も、別のグループの記録の破損で止まらない', async () => {
  const { page } = await start({ preferences: EVERY_PREFERENCE }, { [ME]: { ...other('nme-', 3), counts: null } });
  await page.evaluate(() => localStorage.setItem('equal-love-photo-manager-collection-saved-v1:not-equal-me', '1')); // 保存したことがある印も付いている
  assert.deepEqual(await page.evaluate(async () => { const { records: found, missing, broken } = await /** @type {any} */ (window).PhotoStorage.createStore({ group: 'equal-love' }).readAll(); return [Object.keys(found), missing, broken]; }), [[LOVE], [], [ME]], '壊れているのと、消えたのを区別していない');
  await openBackupPage(page); await download(page, '#exportBackupButton');
  assert.equal(await lastExport(page), null, '一部が戻らないファイルで、最終保存日を付けた');
  const file = await download(page, '#exportCompleteButton');
  assert.deepEqual(JSON.parse(file.text).groups[LOVE].data.preferences, EVERY_PREFERENCE);
  assert.ok(await lastExport(page));
});
