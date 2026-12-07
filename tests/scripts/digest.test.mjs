// @ts-check
// 公開物の要約（scripts/dist-digest.mjs・Phase 1A-4）の試験。一時ディレクトリの dist/ を使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { REPO_ROOT } from '../../scripts/lib/paths.mjs';
import { digestDist } from '../../scripts/dist-digest.mjs';

const SCRIPT = path.join(REPO_ROOT, 'scripts', 'dist-digest.mjs');

/** @param {Record<string, string>} files @returns {string} 作業ディレクトリ（その下に dist/） */
function makeRoot(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-digest-'));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(root, 'dist', rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  }
  return root;
}
const BASE = { 'index.html': '<!doctype html>', 'js/app.js': 'app', 'data/events.json': '{}' };
const digestOf = (/** @type {Record<string, string>} */ files) => digestDist(path.join(makeRoot(files), 'dist')).digest;

/**
 * @param {string} root @param {string[]} args @param {Record<string, string|undefined>} [extra]
 * @returns {Promise<{code: number, out: string}>}
 */
function run(root, args, extra = {}) {
  /** @type {Record<string, string>} */ const env = { ...process.env };
  delete env.GITHUB_OUTPUT; delete env.PM_EXPECTED_DIGEST;
  for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete env[k]; else env[k] = v; }
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, '--root', root, ...args], { env, timeout: 30000 }, (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` }));
  });
}

test('digest: 同じ中身なら同じ要約（作った順に依存しない）。中身・名前・数のどれが違っても要約が変わる', () => {
  const a = digestOf(BASE);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(digestOf({ 'data/events.json': '{}', 'js/app.js': 'app', 'index.html': '<!doctype html>' }), a);
  assert.notEqual(digestOf({ ...BASE, 'js/app.js': 'app2' }), a, '中身');
  assert.notEqual(digestOf({ 'index.html': '<!doctype html>', 'js/app2.js': 'app', 'data/events.json': '{}' }), a, '名前');
  assert.notEqual(digestOf({ 'index.html': '<!doctype html>', 'js/app.js': 'app', 'data/events.json': '{}', 'x.txt': '' }), a, '追加');
  assert.notEqual(digestOf({ 'index.html': '<!doctype html>', 'js/app.js': 'app' }), a, '削除');
  assert.notEqual(digestOf({ 'index.html': '<!doctype html>', 'app.js': 'app', 'data/events.json': '{}' }), a, '置き場所');
  const { lines } = digestDist(path.join(makeRoot(BASE), 'dist'));
  assert.deepEqual(lines.map((l) => l.slice(66)), ['data/events.json', 'index.html', 'js/app.js'], 'パスは / 区切り・名前順');
  // 走査の順（ディレクトリごと）ではなく、パス全体の順に並べる（a/ と a-b.txt で順が入れ替わる例）
  const walked = digestDist(path.join(makeRoot({ 'a/x.txt': '1', 'a-b.txt': '2' }), 'dist')).lines.map((l) => l.slice(66));
  assert.deepEqual(walked, ['a-b.txt', 'a/x.txt']);
});

test('digest: シンボリックリンク・空・dist なしは、終了コード 2 で止める', async () => {
  const withLink = makeRoot(BASE);
  fs.symlinkSync(path.join(withLink, 'dist', 'index.html'), path.join(withLink, 'dist', 'link.html'));
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-digest-'));
  fs.mkdirSync(path.join(empty, 'dist'));
  const none = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-digest-'));
  for (const [root, re] of /** @type {[string, RegExp][]} */ ([[withLink, /シンボリックリンク/], [empty, /空です/], [none, /ディレクトリがありません/]])) {
    const r = await run(root, []);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, re);
  }
});

test('digest --output: ジョブの出力に digest=… を追記する。出力先が無ければ 2', async () => {
  const root = makeRoot(BASE);
  const out = path.join(root, 'gh-output.txt');
  fs.writeFileSync(out, 'other=1\n');
  const r = await run(root, ['--output'], { GITHUB_OUTPUT: out });
  assert.equal(r.code, 0, r.out);
  assert.equal(fs.readFileSync(out, 'utf8'), `other=1\ndigest=${digestDist(path.join(root, 'dist')).digest}\n`);
  assert.equal((await run(root, ['--output'])).code, 2);
});

test('digest --expect: 一致なら 0、不一致なら 1、期待値が無い・不正なら 2', async () => {
  const root = makeRoot(BASE);
  const d = digestDist(path.join(root, 'dist')).digest;
  assert.equal((await run(root, ['--expect'], { PM_EXPECTED_DIGEST: d })).code, 0);
  const miss = await run(root, ['--expect'], { PM_EXPECTED_DIGEST: d.replace(/^./, (c) => (c === '0' ? '1' : '0')) });
  assert.equal(miss.code, 1, miss.out);
  assert.match(miss.out, /一致しません/);
  for (const bad of [undefined, '', 'abc', d.toUpperCase(), `${d}0`]) {
    const r = await run(root, ['--expect'], { PM_EXPECTED_DIGEST: bad });
    assert.equal(r.code, 2, `${bad}\n${r.out}`);
  }
});
