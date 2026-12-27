// @ts-check
/**
 * 基準ファイルの更新記録の検査（Phase 1A-7。docs/phase0/RESIDUAL_RISKS.md R-11）。
 *   node scripts/check-baselines.mjs [--root <dir>]
 *
 * 基準ファイル（tests/fixtures/ の6つ）を更新すると、検査はその変更を「正しい状態」として受け入れる。
 * つまり、基準の更新は変更の承認にあたる。そこで、更新のたびに docs/baseline-changes.json に
 * 日付・版・理由と、更新後の SHA-256 を書くことを必須にする。記録と一致しない基準（記録のない更新）は失敗にする。
 *
 * 理由の記載は必要条件にすぎない。変更が妥当かどうかは、監査で別に確かめる。
 * 終了コード: 0=問題なし / 1=記録の不備・記録のない更新 / 2=実行できない
 * Node 標準機能のみを使う。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveRoot, report, EXIT } from './lib/paths.mjs';

const LABEL = '基準更新の記録';
export const RECORD_FILE = 'docs/baseline-changes.json';
/** 記録の対象（更新すると検査の合格基準が変わるファイル） */
export const TRACKED = Object.freeze([
  'tests/fixtures/runtime-baseline.json',
  'tests/fixtures/master-baseline.json',
  'tests/fixtures/master-baseline.not-equal-me.json',
  'tests/fixtures/master-baseline.nearly-equal-joy.json',
  'tests/fixtures/security-baseline.json',
  'tests/fixtures/typecheck-baseline.json',
]);
const MIN_REASON = 10;

/** @param {string} file */
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * @param {string} root
 * @returns {{errors: string[], warnings: string[], info: string[]}}
 */
export function checkBaselines(root) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  /** @type {string[]} */ const info = [];
  const recordPath = path.join(root, RECORD_FILE);
  if (!fs.existsSync(recordPath)) {
    errors.push(`${LABEL}: ${RECORD_FILE} がありません`);
    return { errors, warnings, info };
  }
  /** @type {any} */ let record;
  try {
    record = JSON.parse(fs.readFileSync(recordPath, 'utf8'));
  } catch (error) {
    errors.push(`${LABEL}: ${RECORD_FILE} を JSON として読めません（${error instanceof Error ? error.message : String(error)}）`);
    return { errors, warnings, info };
  }
  if (!record || typeof record !== 'object' || !Array.isArray(record.changes) || record.changes.length === 0) {
    errors.push(`${LABEL}: ${RECORD_FILE} に changes の配列（1件以上）がありません`);
    return { errors, warnings, info };
  }

  /** @type {Map<string, {hash: string, where: string}>} 基準ファイル → 最後に記録された値 */
  const latest = new Map();
  record.changes.forEach((/** @type {any} */ c, /** @type {number} */ i) => {
    const where = `${i + 1} 件目`;
    if (!c || typeof c !== 'object') { errors.push(`${LABEL}: ${where}がオブジェクトではありません`); return; }
    if (typeof c.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(c.date)) errors.push(`${LABEL}: ${where}の date が YYYY-MM-DD ではありません`);
    if (typeof c.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(c.version)) errors.push(`${LABEL}: ${where}の version が「1.01.15」の形ではありません`);
    if (typeof c.reason !== 'string' || c.reason.trim().length < MIN_REASON) errors.push(`${LABEL}: ${where}の reason（理由・${MIN_REASON}文字以上）がありません`);
    if (!c.files || typeof c.files !== 'object' || Array.isArray(c.files) || Object.keys(c.files).length === 0) {
      errors.push(`${LABEL}: ${where}に files（基準ファイルと SHA-256 の組）がありません`);
      return;
    }
    for (const [file, hash] of Object.entries(c.files)) {
      if (!TRACKED.includes(file)) { errors.push(`${LABEL}: ${where}の「${file}」は記録の対象外です（対象: ${TRACKED.join('・')}）`); continue; }
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) { errors.push(`${LABEL}: ${where}の「${file}」の SHA-256 が不正です（小文字の16進64文字）`); continue; }
      latest.set(file, { hash, where: `${where}（${c.date}・${c.version}）` });
    }
  });

  for (const file of TRACKED) {
    const abs = path.join(root, file);
    if (!fs.existsSync(abs)) { errors.push(`${LABEL}: 基準ファイル ${file} がありません`); continue; }
    const now = sha256(abs);
    const last = latest.get(file);
    if (!last) {
      errors.push(`${LABEL}: ${file} の記録がありません。${RECORD_FILE} に日付・版・理由と SHA-256（${now}）を追記してください`);
      continue;
    }
    if (last.hash !== now) {
      errors.push(`${LABEL}: ${file} が最後の記録（${last.where}）と一致しません。基準を更新したなら、${RECORD_FILE} に日付・版・理由と、新しい SHA-256（${now}）を追記してください。更新していないなら、基準ファイルが意図せず変わっています`);
      continue;
    }
    info.push(`${file}: 記録と一致（${last.where}）`);
  }
  return { errors, warnings, info };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = checkBaselines(resolveRoot());
    process.exitCode = report(LABEL, result, result.info);
  } catch (error) {
    console.error(`ENV   ${LABEL}の検査を実行できません: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(EXIT.ENV);
  }
}
