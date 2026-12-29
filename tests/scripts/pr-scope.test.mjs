// @ts-check
// 衣装追加の PR の範囲の検査（scripts/check-pr-scope.mjs・Phase 1A-8・第4回）の試験。
// 本物の git で、main・PR のブランチ・仮のマージコミットを一時フォルダに作り、CI と同じ浅い取得（depth 2）で確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { REPO_ROOT } from '../../scripts/lib/paths.mjs';
import { publishAll } from '../helpers/app.mjs';
import { ADDITIONS, ADDITION_FILES, MASTER, checkScope, compareVersions, parseRawDiff } from '../../scripts/check-pr-scope.mjs';

const SCRIPT = path.join(REPO_ROOT, 'scripts', 'check-pr-scope.mjs');
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
/** @param {string} dir @param {string[]} args */
const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** @param {string} dir @param {string} rel @param {string} text */
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };

/** マスターへの移行で変わるファイル（第4回の最初の版では、一緒に変えることを許していた） */
const MIGRATION_LIKE = [...ADDITION_FILES, MASTER, 'data/config.json', 'docs/baseline-changes.json', 'tests/fixtures/master-baseline.json', 'tests/fixtures/runtime-baseline.json'];
const BASE_FILES = [...MIGRATION_LIKE, 'js/app.js', 'js/backup.js', '.github/workflows/ci.yml', 'scripts/check-pr-scope.mjs', 'docs/CI.md'];

/**
 * main から PR のブランチを作って change を適用し、main も1つ進めてから、仮のマージコミットを作る。CI と同じ浅い取得をして返す。
 * @param {(dir: string) => void} change
 * @param {{depth?: number}} [options]
 */
function pullRequest(change, { depth = 2 } = {}) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-scope-'));
  const origin = path.join(top, 'origin');
  fs.mkdirSync(origin);
  git(origin, 'init', '-q', '-b', 'main');
  for (const f of BASE_FILES) write(origin, f, `${f} の元の中身\n1\n2\n3\n4\n5\n`);
  git(origin, 'add', '-A'); git(origin, 'commit', '-qm', 'base');
  git(origin, 'checkout', '-qb', 'pr');
  change(origin);
  git(origin, 'add', '-A'); git(origin, 'commit', '-qm', 'pr', '--allow-empty');
  // main だけの変更は、PR の変更として数えてはいけない
  git(origin, 'checkout', '-q', 'main');
  write(origin, 'main-only.txt', 'main で増えた分\n');
  git(origin, 'add', '-A'); git(origin, 'commit', '-qm', 'main');
  git(origin, 'merge', '-q', '--no-ff', '-m', 'Merge pr into main', 'pr');
  const clone = path.join(top, 'clone');
  git(top, 'clone', '-q', '--depth', String(depth), `file://${origin}`, clone);
  return { top, clone, sha: git(clone, 'rev-parse', 'HEAD') };
}

/** @param {string} dir @param {Record<string, string>} env */
function run(dir, env) {
  const r = spawnSync(process.execPath, [SCRIPT, '--root', dir], { encoding: 'utf8', timeout: 30000, env: { ...GIT_ENV, GITHUB_EVENT_NAME: '', GITHUB_SHA: '', ...env } });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** @param {(dir: string) => void} change @param {{depth?: number, env?: Record<string, string>}} [options] */
function check(change, { depth, env } = {}) {
  const pr = pullRequest(change, { depth });
  try { return run(pr.clone, { GITHUB_EVENT_NAME: 'pull_request', GITHUB_SHA: pr.sha, ...env }); } finally { fs.rmSync(pr.top, { recursive: true, force: true }); }
}

test('pr-scope: 追加データだけの PR は合格（main が先に進んでいても、main の分は数えない）', () => {
  const r = check((d) => write(d, ADDITIONS, '追加した\n'));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /変更 1 ファイル・種類: 衣装の追加/);
  const both = check((d) => { for (const f of ADDITION_FILES) write(d, f, '変えた\n'); });
  assert.equal(both.code, 0, both.out);
});

test('pr-scope: 追加データと一緒に、ほかのファイルを変える PR は止める（変更・追加・削除・名前の変更）', () => {
  /** @type {[string, (d: string) => void, string][]} */
  const cases = [
    ['アプリ本体の変更', (d) => write(d, 'js/app.js', 'x\n'), 'js/app.js'],
    ['ワークフローの変更', (d) => write(d, '.github/workflows/ci.yml', 'x\n'), '.github/workflows/ci.yml'],
    ['この検査の変更', (d) => write(d, 'scripts/check-pr-scope.mjs', 'x\n'), 'scripts/check-pr-scope.mjs'],
    ['新しいファイル（日本語・空白）', (d) => write(d, 'js/新しい 名前.js', 'x\n'), 'js/新しい 名前.js'],
    ['削除', (d) => fs.rmSync(path.join(d, 'js/backup.js')), 'js/backup.js'],
    ['名前の変更（元）', (d) => fs.renameSync(path.join(d, 'js/app.js'), path.join(d, 'js/app2.js')), 'js/app.js'],
    ['名前の変更（先）', (d) => fs.renameSync(path.join(d, 'js/app.js'), path.join(d, 'js/app2.js')), 'js/app2.js'],
    ['実行権限だけの変更', (d) => fs.chmodSync(path.join(d, 'docs/CI.md'), 0o755), 'docs/CI.md'],
    ['基準ファイル', (d) => write(d, 'tests/fixtures/runtime-baseline.json', 'x\n'), 'tests/fixtures/runtime-baseline.json'],
  ];
  for (const [label, change, file] of cases) {
    const r = check((d) => { write(d, ADDITIONS, '追加した\n'); change(d); });
    assert.equal(r.code, 1, `${label}: ${r.out}`);
    assert.ok(r.out.includes(`一緒に変えられないファイルが混ざっています: ${JSON.stringify(file)}`), `${label}: ${r.out}`);
  }
});

test('pr-scope: 追加データを変えない PR（コードの PR）は対象外で合格', () => {
  const r = check((d) => { write(d, 'js/app.js', 'x\n'); write(d, 'docs/CI.md', 'x\n'); });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /種類: 対象外/);
});

test('pr-scope（P1-R4-M01・M02）: 追加データとマスターを同時に変える PR は、ほかに何を変えても変えなくても止める', () => {
  const only = check((d) => { write(d, ADDITIONS, 'x\n'); write(d, MASTER, 'x\n'); });
  assert.equal(only.code, 1, only.out);
  assert.match(only.out, /マスター）は、同じ PR で変えられません。追加分をマスターへ移す作業は、当面禁止です/);
  // 監査の再現ケース: 両方に改行を足し、config.json の設定を変え、基準と記録も更新する
  const audit = check((d) => { for (const f of MIGRATION_LIKE.filter((x) => x !== 'docs/data-corrections.json')) fs.appendFileSync(path.join(d, f), '\n'); });
  assert.equal(audit.code, 1, audit.out);
  for (const f of ['data/config.json', 'docs/baseline-changes.json', 'tests/fixtures/master-baseline.json', 'tests/fixtures/runtime-baseline.json']) {
    assert.ok(audit.out.includes(`一緒に変えられないファイルが混ざっています: ${JSON.stringify(f)}`), `${f}: ${audit.out}`);
  }
  const removed = check((d) => { write(d, ADDITIONS, 'x\n'); fs.rmSync(path.join(d, MASTER)); });
  assert.equal(removed.code, 1, removed.out);
  assert.match(removed.out, /同じ PR で変えられません/);
  // マスターの代わりに設定・基準だけを混ぜても止まる
  for (const f of ['data/config.json', 'docs/baseline-changes.json', 'tests/fixtures/master-baseline.json']) {
    const r = check((d) => { write(d, ADDITIONS, 'x\n'); write(d, f, 'x\n'); });
    assert.equal(r.code, 1, `${f}: ${r.out}`);
  }
});

test('pr-scope（P1-R4-L01）: 許可したファイルでも、削除・リンクへの置き換え・実行権限の変更は止める', () => {
  for (const f of ADDITION_FILES) {
    // 補助のファイルは、追加データの中身の変更と一緒に試す
    const also = (/** @type {string} */ d) => { if (f !== ADDITIONS) write(d, ADDITIONS, 'x\n'); };
    /** @type {[string, (d: string) => void, RegExp][]} */
    const cases = [
      ['削除', (d) => fs.rmSync(path.join(d, f)), /状態 D/],
      ['リンクへの置き換え', (d) => { fs.rmSync(path.join(d, f)); fs.symlinkSync('other.json', path.join(d, f)); }, /状態 T・モード 120000/],
      ['実行権限だけ', (d) => fs.chmodSync(path.join(d, f), 0o755), /状態 M・モード 100755/],
      ['中身と実行権限', (d) => { write(d, f, 'y\n'); fs.chmodSync(path.join(d, f), 0o755); }, /状態 M・モード 100755/],
    ];
    for (const [label, change, pattern] of cases) {
      const r = check((d) => { also(d); change(d); });
      assert.equal(r.code, 1, `${f} ${label}: ${r.out}`);
      assert.ok(r.out.includes(`${f} は、中身の変更だけにしてください`), `${f} ${label}: ${r.out}`);
      assert.match(r.out, pattern, `${f} ${label}`);
    }
  }
  // main に無いファイルを足す形（状態 A）も、中身の変更ではないので止める
  const added = checkScope([{ path: ADDITIONS, status: 'M', mode: '100644' }, { path: 'docs/data-corrections.json', status: 'A', mode: '100644' }]);
  assert.equal(added.errors.length, 1);
});

test('pr-scope: 比べられないときは、合格にせず止める（終了コード 2）', () => {
  const add = (/** @type {string} */ d) => write(d, ADDITIONS, 'x\n');
  const shallow = check(add, { depth: 1 });
  assert.equal(shallow.code, 2, shallow.out);
  assert.match(shallow.out, /親が2つではありません/);
  const otherSha = check(add, { env: { GITHUB_SHA: 'f'.repeat(40) } });
  assert.equal(otherSha.code, 2, otherSha.out);
  assert.match(otherSha.out, /GITHUB_SHA/);
  const empty = check(() => {});
  assert.equal(empty.code, 2, empty.out);
  assert.match(empty.out, /差が1件もありません/);
  for (const event of ['', 'workflow_dispatch', 'pull_request_target']) {
    const r = check(add, { env: { GITHUB_EVENT_NAME: event } });
    assert.equal(r.code, 2, `${event}: ${r.out}`);
  }
  const notRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-scope-none-'));
  try { assert.equal(run(notRepo, { GITHUB_EVENT_NAME: 'pull_request', GITHUB_SHA: 'f'.repeat(40) }).code, 2); } finally { fs.rmSync(notRepo, { recursive: true, force: true }); }
});

test('pr-scope: main への push では確かめない（PR の CI で確かめる）', () => {
  const r = check((d) => { write(d, ADDITIONS, 'x\n'); write(d, 'js/app.js', 'x\n'); }, { env: { GITHUB_EVENT_NAME: 'push' } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /対象外: main への push/);
});

test('pr-scope: git の差分の形が想定と違えば例外にする', () => {
  const h = 'a'.repeat(40);
  assert.deepEqual(parseRawDiff(''), []);
  assert.deepEqual(parseRawDiff(`:100644 100644 ${h} ${h} M\0a b.txt\0`), [{ path: 'a b.txt', status: 'M', mode: '100644' }]);
  for (const bad of [`:100644 100644 ${h} ${h} M\0a.txt`, `:100644 100644 ${h} ${h} M\0`, `:100644 100644 ${h} ${h} R100\0a\0b\0`, `:100644 100644 ${h} ${h} R100\0a\0`, `:100644 100644 ${h} ${h} U\0a\0`, 'x\0a\0', `:100644 100644 ${h} ${h} M\0\0`]) {
    assert.throws(() => parseRawDiff(bad), /git の差分/, JSON.stringify(bad));
  }
  assert.equal(checkScope([]).kind, 'other');
});

// ---- 第2回（2-2）: グループ別の追加と、B〜E の組み合わせ
const NME = 'data/not-equal-me';
const NJY = 'data/nearly-equal-joy';
const GROUPS_NOW = publishAll(fs.readFileSync(path.join(REPO_ROOT, 'js/groups.js'), 'utf8'));
/** まだ公開していない（since が無い）ときの定義 */
const GROUPS_BEFORE = GROUPS_NOW.replaceAll('published:true,since:"1.02.00"', 'published:false');
assert.notEqual(GROUPS_NOW, GROUPS_BEFORE);
const conf = (/** @type {string} */ version) => JSON.stringify({ version });
/** @param {'before'|'after'} state main が、新しいグループの公開の前か後か @param {(d: string) => void} change */
function checkGroups(state, change) {
  const published = state === 'after';
  return check((d) => {
    // pullRequest の「base」の後に main 側の土台を足す（PR の差に入れないため、main にも同じ内容を先に置く）
    git(d, 'checkout', '-q', 'main');
    write(d, 'js/groups.js', published ? GROUPS_NOW : GROUPS_BEFORE);
    write(d, 'data/config.json', conf('1.02.00'));
    write(d, 'data/members.json', '[]\n');
    if (published) for (const g of [NME, NJY]) for (const f of ['events.json', 'members.json', 'events-add.json']) write(d, `${g}/${f}`, '{"events": []}\n');
    git(d, 'add', '-A'); git(d, 'commit', '-qm', 'groups');
    git(d, 'checkout', '-q', 'pr'); git(d, 'merge', '-q', '--ff-only', 'main');
    change(d);
  });
}
const introduce = (/** @type {string} */ d, /** @type {string} */ g, add = '{"events": []}\n') => { write(d, `${g}/events.json`, '[]\n'); write(d, `${g}/members.json`, '[]\n'); write(d, `${g}/events-add.json`, add); };

test('pr-scope（種類 A）: ≠ME・≒JOY の追加も1つのグループだけなら合格。2つのグループ・マスター・コードを混ぜると止める', () => {
  const add = (/** @type {string} */ d, /** @type {string} */ f) => write(d, f, '{"events": [1]}\n');
  const good = checkGroups('after', (d) => { add(d, `${NME}/events-add.json`); write(d, 'docs/data-corrections.json', 'x\n'); });
  assert.equal(good.code, 0, good.out);
  assert.match(good.out, /種類: 衣装の追加/);
  /** @type {[string, (d: string) => void, RegExp][]} */
  const cases = [
    ['2つのグループ', (d) => { add(d, `${NME}/events-add.json`); add(d, `${NJY}/events-add.json`); }, /2つ以上のグループの衣装の追加は、同じ PR にできません/],
    ['＝LOVE と ≠ME', (d) => { add(d, ADDITIONS); add(d, `${NME}/events-add.json`); }, /2つ以上のグループの衣装の追加/],
    ['同じグループのマスター', (d) => { add(d, `${NME}/events-add.json`); add(d, `${NME}/events.json`); }, /not-equal-me\/events\.json（マスター）は、同じ PR で変えられません/],
    ['別のグループのマスター', (d) => { add(d, `${NME}/events-add.json`); add(d, MASTER); }, /data\/events\.json（マスター）は、同じ PR/],
    ['メンバー', (d) => { add(d, `${NME}/events-add.json`); add(d, `${NME}/members.json`); }, /一緒に変えられないファイル/],
    ['コード', (d) => { add(d, `${NME}/events-add.json`); write(d, 'js/app.js', 'x\n'); }, /一緒に変えられないファイル/],
    ['追加データの削除', (d) => fs.rmSync(path.join(d, `${NME}/events-add.json`)), /状態 D/],
  ];
  for (const [label, change, pattern] of cases) {
    const r = checkGroups('after', change);
    assert.equal(r.code, 1, `${label}: ${r.out}`);
    assert.match(r.out, pattern, label);
  }
});

test('pr-scope（種類 B・C・E）: まだ公開していないグループの一覧と空の追加データを、コード・公開の開始と一緒に足せる。中身入り・一覧の不足は止める', () => {
  const start = (/** @type {string} */ d) => { write(d, 'js/groups.js', GROUPS_NOW); write(d, 'data/config.json', conf('1.03.00')); write(d, 'js/app.js', 'x\n'); };
  const good = checkGroups('before', (d) => { introduce(d, NME); introduce(d, NJY); start(d); });
  assert.equal(good.code, 0, good.out);
  assert.match(good.out, /種類: 一覧・グループの設定の変更/);
  /** @type {['before'|'after', string, (d: string) => void, RegExp][]} */
  const cases = [
    ['before', '中身入り', (d) => { introduce(d, NME, '{"events": [{"id": "nme-x"}]}\n'); start(d); }, /空（"events": \[\]）で足してください/],
    ['before', '壊れた JSON', (d) => { introduce(d, NME, '{'); start(d); }, /空（"events": \[\]）で足してください/],
    ['before', '一覧が無い', (d) => { introduce(d, NME); fs.rmSync(path.join(d, `${NME}/events.json`)); start(d); }, /events\.json が、.* と一緒に足されていません/],
    ['before', '追加データが無い', (d) => { introduce(d, NME); fs.rmSync(path.join(d, `${NME}/events-add.json`)); start(d); }, /空の追加データと一緒に足してください/],
    ['before', '知らないグループ', (d) => introduce(d, 'data/other-group'), /js\/groups\.js に無いグループ/],
    ['before', '＝LOVE の衣装の追加を混ぜる', (d) => { introduce(d, NME); start(d); write(d, ADDITIONS, 'x\n'); }, /2つ以上のグループの衣装の追加/],
    ['before', '版番号を上げない', (d) => { introduce(d, NME); write(d, 'js/groups.js', GROUPS_NOW); }, /版番号（data\/config\.json）を上げてください/],
  ];
  for (const [state, label, change, pattern] of cases) {
    const r = checkGroups(state, change);
    assert.equal(r.code, 1, `${label}: ${r.out}`);
    assert.match(r.out, pattern, label);
  }
});

test('pr-scope（種類 C・D）: 公開の停止・一覧の訂正は版番号と一緒なら合格。since の削除・一覧の削除・2グループの訂正は止める', () => {
  const up = (/** @type {string} */ d) => write(d, 'data/config.json', conf('1.02.01'));
  const stop = GROUPS_NOW.replace('prefix:"nme-",published:true', 'prefix:"nme-",published:false');
  for (const change of [(/** @type {string} */ d) => { write(d, 'js/groups.js', stop); up(d); }, (/** @type {string} */ d) => { write(d, `${NME}/members.json`, '[1]\n'); up(d); }, (/** @type {string} */ d) => { write(d, 'data/members.json', '[1]\n'); write(d, 'js/app.js', 'x\n'); up(d); }]) {
    const r = checkGroups('after', change);
    assert.equal(r.code, 0, r.out);
  }
  /** @type {[string, (d: string) => void, RegExp][]} */
  const cases = [
    ['停止・版番号なし', (d) => write(d, 'js/groups.js', stop), /版番号/],
    ['停止・版番号を下げる（P3-R2-M04）', (d) => { write(d, 'js/groups.js', stop); write(d, 'data/config.json', conf('1.01.99')); }, /版番号.*1\.02\.00 → 1\.01\.99/],
    ['訂正・版番号なし', (d) => write(d, `${NME}/events.json`, '[1]\n'), /版番号/],
    ['since の削除', (d) => { write(d, 'js/groups.js', GROUPS_BEFORE); up(d); }, /「not-equal-me」の since（初めて公開した版）は、消す・変えることができません/],
    ['since の変更', (d) => { write(d, 'js/groups.js', GROUPS_NOW.replace('prefix:"nme-",published:true,since:"1.02.00"', 'prefix:"nme-",published:true,since:"1.02.01"')); up(d); }, /1\.02\.00 → 1\.02\.01/],
    ['一覧の削除', (d) => { fs.rmSync(path.join(d, `${NME}/events.json`)); up(d); }, /一覧のファイルは、消したり/],
    ['2グループの訂正', (d) => { write(d, `${NME}/members.json`, '[1]\n'); write(d, 'data/members.json', '[1]\n'); up(d); }, /2つ以上のグループの一覧の訂正/],
  ];
  for (const [label, change, pattern] of cases) {
    const r = checkGroups('after', change);
    assert.equal(r.code, 1, `${label}: ${r.out}`);
    assert.match(r.out, pattern, label);
  }
  // 定義を読めない形に変えたら、合格にせず止める
  const broken = checkGroups('after', (d) => write(d, 'js/groups.js', 'x\n'));
  assert.equal(broken.code, 2, broken.out);
});

test('pr-scope（P3-R2-M04）: 版番号は数字として比べ、同じ・減少を区別する。形が違えば止める', () => {
  for (const [a, b, sign] of /** @type {[string, string, number][]} */ ([['1.02.01', '1.02.00', 1], ['1.02.00', '1.02.01', -1], ['1.02.00', '1.02.00', 0], ['10.00.00', '9.99.99', 1], ['1.10.00', '1.09.99', 1], ['1.01.99', '1.02.00', -1]])) assert.equal(Math.sign(compareVersions(a, b)), sign, `${a} と ${b}`);
  for (const bad of ['1.2.0', '1.02', '', 'undefined', '1.02.00-rc', '1.02.00\n']) assert.throws(() => compareVersions(bad, '1.02.00'), /版番号を読めません/, bad);
  const unreadable = checkGroups('after', (d) => { write(d, `${NME}/members.json`, '[1]\n'); write(d, 'data/config.json', '{}'); });
  assert.equal(unreadable.code, 2, unreadable.out);
});

test('pr-scope（P3-R2-F1-L03）: コードだけの PR でも、版番号を小さくしたら止める。同じ・増える・触らないは合格。読めなければ止める', () => {
  const run = (/** @type {string} */ body) => checkGroups('after', (d) => { write(d, 'js/app.js', 'x\n'); write(d, 'data/config.json', body); });
  const lower = run(conf('1.00.99')); assert.equal(lower.code, 1, lower.out); assert.match(lower.out, /今の main より小さくなっています/);
  const higher = run(conf('9.00.00')); assert.equal(higher.code, 0, higher.out); assert.match(higher.out, /種類: 対象外/);
  assert.equal(run('{"version":"1.3"}').code, 2);
});
