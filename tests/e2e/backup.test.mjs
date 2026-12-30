// @ts-check
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { launch, openApp, openBackupPage, readSnapshot, writeSnapshot, keyOf, waitReady, workerSettled, pollPage } from '../helpers/app.mjs';
import { loadMasterData } from '../../scripts/lib/master-data.mjs';

/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
before(async () => { env = await launch(); });
after(async () => { await env.close(); });

function ids() {
  const data = loadMasterData(env.root);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const events = [...data.events].reverse().filter((e) => !(e.excludeMemberIds || []).includes(member.id)).slice(0, 3);
  return { member, events };
}

/** 画面経由でバックアップ候補を読み込み、メッセージ欄の結果を返す。 @param {import('playwright').Page} page @param {string|Buffer} content @param {string} [name] */
async function loadBackup(page, content, name = 'backup.json') {
  await page.locator('#backupMessage').evaluate((e) => { e.textContent = ''; e.className = 'backup-message'; });
  await page.locator('#importBackupInput').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(content) });
  await pollPage(page, () => (document.getElementById('backupMessage')?.textContent || '').length > 0, { message: 'バックアップ読み込みの結果が表示されなかった' });
  return page.evaluate(() => ({
    text: document.getElementById('backupMessage')?.textContent || '',
    isError: /error/.test(document.getElementById('backupMessage')?.className || ''),
    canRestore: !!document.getElementById('restoreBackupButton'),
  }));
}

/** @param {Record<string, any>} [over] @param {Record<string, any>} [dataOver] */
function payload(over = {}, dataOver = {}) {
  return {
    app: 'equal-love-photo-manager', backupVersion: 2, schemaVersion: 2, reason: 'manual', exportedAt: '2026-01-01T00:00:00.000Z',
    sourceVersion: '1.01.14', dataVersion: 'test',
    data: { counts: {}, signs: {}, wants: {}, oshis: {}, notes: {}, preferences: {}, ...dataOver }, ...over,
  };
}

test('バックアップ生成→全削除→復元で、所持・直筆・欲しい・メモが完全に戻る', async () => {
  const s = await env.newSession();
  const { member, events } = ids();
  const { page, pageErrors } = await openApp(s);
  const k = (/** @type {number} */ i, /** @type {string} */ p) => keyOf(events[i].id, member.id, p);
  const base = await readSnapshot(page);
  await writeSnapshot(page, {
    ...(base || { format: 1, revision: 0, countVersions: {}, countEpoch: 0, history: [], signNotesDone: true, preferences: {}, oshis: {}, notes: {}, counts: {}, signs: {}, wants: {} }),
    revision: 5,
    counts: { [k(0, 'yori')]: 3, [k(1, 'chuu')]: 120, [k(2, 'hiki')]: 1 },
    signs: { [k(0, 'yori')]: true },
    wants: { [k(1, 'hiki')]: true },
    notes: { [`${events[0].id}__${member.id}`]: 'テストメモ' },
  });
  await workerSettled(page);
  await page.reload();
  await waitReady(page);
  await openBackupPage(page);
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#exportBackupButton').click()]);
  const file = fs.readFileSync(/** @type {string} */ (await download.path()), 'utf8');
  const exported = JSON.parse(file);
  assert.equal(exported.app, 'equal-love-photo-manager');
  assert.equal(exported.backupVersion, 3);
  const saved = exported.groups['equal-love'].data;
  assert.equal(saved.counts[k(1, 'chuu')], 120, '100枚以上の枚数が丸められている');
  assert.equal(saved.counts[k(0, 'yori')], 3);
  assert.equal(saved.signs[k(0, 'yori')], true);
  assert.equal(saved.wants[k(1, 'hiki')], true);

  // 全データ削除（確認ダイアログは自動で承認。prompt には「全削除」を入力する）
  page.removeAllListeners('dialog');
  page.on('dialog', (d) => void (d.type() === 'prompt' ? d.accept('全削除') : d.accept()));
  await workerSettled(page);
  await page.locator('#deleteAllDataButton').click();
  await page.waitForTimeout(1000);
  await waitReady(page);
  const wiped = await readSnapshot(page);
  assert.deepEqual(wiped?.counts || {}, {}, '全削除後にカウントが残っている');

  await openBackupPage(page);
  const res = await loadBackup(page, file);
  assert.equal(res.isError, false, res.text);
  assert.equal(res.canRestore, true);
  await workerSettled(page);
  await page.locator('#restoreBackupButton').click();
  
  await page.waitForTimeout(1500);
  await waitReady(page);
  const restored = await readSnapshot(page);
  assert.equal(restored.counts[k(0, 'yori')], 3);
  assert.equal(restored.counts[k(1, 'chuu')], 120);
  assert.equal(restored.counts[k(2, 'hiki')], 1);
  assert.equal(restored.signs[k(0, 'yori')], true);
  assert.equal(restored.wants[k(1, 'hiki')], true);
  // 直筆ありのセットには、アプリが「✍️直筆：…」の行を自動で付けるため、利用者が書いた本文が含まれることを確認する
  assert.match(restored.notes[`${events[0].id}__${member.id}`], /テストメモ/);
  assert.deepEqual(pageErrors.filter((e) => !/Execution context|navigation/.test(e)), []);
});

test('復元前の状態が履歴（自動バックアップ）に残る', async () => {
  const s = await env.newSession();
  const { member, events } = ids();
  const { page } = await openApp(s);
  const key = keyOf(events[0].id, member.id, 'yori');
  const base = await readSnapshot(page);
  await writeSnapshot(page, { ...(base || { format: 1, revision: 0, countVersions: {}, countEpoch: 0, history: [], signNotesDone: true, preferences: {}, oshis: {}, notes: {}, counts: {}, signs: {}, wants: {} }), counts: { [key]: 7 } });
  await page.reload();
  await waitReady(page);
  await openBackupPage(page);
  const res = await loadBackup(page, JSON.stringify(payload({}, { counts: { [key]: 1 } })));
  assert.equal(res.isError, false, res.text);
  await page.locator('#restoreBackupButton').click();
  await page.waitForTimeout(1500);
  await waitReady(page);
  const snap = await readSnapshot(page);
  assert.equal(snap.counts[key], 1);
  assert.ok(Array.isArray(snap.history) && snap.history.length >= 1, '復元直前の履歴が残っていない');
  assert.ok(JSON.stringify(snap.history).includes(String(key)) || snap.history.length > 0);
});

const INVALID = /** @type {[string, () => string | Buffer, string?][]} */ ([
  ['JSON構文エラー', () => '{not json'],
  ['別アプリのバックアップ', () => JSON.stringify(payload({ app: 'other-app' }))],
  ['未知の backupVersion', () => JSON.stringify(payload({ backupVersion: 99 }))],
  ['未来の schemaVersion', () => JSON.stringify(payload({ schemaVersion: 999 }))],
  ['exportedAt が無い', () => JSON.stringify(payload({ exportedAt: undefined }))],
  ['data が無い', () => JSON.stringify(payload({ data: undefined }))],
  ['counts が配列', () => JSON.stringify(payload({}, { counts: [] }))],
  ['不正なキー（区切り不足）', () => JSON.stringify(payload({}, { counts: { 'bad-key': 1 } }))],
  ['負の枚数', () => JSON.stringify(payload({}, { counts: { 'a__b__c': -1 } }))],
  ['小数の枚数', () => JSON.stringify(payload({}, { counts: { 'a__b__c': 1.5 } }))],
  // 注: 枚数の上限は Number.MAX_SAFE_INTEGER（js/rules.js）。1e9 等は仕様上は有効。安全整数を超える値は拒否される
  ['安全整数を超える枚数', () => JSON.stringify(payload({}, { counts: { 'a__b__c': 1e300 } }))],
  ['安全整数ちょうど+1の枚数', () => '{"app":"equal-love-photo-manager","backupVersion":2,"schemaVersion":2,"exportedAt":"2026-01-01T00:00:00.000Z","data":{"counts":{"a__b__c":9007199254740993},"signs":{},"wants":{},"notes":{}}}'],
  ['文字列の真偽値（直筆）', () => JSON.stringify(payload({}, { signs: { 'a__b__c': 'yes' } }))],
  ['プロトタイプ汚染キー __proto__', () => `{"app":"equal-love-photo-manager","backupVersion":2,"schemaVersion":2,"exportedAt":"2026-01-01T00:00:00.000Z","data":{"counts":{"__proto__":{"polluted":1}},"signs":{},"wants":{},"notes":{}}}`],
  ['拡張子が .json 以外', () => JSON.stringify(payload()), 'backup.txt'],
  ['5MB超', () => Buffer.alloc(5 * 1024 * 1024 + 10, 0x20)],
  ['空ファイル', () => ''],
]);
/**
 * 記録が変わっていた時に、原因を CI のログだけで追えるようにする（docs/phase0/RESIDUAL_RISKS.md R-38。WebKit で1回だけ失敗し、原因が確定していない）。
 * @param {import('playwright').Page} page
 */
const storageState = (page) => page.evaluate(async () => {
  /** @type {any} */ const out = { url: location.search, controlled: !!navigator.serviceWorker?.controller, marks: Object.keys(localStorage).filter((k) => /collection|last/.test(k)) };
  try {
    out.databases = (await indexedDB.databases()).map((d) => `${d.name}@${d.version}`);
    /** @type {IDBDatabase} */ const db = await new Promise((resolve, reject) => { const r = indexedDB.open('equal-love-photo-manager-collection'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    out.stores = [...db.objectStoreNames];
    /** @type {any[]} */ const rows = await new Promise((resolve, reject) => { const q = db.transaction('snapshots').objectStore('snapshots').getAll(); q.onsuccess = () => resolve(q.result); q.onerror = () => reject(q.error); });
    out.records = rows.map((r) => ({ group: r.group || 'equal-love', revision: r.revision, counts: Object.keys(r.counts || {}).length, history: (r.history || []).map((/** @type {any} */ h) => h.reason) })); db.close();
  } catch (error) { out.error = String(error); }
  return JSON.stringify(out);
}).catch((error) => `調べられない: ${error.message}`);
for (const [label, build, filename] of INVALID) {
  test(`不正バックアップの拒否: ${label}`, async () => {
    const s = await env.newSession();
    const { member, events } = ids();
    const { page, pageErrors, consoleErrors, dialogs } = await openApp(s);
    let loads = 0; page.on('domcontentloaded', () => { loads++; });
    const key = keyOf(events[0].id, member.id, 'yori');
    const base = await readSnapshot(page);
    await writeSnapshot(page, { ...(base || { format: 1, revision: 0, countVersions: {}, countEpoch: 0, history: [], signNotesDone: true, preferences: {}, oshis: {}, notes: {}, counts: {}, signs: {}, wants: {} }), counts: { [key]: 4 } });
    const written = await storageState(page);
    await page.reload();
    await waitReady(page);
    await openBackupPage(page);
    const ready = await storageState(page);
    const content = build();
    const res = await loadBackup(page, content, filename || 'backup.json').catch(async (e) => {
      // 空ファイルなどで setInputFiles が change を出さない場合
      return { text: String(e.message), isError: true, canRestore: false };
    });
    assert.equal(res.canRestore, false, `不正なバックアップなのに復元ボタンが出た: ${res.text}`);
    assert.equal(res.isError || res.text === '' || /中止/.test(res.text), true, res.text);
    const snap = await readSnapshot(page);
    if (snap?.counts?.[key] !== 4) assert.fail(`拒否したのに保存データが変化した: ${JSON.stringify(snap?.counts)}\n書いた直後: ${written}\n読み込み直した後: ${ready}\n今: ${await storageState(page)}\n読み込みの回数: ${loads}（1 が正しい）\n画面の表示: ${res.text}\n出た確認: ${JSON.stringify(dialogs)}\n例外: ${JSON.stringify([...pageErrors, ...consoleErrors])}`);
    const polluted = await page.evaluate(() => /** @type {any} */ ({}).polluted);
    assert.equal(polluted, undefined, 'Object.prototype が汚染された');
  });
}

test('互換性: 旧形式（backupVersion 1）のバックアップを受け付ける（構築した固定データ）', async () => {
  const s = await env.newSession();
  const { member, events } = ids();
  const { page } = await openApp(s);
  await openBackupPage(page);
  const key = keyOf(events[0].id, member.id, 'yori');
  const legacy = { app: 'equal-love-photo-manager', backupVersion: 1, exportedAt: '2025-01-01T00:00:00.000Z', data: { counts: { [key]: 2 }, signs: {}, wants: {}, oshis: {}, preferences: {} } };
  const res = await loadBackup(page, JSON.stringify(legacy));
  assert.equal(res.isError, false, res.text);
  assert.equal(res.canRestore, true);
});

test('互換性: 現在のマスターに無いセットのキーは消さずに保持される', async () => {
  const s = await env.newSession();
  const { member } = ids();
  const { page } = await openApp(s);
  await openBackupPage(page);
  const unknownKey = keyOf('removed-event-2099', member.id, 'yori');
  const res = await loadBackup(page, JSON.stringify(payload({}, { counts: { [unknownKey]: 2 } })));
  assert.equal(res.isError, false, res.text);
  await page.locator('#restoreBackupButton').click();
  await page.waitForTimeout(1500);
  await waitReady(page);
  assert.equal((await readSnapshot(page)).counts[unknownKey], 2);
});

test('形式3（グループ別）のファイルを復元できる。＝LOVE と ≠ME の両方が、ファイルのとおりになる', async () => {
  // 細かい場合分けは groups.test.mjs。ここは WebKit（CI）でも動かすための基本の1件
  const s = await env.newSession();
  const { member, events } = ids();
  const { page, pageErrors } = await openApp(s);
  const yori = keyOf(events[0].id, member.id, 'yori'), other = 'nme-2026-01__nme-a__yori';
  const group = (/** @type {Record<string, any>} */ over) => ({ dataVersion: 'test', signNotesDone: true, data: { counts: {}, signs: {}, wants: {}, oshis: {}, notes: {}, preferences: {}, ...over } });
  const file = {
    app: 'equal-love-photo-manager', backupVersion: 3, schemaVersion: 3, reason: 'manual', exportedAt: '2026-01-01T00:00:00.000Z', sourceVersion: '1.01.17',
    groups: { 'equal-love': group({ counts: { [yori]: 9999 }, notes: { [`${events[0].id}__${member.id}`]: '復元したメモ' } }), 'not-equal-me': group({ counts: { [other]: 4 }, oshis: { 'nme-a': 'favorite' } }) },
  };
  await openBackupPage(page);
  const result = await loadBackup(page, JSON.stringify(file));
  assert.equal(result.isError, false, result.text);
  page.removeAllListeners('dialog');
  page.on('dialog', (d) => void d.accept());
  await workerSettled(page);
  await page.locator('#restoreBackupButton').click();
  await page.waitForTimeout(1000);
  await waitReady(page);
  const love = await readSnapshot(page);
  assert.deepEqual(love?.counts, { [yori]: 9999 });
  assert.equal(love?.notes[`${events[0].id}__${member.id}`], '復元したメモ');
  const me = await page.evaluate(() => new Promise((resolve) => {
    const request = indexedDB.open('equal-love-photo-manager-collection', 1);
    request.onsuccess = () => { const db = request.result, get = db.transaction('snapshots').objectStore('snapshots').get('collection:not-equal-me'); get.onsuccess = () => { db.close(); resolve([get.result.group, { ...get.result.counts }, { ...get.result.oshis }]); }; };
  }));
  assert.deepEqual(me, ['not-equal-me', { [other]: 4 }, { 'nme-a': 'favorite' }]);
  assert.deepEqual(pageErrors, []);
});
