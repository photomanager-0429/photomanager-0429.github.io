// @ts-check
/**
 * 公開用ファイルだけを dist/ に集める（許可リスト方式・加工なし）。
 *   node scripts/build-dist.mjs [--root <dir>] [--out <dir>]
 *
 * 方針:
 *  - 圧縮・変換はしない。公開ファイルはソースとバイト単位で同一（CSPのインラインハッシュ、
 *    Service Worker のキャッシュ、?v= の整合性は、ファイルのバイト列に依存するため）。
 *  - 許可リストに無いファイルが公開ディレクトリ（css/js/data/icons）に混ざっていたら失敗させる。
 *  - 出力: dist/（公開物）と build/dist-manifest.json（ファイル一覧とSHA-256。公開物には含めない）。
 *
 * 現在の GitHub Pages は「リポジトリのルート」を配信している（SECURITY/GITHUB_SECURITY_SETUP 参照）。
 * dist/ をそのまま配信する切り替えは Phase 0 では行わない（docs/CI.md の「公開方式」を参照）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { resolveRoot } from './lib/paths.mjs';

/** 単体で公開するファイル。 */
export const PUBLIC_FILES = [
  'index.html',
  'manifest.webmanifest',
  'service-worker.js',
  'tools/add-event.html',
  'tools/add-event.js',
];
/** ディレクトリごと公開するもの（許可する拡張子つき）。 */
export const PUBLIC_DIRS = {
  css: ['.css'],
  js: ['.js'],
  data: ['.json'],
  icons: ['.png'],
  fonts: ['.woff2', '.txt'],
};
const FORBIDDEN_SEGMENTS = ['node_modules', '.github', '.git', 'tests', 'scripts', 'docs', 'build', 'dist'];

/** @param {string} file */
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * @param {string} dir
 * @returns {string[]} dir 配下のファイル（dir からの相対パス・/ 区切り）
 */
function walk(dir) {
  /** @type {string[]} */ const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full).map((rel) => `${entry.name}/${rel}`));
    else if (entry.isFile()) out.push(entry.name);
    else throw new Error(`特殊ファイル（シンボリックリンク等）は公開できません: ${full}`);
  }
  return out;
}

/**
 * 公開対象ファイルの収集（検証つき）。
 * @param {string} root
 * @returns {{errors: string[], files: string[]}} files は / 区切りの相対パス（ソート済み）
 */
export function collectPublicFiles(root) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const files = [];
  for (const rel of PUBLIC_FILES) {
    if (!fs.existsSync(path.join(root, rel))) errors.push(`公開ファイルがありません: ${rel}`);
    else files.push(rel);
  }
  for (const [dir, extensions] of Object.entries(PUBLIC_DIRS)) {
    const base = path.join(root, dir);
    if (!fs.existsSync(base)) {
      errors.push(`公開ディレクトリがありません: ${dir}/`);
      continue;
    }
    for (const rel of walk(base)) {
      const ext = path.extname(rel).toLowerCase();
      if (!extensions.includes(ext)) errors.push(`${dir}/${rel} は許可されていない拡張子です（許可: ${extensions.join(', ')}）`);
      else files.push(`${dir}/${rel}`);
    }
  }
  for (const rel of files) {
    const segments = rel.split('/');
    if (segments.some((segment) => FORBIDDEN_SEGMENTS.includes(segment))) errors.push(`公開してはいけない場所のファイルです: ${rel}`);
  }
  files.sort();
  return { errors, files };
}

/**
 * @param {{root: string, out: string, manifestPath?: string}} options
 */
export function buildDist({ root, out, manifestPath }) {
  const collected = collectPublicFiles(root);
  /** @type {string[]} */ const errors = [...collected.errors];
  const files = collected.files;
  if (errors.length) return { ok: false, errors, files: [], manifest: null };

  fs.rmSync(out, { recursive: true, force: true });
  /** @type {{path: string, sha256: string, bytes: number}[]} */ const manifest = [];
  for (const rel of files) {
    const from = path.join(root, rel);
    const to = path.join(out, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    const sourceHash = sha256(from);
    const distHash = sha256(to);
    if (sourceHash !== distHash) errors.push(`コピー後のハッシュが一致しません: ${rel}`);
    manifest.push({ path: rel, sha256: distHash, bytes: fs.statSync(to).size });
  }
  // dist の中身が許可リストと完全に一致すること（余計なファイルが無いこと）
  const actual = walk(out).sort();
  if (JSON.stringify(actual) !== JSON.stringify(files)) errors.push('dist/ のファイル一覧が許可リストと一致しません');

  if (manifestPath) {
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, `${JSON.stringify({ generatedBy: 'scripts/build-dist.mjs', files: manifest }, null, 2)}\n`);
  }
  return { ok: errors.length === 0, errors, files, manifest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const root = resolveRoot(argv);
  const outIndex = argv.indexOf('--out');
  const out = path.resolve(outIndex >= 0 ? argv[outIndex + 1] : path.join(root, 'dist'));
  const result = buildDist({ root, out, manifestPath: path.join(root, 'build', 'dist-manifest.json') });
  for (const message of result.errors) console.log(`ERROR ${message}`);
  if (result.ok) {
    const total = result.manifest?.reduce((sum, item) => sum + item.bytes, 0) ?? 0;
    console.log(`OK    dist を作成しました: ${result.files.length}ファイル・${total}バイト → ${path.relative(process.cwd(), out) || '.'}`);
    console.log('      一覧とSHA-256: build/dist-manifest.json');
  } else {
    process.exitCode = 1;
  }
}
