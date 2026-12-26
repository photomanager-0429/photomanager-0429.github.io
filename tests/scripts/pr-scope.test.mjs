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
import { ADDITIONS, ADDITION_FILES, MASTER, checkScope, parseRawDiff } from '../../scripts/check-pr-scope.mjs';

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
