// @ts-check
// リポジトリ全体の一覧と照合（scripts/repo-manifest.mjs・scripts/lib/zip-read.mjs・Phase 1 第3回）の試験。
// 一時ディレクトリと、試験の中で作った ZIP だけを使う。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile, execFileSync } from 'node:child_process';
import { REPO_ROOT } from '../../scripts/lib/paths.mjs';
import { analyze, compare, gitTreeId, gitBlobId, loadSource, LOCAL_ONLY } from '../../scripts/repo-manifest.mjs';
import { readZipBuffer, unsafePathReason } from '../../scripts/lib/zip-read.mjs';

const SCRIPT = path.join(REPO_ROOT, 'scripts', 'repo-manifest.mjs');

/** 基準の木（git write-tree で求めた番号と比べる。並び順の難所「b-d.txt・b.txt・b/」と実行権限・空・日本語の名前を含む）。 */
const FIXTURE = /** @type {const} */ ([
  { path: 'a.txt', data: 'A\n' },
  { path: 'b/c.txt', data: 'C' },
  { path: 'b-d.txt', data: 'x' },
  { path: 'b.txt', data: 'y' },
  { path: 'run.sh', data: '#!/bin/sh\n', exec: true },
  { path: 'e/f/empty.txt', data: '' },
  { path: 'e/名前.txt', data: '日本語' },
]);
const FIXTURE_TREE = '83b3e19a33a29e5d47f52588f9ff63c3f84876bc';

/**
 * 試験用の ZIP を作る。
 * @param {{name: string, data?: string|Buffer, mode?: number, host?: number, method?: number, flags?: number, crc?: number, localName?: string, dir?: boolean, localFlags?: number, localMethod?: number, localCrc?: number, localSize?: number}[]} items
 * @param {{comment?: string, trailing?: Buffer, total?: number}} [options]
 */
function makeZip(items, options = {}) {
  /** @type {Buffer[]} */ const locals = []; /** @type {Buffer[]} */ const centrals = []; let offset = 0;
  for (const item of items) {
    const name = Buffer.from(item.name);
    const plain = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data ?? '');
    const method = item.method ?? (item.dir ? 0 : 8);
    const body = method === 8 ? zlib.deflateRawSync(plain) : plain;
    const crc = item.crc ?? zlib.crc32(plain);
    const flags = (item.flags ?? 0) | (/[^\x00-\x7f]/.test(item.name) ? 0x800 : 0);
    const localName = Buffer.from(item.localName ?? item.name);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt16LE(item.localFlags ?? flags, 6); l.writeUInt16LE(item.localMethod ?? method, 8);
    l.writeUInt32LE(item.localCrc ?? crc, 14); l.writeUInt32LE(body.length, 18); l.writeUInt32LE(item.localSize ?? plain.length, 22); l.writeUInt16LE(localName.length, 26);
    locals.push(l, localName, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt8(20, 4); c.writeUInt8(item.host ?? 3, 5); c.writeUInt16LE(20, 6); c.writeUInt16LE(flags, 8); c.writeUInt16LE(method, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(plain.length, 24); c.writeUInt16LE(name.length, 28);
    const mode = item.mode ?? (item.dir ? 0o040755 : 0o100644);
    c.writeUInt32LE(((mode & 0xffff) << 16) >>> 0, 38); c.writeUInt32LE(offset, 42);
    centrals.push(c, name);
    offset += 30 + localName.length + body.length;
  }
  const cd = Buffer.concat(centrals); const comment = Buffer.from(options.comment ?? '');
  const e = Buffer.alloc(22);
  const total = options.total ?? items.length;
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(total, 8); e.writeUInt16LE(total, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(offset, 16); e.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...locals, cd, e, comment, options.trailing ?? Buffer.alloc(0)]);
}

/** Windows はファイルの実行権限とシンボリックリンクを扱えないので、それに頼る試験は飛ばす（CI は Linux）。 */
const POSIX = process.platform !== 'win32';
/** @param {import('node:test').TestContext} t */
const needPosix = (t) => { if (!POSIX) t.skip('Windows ではファイルの実行権限・シンボリックリンクを扱えない'); return POSIX; };

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pm-manifest-'));

/** @param {string} root @param {readonly {path: string, data: string, exec?: boolean}[]} files */
function writeTree(root, files) {
  for (const f of files) {
    const abs = path.join(root, f.path);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, f.data);
    fs.chmodSync(abs, f.exec ? 0o755 : 0o644);
  }
  return root;
}

/** @param {string[]} args @returns {Promise<{code: number, out: string}>} */
function run(args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, ...args], { timeout: 60000 }, (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` }));
  });
}

/** @param {Buffer} buf */
function zipFile(buf) {
  const dir = tmp(); const file = path.join(dir, 'a.zip'); fs.writeFileSync(file, buf); return file;
}

const fixtureZipItems = () => FIXTURE.map((f) => ({ name: `repo-main/${f.path}`, data: f.data, mode: 'exec' in f && f.exec ? 0o100755 : 0o100644 }));

test('manifest: git のツリー番号が git write-tree と同じ（並び順・実行権限・空・日本語の名前）', () => {
  const files = FIXTURE.map((f) => ({ path: f.path, blob: gitBlobId(Buffer.from(f.data)), exec: 'exec' in f && Boolean(f.exec) }));
  assert.equal(gitTreeId(files), FIXTURE_TREE);
  assert.equal(gitTreeId([...files].reverse()), FIXTURE_TREE, '入力の順に依存しない');
  assert.equal(gitBlobId(Buffer.from('')), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391', '空のファイルの git の番号');
  assert.notEqual(gitTreeId(files.map((f) => (f.path === 'run.sh' ? { ...f, exec: false } : f))), FIXTURE_TREE, '実行権限が違えば番号が変わる');
});

test('manifest: ディレクトリ・ZIP の両方で、ツリー番号が手元の git と一致する（git がある環境）', (t) => {
  if (!needPosix(t)) return;
  let hasGit = true;
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { hasGit = false; }
  if (!hasGit) {
    assert.ok(!process.env.CI, 'CI では git が必要です');
    t.skip('git が無い環境');
    return;
  }
  const root = writeTree(tmp(), FIXTURE);
  execFileSync('git', ['init', '-q', '.'], { cwd: root });
  execFileSync('git', ['-c', 'core.autocrlf=false', 'add', '-A'], { cwd: root });
  const fromGit = execFileSync('git', ['write-tree'], { cwd: root, encoding: 'utf8' }).trim();
  assert.equal(fromGit, FIXTURE_TREE);
  assert.equal(analyze(loadSource(root)).treeId, fromGit, 'ディレクトリ（.git は除く）');
  assert.equal(analyze(loadSource(zipFile(makeZip(fixtureZipItems())))).treeId, fromGit, 'ZIP（先頭のフォルダを取り除く）');
});

test('manifest: 同じ中身なら照合は一致（ディレクトリと ZIP・ツリー番号も一致）', (t) => {
  if (!needPosix(t)) return;
  const root = writeTree(tmp(), FIXTURE);
  const r = compare(analyze(loadSource(zipFile(makeZip(fixtureZipItems(), { comment: 'f'.repeat(40) })))), analyze(loadSource(root)));
  assert.deepEqual([r.missing, r.extra, r.mismatch, r.mode, r.problems], [[], [], [], [], []]);
  assert.equal(r.treeMatch, true);
});

test('manifest: 不足・余分・内容の不一致・実行権限の違いを、それぞれ報告する', (t) => {
  if (!needPosix(t)) return;
  const expected = analyze(loadSource(writeTree(tmp(), FIXTURE)));
  const changed = FIXTURE.filter((f) => f.path !== 'b.txt').map((f) => (f.path === 'a.txt' ? { ...f, data: 'A2\n' } : f.path === 'run.sh' ? { ...f, exec: false } : f));
  const actual = analyze(loadSource(writeTree(tmp(), [...changed, { path: 'new.txt', data: 'n' }])));
  const r = compare(expected, actual);
  assert.deepEqual(r.missing, ['b.txt']);
  assert.deepEqual(r.extra, ['new.txt']);
  assert.deepEqual(r.mismatch, ['a.txt']);
  assert.deepEqual(r.mode, ['run.sh']);
  assert.equal(r.treeMatch, false);
});

test('manifest: 中身だけ・実行権限だけが違っても、それぞれ1件として見つける', (t) => {
  if (!needPosix(t)) return;
  const expected = analyze(loadSource(writeTree(tmp(), FIXTURE)));
  const onlyContent = compare(expected, analyze(loadSource(writeTree(tmp(), FIXTURE.map((f) => (f.path === 'e/f/empty.txt' ? { ...f, data: ' ' } : f))))));
  assert.deepEqual([onlyContent.missing, onlyContent.extra, onlyContent.mismatch, onlyContent.mode], [[], [], ['e/f/empty.txt'], []]);
  const onlyMode = compare(expected, analyze(loadSource(writeTree(tmp(), FIXTURE.map((f) => (f.path === 'a.txt' ? { ...f, exec: true } : f))))));
  assert.deepEqual([onlyMode.missing, onlyMode.extra, onlyMode.mismatch, onlyMode.mode], [[], [], [], ['a.txt']]);
});

test('manifest: ZIP の重複したパス・大文字小文字だけが違うパス・ファイルとフォルダの衝突を報告する', () => {
  const dup = analyze(loadSource(zipFile(makeZip([{ name: 'r/a.txt', data: '1' }, { name: 'r/a.txt', data: '2' }, { name: 'r/b.txt', data: 'b' }]))));
  assert.deepEqual(dup.duplicates, ['a.txt']);
  assert.equal(dup.treeId, null, '重複があればツリー番号は計算しない');
  const cased = analyze(loadSource(zipFile(makeZip([{ name: 'r/Data/x.json', data: '1' }, { name: 'r/data/x.json', data: '1' }]))));
  assert.deepEqual(cased.caseCollisions, [['Data', 'data'], ['Data/x.json', 'data/x.json']], '途中のフォルダも報告する');
  const clash = analyze(loadSource(zipFile(makeZip([{ name: 'r/a', data: '1' }, { name: 'r/a/b.txt', data: '2' }]))));
  assert.deepEqual(clash.conflicts, ['a']);
  const r = compare(dup, analyze(loadSource(zipFile(makeZip([{ name: 'r/a.txt', data: '1' }, { name: 'r/b.txt', data: 'b' }])))));
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /重複したパス（期待）: a\.txt（2 件）/);
  assert.deepEqual(r.mismatch, [], '重複したパスは中身の比較から外し、重複として報告する');
});

test('manifest: ZIP の先頭のフォルダは、全ファイルが同じフォルダの下にあるときだけ取り除く（--no-strip で取り除かない）', () => {
  const one = loadSource(zipFile(makeZip([{ name: 'top/a.txt', data: '1' }, { name: 'top/d/b.txt', data: '2' }, { name: 'top/', dir: true }])));
  assert.deepEqual(one.entries.map((e) => e.path), ['a.txt', 'd/b.txt']);
  const mixed = loadSource(zipFile(makeZip([{ name: 'top/a.txt', data: '1' }, { name: 'other/b.txt', data: '2' }])));
  assert.deepEqual(mixed.entries.map((e) => e.path), ['top/a.txt', 'other/b.txt']);
  const rootFile = loadSource(zipFile(makeZip([{ name: 'top/a.txt', data: '1' }, { name: 'b.txt', data: '2' }])));
  assert.deepEqual(rootFile.entries.map((e) => e.path), ['top/a.txt', 'b.txt']);
  const kept = loadSource(zipFile(makeZip([{ name: 'top/a.txt', data: '1' }])), { strip: false });
  assert.deepEqual(kept.entries.map((e) => e.path), ['top/a.txt']);
});

test('zip: 無圧縮と deflate を読み、実行権限と GitHub のコメントを取り出す', () => {
  const z = readZipBuffer(makeZip([{ name: 'a.txt', data: 'plain', method: 0 }, { name: 'b.sh', data: 'x'.repeat(5000), mode: 0o100755 }, { name: 'c.txt', data: 'w', host: 0, mode: 0 }], { comment: 'abc' }));
  assert.deepEqual(z.files.map((f) => [f.name, f.data.length, f.exec]), [['a.txt', 5, false], ['b.sh', 5000, true], ['c.txt', 1, false]]);
  assert.equal(z.comment, 'abc');
});

/** @type {[string, Buffer, RegExp][]} */
const BROKEN = [
  ['CRC32 の不一致', makeZip([{ name: 'a.txt', data: 'abc', crc: 1 }]), /CRC32/],
  ['暗号化', makeZip([{ name: 'a.txt', data: 'abc', flags: 1 }]), /暗号化/],
  ['未対応の圧縮方式', makeZip([{ name: 'a.txt', data: 'abc', method: 12 }]), /未対応の圧縮方式/],
  ['シンボリックリンク', makeZip([{ name: 'link', data: 'target', mode: 0o120777 }]), /シンボリックリンク/],
  ['名前の食い違い', makeZip([{ name: 'a.txt', data: 'abc', localName: 'b.txt' }]), /名前が違います/],
  ['終端の後ろの余分なデータ', makeZip([{ name: 'a.txt', data: 'abc' }], { trailing: Buffer.from('xx') }), /余分なデータ/],
  ['ZIP64 の印', makeZip([{ name: 'a.txt', data: 'abc' }], { total: 0xffff }), /ZIP64/],
  ['終端情報が無い', Buffer.from('not a zip at all, just some bytes here'), /終端情報/],
  ['短すぎる', Buffer.from('PK'), /短すぎ/],
];
for (const [label, buf, pattern] of BROKEN) {
  test(`zip: 壊れた・未対応の ZIP は読まずに止める: ${label}`, () => {
    assert.throws(() => readZipBuffer(buf), pattern);
  });
}

for (const bad of ['../evil.txt', 'a/../../evil.txt', '/abs.txt', 'C:/abs.txt', '..\\evil.txt', 'a//b.txt', './a.txt', 'a/./b.txt']) {
  test(`zip: 危険なパスは止める: ${bad}`, () => {
    assert.throws(() => readZipBuffer(makeZip([{ name: bad, data: 'X' }])), /危険なパス/);
  });
}

test('zip: UTF-8 の印が無い非 ASCII の名前は止める（文字コードを決められない）', () => {
  const buf = makeZip([{ name: 'n.txt', data: 'x' }]);
  const at = buf.indexOf(Buffer.from('n.txt'), 30 + 5 + 1);
  buf[at] = 0xe9;
  assert.throws(() => readZipBuffer(buf), /UTF-8 の印/);
});

test('zip: 安全なパスの判定', () => {
  assert.equal(unsafePathReason('docs/phase1/a.md'), null);
  assert.equal(unsafePathReason('.github/workflows/ci.yml'), null);
  for (const bad of ['', 'a\0b', 'a\\b', '/a', 'D:x', 'a/', '..', 'x/..', '.']) assert.notEqual(unsafePathReason(bad), null, bad);
});

test('manifest: 一覧ファイル（sha256sum の形）を読める（./・*・CRLF・# の行）。不正な行・危険なパス・空は止める', () => {
  const dir = tmp();
  const h = 'a'.repeat(64);
  const good = path.join(dir, 'ok.txt');
  fs.writeFileSync(good, `# 監査済み\r\n${h}  ./x/a.txt\r\n${h} *b.txt\r\n\r\n`);
  assert.deepEqual(loadSource(good).entries.map((e) => [e.path, e.exec]), [['x/a.txt', null], ['b.txt', null]]);
  assert.equal(analyze(loadSource(good)).treeId, null);
  for (const [name, body, pattern] of [
    ['bad.txt', `${h} x.txt\n`, /形式が正しくありません/],
    ['short.txt', `${'a'.repeat(63)}  x.txt\n`, /形式が正しくありません/],
    ['upper.txt', `${'A'.repeat(64)}  x.txt\n`, /形式が正しくありません/],
    ['evil.txt', `${h}  ../x.txt\n`, /扱えません/],
    ['empty.txt', '# 何も無い\n', /1件もありません/],
  ]) {
    const file = path.join(dir, String(name)); fs.writeFileSync(file, String(body));
    assert.throws(() => loadSource(file), /** @type {RegExp} */ (pattern), String(name));
  }
  const dupFile = path.join(dir, 'dup.txt'); fs.writeFileSync(dupFile, `${h}  a.txt\n${'b'.repeat(64)}  a.txt\n`);
  assert.deepEqual(analyze(loadSource(dupFile)).duplicates, ['a.txt']);
});

test('manifest: ディレクトリはルート直下の手元だけのフォルダだけを除く（奥の同じ名前は数える）。シンボリックリンクは止める', (t) => {
  if (!needPosix(t)) return;
  const root = writeTree(tmp(), [{ path: 'a.txt', data: 'a' }, { path: 'docs/dist/keep.md', data: 'k' }]);
  for (const name of LOCAL_ONLY) writeTree(root, [{ path: `${name}/x.txt`, data: 'x' }]);
  const source = loadSource(root);
  assert.deepEqual(source.entries.map((e) => e.path).sort(), ['a.txt', 'docs/dist/keep.md']);
  assert.match(source.notes.join('\n'), /node_modules\//);
  fs.symlinkSync(path.join(root, 'a.txt'), path.join(root, 'link.txt'));
  assert.throws(() => loadSource(root), /シンボリックリンク/);
});

// 第三者監査（第3回）の再現ケース。どれも終了コード 0 になってはいけない。
test('zip（P1-R3-L01）: ローカルヘッダだけの暗号化・名前・フラグ・圧縮方式・CRC32・大きさの食い違いは止める（ディレクトリの項目も）', () => {
  /** @type {[string, Buffer, RegExp][]} */
  const cases = [
    ['ローカルヘッダだけに暗号化フラグ（監査の再現ケース）', makeZip([{ name: 'a.txt', data: 'abc', localFlags: 1 }]), /暗号化された項目には対応していません（ローカルヘッダ）/],
    ['ディレクトリのローカルヘッダの名前が違う（監査の再現ケース）', makeZip([{ name: 'd/', dir: true, localName: 'e/' }, { name: 'd/a.txt', data: 'x' }]), /中央ディレクトリとローカルヘッダで名前が違います: d\//],
    ['ディレクトリのローカルヘッダだけに暗号化フラグ', makeZip([{ name: 'd/', dir: true, localFlags: 1 }]), /暗号化された項目には対応していません（ローカルヘッダ）: d\//],
    ['フラグが違う（UTF-8 の印だけ）', makeZip([{ name: 'a.txt', data: 'abc', localFlags: 0x800 }]), /フラグが違います/],
    ['圧縮方式が違う', makeZip([{ name: 'a.txt', data: 'abc', localMethod: 0 }]), /圧縮方式が違います/],
    ['CRC32 が違う', makeZip([{ name: 'a.txt', data: 'abc', localCrc: 1 }]), /CRC32・大きさが違います/],
    ['大きさが違う', makeZip([{ name: 'a.txt', data: 'abc', localSize: 99 }]), /CRC32・大きさが違います/],
  ];
  for (const [label, buf, pattern] of cases) assert.throws(() => readZipBuffer(buf), pattern, label);
  // データ記述子（フラグ 0x8）を使う ZIP は、ローカルヘッダの CRC32・大きさが 0 でも、中央ディレクトリの値で確かめて読む（互換性）
  const streamed = readZipBuffer(makeZip([{ name: 'a.txt', data: 'abc', flags: 0x8, localCrc: 0, localSize: 0 }]));
  assert.equal(streamed.files[0].data.toString(), 'abc');
});

test('manifest（P1-R3-L01）: 同じ名前のファイルと空のフォルダが共存すれば、衝突として報告する', async () => {
  const both = analyze(loadSource(zipFile(makeZip([{ name: 'r/a', data: '1' }, { name: 'r/a/', dir: true }, { name: 'r/b.txt', data: 'b' }]))));
  assert.deepEqual(both.conflicts, ['a']);
  assert.equal(both.treeId, null);
  const under = analyze(loadSource(zipFile(makeZip([{ name: 'r/a', data: '1' }, { name: 'r/a/x/', dir: true }]))));
  assert.deepEqual(under.conflicts, ['a'], '空のフォルダの途中がファイルと同じ名前');
  const cli = await run([zipFile(makeZip([{ name: 'r/a', data: '1' }, { name: 'r/a/', dir: true }]))]);
  assert.equal(cli.code, 1, cli.out);
  assert.match(cli.out, /ERROR ファイルとフォルダが同じ名前（この元）: a/);
});

test('manifest（P1-R3-L02）: 途中のフォルダを含めて、大文字・小文字だけが違う名前を報告する', async () => {
  const dirs = analyze(loadSource(zipFile(makeZip([{ name: 'r/Foo/a.txt', data: '1' }, { name: 'r/foo/b.txt', data: '2' }]))));
  assert.deepEqual(dirs.caseCollisions, [['Foo', 'foo']], '監査の再現ケース: Foo/a.txt と foo/b.txt');
  const fileAndDir = analyze(loadSource(zipFile(makeZip([{ name: 'r/Foo', data: '1' }, { name: 'r/foo/a.txt', data: '2' }]))));
  assert.deepEqual(fileAndDir.caseCollisions, [['Foo', 'foo']], '監査の再現ケース: Foo と foo/a.txt');
  const deep = analyze(loadSource(zipFile(makeZip([{ name: 'r/x/Y/z/a.txt', data: '1' }, { name: 'r/x/y/z/b.txt', data: '2' }]))));
  assert.deepEqual(deep.caseCollisions, [['x/Y', 'x/y'], ['x/Y/z', 'x/y/z']]);
  const emptyDir = analyze(loadSource(zipFile(makeZip([{ name: 'r/Foo/', dir: true }, { name: 'r/foo/a.txt', data: '2' }]))));
  assert.deepEqual(emptyDir.caseCollisions, [['Foo', 'foo']], '空のフォルダの項目も数える');
  for (const [name, items] of /** @type {const} */ ([['Foo/a.txt と foo/b.txt', [{ name: 'r/Foo/a.txt', data: '1' }, { name: 'r/foo/b.txt', data: '2' }]], ['Foo と foo/a.txt', [{ name: 'r/Foo', data: '1' }, { name: 'r/foo/a.txt', data: '2' }]]])) {
    const cli = await run([zipFile(makeZip([...items]))]);
    assert.equal(cli.code, 1, `${name}: ${cli.out}`);
    assert.match(cli.out, /ERROR 大文字・小文字だけが違うパス（この元。Windows では同じファイルになる）: Foo と foo/);
  }
});

test('manifest: GitHub の Download ZIP と同じ形（全フォルダの項目つき）は、問題なしで読み、ツリー番号も変わらない', () => {
  const items = [{ name: 'repo-main/', dir: true }, { name: 'repo-main/b/', dir: true }, { name: 'repo-main/e/', dir: true }, { name: 'repo-main/e/f/', dir: true }, ...fixtureZipItems()];
  const a = analyze(loadSource(zipFile(makeZip(items))));
  assert.deepEqual([a.duplicates, a.caseCollisions, a.conflicts], [[], [], []]);
  assert.equal(a.treeId, FIXTURE_TREE);
  // 先頭のフォルダの外にフォルダの項目があれば、先頭のフォルダは取り除かない
  const outside = loadSource(zipFile(makeZip([{ name: 'top/a.txt', data: '1' }, { name: 'other/', dir: true }])));
  assert.deepEqual(outside.entries.map((e) => e.path), ['top/a.txt']);
});

test('manifest（P1-R3-M01）: 一覧ファイルとの照合では実行権限を比べないことを警告し、ZIP どうしなら実行権限の違いを見つける', async () => {
  const list = path.join(tmp(), 'audited.txt');
  const execZip = zipFile(makeZip([{ name: 'r/a.sh', data: 'x', mode: 0o100755 }]));
  const plainZip = zipFile(makeZip([{ name: 'r/a.sh', data: 'x', mode: 0o100644 }]));
  assert.equal((await run([execZip, '--out', list])).code, 0);
  const viaList = await run(['--compare', list, plainZip]);
  assert.equal(viaList.code, 0, '一覧ファイルには実行権限が無いので、違いは分からない（監査の再現ケース）');
  assert.match(viaList.out, /WARN {2}実行権限は比べていません（一覧ファイルには実行権限が無い）。マージの前後の必須の照合は、監査済みの全体 ZIP と Download ZIP で行ってください/);
  const viaZip = await run(['--compare', execZip, plainZip]);
  assert.equal(viaZip.code, 1, viaZip.out);
  assert.match(viaZip.out, /ERROR 実行権限の違い: a\.sh/);
  assert.doesNotMatch(viaZip.out, /WARN {2}実行権限は比べていません/);
  assert.equal(compare(analyze(loadSource(execZip)), analyze(loadSource(plainZip))).modeCompared, true);
  assert.equal(compare(analyze(loadSource(list)), analyze(loadSource(plainZip))).modeCompared, false);
});

test('manifest: コマンドの終了コード（0=一致・1=違い・2=実行できない）と --out の一覧で照合できる', async (t) => {
  if (!needPosix(t)) return;
  const root = writeTree(tmp(), FIXTURE);
  const list = path.join(tmp(), 'audited.txt');
  const made = await run([root, '--out', list]);
  assert.equal(made.code, 0, made.out);
  assert.match(made.out, new RegExp(`git のツリー番号: ${FIXTURE_TREE}`));
  assert.equal(fs.readFileSync(list, 'utf8').trim().split('\n').length, FIXTURE.length);
  const same = await run(['--compare', list, zipFile(makeZip(fixtureZipItems()))]);
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /OK {4}照合: 不足 0 件・余分 0 件・内容の不一致 0 件/);
  const diff = await run(['--compare', list, writeTree(tmp(), FIXTURE.slice(1))]);
  assert.equal(diff.code, 1, diff.out);
  assert.match(diff.out, /ERROR 不足（期待にあって、実際に無い）: a\.txt/);
  const dupZip = await run([zipFile(makeZip([{ name: 'a.txt', data: '1' }, { name: 'a.txt', data: '1' }]))]);
  assert.equal(dupZip.code, 1, dupZip.out);
  const broken = await run(['--compare', list, zipFile(makeZip([{ name: 'a.txt', data: 'abc', crc: 7 }]))]);
  assert.equal(broken.code, 2, broken.out);
  assert.match(broken.out, /ENV {3}照合を実行できません: CRC32/);
  assert.equal((await run(['--compare', list])).code, 2);
  assert.equal((await run([path.join(root, 'missing.zip')])).code, 2);
});
