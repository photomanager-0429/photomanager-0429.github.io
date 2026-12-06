// @ts-check
/**
 * 公開直前の dist/ を検証する（公開ワークフローで、テスト後・アップロード直前に実行）。
 *   node scripts/verify-dist.mjs [--root <dir>] [--dist <dir>]
 *
 * 確認すること:
 *  1. dist/ のファイル一覧が公開の許可リスト（build-dist の対象）と完全に一致する（余計なファイル・欠落が無い）
 *  2. dist/ の各ファイルが、ソースの同じファイルとバイト単位で同一（テスト中や途中の手順で書き換わっていない）
 *  3. dist/ のアプリ本体がランタイム基準と同一（verify-runtime と同じ規則。追加データは存在のみ）
 *  4. dist/ のマスター・追加データが検査に通る（validate-master-data と同じ規則）
 * テストで検証した dist そのものを配信するための確認（M-06）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, resolveRoot, report } from './lib/paths.mjs';
import { collectPublicFiles } from './build-dist.mjs';
import { verifyRuntime } from './verify-runtime.mjs';
import { validateMasterData, readBaseline } from './lib/master-data.mjs';

const sha256 = (/** @type {string} */ file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** @param {string} dir @param {string} [prefix] @returns {string[]} */
function walk(dir, prefix = '') {
  /** @type {string[]} */ const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(path.join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out;
}

/** @param {string} root @param {string} dist */
export function verifyDist(root, dist) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  if (!fs.existsSync(dist)) return { errors: [`dist がありません: ${dist}`], warnings, checked: 0 };
  const expected = collectPublicFiles(root);
  errors.push(...expected.errors);
  const actual = walk(dist).sort();
  const want = new Set(expected.files);
  for (const rel of actual) if (!want.has(rel)) errors.push(`dist に許可リスト外のファイルがあります: ${rel}`);
  for (const rel of expected.files) {
    if (!actual.includes(rel)) errors.push(`dist にファイルがありません: ${rel}`);
    else if (sha256(path.join(root, rel)) !== sha256(path.join(dist, rel))) errors.push(`dist のファイルがソースと異なります（途中で書き換わった）: ${rel}`);
  }
  if (errors.length) return { errors, warnings, checked: actual.length }; // 構成が違う時点で失敗（以下の検査は前提が崩れる）
  try {
    const runtime = verifyRuntime(dist);
    errors.push(...runtime.errors.map((m) => `dist: ${m}`));
    const master = validateMasterData(dist, { baseline: readBaseline(dist, path.join(REPO_ROOT, 'tests', 'fixtures', 'master-baseline.json')) });
    errors.push(...master.errors.map((m) => `dist: ${m}`));
  } catch (error) {
    errors.push(`dist の検査中に異常が発生しました（失敗扱い）: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
  }
  return { errors, warnings, checked: actual.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const root = resolveRoot(argv);
  const distIndex = argv.indexOf('--dist');
  const dist = path.resolve(distIndex >= 0 ? argv[distIndex + 1] : path.join(root, 'dist'));
  const result = verifyDist(root, dist);
  process.exitCode = report('公開直前の dist 検証', result, [`照合したファイル: ${result.checked}`]);
}
