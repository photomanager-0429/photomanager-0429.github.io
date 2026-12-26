// @ts-check
/**
 * 版数の一元管理。
 *   真実の源: data/config.json の "version"（例: 1.01.14）
 *   node scripts/version.mjs check [--root <dir>]       … 全箇所が一致しているか検査
 *   node scripts/version.mjs write <新版数> [--root <dir>] … 全箇所を一括更新（事前に check が通ること）
 *   node scripts/version.mjs print                      … 現在の版数
 *
 * 検査・更新の対象（アプリの挙動に関わる箇所のみ。履歴文・文書内の版数表記は対象外）:
 *   data/config.json / manifest.webmanifest / package.json（1.01.14 → 1.1.14）
 *   index.html・service-worker.js・js/bootstrap.js・js/app.js 内の ?v=<版数>
 *   service-worker.js の CACHE_NAME（…-public-v10114）
 *   index.html の TOP の版番号の初期表示（versionLabel。設定を読み込むまでの間と、読み込めなかった時に見える）
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveRoot, readText, report } from './lib/paths.mjs';

const VERSION_PATTERN = /^\d+\.\d{2}\.\d{2}$/;
const QUERY_FILES = ['index.html', 'service-worker.js', 'js/bootstrap.js', 'js/app.js'];
/** index.html が ?v= 付きで読み込むべき資源（取りこぼし検出用）。 */
const INDEX_RESOURCES = [
  'manifest.webmanifest',
  'icons/apple-touch-icon.png',
  'css/style.css',
  'js/rules.js',
  'js/storage.js',
  'js/backup.js',
  'js/image-safety.js',
  'js/app.js',
  'js/bootstrap.js',
];
const CACHE_NAME_PATTERN = /(equal-love-photo-manager-public-v)(\d+)/;
/** TOP の版番号の初期表示。 */
const STALE_LABEL = 'index.html の TOP の版番号の初期表示';
const LABEL_PATTERN = /(<div id="versionLabel"[^>]*>Ver )([^<]*)(<\/div>)/g;

/** @param {string} version */
export function cacheDigits(version) {
  return version.replace(/\./g, '');
}

/** @param {string} version 1.01.14 -> 1.1.14（semver は先頭ゼロを許さないため） */
export function semverOf(version) {
  return version.split('.').map((part) => String(Number(part))).join('.');
}

/** @param {string} root */
export function currentVersion(root) {
  const config = JSON.parse(readText(root, 'data/config.json'));
  return String(config.version);
}

/**
 * @param {string} root
 * @returns {{errors: string[], warnings: string[], version: string, info: string[]}}
 */
export function checkVersions(root) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  /** @type {string[]} */ const info = [];
  const version = currentVersion(root);
  if (!VERSION_PATTERN.test(version)) errors.push(`data/config.json の version が不正です: ${JSON.stringify(version)}`);
  info.push(`版数（data/config.json）: ${version}`);

  const manifest = JSON.parse(readText(root, 'manifest.webmanifest'));
  if (manifest.version !== version) errors.push(`manifest.webmanifest の version(${manifest.version}) が ${version} と不一致`);

  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (pkg.version !== semverOf(version)) errors.push(`package.json の version(${pkg.version}) が ${semverOf(version)} と不一致`);
  }

  for (const file of QUERY_FILES) {
    const text = readText(root, file);
    const found = [...text.matchAll(/\?v=([0-9][0-9.]*)/g)].map((match) => match[1]);
    const wrong = found.filter((value) => value !== version);
    info.push(`${file}: ?v= ${found.length}箇所`);
    if (wrong.length) errors.push(`${file} に ${version} 以外の ?v= があります: ${[...new Set(wrong)].join(', ')}`);
    if (!found.length) errors.push(`${file} に ?v= が1つもありません（想定外の構造変更）`);
  }

  const html = readText(root, 'index.html');
  for (const resource of INDEX_RESOURCES) {
    const expected = `./${resource}?v=${version}`;
    if (!html.includes(`"${expected}"`)) errors.push(`index.html が "${expected}" を参照していません`);
  }
  const labels = [...html.matchAll(LABEL_PATTERN)].map((match) => match[2]);
  if (labels.length !== 1) errors.push(`index.html の TOP の版番号の初期表示（versionLabel）が1つではありません（${labels.length}箇所。想定外の構造変更）`);
  else if (labels[0] !== version) errors.push(`${STALE_LABEL}(${labels[0]}) が ${version} と不一致`);

  const worker = readText(root, 'service-worker.js');
  const cacheMatch = worker.match(CACHE_NAME_PATTERN);
  if (!cacheMatch) errors.push('service-worker.js に CACHE_NAME が見つかりません');
  else if (cacheMatch[2] !== cacheDigits(version)) errors.push(`CACHE_NAME の版(${cacheMatch[2]}) が ${cacheDigits(version)} と不一致`);

  const bootstrap = readText(root, 'js/bootstrap.js');
  if (!bootstrap.includes(`./service-worker.js?v=${version}`)) errors.push('js/bootstrap.js が service-worker.js?v=<版数> を登録していません');

  // 内容の確認が必要な項目（自動更新できないため警告）
  const app = readText(root, 'js/app.js');
  if (!app.includes(`Ver${version}`)) warnings.push(`js/app.js のバージョン情報に「Ver${version}」の更新履歴がありません（手動で追記が必要）`);
  const config = JSON.parse(readText(root, 'data/config.json'));
  if (typeof config.releaseDate === 'string' && fs.existsSync(path.join(root, 'CHANGELOG.md'))) {
    const dates = [...readText(root, 'CHANGELOG.md').matchAll(/\b(20\d{2}-\d{2}-\d{2})\b/g)].map((match) => match[1]).sort();
    const latest = dates[dates.length - 1];
    if (latest && config.releaseDate < latest) warnings.push(`data/config.json の releaseDate(${config.releaseDate}) が CHANGELOG の最新日付(${latest}) より古い（手動で確認）`);
  }
  return { errors, warnings, version, info };
}

/**
 * @param {string} root
 * @param {string} next
 * @returns {string[]} 更新したファイル
 */
export function writeVersion(root, next) {
  if (!VERSION_PATTERN.test(next)) throw new Error(`版数の形式が不正です（例: 1.01.15）: ${next}`);
  const before = checkVersions(root);
  // 初期表示の古い番号は、この更新で必ず直る。Ver.1.01.15 以前の内容へのロールバック（docs/ROLLBACK.md）を止めないため、ここでは問題にしない
  const blocking = before.errors.filter((message) => !message.startsWith(`${STALE_LABEL}(`));
  if (blocking.length) throw new Error(`更新前の整合性エラーを先に解消してください:\n${blocking.join('\n')}`);
  const previous = before.version;
  if (previous === next) return [];
  /** @type {string[]} */ const changed = [];
  /** @param {string} file @param {(text: string) => string} transform */
  const update = (file, transform) => {
    const full = path.join(root, file);
    const text = fs.readFileSync(full, 'utf8');
    const out = transform(text);
    if (out !== text) {
      fs.writeFileSync(full, out);
      if (!changed.includes(file)) changed.push(file);
    }
  };
  update('data/config.json', (text) => text.replace(/("version"\s*:\s*")[^"]+(")/, `$1${next}$2`));
  update('manifest.webmanifest', (text) => text.replace(/("version"\s*:\s*")[^"]+(")/, `$1${next}$2`));
  if (fs.existsSync(path.join(root, 'package.json'))) {
    update('package.json', (text) => text.replace(/("version"\s*:\s*")[^"]+(")/, `$1${semverOf(next)}$2`));
  }
  for (const file of QUERY_FILES) update(file, (text) => text.replaceAll(`?v=${previous}`, `?v=${next}`));
  update('index.html', (text) => text.replace(LABEL_PATTERN, `$1${next}$3`));
  update('service-worker.js', (text) => text.replace(CACHE_NAME_PATTERN, `$1${cacheDigits(next)}`));
  const after = checkVersions(root);
  if (after.errors.length) throw new Error(`更新後に不整合が残りました:\n${after.errors.join('\n')}`);
  return changed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const root = resolveRoot(argv);
  const command = argv[0];
  if (command === 'print') {
    console.log(currentVersion(root));
  } else if (command === 'write') {
    const next = argv[1];
    try {
      const changed = writeVersion(root, String(next));
      console.log(changed.length ? `更新しました: ${changed.join(', ')}` : '版数は変わりません');
      console.log('注意: js/app.js のバージョン情報（更新履歴）と CHANGELOG.md・data/config.json の releaseDate は手動で更新してください。');
    } catch (error) {
      console.error(`ERROR ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    }
  } else {
    const result = checkVersions(root);
    process.exitCode = report('版数の整合性', result, result.info);
  }
}
