// @ts-check
/**
 * リポジトリ全体の一覧と照合（Phase 1 第3回。第2回のインシデント「アップロードの取りこぼし」の再発防止）。
 *
 *   node scripts/repo-manifest.mjs <元> [--list] [--out <ファイル>] [--no-strip]
 *   node scripts/repo-manifest.mjs --compare <期待> <実際> [--no-strip]
 *
 * <元>・<期待>・<実際> には、次のどれでも渡せる。
 *   - ディレクトリ（作業中のリポジトリ）。手元だけのフォルダ（LOCAL_ONLY）は除く。.gitignore は使わない
 *     （リポジトリには *.log も入っているため。除くものは明示した一覧だけ）。
 *   - ZIP（GitHub の Download ZIP・納品の全体 ZIP）。全ファイルの先頭が同じ1つのフォルダなら、そのフォルダを取り除く
 *     （--no-strip で取り除かない）。展開せずにメモリ上で読む（scripts/lib/zip-read.mjs）。
 *   - 一覧ファイル（sha256sum の形「<SHA-256>  <パス>」。--out で作ったもの・docs/phase0/SHA256SUMS.txt）。
 *
 * 一覧を作るとき: 全ファイルの SHA-256 一覧・その要約（一覧の SHA-256）・git のツリー番号を出す。
 *   git のツリー番号は、git がコミットの中身全体（全パス・全内容・実行権限）から作る番号と同じ計算で、
 *   GitHub の API（/repos/<owner>/<repo>/commits/<番号>）の tree.sha と比べられる。一覧ファイルからは計算できない。
 * 照合するとき: 不足・余分・内容の不一致・実行権限の違い・重複したパス・大文字小文字だけが違うパス・
 *   ファイルとフォルダの名前の衝突を、それぞれ報告する。
 *
 * 終了コード: 0=一致（問題なし） / 1=違いを見つけた / 2=実行できない（読めない・形式が不正・危険なパス）
 * Node 標準機能のみを使う。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { EXIT } from './lib/paths.mjs';
import { readZip, unsafePathReason, ZipReadError } from './lib/zip-read.mjs';

export class ManifestError extends Error {}

/** ディレクトリを読むときに除く、手元だけのフォルダ（ルート直下の名前）。 */
export const LOCAL_ONLY = Object.freeze(['.git', 'node_modules', 'dist', 'build', '.scratch', 'test-results', 'playwright-report']);

/**
 * @typedef {{path: string, sha256: string, size: number|null, exec: boolean|null, blob: string|null}} Entry
 * @typedef {{label: string, kind: 'dir'|'zip'|'list', entries: Entry[], notes: string[], directories?: string[]}} Source
 * @typedef {{
 *   source: Source, byPath: Map<string, Entry>, duplicates: string[], caseCollisions: string[][],
 *   conflicts: string[], lines: string[], digest: string, treeId: string|null, treeNote: string, bytes: number|null
 * }} Analysis
 */

const sha256 = (/** @type {Buffer} */ data) => crypto.createHash('sha256').update(data).digest('hex');
const sha1 = (/** @type {Buffer} */ data) => crypto.createHash('sha1').update(data).digest('hex');
/** @param {Buffer} data */
export const gitBlobId = (data) => sha1(Buffer.concat([Buffer.from(`blob ${data.length}\0`), data]));
const byteOrder = (/** @type {string} */ a, /** @type {string} */ b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

/** @param {string} rel @param {Buffer} data @param {boolean} exec @returns {Entry} */
function entryOf(rel, data, exec) {
  return { path: rel, sha256: sha256(data), size: data.length, exec, blob: gitBlobId(data) };
}

/**
 * git のツリー番号（git write-tree と同じ計算）。パスは重複・衝突が無いこと（呼び出し側で確かめる）。
 * @param {Iterable<{path: string, blob: string, exec: boolean}>} files
 * @returns {string}
 */
export function gitTreeId(files) {
  /** @typedef {{tree: Map<string, Node>} | {blob: string, exec: boolean}} Node */
  /** @type {Map<string, Node>} */ const root = new Map();
  for (const file of files) {
    const parts = file.path.split('/');
    let node = root;
    for (const part of parts.slice(0, -1)) {
      let child = node.get(part);
      if (!child) { child = { tree: new Map() }; node.set(part, child); }
      if (!('tree' in child)) throw new ManifestError(`ファイルとフォルダが同じ名前です: ${file.path}`);
      node = child.tree;
    }
    const last = /** @type {string} */ (parts.at(-1));
    if (node.has(last)) throw new ManifestError(`パスが重複・衝突しています: ${file.path}`);
    node.set(last, { blob: file.blob, exec: file.exec });
  }
  /** @param {Map<string, Node>} tree @returns {string} */
  const hashTree = (tree) => {
    const items = [...tree].map(([name, node]) => ({ name, node, key: 'tree' in node ? `${name}/` : name }));
    items.sort((a, b) => byteOrder(a.key, b.key));
    const body = Buffer.concat(items.flatMap(({ name, node }) => {
      const mode = 'tree' in node ? '40000' : node.exec ? '100755' : '100644';
      const id = 'tree' in node ? hashTree(node.tree) : node.blob;
      return [Buffer.from(`${mode} ${name}\0`), Buffer.from(id, 'hex')];
    }));
    return sha1(Buffer.concat([Buffer.from(`tree ${body.length}\0`), body]));
  };
  return hashTree(root);
}

/** @param {string} dir @returns {Source} */
function loadDirectory(dir) {
  const root = path.resolve(dir);
  /** @type {Entry[]} */ const entries = [];
  /** @type {string[]} */ const skipped = [];
  /** @param {string} abs */
  const walk = (abs) => {
    for (const dirent of fs.readdirSync(abs, { withFileTypes: true })) {
      const full = path.join(abs, dirent.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (abs === root && LOCAL_ONLY.includes(dirent.name)) { skipped.push(`${dirent.name}/`); continue; }
      const reason = unsafePathReason(rel);
      if (reason) throw new ManifestError(`扱えない名前があります（${reason}）: ${rel}`);
      if (dirent.isSymbolicLink()) throw new ManifestError(`シンボリックリンクには対応していません: ${rel}`);
      if (dirent.isDirectory()) { walk(full); continue; }
      if (!dirent.isFile()) throw new ManifestError(`通常のファイルでないものがあります: ${rel}`);
      entries.push(entryOf(rel, fs.readFileSync(full), Boolean(fs.statSync(full).mode & 0o111)));
    }
  };
  walk(root);
  const notes = skipped.length ? [`除いた手元だけのフォルダ: ${skipped.sort().join(' ')}`] : [];
  return { label: `ディレクトリ ${root}`, kind: 'dir', entries, notes };
}

/** @param {string} file @param {boolean} strip @returns {Source} */
function loadZip(file, strip) {
  const { files, directories, comment } = readZip(file);
  /** @type {string[]} */ const notes = [];
  if (/^[0-9a-f]{40}$/.test(comment.trim())) notes.push(`ZIP のコメント（GitHub の Download ZIP ではコミット番号）: ${comment.trim()}`);
  let names = files.map((f) => f.name);
  let dirs = [...directories];
  if (strip && names.length && names.every((n) => n.includes('/'))) {
    const top = names[0].split('/')[0];
    // 先頭のフォルダを取り除くのは、全ファイルと全フォルダの項目が、同じ1つのフォルダの下（かそのフォルダ自身）にあるときだけ
    if (names.every((n) => n.split('/')[0] === top) && dirs.every((d) => d === top || d.startsWith(`${top}/`))) {
      names = names.map((n) => n.slice(top.length + 1));
      dirs = dirs.filter((d) => d !== top).map((d) => d.slice(top.length + 1));
      notes.push(`先頭のフォルダ「${top}/」を取り除きました`);
    }
  }
  if (dirs.length) notes.push(`フォルダの項目 ${dirs.length} 件は、中身を比べず、名前の衝突（ファイルと同じ名前・大文字小文字だけの違い）だけを確かめます`);
  return { label: `ZIP ${path.resolve(file)}`, kind: 'zip', entries: files.map((f, i) => entryOf(names[i], f.data, f.exec)), notes, directories: dirs };
}

/** @param {string} file @returns {Source} */
function loadList(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) {
    throw new ManifestError(`一覧ファイルを読めません: ${file}（${error instanceof Error ? error.message : String(error)}）`);
  }
  /** @type {Entry[]} */ const entries = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (line === '' || line.startsWith('#')) return;
    const m = /^([0-9a-f]{64}) [ *](?:\.\/)?(.+)$/.exec(line);
    if (!m) throw new ManifestError(`一覧ファイルの ${i + 1} 行目の形式が正しくありません: ${line.slice(0, 120)}`);
    const reason = unsafePathReason(m[2]);
    if (reason) throw new ManifestError(`一覧ファイルの ${i + 1} 行目のパスが扱えません（${reason}）: ${m[2]}`);
    entries.push({ path: m[2], sha256: m[1], size: null, exec: null, blob: null });
  });
  if (!entries.length) throw new ManifestError(`一覧ファイルにファイルが1件もありません: ${file}`);
  return { label: `一覧 ${path.resolve(file)}`, kind: 'list', entries, notes: ['一覧ファイルには実行権限と中身が無いので、実行権限は比べず、git のツリー番号も計算しません'] };
}

/**
 * @param {string} spec
 * @param {{strip?: boolean}} [options]
 * @returns {Source}
 */
export function loadSource(spec, options = {}) {
  const strip = options.strip ?? true;
  let stat;
  try { stat = fs.statSync(spec); } catch {
    throw new ManifestError(`見つかりません: ${spec}`);
  }
  try {
    if (stat.isDirectory()) return loadDirectory(spec);
    if (spec.toLowerCase().endsWith('.zip')) return loadZip(spec, strip);
    return loadList(spec);
  } catch (error) {
    if (error instanceof ZipReadError) throw new ManifestError(error.message);
    throw error;
  }
}

/** @param {Source} source @returns {Analysis} */
export function analyze(source) {
  /** @type {Map<string, Entry>} */ const byPath = new Map();
  /** @type {Map<string, number>} */ const counts = new Map();
  for (const entry of source.entries) {
    counts.set(entry.path, (counts.get(entry.path) ?? 0) + 1);
    if (!byPath.has(entry.path)) byPath.set(entry.path, entry);
  }
  const duplicates = [...counts].filter(([, c]) => c > 1).map(([p]) => p).sort(byteOrder);
  // 名前の一覧: ファイル・途中のフォルダ（ファイルのパスから分かるもの）・ZIP のフォルダの項目（空のものも）
  const explicitDirs = source.directories ?? [];
  /** @type {Set<string>} */ const dirNames = new Set(explicitDirs);
  /** @type {string[]} */ const conflicts = [];
  for (const p of [...byPath.keys(), ...explicitDirs]) {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join('/');
      dirNames.add(prefix);
      if (byPath.has(prefix)) conflicts.push(prefix);
    }
  }
  // 同じ名前のファイルとフォルダの項目（空のフォルダを含む。第三者監査 P1-R3-L01）
  for (const d of explicitDirs) if (byPath.has(d)) conflicts.push(d);
  // 大文字・小文字だけが違う名前は、途中のフォルダも含めて調べる（Foo/a.txt と foo/b.txt、Foo と foo/a.txt。P1-R3-L02）
  /** @type {Map<string, Set<string>>} */ const folded = new Map();
  for (const p of new Set([...byPath.keys(), ...dirNames])) {
    const key = p.normalize('NFC').toLowerCase();
    if (!folded.has(key)) folded.set(key, new Set());
    /** @type {Set<string>} */ (folded.get(key)).add(p);
  }
  const caseCollisions = [...folded.values()].filter((s) => s.size > 1).map((s) => [...s].sort(byteOrder)).sort((a, b) => byteOrder(a[0], b[0]));
  const lines = [...byPath.values()].sort((a, b) => byteOrder(a.path, b.path)).map((e) => `${e.sha256}  ${e.path}`);
  const digest = sha256(Buffer.from(`${lines.join('\n')}\n`));
  let treeId = null;
  let treeNote = '';
  if (source.kind === 'list') treeNote = '一覧ファイルからは計算できません';
  else if (duplicates.length || conflicts.length) treeNote = '重複・衝突があるので計算できません';
  else treeId = gitTreeId([...byPath.values()].map((e) => ({ path: e.path, blob: /** @type {string} */ (e.blob), exec: Boolean(e.exec) })));
  const bytes = source.kind === 'list' ? null : source.entries.reduce((sum, e) => sum + (e.size ?? 0), 0);
  return { source, byPath, duplicates, caseCollisions, conflicts: [...new Set(conflicts)].sort(byteOrder), lines, digest, treeId, treeNote, bytes };
}

/**
 * 1つの元の中だけで分かる問題（重複・大文字小文字・衝突）。
 * @param {Analysis} a
 * @param {string} name
 * @returns {string[]}
 */
export function ownProblems(a, name) {
  return [
    ...a.duplicates.map((p) => `重複したパス（${name}）: ${p}（${a.source.entries.filter((e) => e.path === p).length} 件）`),
    ...a.caseCollisions.map((g) => `大文字・小文字だけが違うパス（${name}。Windows では同じファイルになる）: ${g.join(' と ')}`),
    ...a.conflicts.map((p) => `ファイルとフォルダが同じ名前（${name}）: ${p}`),
  ];
}

/**
 * @param {Analysis} expected
 * @param {Analysis} actual
 * @returns {{missing: string[], extra: string[], mismatch: string[], mode: string[], problems: string[], treeMatch: boolean|null, modeCompared: boolean}}
 */
export function compare(expected, actual) {
  const dup = new Set([...expected.duplicates, ...actual.duplicates]);
  const missing = [...expected.byPath.keys()].filter((p) => !actual.byPath.has(p)).sort(byteOrder);
  const extra = [...actual.byPath.keys()].filter((p) => !expected.byPath.has(p)).sort(byteOrder);
  /** @type {string[]} */ const mismatch = [];
  /** @type {string[]} */ const mode = [];
  for (const [p, e] of expected.byPath) {
    const a = actual.byPath.get(p);
    if (!a || dup.has(p)) continue;
    if (e.sha256 !== a.sha256) mismatch.push(p);
    else if (e.exec !== null && a.exec !== null && e.exec !== a.exec) mode.push(p);
  }
  mismatch.sort(byteOrder); mode.sort(byteOrder);
  const problems = [...ownProblems(expected, '期待'), ...ownProblems(actual, '実際')];
  const treeMatch = expected.treeId && actual.treeId ? expected.treeId === actual.treeId : null;
  const clean = !missing.length && !extra.length && !mismatch.length && !mode.length && !problems.length;
  if (clean && treeMatch === false) problems.push(`ファイルの一覧は一致したのに git のツリー番号が一致しません（期待 ${expected.treeId}・実際 ${actual.treeId}）`);
  // 一覧ファイルには実行権限が無いので、どちらかが一覧ファイルなら実行権限は比べていない（第三者監査 P1-R3-M01）
  const modeCompared = expected.source.kind !== 'list' && actual.source.kind !== 'list';
  return { missing, extra, mismatch, mode, problems, treeMatch, modeCompared };
}

/** @param {Analysis} a @param {string} [name] */
function printSummary(a, name = '') {
  const head = name ? `${name}: ` : '';
  console.log(`${head}${a.source.label}`);
  for (const note of a.source.notes) console.log(`      ${note}`);
  console.log(`      ファイル数: ${a.byPath.size}${a.bytes === null ? '' : `・合計 ${a.bytes} バイト`}`);
  console.log(`      一覧の要約（SHA-256）: ${a.digest}`);
  console.log(`      git のツリー番号: ${a.treeId ?? `—（${a.treeNote}）`}`);
}

/** @param {string[]} argv @returns {number} */
export function main(argv) {
  const strip = !argv.includes('--no-strip');
  const args = argv.filter((x) => x !== '--no-strip');
  try {
    if (args[0] === '--compare') {
      if (args.length !== 3) throw new ManifestError('使い方: node scripts/repo-manifest.mjs --compare <期待> <実際>');
      const expected = analyze(loadSource(args[1], { strip }));
      const actual = analyze(loadSource(args[2], { strip }));
      printSummary(expected, '期待');
      printSummary(actual, '実際');
      const r = compare(expected, actual);
      for (const p of r.missing) console.log(`ERROR 不足（期待にあって、実際に無い）: ${p}`);
      for (const p of r.extra) console.log(`ERROR 余分（実際にあって、期待に無い）: ${p}`);
      for (const p of r.mismatch) console.log(`ERROR 内容の不一致: ${p}（期待 ${expected.byPath.get(p)?.sha256.slice(0, 12)}…・実際 ${actual.byPath.get(p)?.sha256.slice(0, 12)}…）`);
      for (const p of r.mode) console.log(`ERROR 実行権限の違い: ${p}`);
      for (const p of r.problems) console.log(`ERROR ${p}`);
      if (r.treeMatch !== null) console.log(`${r.treeMatch ? 'OK   ' : 'ERROR'} git のツリー番号が${r.treeMatch ? '一致しました' : '一致しません'}`);
      if (!r.modeCompared) console.log('WARN  実行権限は比べていません（一覧ファイルには実行権限が無い）。マージの前後の必須の照合は、監査済みの全体 ZIP と Download ZIP で行ってください（RELEASE_CHECKLIST C2）');
      const total = r.missing.length + r.extra.length + r.mismatch.length + r.mode.length + r.problems.length;
      console.log(`${total ? 'FAIL' : 'OK  '}  照合: 不足 ${r.missing.length} 件・余分 ${r.extra.length} 件・内容の不一致 ${r.mismatch.length} 件・実行権限の違い ${r.mode.length} 件・その他 ${r.problems.length} 件`);
      return total ? EXIT.FINDING : EXIT.OK;
    }
    const outIndex = args.indexOf('--out');
    const out = outIndex >= 0 ? args[outIndex + 1] : undefined;
    if (outIndex >= 0 && !out) throw new ManifestError('--out の後に出力先がありません');
    const rest = args.filter((x, i) => x !== '--list' && x !== '--out' && !(outIndex >= 0 && i === outIndex + 1));
    if (rest.length !== 1) throw new ManifestError('使い方: node scripts/repo-manifest.mjs <元> [--list] [--out <ファイル>]');
    const a = analyze(loadSource(rest[0], { strip }));
    if (args.includes('--list')) for (const line of a.lines) console.log(line);
    printSummary(a);
    if (out) { fs.writeFileSync(out, `${a.lines.join('\n')}\n`); console.log(`OK    一覧を書きました: ${out}`); }
    const problems = ownProblems(a, 'この元');
    for (const p of problems) console.log(`ERROR ${p}`);
    console.log(`${problems.length ? 'FAIL' : 'OK  '}  一覧: 問題 ${problems.length} 件`);
    return problems.length ? EXIT.FINDING : EXIT.OK;
  } catch (error) {
    if (!(error instanceof ManifestError)) throw error;
    console.error(`ENV   照合を実行できません: ${error.message}`);
    return EXIT.ENV;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
