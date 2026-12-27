// @ts-check
/**
 * グループの定義（js/groups.js）と、バックアップ形式1〜3（js/backup.js）の決まりの試験。ブラウザは使わない。
 * 形式3の決まりは公開した後に変えない。変える必要が出たら、形式の番号を上げる（P2-DES-M01）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { resolveRoot, readText } from '../../scripts/lib/paths.mjs';

const root = resolveRoot([]);
const context = vm.createContext({ structuredClone, TextEncoder, URLSearchParams, Date, window: {} });
for (const file of ['js/rules.js', 'js/groups.js', 'js/backup.js']) {
  vm.runInContext(readText(root, file), context, { filename: file });
  Object.assign(context, /** @type {any} */ (context).window);
}
const { PhotoGroups: groups, PhotoBackup: backup, PhotoRules: rules } = /** @type {any} */ (context);
/** @param {unknown} value */
const plain = (value) => JSON.parse(JSON.stringify(value));
const config = { version: '1.01.17', dataVersion: 'd', maxAutoBackups: 3, eventIdMigrations: {} };
const [LOVE, ME, JOY] = groups.ids;
const events = [{ id: '2026-01-01', category: '通常' }];
const POS = [{ id: 'yori' }, { id: 'chuu' }, { id: 'hiki' }];
const master = {
  config, events, members: [{ id: 'hana' }, { id: 'emiri' }], positions: POS, ownershipValues: ['', 'owned'],
  eventById: (/** @type {string} */ id) => events.find((e) => e.id === id) || null, eventPositions: () => POS,
};
/** @param {string} group @param {any} [over] */
function record(group, over = {}) {
  const p = groups.get(group).prefix;
  return {
    revision: 3, format: 1, countVersions: {}, countEpoch: 0, history: [], signNotesDone: true,
    counts: { [`${p}2026-01-01__${p}hana__yori`]: 2 }, signs: { [`${p}2026-01-01__${p}hana__yori`]: true }, wants: {},
    oshis: { [`${p}hana`]: 'favorite' }, notes: { [`${p}2026-01-01__${p}hana`]: ' メモ\n<b>2行目</b> ' }, preferences: { sort: 'asc', memberId: null, oshiOnly: false },
    ...(group === LOVE ? {} : { group }), ...over,
  };
}
/** @param {any} records */
const v3 = (records) => plain(backup.payloadV3(records, config, 'manual'));
/** @param {any} payload */
const read = (payload) => backup.read(plain(payload), master);

test('グループ: 指定の忘れ・知らない名前は止まる。＝LOVE の保存場所の名前は変わらない', () => {
  for (const bad of [undefined, null, '', 'love', 'EQUAL-LOVE', '__proto__', 'constructor', 0]) {
    assert.equal(groups.has(bad), false);
    assert.throws(() => groups.get(bad), /グループの指定/);
    assert.throws(() => groups.storageName('x', bad), /グループの指定/);
    assert.throws(() => groups.owns(bad, 'x'), /グループの指定/);
  }
  assert.equal(groups.storageName('collection', LOVE), 'collection');
  assert.equal(groups.storageName('collection', ME), 'collection:not-equal-me');
  assert.equal(groups.storageName('collection', JOY), 'collection:nearly-equal-joy');
});
test('グループ: ID がどのグループのものかは、接頭辞だけで決まる', () => {
  assert.ok(groups.owns(LOVE, 'hana') && groups.owns(LOVE, '2026-09-01') && groups.owns(LOVE, 'nmehana'));
  assert.ok(!groups.owns(LOVE, 'nme-hana') && !groups.owns(LOVE, 'njy-hana') && !groups.owns(LOVE, ''));
  assert.ok(groups.owns(ME, 'nme-hana') && !groups.owns(ME, 'njy-hana') && !groups.owns(ME, 'hana') && !groups.owns(ME, 'nme-'));
  assert.ok(groups.owns(JOY, 'njy-hana') && !groups.owns(JOY, 'nme-hana'));
});
test('グループ: ?group= は、公開しているグループの名前と一字一句同じ1つだけを認める', () => {
  assert.deepEqual(plain(groups.fromSearch('')), { requested: false, id: '' });
  assert.deepEqual(plain(groups.fromSearch('?x=1')), { requested: false, id: '' });
  for (const id of groups.ids) assert.deepEqual(plain(groups.fromSearch(`?group=${id}`)), { requested: true, id: groups.published.includes(id) ? id : '' });
  assert.ok(groups.published.includes(LOVE));
  for (const bad of ['?group=', '?group', '?group=NOT-EQUAL-ME', '?group=not-equal-me&group=not-equal-me', '?group=Equal-Love', '?group=equal-love&group=equal-love', '?group=equal-love%20', '?group=__proto__']) assert.deepEqual(plain(groups.fromSearch(bad)), { requested: true, id: '' }, bad);
});

test('形式3: 3グループ分を書き出して読むと、全項目が元と同じ（一覧に無い衣装・メンバー、上限を超える枚数、0枚、消した直筆の行も）', () => {
  const records = {
    [LOVE]: record(LOVE, { counts: { 'gone-event__left-member__x9': 12345, '2026-01-01__hana__yori': 0 }, oshis: { 'left-member': 'oshi' }, preferences: { memberId: 'left-member', search: '検索\tタブ', futureSetting: 3 }, signNotesDone: false }),
    [ME]: record(ME), [JOY]: record(JOY, { counts: {}, signs: {}, oshis: {}, notes: {}, preferences: {} }),
  };
  const built = backup.build(backup.payloadV3(records, config, 'manual'), records, master);
  assert.equal(built.problem, '');
  assert.equal(built.restorable, true);
  const parsed = backup.read(JSON.parse(built.text), master);
  assert.equal(parsed.format, 3);
  for (const id of groups.ids) {
    for (const field of ['counts', 'signs', 'wants', 'oshis', 'notes', 'preferences', 'signNotesDone']) assert.deepEqual(plain(parsed.groups[id][field]), plain(records[id][field]), `${id} ${field}`);
  }
});
test('形式3: 衣装の一覧にも、公開の状態にも頼らない（一覧を渡さなくても同じ結果になる）', () => {
  const payload = v3({ [ME]: record(ME), [JOY]: record(JOY) });
  assert.deepEqual(plain(backup.read(payload, undefined).groups), plain(backup.read(payload, master).groups));
});
test('形式3: 必要な項目の欠落は断り、空のデータは通す', () => {
  const good = v3({ [LOVE]: record(LOVE), [ME]: record(ME) });
  for (const key of ['reason', 'exportedAt', 'sourceVersion', 'groups', 'schemaVersion']) { const bad = plain(good); delete bad[key]; assert.throws(() => read(bad), /./, key); }
  for (const key of ['dataVersion', 'signNotesDone', 'data']) { const bad = plain(good); delete bad.groups[ME][key]; assert.throws(() => read(bad), /≠ME/, key); }
  for (const key of ['counts', 'signs', 'wants', 'oshis', 'notes', 'preferences']) {
    const missing = plain(good); delete missing.groups[ME].data[key];
    assert.throws(() => read(missing), new RegExp(`≠ME.*${key}`), key);
    for (const value of [null, [], 'x', 1]) { const wrong = plain(good); wrong.groups[ME].data[key] = value; assert.throws(() => read(wrong), /./, `${key}=${JSON.stringify(value)}`); }
    const empty = plain(good); empty.groups[ME].data[key] = {};
    assert.deepEqual(plain(read(empty).groups[ME][key]), {}, key);
  }
  assert.throws(() => read({ ...good, groups: {} }), /バックアップデータがありません/);
});
test('形式3: 決まっていないグループ・項目・値・別のグループの ID は、ファイル全体を断る', () => {
  const good = v3({ [LOVE]: record(LOVE), [ME]: record(ME) });
  /** @type {[string, (p: any) => void][]} */
  const cases = [
    ['知らないグループ', (p) => { p.groups['other-group'] = p.groups[ME]; }],
    ['知らない項目（一番上）', (p) => { p.extra = 1; }],
    ['知らない項目（グループ）', (p) => { p.groups[ME].extra = 1; }],
    ['知らない項目（data）', (p) => { p.groups[ME].data.extra = {}; }],
    ['＝LOVE の枠に ≠ME', (p) => { p.groups[LOVE].data.counts['nme-2026-01-01__nme-hana__yori'] = 1; }],
    ['≠ME の枠に ＝LOVE', (p) => { p.groups[ME].data.counts['2026-01-01__hana__yori'] = 1; }],
    ['≠ME の衣装に ＝LOVE のメンバー', (p) => { p.groups[ME].data.counts['nme-2026-01-01__hana__yori'] = 1; }],
    ['＝LOVE の衣装に ≒JOY のメンバー', (p) => { p.groups[LOVE].data.notes['2026-01-01__njy-hana'] = 'x'; }],
    ['推しに別のグループのメンバー', (p) => { p.groups[ME].data.oshis.hana = 'oshi'; }],
    ['負の枚数', (p) => { p.groups[ME].data.counts['nme-2026-01-01__nme-hana__yori'] = -1; }],
    ['小数の枚数', (p) => { p.groups[ME].data.counts['nme-2026-01-01__nme-hana__yori'] = 1.5; }],
    ['文字の枚数', (p) => { p.groups[ME].data.counts['nme-2026-01-01__nme-hana__yori'] = '2'; }],
    ['直筆が true/false でない', (p) => { p.groups[ME].data.signs['nme-2026-01-01__nme-hana__yori'] = 1; }],
    ['推しの段階', (p) => { p.groups[ME].data.oshis['nme-hana'] = 'best'; }],
    ['長すぎるメモ', (p) => { p.groups[ME].data.notes['nme-2026-01-01__nme-hana'] = 'あ'.repeat(1001); }],
    ['メモが文字でない', (p) => { p.groups[ME].data.notes['nme-2026-01-01__nme-hana'] = {}; }],
    ['キーの区切りが足りない', (p) => { p.groups[ME].data.counts['nme-2026-01-01'] = 1; }],
    ['設定の名前', (p) => { p.groups[ME].data.preferences['a b'] = 1; }],
    ['設定の値', (p) => { p.groups[ME].data.preferences.sort = { x: 1 }; }],
    ['印が true/false でない', (p) => { p.groups[ME].signNotesDone = 1; }],
    ['schemaVersion だけ古い', (p) => { p.schemaVersion = 2; }],
    ['番号が文字', (p) => { p.backupVersion = '3'; }],
    ['先の番号', (p) => { p.backupVersion = 4; p.schemaVersion = 4; }],
    ['別のアプリ', (p) => { p.app = 'other'; }],
  ];
  for (const [name, change] of cases) { const bad = plain(good); change(bad); assert.throws(() => read(bad), /./, name); }
  assert.throws(() => backup.read(JSON.parse(JSON.stringify(good).replace(`"${ME}":{`, '"__proto__":{')), master), /./, '__proto__ のグループ');
  assert.throws(() => backup.read(JSON.parse(JSON.stringify(good).replace('"counts":{', '"counts":{"__proto__":1,')), master), /不正なキー/);
});
test('形式3: 5MB に入る件数は、件数の上限で断られない。上限を超えれば断る', () => {
  /** @param {number} n */
  const many = (n) => { /** @type {any} */ const map = {}; for (let i = 0; i < n; i++) map[`${i.toString(36).padStart(4, '0')}__a__b`] = 1; return map; };
  const counts = many(349000);
  const payload = v3({ [LOVE]: record(LOVE, { counts }) });
  assert.ok(JSON.stringify(payload).length < backup.MAX_BYTES && JSON.stringify(payload).length > backup.MAX_BYTES * 0.98);
  assert.equal(Object.keys(read(payload).groups[LOVE].counts).length, 349000);
  assert.throws(() => read(v3({ [LOVE]: record(LOVE, { counts: many(400001) }) })), /件数が多すぎます/);
});
test('救出専用ファイル: 5MB を超える・読み直せない記録は「バックアップ」と呼ばず、読み込みも断る', () => {
  const big = record(ME, { notes: Object.fromEntries(Array.from({ length: 9000 }, (_, i) => [`nme-e${i}__nme-hana`, 'あ'.repeat(200)])) });
  const over = backup.build(backup.payloadV3({ [ME]: big }, config, 'manual'), { [ME]: big }, master);
  assert.equal(over.restorable, false);
  assert.match(over.problem, /5MB/);
  const file = JSON.parse(over.text);
  assert.equal(file.app, 'equal-love-photo-manager-rescue-only');
  assert.equal(Object.keys(file.groups[ME].data.notes).length, 9000, '救出専用ファイルに、記録が全部入っていない');
  assert.throws(() => backup.read(file, master), /救出専用ファイル/);
  const broken = record(LOVE, { oshis: { hana: 'best' } });
  assert.equal(backup.build(backup.payloadV3({ [LOVE]: broken }, config, 'manual'), { [LOVE]: broken }, master).restorable, false);
});
test('書き出し前の確認: 中身が元の記録と違えば、復元できるファイルとは呼ばない', () => {
  const source = record(LOVE);
  for (const field of ['counts', 'signs', 'notes', 'oshis', 'preferences']) {
    const payload = backup.payloadV3({ [LOVE]: source }, config, 'manual');
    payload.groups[LOVE].data[field] = {};
    assert.match(backup.build(payload, { [LOVE]: source }, master).problem, /元の記録と同じ/, field);
  }
  const flag = backup.payloadV3({ [LOVE]: source }, config, 'manual'); flag.groups[LOVE].signNotesDone = false;
  assert.match(backup.build(flag, { [LOVE]: source }, master).problem, /元の記録と同じ/);
  assert.match(backup.build(backup.payloadV3({ [LOVE]: source }, config, 'manual'), { [LOVE]: source, [ME]: record(ME) }, master).problem, /入っていないグループ/);
  for (const field of ['counts', 'signs', 'notes']) {
    const payload = backup.payload(source, config); payload.data[field] = {};
    assert.match(backup.build(payload, { [LOVE]: source }, master).problem, /元の記録と同じ/, `形式2 ${field}`);
  }
});
test('形式2: 書き出しは ＝LOVE だけ。0枚・印なし・前後の空白は今までの仕様で省かれ、救出専用にはならない', () => {
  const source = record(LOVE, { counts: { '2026-01-01__hana__yori': '7', '2026-01-01__hana__chuu': 0 }, signs: { '2026-01-01__hana__yori': false }, notes: { '2026-01-01__hana': ' x\r\ny ' }, oshis: { 'left-member': 'oshi' } });
  const built = backup.build(backup.payload(source, config), { [LOVE]: source }, master, { pretty: true });
  assert.equal(built.problem, '');
  assert.match(built.text, /\n {2}"backupVersion": 2,/);
  assert.equal(backup.read(JSON.parse(built.text), master).counts['2026-01-01__hana__yori'], 7);
});
test('形式1・2: 今までの処理のまま。メモの無い古いファイルは今のメモを残す。予約した接頭辞のキーは断る', () => {
  const old = { app: backup.APP, backupVersion: 1, exportedAt: '2025-01-01T00:00:00Z', data: { counts: { '2026-01-01__hana__yori': '3' }, signs: {}, wants: {} } };
  const parsed = backup.read(old, master);
  assert.equal(parsed.format, 2);
  assert.equal(parsed.notes, null);
  const data = record(LOVE); backup.restore(data, parsed, config);
  assert.equal(data.notes['2026-01-01__hana'], ' メモ\n<b>2行目</b> ');
  assert.equal(data.counts['2026-01-01__hana__yori'], 3);
  assert.throws(() => backup.read({ ...old, data: { ...old.data, counts: { 'nme-2026-01-01__nme-hana__yori': 1 } } }, master), /不正なキー/);
  assert.throws(() => backup.read({ ...old, data: { ...old.data, notes: { 'njy-a__njy-b': 'x' } } }, master), /不正なキー/);
});
test('復元: 直前の状態を履歴に残す。＝LOVE の履歴は形式2のまま（前の版でも使える）、ほかは1グループ分の形式3', () => {
  for (const [group, version] of [[LOVE, 2], [ME, 3]]) {
    const data = record(group), before = plain(data.counts);
    const next = backup.read(v3({ [group]: record(group, { counts: {}, signNotesDone: false }) }), master).groups[group];
    backup.restoreGroup(data, next, config, '復元の直前');
    assert.deepEqual(plain(data.counts), {});
    assert.equal(data.signNotesDone, false);
    const done = record(group, { signNotesDone: false });
    backup.restoreGroup(done, backup.read(v3({ [group]: record(group) }), master).groups[group], config, '復元の直前');
    assert.equal(done.signNotesDone, true, '写し済みの印が戻らない（次に開いた時に、消したメモの直筆がまた付く）');
    assert.equal(data.countEpoch, data.revision + 1, '取り消しの目印が新しくならない');
    assert.equal(data.history[0].backupVersion, version);
    assert.deepEqual(plain(version === 2 ? data.history[0].data.counts : data.history[0].groups[group].data.counts), before);
    if (group === ME) assert.deepEqual(Object.keys(data.history[0].groups), [ME]);
  }
});
test('app.js の NOTE_MAX は、js/backup.js と同じ。枚数の上限は、保存済みの枚数の検査に影響しない', () => {
  assert.equal(Number((readText(root, 'js/app.js').match(/const NOTE_MAX=(\d+);/) || [])[1]), backup.NOTE_MAX);
  assert.equal(rules.MAX_INPUT_COUNT, 9999);
  assert.ok(rules.count(10000) && rules.count(Number.MAX_SAFE_INTEGER));
});
test('js/ のファイルは、すべて index.html が読み込み、オフライン用の一覧にも入っている', async () => {
  const fs = await import('node:fs'); const path = await import('node:path');
  const html = readText(root, 'index.html'), worker = readText(root, 'service-worker.js');
  const files = fs.readdirSync(path.join(root, 'js')).filter((name) => name.endsWith('.js'));
  assert.ok(files.length >= 9);
  for (const name of files) { assert.match(html, new RegExp(`<script src="\\./js/${name}\\?v=`), name); assert.match(worker, new RegExp(`"\\./js/${name}\\?v=`), name); }
});
// ---- 監査 P2-R1-M01・M03
const v2 = (/** @type {any} */ data) => ({ app: backup.APP, backupVersion: 2, schemaVersion: 2, reason: 'manual', exportedAt: '2026-12-01T00:00:00.000Z', sourceVersion: '1.01.16', data: { counts: {}, signs: {}, wants: {}, oshis: {}, notes: {}, preferences: {}, ...data } });
test('形式1・2: 衣装かメンバーのどちらかが別のグループの ID なら、ファイル全体を断る（P2-R1-M03）', () => {
  assert.ok(read(v2({ counts: { 'gone-event__left-member__yori': 1 } })), '一覧に無いだけの記録は、今までどおり受け付ける');
  for (const version of [1, 2]) for (const [event, member] of [['2026-01-01', 'nme-a'], ['nme-1', 'hana'], ['2026-01-01', 'njy-a'], ['nme-1', 'nme-a']]) {
    for (const [field, value] of [['counts', 1], ['signs', true], ['wants', true]]) assert.throws(() => read({ ...v2({ [String(field)]: { [`${event}__${member}__yori`]: value } }), backupVersion: version, schemaVersion: version }), /不正なキー/, `${field} ${event} ${member}`);
    assert.throws(() => read({ ...v2({ notes: { [`${event}__${member}`]: 'x' } }), backupVersion: version, schemaVersion: version }), /不正なキー/);
  }
});
test('形式2の書き出し: 復元で戻らない推し・表示設定がある時だけ知らせる。形式3なら全部残る（P2-R1-M01）', () => {
  const omitted = (/** @type {any} */ over) => { const data = record(LOVE, over); return plain(backup.build(backup.payload(data, config), { [LOVE]: data }, master).omitted); };
  assert.deepEqual(omitted({}), []);
  assert.deepEqual(omitted({ preferences: { memberId: 'hana', category: '', sort: 'desc', search: ' 検索 ', oshiOnly: true, quickEventId: '2026-01-01', yearFilter: '2026' } }), []);
  assert.deepEqual(omitted({ oshis: { 'left-member': 'oshi' } }), ['推し設定']);
  for (const preferences of [{ futureOption: false }, { memberId: 'left-member' }, { category: '無い分類' }, { search: 'あ'.repeat(161) }]) assert.deepEqual(omitted({ preferences }), ['表示設定'], JSON.stringify(preferences).slice(0, 40));
  const all = record(LOVE, { oshis: { 'left-member': 'oshi' }, preferences: { futureOption: 'x' } }), built = backup.build(v3({ [LOVE]: all }), { [LOVE]: all }, master);
  assert.deepEqual([built.restorable, plain(built.omitted)], [true, []]);
});
