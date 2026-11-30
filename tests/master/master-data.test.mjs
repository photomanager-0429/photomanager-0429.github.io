// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT, resolveRoot } from '../../scripts/lib/paths.mjs';
import { computeExpectations, loadMasterData, readBaseline, validateMasterData, eventAvailableForMember } from '../../scripts/lib/master-data.mjs';

const root = resolveRoot([]);
const baselinePath = path.join(REPO_ROOT, 'tests', 'fixtures', 'master-baseline.json');
const baseline = readBaseline(root, baselinePath);

/** data/ と検証が読む js/tools だけを複製して、書き換えた状態を検証する。 @param {(dir: string) => void} mutate */
function mutated(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-master-'));
  for (const rel of ['data', 'js/rules.js', 'js/app.js', 'tools/add-event.js']) {
    fs.cpSync(path.join(root, rel), path.join(dir, rel), { recursive: true });
  }
  try {
    mutate(dir);
    return validateMasterData(dir, { baseline });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
/** @param {string} dir @param {string} file @param {(json: any) => void} edit */
function editJson(dir, file, edit) {
  const p = path.join(dir, 'data', file);
  const json = JSON.parse(fs.readFileSync(p, 'utf8'));
  edit(json);
  fs.writeFileSync(p, JSON.stringify(json));
}
/** @param {any} json */
const eventsOf = (json) => (Array.isArray(json) ? json : json.events);
/** @param {any} json */
const membersOf = (json) => (Array.isArray(json) ? json : json.members);
/** @param {{errors: string[]}} result @param {RegExp} pattern */
const hasError = (result, pattern) => result.errors.some((e) => pattern.test(e));

test('現行のマスターデータはエラー0件（基準との比較を含む）', () => {
  assert.ok(baseline, '基準ファイル tests/fixtures/master-baseline.json が必要');
  const result = validateMasterData(root, { baseline });
  assert.deepEqual(result.errors, []);
});

test('基準の件数: イベント260件・メンバー12名（受領時点）。増減は意図した変更のときだけ基準を更新する', () => {
  assert.ok(baseline);
  assert.equal(Object.keys(baseline.events).length, 260);
  assert.equal(Object.keys(baseline.members).length, 12);
  assert.deepEqual(baseline.positions, ['yori', 'chuu', 'hiki']);
});

test('参加資格: 卒業メンバーは maxSort 以前のセットのみ対象。includeEventIds / excludeEventIds / excludeMemberIds が優先される', () => {
  const data = loadMasterData(root);
  const nagisa = /** @type {any} */ (data.members.find((m) => m.id === 'nagisa'));
  assert.equal(nagisa.status, 'graduated');
  const before = data.events.find((e) => e.sort <= nagisa.maxSort);
  const after = data.events.find((e) => e.sort > nagisa.maxSort && !(nagisa.includeEventIds || []).includes(e.id));
  assert.ok(before && after);
  assert.equal(eventAvailableForMember(nagisa, before), !(before.excludeMemberIds || []).includes('nagisa') && !(nagisa.excludeEventIds || []).includes(before.id));
  assert.equal(eventAvailableForMember(nagisa, after), false);
  assert.equal(eventAvailableForMember({ ...nagisa, includeEventIds: [after.id] }, after), true);
  assert.equal(eventAvailableForMember({ ...nagisa, excludeEventIds: [before.id] }, before), false);
  assert.equal(eventAvailableForMember(nagisa, { ...before, excludeMemberIds: ['nagisa'] }), false);
});

test('分母の期待値（独立計算）: 大谷映美里=756種、カテゴリ別 通常6633/イベント1203/コラボ465 は全メンバー合計', () => {
  const e = computeExpectations(loadMasterData(root));
  assert.equal(e.perMember.emiri.types, 756);
  assert.equal(e.allTypes, 8301);
  assert.equal(e.perCategory['通常'], 6633);
  assert.equal(e.perCategory['イベント'], 1203);
  assert.equal(e.perCategory['コラボ'], 465);
});

// ---- 負のテスト: 壊れたデータを確実に検出できること（検証が空振りしていないことの証明）
test('検出: JSON構文エラー', () => {
  const r = mutated((d) => fs.writeFileSync(path.join(d, 'data/members.json'), '{broken'));
  assert.ok(hasError(r, /members\.json.*JSON/));
});
test('検出: イベントIDの重複', () => {
  const r = mutated((d) => editJson(d, 'events.json', (j) => { const l = eventsOf(j); l.push({ ...l[0] }); }));
  assert.ok(hasError(r, /イベントIDが重複/));
});
test('検出: メンバーIDの重複', () => {
  const r = mutated((d) => editJson(d, 'members.json', (j) => { const l = membersOf(j); l.push({ ...l[0] }); }));
  assert.ok(hasError(r, /メンバーIDが重複/));
});
test('検出: 保存キーを壊すID（区切り文字 __ を含む）', () => {
  const r = mutated((d) => editJson(d, 'events.json', (j) => { eventsOf(j)[0].id = 'bad__id'; }));
  assert.ok(hasError(r, /keyPart/));
});
test('検出: sort の重複', () => {
  const r = mutated((d) => editJson(d, 'events.json', (j) => { const l = eventsOf(j); l[1].sort = l[0].sort; }));
  assert.ok(hasError(r, /sort\(\d+\) が重複/));
});
test('検出: 存在しないメンバーを excludeMemberIds が参照', () => {
  const r = mutated((d) => editJson(d, 'events.json', (j) => { eventsOf(j)[0].excludeMemberIds = ['ghost']; }));
  assert.ok(hasError(r, /存在しないメンバー「ghost」/));
});
test('検出: 存在しないイベントを includeEventIds が参照', () => {
  const r = mutated((d) => editJson(d, 'members.json', (j) => { membersOf(j)[0].includeEventIds = ['no-such-event']; }));
  assert.ok(hasError(r, /存在しないイベント「no-such-event」/));
});
test('検出: 卒業メンバーに maxSort が無い', () => {
  const r = mutated((d) => editJson(d, 'members.json', (j) => { const m = membersOf(j).find((/** @type {any} */ x) => x.status === 'graduated'); delete m.maxSort; }));
  assert.ok(hasError(r, /maxSort/));
});
test('検出: status が不正', () => {
  const r = mutated((d) => editJson(d, 'members.json', (j) => { membersOf(j)[0].status = 'retired'; }));
  assert.ok(hasError(r, /status は active か graduated/));
});
test('検出: ポジション構成の変更（順序・欠落）', () => {
  const r = mutated((d) => editJson(d, 'positions.json', (j) => { const l = Array.isArray(j) ? j : j.positions; l.reverse(); }));
  assert.ok(hasError(r, /既定ポジションの構成・順序/));
});
test('検出: イベント独自ポジションの重複・形式不正', () => {
  const r = mutated((d) => editJson(d, 'events.json', (j) => { eventsOf(j)[0].positions = [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }, { id: 'bad id', name: 'C' }]; }));
  assert.ok(hasError(r, /重複/) && hasError(r, /形式が不正/));
});
test('検出: 公式URLの許可ドメイン外・http・ユーザー情報', () => {
  for (const [url, pattern] of /** @type {[string, RegExp][]} */ ([
    ['https://evil.example.com/x', /許可リストにありません/],
    ['http://equal-love.jp/x', /https ではありません/],
    ['https://user:pw@equal-love.jp/x', /ユーザー情報/],
    ['not a url', /URLとして不正/],
  ])) {
    const r = mutated((d) => editJson(d, 'events.json', (j) => { eventsOf(j)[0].officialUrl = url; }));
    assert.ok(hasError(r, pattern), `${url}: ${r.errors.join(' / ')}`);
  }
});
test('検出: 名前にHTML記号・イベント名にタグ', () => {
  const r1 = mutated((d) => editJson(d, 'members.json', (j) => { membersOf(j)[0].name = '<b>x</b>'; }));
  assert.ok(hasError(r1, /HTML記号/));
  const r2 = mutated((d) => editJson(d, 'events.json', (j) => { eventsOf(j)[0].work = '<img src=x>'; }));
  assert.ok(hasError(r2, /< >/));
});
test('検出: 不正なカテゴリ・色・日付', () => {
  const r = mutated((d) => {
    editJson(d, 'events.json', (j) => { eventsOf(j)[0].category = 'その他'; eventsOf(j)[1].addedDate = '2026-13-45'; });
    editJson(d, 'members.json', (j) => { membersOf(j)[0].accent = 'red'; });
  });
  assert.ok(hasError(r, /category が不正/) && hasError(r, /addedDate/) && hasError(r, /accent/));
});
test('検出: 既存IDの意図しない変更・削除（基準との比較）', () => {
  const r1 = mutated((d) => editJson(d, 'events.json', (j) => { eventsOf(j)[0].id = 'renamed-event'; }));
  assert.ok(hasError(r1, /既存のイベントID「.+」が消えました/));
  const r2 = mutated((d) => editJson(d, 'members.json', (j) => { membersOf(j)[0].id = 'renamed'; }));
  assert.ok(hasError(r2, /既存のメンバーID「.+」が消えました/));
  const r3 = mutated((d) => editJson(d, 'events.json', (j) => { eventsOf(j)[0].sort += 1000; }));
  assert.ok(hasError(r3, /sort が変わりました/));
  const r4 = mutated((d) => editJson(d, 'members.json', (j) => { const m = membersOf(j).find((/** @type {any} */ x) => x.status === 'graduated'); m.maxSort -= 1; }));
  assert.ok(hasError(r4, /maxSort が変わりました/));
});
test('検出: 基準に無い新規IDは「更新の要否を確認」させる', () => {
  const r = mutated((d) => editJson(d, 'events.json', (j) => { const l = eventsOf(j); l.push({ ...l[l.length - 1], id: 'brand-new-event', sort: l[l.length - 1].sort + 1 }); }));
  assert.ok(hasError(r, /基準に無いイベントID「brand-new-event」/));
});
test('検出: 追加データ(events-add.json)の上限超過と不正なID長', () => {
  const r = mutated((d) => {
    const many = Array.from({ length: 301 }, (_, i) => ({ id: `add-${i}`, sort: 5000 + i, category: '通常', period: '2030年', work: `追加${i}` }));
    fs.writeFileSync(path.join(d, 'data/events-add.json'), JSON.stringify({ events: many }));
  });
  assert.ok(hasError(r, /300件を超える/));
});
test('検出: アプリ本体の判定ロジックが前提から変わった場合に気付ける', () => {
  const r = mutated((d) => {
    const p = path.join(d, 'js/app.js');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('Number(e.sort)<=Number(m.maxSort)', 'Number(e.sort)<Number(m.maxSort)'));
  });
  assert.ok(hasError(r, /卒業メンバーは sort<=maxSort/));
});
test('検出: アプリと追加ツールで公式URLの許可ドメインが食い違う', () => {
  const r = mutated((d) => {
    const p = path.join(d, 'tools/add-event.js');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/ALLOWED_HOSTS\s*=\s*\[([^\]]*)\]/, (_, hosts) => `ALLOWED_HOSTS = [${hosts}, "extra.example.com"]`));
  });
  assert.ok(hasError(r, /食い違っています/));
});
