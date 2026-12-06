// @ts-check
// 基準更新の記録の検査（scripts/check-baselines.mjs・Phase 1A-7）の試験。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { REPO_ROOT } from '../../scripts/lib/paths.mjs';
import { TRACKED, RECORD_FILE } from '../../scripts/check-baselines.mjs';

const SCRIPT = path.join(REPO_ROOT, 'scripts', 'check-baselines.mjs');

/**
 * 基準ファイルと、試験用の記録（1 件・2026-01-01・1.00.00）だけを持つ一時ディレクトリ。
 * リポジトリの実際の記録は使わない（基準を更新して記録が増えても、この試験は変わらない。第三者監査 P1-M04）。
 */
function tree() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-base-'));
  /** @type {Record<string, string>} */ const files = {};
  for (const rel of TRACKED) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, rel), path.join(dir, rel));
    files[rel] = hashOf(path.join(dir, rel));
  }
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, RECORD_FILE), JSON.stringify({ changes: [{ date: '2026-01-01', version: '1.00.00', reason: '試験用の起点の記録です', files }] }, null, 2));
  return dir;
}

/** @param {string} dir @returns {Promise<{code: number, out: string}>} */
function run(dir) {
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, '--root', dir], { timeout: 30000 }, (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` }));
  });
}

/** @param {string} dir @param {(record: any) => void} change */
function editRecord(dir, change) {
  const file = path.join(dir, RECORD_FILE);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  change(record);
  fs.writeFileSync(file, JSON.stringify(record, null, 2));
}

const hashOf = (/** @type {string} */ file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const RUNTIME = 'tests/fixtures/runtime-baseline.json';

test('baselines: 現在のリポジトリは、4つの基準ファイルがすべて記録と一致する', async () => {
  const r = await run(REPO_ROOT);
  assert.equal(r.code, 0, r.out);
  for (const file of TRACKED) assert.ok(r.out.includes(`${file}: 記録と一致`), r.out); // 文字列の一致で確かめる（正規表現を組み立てない）
});

test('baselines: 記録を足さずに基準ファイルを更新すると失敗し、新しい SHA-256 を示す', async () => {
  const dir = tree();
  try {
    fs.appendFileSync(path.join(dir, RUNTIME), '\n');
    const r = await run(dir);
    assert.equal(r.code, 1, r.out);
    assert.ok(r.out.includes(`${RUNTIME} が最後の記録（1 件目（`), r.out);
    assert.match(r.out, /が最後の記録（1 件目（2026-01-01・1\.00\.00））と一致しません/);
    assert.ok(r.out.includes(hashOf(path.join(dir, RUNTIME))), '新しい SHA-256 を示していない');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('baselines: 理由つきの記録を末尾に足せば通る（最後の記録で判定する）', async () => {
  const dir = tree();
  try {
    fs.appendFileSync(path.join(dir, RUNTIME), '\n');
    const hash = hashOf(path.join(dir, RUNTIME));
    editRecord(dir, (rec) => rec.changes.push({ date: '2026-12-20', version: '1.01.15', reason: 'KI-004 の修正でアプリ本体を変更したため', files: { [RUNTIME]: hash } }));
    const r = await run(dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /記録と一致（2 件目（2026-12-20・1\.01\.15））/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('baselines: 記録の形式の誤り（理由が短い・日付・版・ハッシュ・対象外のファイル・files なし）は失敗にする', async () => {
  const good = (/** @type {string} */ dir) => ({ date: '2026-12-20', version: '1.01.15', reason: 'KI-004 の修正でアプリ本体を変更したため', files: { [RUNTIME]: hashOf(path.join(dir, RUNTIME)) } });
  const cases = /** @type {[(dir: string) => any, RegExp][]} */ ([
    [(dir) => ({ ...good(dir), reason: '修正' }), /reason（理由・10文字以上）がありません/],
    [(dir) => ({ ...good(dir), date: '2026/12/20' }), /date が YYYY-MM-DD ではありません/],
    [(dir) => ({ ...good(dir), version: 'v1.01.15' }), /version が「1\.01\.15」の形ではありません/],
    [(dir) => ({ ...good(dir), files: { [RUNTIME]: hashOf(path.join(dir, RUNTIME)).toUpperCase() } }), /SHA-256 が不正です/],
    [(dir) => ({ ...good(dir), files: { 'data/events.json': 'a'.repeat(64) } }), /「data\/events\.json」は記録の対象外です/],
    [(dir) => ({ ...good(dir), files: {} }), /files（基準ファイルと SHA-256 の組）がありません/],
  ]);
  for (const [entry, pattern] of cases) {
    const dir = tree();
    try {
      editRecord(dir, (rec) => rec.changes.push(entry(dir)));
      const r = await run(dir);
      assert.equal(r.code, 1, `${pattern}: ${r.out}`);
      assert.match(r.out, pattern);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('baselines: 記録ファイルが無い・壊れている・空なら失敗にする', async () => {
  for (const [content, pattern] of /** @type {[string | null, RegExp][]} */ ([[null, /がありません/], ['{ "changes": [', /JSON として読めません/], ['{ "changes": [] }', /changes の配列（1件以上）がありません/]])) {
    const dir = tree();
    try {
      const file = path.join(dir, RECORD_FILE);
      if (content === null) fs.rmSync(file); else fs.writeFileSync(file, content);
      const r = await run(dir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, pattern);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('baselines: 一度も記録されていない基準ファイルは失敗にする', async () => {
  const dir = tree();
  try {
    editRecord(dir, (rec) => { delete rec.changes[0].files['tests/fixtures/typecheck-baseline.json']; });
    const r = await run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /typecheck-baseline\.json の記録がありません/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
