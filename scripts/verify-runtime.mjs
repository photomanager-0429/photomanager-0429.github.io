// @ts-check
/**
 * ランタイム（公開ファイル）の変更を検出する。
 *   node scripts/verify-runtime.mjs [--root <dir>] [--baseline <file>]
 *   node scripts/verify-runtime.mjs --update-baseline [--from <dir>]   … 基準を作り直す（意図した変更のときだけ）
 *
 * 基準は tests/fixtures/runtime-baseline.json（公開ファイルごとのSHA-256）。
 * Phase 0 の基準は「受領した Ver.1.01.14 RC の ZIP」から作成した。以後ランタイムを変更する
 * フェーズでは、この基準の更新が差分レビューに必ず現れる（変更が黙って混入しない）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, resolveRoot, report } from './lib/paths.mjs';
import { collectPublicFiles } from './build-dist.mjs';

export const DEFAULT_BASELINE = path.join(REPO_ROOT, 'tests', 'fixtures', 'runtime-baseline.json');

/**
 * 通常の運用で中身が変わる公開ファイル（iPhone の追加ツールで書き換える追加データ）。
 * バイト単位の比較はせず、存在だけを確認する。中身は master:validate（形式・既存IDの保護）が検査する。
 * アプリ本体（HTML・JS・CSS・Service Worker・マスター等）は従来どおりバイト単位で固定。
 */
export const CONTENT_MANAGED = Object.freeze(['data/events-add.json', 'data/not-equal-me/events-add.json', 'data/nearly-equal-joy/events-add.json']);

/** @param {string} file */
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * @param {string} root
 * @returns {{errors: string[], hashes: Record<string, string>}}
 */
export function hashRuntime(root) {
  const collected = collectPublicFiles(root);
  /** @type {Record<string, string>} */ const hashes = {};
  for (const rel of collected.files) hashes[rel] = sha256(path.join(root, rel));
  return { errors: collected.errors, hashes };
}

/**
 * @param {string} root
 * @param {string} baselinePath
 */
export function verifyRuntime(root, baselinePath = DEFAULT_BASELINE) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  const current = hashRuntime(root);
  errors.push(...current.errors);
  for (const [rel, hash] of Object.entries(baseline.files)) {
    if (!(rel in current.hashes)) errors.push(`基準にあるファイルがありません: ${rel}`);
    else if (CONTENT_MANAGED.includes(rel)) continue; // 中身は master:validate で検査
    else if (current.hashes[rel] !== hash) errors.push(`ランタイムファイルが基準と異なります: ${rel}`);
  }
  for (const rel of Object.keys(current.hashes)) {
    if (!(rel in baseline.files)) errors.push(`基準に無い公開ファイルが増えています: ${rel}`);
  }
  return { errors, warnings, checked: Object.keys(current.hashes).length, baselineSource: String(baseline.generatedFrom || '') };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const baselineIndex = argv.indexOf('--baseline');
  const baselinePath = path.resolve(baselineIndex >= 0 ? argv[baselineIndex + 1] : DEFAULT_BASELINE);
  if (argv.includes('--update-baseline')) {
    const fromIndex = argv.indexOf('--from');
    const from = path.resolve(fromIndex >= 0 ? argv[fromIndex + 1] : resolveRoot(argv));
    const hashed = hashRuntime(from);
    if (hashed.errors.length) {
      for (const message of hashed.errors) console.log(`ERROR ${message}`);
      process.exit(1);
    }
    const sourceLabel = fromIndex >= 0 ? 'PhotoManager_v1_01_14_RC_security.zip（受領した原本）' : path.basename(from);
    fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
    fs.writeFileSync(baselinePath, `${JSON.stringify({ generatedFrom: sourceLabel, note: 'ランタイム（公開）ファイルのSHA-256。意図したランタイム変更のときだけ更新する。', files: hashed.hashes }, null, 2)}\n`);
    console.log(`基準を更新しました: ${Object.keys(hashed.hashes).length}ファイル（${sourceLabel}）→ ${path.relative(process.cwd(), baselinePath)}`);
  } else {
    const result = verifyRuntime(resolveRoot(argv), baselinePath);
    process.exitCode = report('ランタイムが基準と同一', result, [`基準の出所: ${result.baselineSource}`, `照合したファイル: ${result.checked}（うち ${CONTENT_MANAGED.join('・')} は存在のみ確認。中身は master:validate が検査）`]);
  }
}
