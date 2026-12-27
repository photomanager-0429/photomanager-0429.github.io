// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT, resolveRoot } from '../../scripts/lib/paths.mjs';
import { publishAll } from '../helpers/app.mjs';
import { computeExpectations, loadMasterData, parseGroups, readBaseline, readGroups, validateAllGroups, validateMasterData, eventAvailableForMember } from '../../scripts/lib/master-data.mjs';

const root = resolveRoot([]);
const baselinePath = path.join(REPO_ROOT, 'tests', 'fixtures', 'master-baseline.json');
const baseline = readBaseline(root, baselinePath);

/** data/ と検証が読む js/tools だけを複製して、書き換えた状態を検証する。 @param {(dir: string) => void} mutate @param {(dir: string) => {errors: string[], warnings: string[]}} [check] */
function mutated(mutate, check = (/** @type {string} */ dir) => validateMasterData(dir, { baseline })) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-master-'));
  for (const rel of ['data', 'js/rules.js', 'js/groups.js', 'js/master.js', 'js/app.js', 'tools/add-event.js']) {
    fs.cpSync(path.join(root, rel), path.join(dir, rel), { recursive: true });
  }
  try {
    mutate(dir);
    return check(dir);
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

test('基準: メンバー12名・ポジション構成が固定。マスターの件数は基準と一致し、基準のイベントはすべて残っている（追加データの追記は基準更新なしで可）', () => {
  assert.ok(baseline);
  assert.equal(Object.keys(baseline.members).length, 12);
  assert.deepEqual(baseline.positions, ['yori', 'chuu', 'hiki']);
  const data = loadMasterData(root);
  // マスター（events.json）は基準と同じ件数。追加データ（events-add.json）は、基準の分を含んでいればよい（iPhone からの追加は基準更新なしで通す）
  const ids = new Set([...data.events, ...data.additions].map((e) => e.id));
  for (const id of Object.keys(baseline.events)) assert.ok(ids.has(id), `基準のイベント「${id}」がデータに無い`);
  const masterInBaseline = Object.values(baseline.events).filter((e) => e.source === 'events.json').length;
  assert.equal(data.events.length, masterInBaseline, 'マスター（events.json）の件数が基準と違う');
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

test('分母の期待値（受領時点の独立計算）: 受領時の260セットでは 大谷映美里=756種・合計8301種、カテゴリ別 通常6633/イベント1203/コラボ465', () => {
  // 受領時点の値は監査で独立に確認した固定の基準点。以後の追加（sort 261以降）はここに影響しない。
  const data = loadMasterData(root);
  const received = { ...data, events: data.events.filter((x) => x.sort <= 260), additions: [] };
  assert.equal(received.events.length, 260);
  const e = computeExpectations(received);
  assert.equal(e.perMember.emiri.types, 756);
  assert.equal(e.allTypes, 8301);
  assert.equal(e.perCategory['通常'], 6633);
  assert.equal(e.perCategory['イベント'], 1203);
  assert.equal(e.perCategory['コラボ'], 465);
});

test('分母の期待値（現在のデータ）: 計算結果が内部で整合し、別の書き方の独立計算と一致する', () => {
  const data = loadMasterData(root);
  const e = computeExpectations(data);
  const sum = (/** @type {Record<string, number>} */ o) => Object.values(o).reduce((x, y) => x + y, 0);
  assert.equal(sum(e.perCategory), e.allTypes);
  assert.equal(sum(e.perYear), e.allTypes);
  assert.equal(Object.values(e.perMember).reduce((x, m) => x + m.types, 0), e.allTypes);
  // 独立計算: 参加資格の規則を、ここで書き直して全組み合わせを数える
  let keys = 0;
  for (const ev of [...data.events, ...data.additions]) {
    const positions = Array.isArray(ev.positions) && ev.positions.length ? ev.positions.length : data.positions.length;
    for (const m of data.members) {
      if ((ev.excludeMemberIds || []).includes(m.id) || (m.excludeEventIds || []).includes(ev.id)) continue;
      if ((m.includeEventIds || []).includes(ev.id) || m.status !== 'graduated' || ev.sort <= m.maxSort) keys += positions;
    }
  }
  assert.equal(keys, e.allTypes);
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
test('検出: 存在しない日付の addedDate（Date.parse は補正して通してしまう・L05）', () => {
  for (const bad of ['2026-02-30', '2027-02-29', '2026-04-31']) {
    const r = mutated((d) => editJson(d, 'events.json', (j) => { eventsOf(j)[1].addedDate = bad; }));
    assert.ok(hasError(r, new RegExp(`addedDate が YYYY-MM-DD の実在日ではありません: ${bad}`)), bad);
  }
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
test('検出: マスター（events.json）への基準に無い新規IDはエラー（追加は events-add.json で行う運用）', () => {
  const r = mutated((d) => editJson(d, 'events.json', (j) => { const l = eventsOf(j); l.push({ ...l[l.length - 1], id: 'brand-new-event', sort: 9000 }); }));
  assert.ok(hasError(r, /マスター（events.json）に基準に無いイベントID「brand-new-event」/));
});
test('運用: iPhone の追加ツールと同じ形で events-add.json に1件追記しても、エラーにならない（警告のみ）', () => {
  const r = mutated((d) => editJson(d, 'events-add.json', (j) => {
    const l = eventsOf(j);
    const last = l[l.length - 1];
    l.push({ ...last, id: 'pm-test-added-set', sort: Math.max(...l.map((/** @type {any} */ e) => e.sort)) + 1, work: `${last.work}（追加試験）`, officialName: `${last.officialName}（追加試験）` });
  }));
  assert.deepEqual(r.errors, [], r.errors.join('\n'));
  assert.ok(r.warnings.some((w) => /基準に無い追加イベント「pm-test-added-set」/.test(w)), r.warnings.join('\n'));
});
test('保護: 基準に入っている追加データ（events-add.json）のID変更・sort 変更・削除はエラー', () => {
  const r1 = mutated((d) => editJson(d, 'events-add.json', (j) => { eventsOf(j)[0].id = 'renamed-added'; }));
  assert.ok(hasError(r1, /既存のイベントID「.+」が消えました/));
  const r2 = mutated((d) => editJson(d, 'events-add.json', (j) => { eventsOf(j)[0].sort += 1000; }));
  assert.ok(hasError(r2, /sort が変わりました/));
  const r3 = mutated((d) => editJson(d, 'events-add.json', (j) => { eventsOf(j).splice(0, 1); }));
  assert.ok(hasError(r3, /既存のイベントID「.+」が消えました/));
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
    const p = path.join(d, 'js/master.js');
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
test('検出: ＝LOVE の衣装・メンバーに、別のグループのために予約した接頭辞（nme-・njy-）は使えない', () => {
  const added = mutated((d) => editJson(d, 'events-add.json', (j) => { eventsOf(j).push({ ...eventsOf(j)[0], id: 'nme-2026-01', sort: 9000 }); }));
  assert.ok(hasError(added, /nme-2026-01: ＝LOVEの ID ではありません（ほかのグループの「nme-」「njy-」では始められない）/));
  const member = mutated((d) => editJson(d, 'members.json', (j) => { j.push({ ...j[0], id: 'njy-x' }); }));
  assert.ok(hasError(member, /njy-x: ＝LOVEの ID ではありません/));
});

// ---- 第2回（2-1・2-2）: ≠ME・≒JOY の一覧
const FIXTURES = path.join(REPO_ROOT, 'tests', 'fixtures');
const NME = 'not-equal-me';
const allGroups = (/** @type {string} */ dir) => validateAllGroups(dir, FIXTURES);
/** 第三者監査に合格した一覧の値（2026-12-28） */
const AUDITED = { 'equal-love': [264, 12, 8421], 'not-equal-me': [173, 12, 6108], 'nearly-equal-joy': [86, 13, 3090] };

test('3グループ: 監査に合格した一覧と、件数・メンバー数・種数が一致し、エラー0件', () => {
  assert.deepEqual(allGroups(root).errors, []);
  for (const [group, [events, members, types]] of Object.entries(AUDITED)) {
    const data = loadMasterData(root, group);
    const base = /** @type {any} */ (readBaseline(root, path.join(FIXTURES, group === 'equal-love' ? 'master-baseline.json' : `master-baseline.${group}.json`)));
    if (group !== 'equal-love') assert.equal(data.events.length, events);
    assert.equal(data.members.length, members);
    // 追加データは増えてよいので、基準にある衣装だけで数える
    const known = [...data.events, ...data.additions].filter((e) => e.id in base.events);
    assert.equal(known.length, events);
    assert.equal(computeExpectations({ ...data, events: known, additions: [] }).allTypes, types, group);
  }
});

test('3グループ: 確認表（docs/phase3/data-sources.csv）に、全部の衣装が1行ずつあり、リンクの無い衣装・食い違いの理由が書いてある', () => {
  const lines = fs.readFileSync(path.join(REPO_ROOT, 'docs/phase3/data-sources.csv'), 'utf8').replace(/^\uFEFF/, '').trimEnd().split('\n').slice(1).map((l) => l.split(','));
  assert.ok(lines.every((c) => c.length === 13), '列の数が違う行がある');
  const rows = new Map(lines.map((c) => [c[1], c]));
  assert.equal(rows.size, lines.length, '同じ ID の行がある');
  let count = 0;
  for (const group of [NME, 'nearly-equal-joy']) {
    const data = loadMasterData(root, group);
    const expected = computeExpectations(data);
    assert.ok(expected.allTypes > 0);
    for (const e of data.events) {
      const row = rows.get(e.id);
      assert.ok(row, `${e.id} が確認表に無い`);
      count += 1;
      assert.ok(row[2], `${e.id}: 元の資料の ID が無い`);
      assert.equal(row[4], e.work);
      assert.equal(row[8], e.officialUrl);
      const people = data.members.filter((m) => eventAvailableForMember(m, e)).length;
      assert.deepEqual([Number(row[5]), Number(row[6])], [people, people * 3], e.id);
      assert.ok(row[7].startsWith('利用者提供資料') && row[9] && row[10] && row[11] && row[12], `${e.id}: 空の項目がある`);
      if (!e.officialUrl) assert.ok(row[10] === '未確認' && row[11].includes('公式ページが見つかっていない'), e.id);
    }
  }
  assert.equal(count, rows.size, '一覧に無い衣装が確認表にある');
  for (const [id, pattern] of /** @type {[string, RegExp][]} */ ([['nme-049', /全36種/], ['nme-070', /歌唱衣装②/], ['njy-0188', /時期が不明/], ['njy-0028', /大西葵/], ['njy-0031', /大西葵/], ['njy-0032', /大西葵/]])) assert.match(String(rows.get(id)), pattern);
});

test('検出: ほかのグループの ID の混入・一覧の ID の変更・基準の無いグループ・空の絵文字', () => {
  const cases = /** @type {[(d: string) => void, RegExp][]} */ ([
    [(d) => editJson(d, `${NME}/events.json`, (j) => { j.push({ ...j[0], id: 'njy-9001', sort: 9001 }); }), /^≠ME: njy-9001: ≠MEの ID ではありません（「nme-」で始める）/],
    [(d) => editJson(d, `${NME}/events.json`, (j) => { j[0].id = '2019-debut'; }), /^≠ME: 2019-debut: ≠MEの ID ではありません/],
    [(d) => editJson(d, `${NME}/events.json`, (j) => { j[0].id = 'nme-9001'; }), /^≠ME: 基準比較: 既存のイベントID「nme-001」が消えました/],
    [(d) => editJson(d, `${NME}/events.json`, (j) => { j[5].excludeMemberIds = ['nme-ogi-hana']; }), /^≠ME: 基準比較: イベント「nme-006」の excludeMemberIds が変わりました/],
    [(d) => editJson(d, `${NME}/members.json`, (j) => { j[0].id = 'nme-x'; }), /^≠ME: 基準比較: 既存のメンバーID「nme-ogi-hana」が消えました/],
    [(d) => editJson(d, `${NME}/members.json`, (j) => { j[0].emoji = ''; }), /^≠ME: members\.json\[nme-ogi-hana\]: emoji が空です/],
    [(d) => editJson(d, `${NME}/events-add.json`, (j) => { j.events.push({ id: 'nme-2027-01', category: '通常', period: '2027.January', work: 'x', officialUrl: 'https://example.com/' }); }), /^≠ME: events-add\.json\[nme-2027-01\]: officialUrl のドメイン/],
    [(d) => fs.rmSync(path.join(d, `data/${NME}/members.json`)), /^≠ME: data\/not-equal-me\/members\.json: JSONを読み込めません/],
  ]);
  for (const [mutate, pattern] of cases) assert.ok(hasError(mutated(mutate, allGroups), pattern), String(pattern));
  const none = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-nobase-'));
  try { assert.ok(hasError(validateAllGroups(root, none), /基準のファイル master-baseline\.not-equal-me\.json がありません/)); } finally { fs.rmSync(none, { recursive: true, force: true }); }
});

test('js/groups.js の定義: 書き方が想定と違えば止める。公開中なのに版が無い・今より先の版は失敗', () => {
  // published は、緊急で公開を止めた時に false になる（docs/ROLLBACK.md）ので、ここでは決め打ちにしない
  assert.deepEqual(readGroups(root).map((g) => [g.id, g.prefix, g.since]), [['equal-love', '', '1.00.00'], [NME, 'nme-', '1.02.00'], ['nearly-equal-joy', 'njy-', '1.02.00']]);
  const text = publishAll(fs.readFileSync(path.join(root, 'js/groups.js'), 'utf8'));
  for (const [from, to] of [['prefix:"njy-"', 'prefix:"nme-"'], ['prefix:"nme-"', 'prefix:""'], ['published:true,since:"1.00.00"', 'published:yes'], ['const GROUPS=', 'const LIST='], ['id:"not-equal-me"', 'id:"nearly-equal-joy"']]) {
    assert.ok(text.includes(from));
    assert.throws(() => parseGroups(text.replace(from, to)), /js\/groups\.js/, to);
  }
  const edit = (/** @type {string} */ from, /** @type {string} */ to) => mutated((d) => fs.writeFileSync(path.join(d, 'js/groups.js'), text.replace(from, to)), allGroups);
  assert.ok(hasError(edit('prefix:"nme-",published:true,since:"1.02.00"', 'prefix:"nme-",published:true'), /≠ME を公開しているのに、since/));
  assert.ok(hasError(edit('prefix:"nme-",published:true,since:"1.02.00"', 'prefix:"nme-",published:true,since:"9.00.00"'), /≠ME の since（9\.00\.00）が、今の版/));
  assert.ok(hasError(edit('prefix:"",published:true', 'prefix:"",published:false'), /＝LOVE の公開は止められません/));
  assert.deepEqual(edit('prefix:"nme-",published:true', 'prefix:"nme-",published:false').errors, [], '公開を止めるだけなら通る');
});
