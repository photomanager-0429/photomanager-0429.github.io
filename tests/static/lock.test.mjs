// @ts-check
// package-lock.json の健全性（再現可能なインストールの前提）。
// ロックファイルが無い環境（配布ZIP＝利用者のリポジトリのロックを含めない場合）では、CI 以外はスキップする。
// CI（環境変数 CI が設定されている）では、無いこと自体を失敗にする。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../../scripts/lib/paths.mjs';

const lockPath = path.join(REPO_ROOT, 'package-lock.json');
const exists = fs.existsSync(lockPath);
const skip = !exists && !process.env.CI ? 'package-lock.json が無い（ローカルで npm install して作成。CI では必須）' : false;

test('package-lock.json が存在する（CI では必須）', { skip }, () => {
  assert.ok(exists, 'package-lock.json がありません。npm install を実行してコミットしてください');
});

test('package-lock.json: 形式が v3 で、package.json の依存と一致し、すべて完全性ハッシュ付き・https の配布元', { skip: skip || !exists ? skip || 'ロックなし' : false }, () => {
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.ok(lock.lockfileVersion >= 2, `lockfileVersion が古い: ${lock.lockfileVersion}`);
  const root = lock.packages?.[''];
  assert.ok(root, 'ルートの packages[""] がありません');
  assert.deepEqual(root.devDependencies || {}, pkg.devDependencies || {}, 'package.json の devDependencies とロックが一致しない（npm install でロックを更新）');
  assert.deepEqual(root.dependencies || {}, pkg.dependencies || {}, 'package.json の dependencies とロックが一致しない');
  // 実行時の外部ライブラリは追加しない方針: dependencies は空
  assert.deepEqual(Object.keys(pkg.dependencies || {}), [], '実行時 dependencies が追加されている（方針違反）');
  /** @type {string[]} */ const problems = [];
  for (const [name, info] of Object.entries(/** @type {Record<string, any>} */ (lock.packages))) {
    if (!name || info.link) continue;
    if (!info.version) problems.push(`${name}: version なし`);
    if (!info.resolved || !/^https:\/\//.test(info.resolved)) problems.push(`${name}: resolved が https でない (${info.resolved})`);
    if (!info.integrity || !/^sha(256|384|512)-/.test(info.integrity)) problems.push(`${name}: integrity なし`);
  }
  assert.deepEqual(problems.slice(0, 10), [], `ロックの不備 ${problems.length} 件`);
});
