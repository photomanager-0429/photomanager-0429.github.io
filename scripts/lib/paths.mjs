// @ts-check
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** リポジトリのルート（scripts/lib/ の2階層上）。 */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * 対象ルートの決定。--root <dir> > 環境変数 PM_ROOT > リポジトリルート。
 * @param {string[]} argv
 */
export function resolveRoot(argv = process.argv.slice(2)) {
  const index = argv.indexOf('--root');
  const fromArg = index >= 0 ? argv[index + 1] : undefined;
  return path.resolve(fromArg || process.env.PM_ROOT || REPO_ROOT);
}

/** @param {string} root @param {string} rel */
export function readText(root, rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

/** @param {string} root @param {string} rel */
export function exists(root, rel) {
  return fs.existsSync(path.join(root, rel));
}

/**
 * 終了コード付きで報告を出力する共通処理。
 * @param {string} title
 * @param {{errors: string[], warnings: string[]}} result
 * @param {string[]} [info]
 */
export function report(title, result, info = []) {
  for (const line of info) console.log(line);
  for (const message of result.warnings) console.log(`WARN  ${message}`);
  for (const message of result.errors) console.log(`ERROR ${message}`);
  console.log(`${result.errors.length ? 'FAIL' : 'OK'}    ${title}: エラー${result.errors.length}件・警告${result.warnings.length}件`);
  return result.errors.length ? 1 : 0;
}
