// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO_ROOT, resolveRoot } from '../../scripts/lib/paths.mjs';
import { collectPublicFiles } from '../../scripts/build-dist.mjs';

const root = resolveRoot([]);

/** 公開ファイルだけを複製した作業ディレクトリ（任意で開発用ファイルも）。 */
function copyApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-scripts-'));
  for (const rel of collectPublicFiles(root).files) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(path.join(root, rel), path.join(dir, rel));
  }
  for (const rel of ['package.json', 'package-lock.json', 'CHANGELOG.md']) if (fs.existsSync(path.join(root, rel))) fs.copyFileSync(path.join(root, rel), path.join(dir, rel));
  return dir;
}
/** @param {string} script @param {string[]} args */
function run(script, args) {
  const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', script), ...args], { encoding: 'utf8', timeout: 60000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
/** @param {string} dir @param {string} rel @param {(text: string) => string} edit */
const edit = (dir, rel, edit_) => fs.writeFileSync(path.join(dir, rel), edit_(fs.readFileSync(path.join(dir, rel), 'utf8')));
/** @param {() => void} fn @param {string} dir */
const withDir = (dir, fn) => { try { fn(); } finally { fs.rmSync(dir, { recursive: true, force: true }); } };

test('version: 現行ツリーは整合している（config・manifest・?v=・CACHE_NAME・SW登録）', () => {
  const r = run('version.mjs', ['check', '--root', root]);
  assert.equal(r.code, 0, r.out);
});

test('version: 1箇所だけ古い ?v= が残ると失敗する', () => {
  const dir = copyApp();
  withDir(dir, () => {
    edit(dir, 'index.html', (t) => t.replace(/\.\/js\/app\.js\?v=[\d.]+/, './js/app.js?v=1.01.13'));
    const r = run('version.mjs', ['check', '--root', dir]);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /1\.01\.13|不一致|index\.html/);
  });
});

test('version: CACHE_NAME が版と食い違うと失敗する（旧キャッシュが更新されない事故の防止）', () => {
  const dir = copyApp();
  withDir(dir, () => {
    edit(dir, 'service-worker.js', (t) => t.replace(/public-v\d+/, 'public-v10113'));
    assert.notEqual(run('version.mjs', ['check', '--root', dir]).code, 0);
  });
});

test('version: TOP の版番号の初期表示（versionLabel）が古いまま・無い・2つあると失敗する（P1-R5-L02）', () => {
  /** @type {[string, (t: string) => string, RegExp][]} */
  const cases = [
    ['古い', (t) => t.replace(/(id="versionLabel"[^>]*>Ver )[^<]*/, '$11.01.14'), /初期表示\(1\.01\.14\) が .* と不一致/],
    ['無い', (t) => t.replace('id="versionLabel"', 'id="otherLabel"'), /1つではありません（0箇所/],
    ['2つ', (t) => t.replace(/<div id="versionLabel".*<\/div>/, '$&$&'), /1つではありません（2箇所/],
  ];
  for (const [name, change, expected] of cases) {
    const dir = copyApp();
    withDir(dir, () => {
      edit(dir, 'index.html', change);
      const r = run('version.mjs', ['check', '--root', dir]);
      assert.equal(r.code, 1, `${name}: ${r.out}`);
      assert.match(r.out, expected, name);
    });
  }
});

test('version: write で必ず直る項目（初期表示・package.json・package-lock.json）が古くても、write は止まらず直す。ほかの不整合があれば止まる', () => {
  const dir = copyApp();
  withDir(dir, () => {
    const current = JSON.parse(fs.readFileSync(path.join(dir, 'data/config.json'), 'utf8')).version;
    const breakAll = () => {
      edit(dir, 'index.html', (t) => t.replace(/(id="versionLabel"[^>]*>Ver )[^<]*/, '$11.01.14'));
      edit(dir, 'package.json', (t) => t.replace(/("version": ")[^"]+/, '$11.1.14'));
      edit(dir, 'package-lock.json', (t) => t.replace(/("version": ")[^"]+/, '$11.1.14'));
    };
    const lockVersions = () => { const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8')); return [lock.version, lock.packages[''].version]; };
    breakAll();
    assert.equal(run('version.mjs', ['check', '--root', dir]).code, 1);
    // 同じ版番号でも直す
    const same = run('version.mjs', ['write', current, '--root', dir]);
    assert.equal(same.code, 0, same.out);
    assert.match(same.out, /index\.html/);
    assert.match(same.out, /package-lock\.json/);
    assert.equal(run('version.mjs', ['check', '--root', dir]).code, 0);
    assert.match(run('version.mjs', ['write', current, '--root', dir]).out, /直すところはありません/);
    // 新しい版番号
    breakAll();
    assert.equal(run('version.mjs', ['write', '1.01.99', '--root', dir]).code, 0);
    assert.equal(run('version.mjs', ['check', '--root', dir]).code, 0);
    assert.deepEqual(lockVersions(), ['1.1.99', '1.1.99']);
    // 依存パッケージの版は変えない
    const [before, after] = [root, dir].map((d) => JSON.parse(fs.readFileSync(path.join(d, 'package-lock.json'), 'utf8')).packages);
    delete before['']; delete after[''];
    assert.deepEqual(after, before);
    edit(dir, 'service-worker.js', (t) => t.replace(/public-v\d+/, 'public-v1'));
    assert.equal(run('version.mjs', ['write', '1.02.00', '--root', dir]).code, 1);
  });
});

test('version: package-lock.json の版（2か所のどちらでも）が違うと検査で見つける', () => {
  for (const pattern of [/("version": ")[^"]+/, /("": \{\s*"name": "[^"]+",\s*"version": ")[^"]+/]) {
    const dir = copyApp();
    withDir(dir, () => {
      edit(dir, 'package-lock.json', (t) => t.replace(pattern, '$11.1.1'));
      const r = run('version.mjs', ['check', '--root', dir]);
      assert.equal(r.code, 1);
      assert.match(r.out, /package-lock\.json/);
    });
  }
});

test('version: write で全箇所が一括更新され、再チェックが通る（元の版には影響しない）', () => {
  const original = fs.readFileSync(path.join(root, 'service-worker.js'), 'utf8');
  const dir = copyApp();
  withDir(dir, () => {
    const w = run('version.mjs', ['write', '1.01.99', '--root', dir]);
    assert.equal(w.code, 0, w.out);
    assert.equal(run('version.mjs', ['check', '--root', dir]).code, 0);
    assert.match(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), /id="versionLabel"[^>]*>Ver 1\.01\.99</);
    assert.match(fs.readFileSync(path.join(dir, 'service-worker.js'), 'utf8'), /public-v10199/);
    assert.match(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), /app\.js\?v=1\.01\.99/);
    assert.doesNotMatch(original, /public-v10199/, '試験の前提: 元の版が 1.01.99 ではない');
    assert.equal(fs.readFileSync(path.join(root, 'service-worker.js'), 'utf8'), original, '元のツリーが変更された');
  });
});

test('build: dist は公開ファイルのみで、元ファイルとバイト単位で同一', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-dist-'));
  withDir(out, () => {
    const r = run('build-dist.mjs', ['--root', root, '--out', out]);
    assert.equal(r.code, 0, r.out);
    const files = collectPublicFiles(root).files;
    for (const rel of files) assert.ok(fs.readFileSync(path.join(out, rel)).equals(fs.readFileSync(path.join(root, rel))), `${rel} が一致しない`);
    const built = fs.readdirSync(out, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
    assert.equal(built, files.length, '公開対象外のファイルが混入');
    for (const forbidden of ['node_modules', 'tests', 'scripts', 'docs', '.github', 'package.json']) assert.ok(!fs.existsSync(path.join(out, forbidden)), `${forbidden} が dist に含まれる`);
  });
});

test('build: 公開ディレクトリに想定外の拡張子（.map / .env 等）があると失敗する', () => {
  const dir = copyApp();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-dist-'));
  try {
    for (const name of ['js/app.js.map', 'data/secret.env', 'css/notes.txt']) {
      fs.writeFileSync(path.join(dir, name), 'x');
      const r = run('build-dist.mjs', ['--root', dir, '--out', out]);
      assert.notEqual(r.code, 0, `${name} を受け入れた`);
      fs.rmSync(path.join(dir, name));
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('dist:verify: テストで検証した dist が書き換わっていれば失敗する（余計なファイル・1バイトの変更・欠落）', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-distv-'));
  try {
    const b = run('build-dist.mjs', ['--root', root, '--out', out]);
    assert.equal(b.code, 0, b.out);
    const ok = run('verify-dist.mjs', ['--root', root, '--dist', out]);
    assert.equal(ok.code, 0, ok.out);
    fs.writeFileSync(path.join(out, 'js/extra.js'), 'x');
    let r = run('verify-dist.mjs', ['--root', root, '--dist', out]);
    assert.equal(r.code, 1, r.out); assert.match(r.out, /許可リスト外のファイル/);
    fs.rmSync(path.join(out, 'js/extra.js'));
    fs.appendFileSync(path.join(out, 'js/rules.js'), ' ');
    r = run('verify-dist.mjs', ['--root', root, '--dist', out]);
    assert.equal(r.code, 1, r.out); assert.match(r.out, /ソースと異なります/);
    fs.rmSync(path.join(out, 'js/rules.js'));
    r = run('verify-dist.mjs', ['--root', root, '--dist', out]);
    assert.equal(r.code, 1, r.out); assert.match(r.out, /dist にファイルがありません: js\/rules\.js/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('verify-runtime: 現行ランタイムは受領時点と同一', () => {
  const r = run('verify-runtime.mjs', ['--root', root]);
  assert.equal(r.code, 0, r.out);
});

test('verify-runtime: 1バイトの改変・ファイル追加・削除を検出する', () => {
  const dir = copyApp();
  withDir(dir, () => {
    edit(dir, 'js/rules.js', (t) => `${t} `);
    assert.notEqual(run('verify-runtime.mjs', ['--root', dir]).code, 0, '改変を検出できない');
  });
  const dir2 = copyApp();
  withDir(dir2, () => {
    fs.rmSync(path.join(dir2, 'js/backup.js'));
    assert.notEqual(run('verify-runtime.mjs', ['--root', dir2]).code, 0, '削除を検出できない');
  });
});

test('verify-runtime: 追加データ（events-add.json）の追記は通し、削除は検出する。アプリ本体は1バイトでも検出', () => {
  const dir = copyApp();
  withDir(dir, () => {
    for (const file of ['data/events-add.json', 'data/not-equal-me/events-add.json', 'data/nearly-equal-joy/events-add.json']) edit(dir, file, (t) => `${t}\n`);
    const r = run('verify-runtime.mjs', ['--root', dir]);
    assert.equal(r.code, 0, r.out);
    fs.rmSync(path.join(dir, 'data/events-add.json'));
    const r2 = run('verify-runtime.mjs', ['--root', dir]);
    assert.equal(r2.code, 1, r2.out);
    assert.match(r2.out, /events-add\.json/);
  });
  const dir2 = copyApp();
  withDir(dir2, () => {
    edit(dir2, 'data/events.json', (t) => `${t} `);
    const r = run('verify-runtime.mjs', ['--root', dir2]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /data\/events\.json/);
  });
});

test('security-scan: 現行ツリーは基準内', () => {
  const r = run('security-scan.mjs', ['--root', root]);
  assert.equal(r.code, 0, r.out);
});

test('security-scan: eval・document.write・outerHTML・HTML を入れる別の書き方・インラインハンドラ属性の追加を検出する', () => {
  for (const snippet of ['eval("1")', 'new Function("1")', 'document.write("x")', 'el.outerHTML = x', 'el["outerHTML"] = x', 'el.srcdoc = x', 'Object.assign(el, { innerHTML: x })', 'el.setHTMLUnsafe(x)', 'new DOMParser().parseFromString(x, "text/html")', 'el.insertAdjacentHTML.call(el, "beforeend", x)', 'el.setAttribute("onclick","x()")']) {
    const dir = copyApp();
    withDir(dir, () => {
      edit(dir, 'js/rules.js', (t) => `${t}\n;(function(el,x){${snippet}})(null,1);\n`);
      const r = run('security-scan.mjs', ['--root', dir]);
      assert.equal(r.code, 1, `${snippet} を検出できない（終了コード ${r.code}）\n${r.out}`);
      assert.match(r.out, /ERROR 禁止構文/, r.out);
    });
  }
});

test('security-scan: コメントで検査を止める・緩める書き方は効かない（P1-R6-M03）', () => {
  const unsafe = 'document.body.innerHTML=location.hash;document.body["setHTMLUnsafe"](location.hash);eval("1");';
  const tricks = [
    `/* eslint-disable */\n${unsafe}\n/* eslint-enable */`,
    `/* eslint-disable pm/html-output, pm/forbidden-api, no-eval */\n${unsafe}`,
    `/* eslint pm/html-output: "off", pm/forbidden-api: "off", no-eval: "off", no-restricted-syntax: "off" */\n${unsafe}`,
    `// eslint-disable-next-line\n${unsafe}`,
    `${unsafe} // eslint-disable-line`,
    `/* global String:writable */\n${unsafe}`,
  ];
  for (const code of tricks) {
    const dir = copyApp();
    withDir(dir, () => {
      edit(dir, 'js/rules.js', (t) => `${code}\n${t}`);
      const r = run('security-scan.mjs', ['--root', dir]);
      assert.equal(r.code, 1, `見逃した: ${code}\n${r.out}`);
      assert.match(r.out, /データをそのまま差し込んでいる/, code);
      assert.match(r.out, /SECURITY:setHTMLUnsafe/, code);
      assert.match(r.out, /no-eval/, code);
    });
  }
});

test('security-scan: アプリの esc()・URL の確認を弱めると失敗する（P1-R6-M01・M02）', () => {
  for (const [from, to] of [['.replaceAll("<","&lt;")', '.replaceAll("< ","&lt;")'], ['return url.href;', 'return value;'], ['"nearly-equal-joy.jp"]', '"nearly-equal-joy.jp","evil.example"]']]) {
    const dir = copyApp();
    withDir(dir, () => {
      edit(dir, 'js/app.js', (t) => t.replace(from, to));
      const r = run('security-scan.mjs', ['--root', dir]);
      assert.equal(r.code, 1, `${from} → ${to} を見逃した\n${r.out}`);
    });
  }
});

test('security-scan: esc() を通していない HTML の出力が1件でもあれば失敗する。基準を書き換えても許されない', () => {
  const dir = copyApp();
  withDir(dir, () => {
    edit(dir, 'js/app.js', (t) => t.replace('<b>${esc(m.name)}</b>', '<b>${m.name}</b>'));
    const r = run('security-scan.mjs', ['--root', dir]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /js\/app\.js:\d+ データをそのまま差し込んでいる: m\.name/, r.out);
  });
  // 基準ファイルの「許す件数」は 0 で固定
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-secbase-'));
  withDir(copy, () => {
    for (const name of ['scripts', 'js', 'tools', 'tests', 'service-worker.js', 'package.json']) fs.cpSync(path.join(REPO_ROOT, name), path.join(copy, name), { recursive: true });
    fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(copy, 'node_modules'));
    const file = path.join(copy, 'tests', 'fixtures', 'security-baseline.json');
    const scan = () => spawnSync(process.execPath, [path.join(copy, 'scripts', 'security-scan.mjs')], { cwd: copy, encoding: 'utf8' });
    assert.equal(scan().status, 0, scan().stdout + scan().stderr);
    fs.writeFileSync(file, JSON.stringify({ counts: { unproven: 1 } }));
    assert.equal(scan().status, 1);
    fs.rmSync(file);
    assert.equal(scan().status, 1);
  });
});

test('typecheck-runtime: 現行ツリーは基準内。型指摘が増えると失敗する', () => {
  assert.equal(run('typecheck-runtime.mjs', ['--root', root]).code, 0);
  const dir = copyApp();
  withDir(dir, () => {
    edit(dir, 'js/rules.js', (t) => `${t}\n/** @type {string} */\nconst pmTypeProbe = 1;\n`);
    const r = run('typecheck-runtime.mjs', ['--root', dir]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /js\/rules\.js: TS\d+ .*が増加 \(0 → 1\)/);
  });
});


/** scripts/ だけを node_modules の無い場所へ複製する（依存パッケージ不足の再現）。 */
function copyScriptsWithoutDeps() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-nodeps-'));
  fs.cpSync(path.join(REPO_ROOT, 'scripts'), path.join(dir, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(dir, 'package.json'));
  return dir;
}

test('security-scan: 依存パッケージ（eslint）が無いときは「問題あり(1)」ではなく「実行不能(2)」で失敗する', () => {
  const dir = copyScriptsWithoutDeps();
  withDir(dir, () => {
    const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'security-scan.mjs'), '--root', root], { encoding: 'utf8', timeout: 60000, cwd: dir });
    assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
    assert.match(`${r.stdout}${r.stderr}`, /実行できません/);
  });
});

test('typecheck-runtime: 依存・設定が欠けた環境では合格にならない（typescript が親ディレクトリから解決される環境もあるため終了コードは 1 か 2）', () => {
  const dir = copyScriptsWithoutDeps();
  withDir(dir, () => {
    const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'typecheck-runtime.mjs'), '--root', root], { encoding: 'utf8', timeout: 60000, cwd: dir });
    assert.ok(r.status === 1 || r.status === 2, `合格してしまった: ${r.stdout}${r.stderr}`);
  });
});

test('typecheck-runtime: 診断のメッセージが変わる（同数の別指摘へ入れ替わる）と失敗する', () => {
  const dir = copyApp();
  withDir(dir, () => {
    // 既存の型指摘を1件、同じファイル・同じコードのまま別メッセージの指摘へ置き換える
    edit(dir, 'js/storage.js', (t) => `/** @type {number} */ const pmSwapProbe = "x";\n${t}`);
    const r = run('typecheck-runtime.mjs', ['--root', dir]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /pmSwapProbe|TS2322/);
  });
});

test('check-workflows: 現行の CI は最小権限・checkout 認証情報なし', () => {
  const r = run('check-workflows.mjs', ['--root', REPO_ROOT]);
  assert.equal(r.code, 0, r.out);
});

/** 一時ルートに package-lock.json を置く（コンテナの Playwright の版の照合に使う。第3回）。 @param {string} dir */
const seedLock = (dir) => fs.copyFileSync(path.join(REPO_ROOT, 'package-lock.json'), path.join(dir, 'package-lock.json'));

/** ci.yml を変異させたものを検査し、終了コード1＋期待メッセージを確認する。 */
function expectWorkflowFailure(/** @type {string} */ label, /** @type {string} */ text, /** @type {RegExp} */ pattern) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-wf-'));
  withDir(dir, () => {
    fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
    seedLock(dir);
    fs.writeFileSync(path.join(dir, '.github/workflows/ci.yml'), text);
    const r = run('check-workflows.mjs', ['--root', dir]);
    assert.equal(r.code, 1, `${label} を検出できない（終了コード ${r.code}）\n${r.out}`);
    assert.match(r.out, pattern, `${label}: 期待したメッセージが無い\n${r.out}`);
  });
}

test('check-workflows: 権限・トリガ・外部コード実行の変異をすべて検出する（メッセージも確認）', () => {
  const base = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  /** @type {[string, string, RegExp][]} */
  const mutations = [
    ['write 権限', base.replace('\n  contents: read', '\n  contents: write'), /contents: read.*だけ|write/],
    ['security-events: write の追加', base.replace('\n  contents: read\n', '\n  contents: read\n  security-events: write\n'), /write|contents: read/],
    ['read-all', base.replace(/^permissions:\n {2}contents: read\n/m, 'permissions: read-all\n'), /contents: read/],
    ['権限の追加（id-token: read でも許可しない）', base.replace('\n  contents: read\n', '\n  contents: read\n  id-token: read\n'), /contents: read.*だけ/],
    ['pull_request_target', base.replace('  pull_request:\n', '  pull_request_target:\n'), /pull_request_target/],
    ['permissions 欠落', base.replace(/^permissions:\n {2}contents: read\n/m, ''), /permissions: がありません/],
    ['curl|sh', `${base}\n      - run: curl -fsSL https://example.com/x.sh | sh\n`, /curl \| sh/],
    ['ジョブ単位の write', base.replace(/\n {2}static:\n/, '\n  static:\n    permissions:\n      contents: write\n'), /ジョブ単位の permissions|write/],
  ];
  for (const [label, text, pattern] of mutations) expectWorkflowFailure(label, text, pattern);
});

test('check-workflows: checkout はステップ単位で persist-credentials: false が必須（別ステップに書いてあっても通さない）', () => {
  const base = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  // 1つ目の checkout だけから外す（2つ目には残る＝ファイル全体の grep なら誤って通ってしまう変異）
  const first = base.replace(/\n {8}with:\n {10}persist-credentials: false/, '');
  assert.notEqual(first, base, '変異が適用されていない');
  expectWorkflowFailure('1つの checkout だけ persist-credentials 欠落', first, /persist-credentials/);
  expectWorkflowFailure('checkout 全部で欠落', base.replace(/\n {8}with:\n {10}persist-credentials: false/g, ''), /persist-credentials/);
});

test('check-workflows: npm ci の --ignore-scripts と npm audit のステップが必須', () => {
  const base = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  expectWorkflowFailure('--ignore-scripts 欠落', base.replace(/npm ci --ignore-scripts/g, 'npm ci'), /--ignore-scripts/);
  expectWorkflowFailure('npm audit 欠落', base.replace(/^.*npm audit.*\n/gm, ''), /npm audit/);
});

test('check-workflows: uses は完全なコミットSHA固定が必須（タグ固定はエラー）', () => {
  const base = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  expectWorkflowFailure('タグ固定', base.replace(/(actions\/setup-node)@[0-9a-f]{40}/, '$1@v4'), /コミットSHA/);
});


/** deploy-pages.yml を変異させ、ci.yml と並べた状態で検査する。 */
function expectDeployFailure(/** @type {string} */ label, /** @type {string} */ text, /** @type {RegExp} */ pattern) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-wfd-'));
  withDir(dir, () => {
    fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
    seedLock(dir);
    fs.copyFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), path.join(dir, '.github/workflows/ci.yml'));
    fs.writeFileSync(path.join(dir, '.github/workflows/deploy-pages.yml'), text);
    const r = run('check-workflows.mjs', ['--root', dir]);
    assert.equal(r.code, 1, `${label} を検出できない（終了コード ${r.code}）\n${r.out}`);
    assert.match(r.out, pattern, `${label}: 期待したメッセージが無い\n${r.out}`);
  });
}

test('check-workflows: 公開用ワークフローは pages/id-token の write を deploy ジョブにだけ許し、他の逸脱はすべて検出する', () => {
  const base = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/deploy-pages.yml'), 'utf8');
  // 現行は合格（例外が正しく効いている）
  const okDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-wfd-ok-'));
  withDir(okDir, () => {
    fs.mkdirSync(path.join(okDir, '.github/workflows'), { recursive: true });
    seedLock(okDir);
    fs.copyFileSync(path.join(REPO_ROOT, '.github/workflows/deploy-pages.yml'), path.join(okDir, '.github/workflows/deploy-pages.yml'));
    fs.copyFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), path.join(okDir, '.github/workflows/ci.yml'));
    const r = run('check-workflows.mjs', ['--root', okDir]);
    assert.equal(r.code, 0, r.out);
  });
  /** @type {[string, string, RegExp][]} */
  const mutations = [
    ['deploy の contents を write に', base.replace('      actions: read\n      pages: write\n', '      actions: read\n      pages: write\n      contents: write\n'), /ちょうど5つ|重複/],
    ['deploy の id-token を削除', base.replace('      id-token: write\n', ''), /ちょうど5つ/],
    ['deploy に別の write を追加', base.replace('      pages: write\n', '      pages: write\n      packages: write\n'), /ちょうど5つ/],
    ['test ジョブに write を追加', base.replace('    timeout-minutes: 40\n', '    timeout-minutes: 40\n    permissions:\n      pages: write\n'), /ジョブ単位の permissions は書かないでください/],
    ['build ジョブに pages: write を追加', base.replace('      deployments: read\n    outputs:', '      deployments: read\n      pages: write\n    outputs:'), /contents: read と deployments: read 以外は不可/],
    ['トップレベルに pages: write', base.replace(/^permissions:\n {2}contents: read\n/m, 'permissions:\n  contents: read\n  pages: write\n'), /トップレベルの permissions/],
    ['pull_request トリガ', base.replace('  push:\n    branches: [main]\n', '  pull_request:\n  push:\n    branches: [main]\n'), /push（main）だけ/],
    ['main 以外のブランチ', base.replace('branches: [main]', 'branches: [main, phase0]'), /branches: \[main\]/],
    ['deploy ジョブで別のシェル実行', base.replace('      - id: deployment\n', '      - run: echo hi\n      - id: deployment\n'), /実行してよいコマンドは node scripts\/check-published\.mjs --require・node scripts\/check-artifact\.mjs だけ/],
    ['deploy ジョブで2回目のチェックアウト', base.replace('      - id: deployment\n', '      - uses: actions/checkout@df4cb1c069e1874edd31b4311f1884172cec0e10\n        with:\n          persist-credentials: false\n      - id: deployment\n'), /決められた並び/],
    ['dist 以外を公開（リポジトリ全体）', base.replace('          path: dist\n', '          path: .\n'), /path: dist/],
    ['公開前の check を省略', base.replace(/^.*npm run check.*\n/m, ''), /npm run check/],
    ['タグ固定', base.replace(/(actions\/deploy-pages)@[0-9a-f]{40}/, '$1@v4'), /コミットSHA/],
    ['仮のSHA', base.replace(/(actions\/deploy-pages)@[0-9a-f]{40}/, '$1@0123456789abcdef0123456789abcdef01234567'), /仮の値/],
    ['environment の欠落', base.replace(/ {4}environment:\n {6}name: github-pages\n {6}url: .*\n/, ''), /environment/],
  ];
  for (const [label, text, pattern] of mutations) {
    assert.notEqual(text, base, `${label}: 変異が適用されていない`);
    expectDeployFailure(label, text, pattern);
  }
});

test('check-workflows（M-05）: 第三者監査で見逃しが確認された変異と、その類型をすべて検出する（公開用）', () => {
  const base = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/deploy-pages.yml'), 'utf8');
  /** @type {[string, string, RegExp][]} */
  const mutations = [
    ['検査ステップを if: false で飛ばす', base.replace('        run: npm run check\n', '        if: false\n        run: npm run check\n'), /if: は使えません/],
    ['検査を if: always() 付きにする', base.replace('      - run: npm run lint\n', '      - if: always()\n        run: npm run lint\n'), /if: は使えません/],
    ['release トリガーを追加', base.replace('    branches: [main]\n', '    branches: [main]\n  release:\n'), /push（main）だけ/],
    ['workflow_dispatch を追加', base.replace('    branches: [main]\n', '    branches: [main]\n  workflow_dispatch:\n'), /push（main）だけ/],
    ['push にタグ条件を追加', base.replace('    branches: [main]\n', '    branches: [main]\n    tags: ["*"]\n'), /branches: \[main\]/],
    ['ビルド後に tests を dist へコピー（同じ行）', base.replace('        run: npm run build\n', '        run: npm run build && cp -r tests dist/\n'), /決められた並び/],
    ['ビルド後に別の手順を追加', base.replace('      - name: E2E（dist を対象）\n', '      - run: cp -r tests dist/\n      - name: E2E（dist を対象）\n'), /決められた並び/],
    ['dist:verify を省略', base.replace(/^.*\n.*npm run dist:verify\n/m, ''), /決められた並び/],
    ['E2E を省略', base.replace(/ {6}- name: E2E（dist を対象）\n.*\n.*\n.*\n/, ''), /決められた並び/],
    ['未知の Action を追加（SHA 固定でも不可）', base.replace('      - run: npm ci --ignore-scripts\n', '      - uses: someone/evil-action@0000000000000000000000000000000000000001\n      - run: npm ci --ignore-scripts\n'), /許可されていない Action/],
    ['許可 Action の SHA 差し替え', base.replace('actions/setup-node@48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e', 'actions/setup-node@1111111111111111111111111111111111111112'), /SHAが許可リストと異なります/],
    ['E2E に continue-on-error', base.replace('        run: npm run test:e2e\n', '        run: npm run test:e2e\n        continue-on-error: true\n'), /continue-on-error は使えません/],
    ['E2E の対象をソースに変更', base.replace('        run: npm run test:e2e\n        env:\n          PM_ROOT: dist\n', '        run: npm run test:e2e\n        env:\n          PM_ROOT: .\n'), /PM_ROOT: dist/],
    ['ジョブ単位の env', base.replace('    timeout-minutes: 40\n', '    timeout-minutes: 40\n    env:\n      PM_ROOT: dist\n'), /許可されていない設定「env」/],
    ['トップレベルの env', base.replace('concurrency:\n', 'env:\n  X: "1"\nconcurrency:\n'), /トップレベルに許可されていないキー「env」/],
    ['複数行の run', base.replace('        run: npm run check\n', '        run: |\n          npm run check\n'), /複数行の run/],
    ['working-directory の追加', base.replace('        run: npm run check\n', '        run: npm run check\n        working-directory: dist\n'), /許可されていない設定「working-directory」/],
    ['YAML アンカー', base.replace('  build:\n', '  build: &b\n'), /アンカー/],
    ['upload に別の入力を追加', base.replace('          path: dist\n', '          path: dist\n          retention-days: 90\n'), /path: dist/],
    ['upload の名前を固定名に戻す（試行をまたいで同じ名前になる。M01）', base.replace('          name: github-pages-${{ github.run_id }}-${{ github.run_attempt }}\n', '          name: github-pages\n'), /path: dist と、実行・試行ごとに一意の name/],
    ['upload の名前から試行番号を外す（M01）', base.replace('          name: github-pages-${{ github.run_id }}-${{ github.run_attempt }}\n', '          name: github-pages-${{ github.run_id }}\n'), /一意の name/],
    ['ジョブの追加', `${base}\n  extra:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - run: npm run build\n`, /build・test・deploy だけ/],
  ];
  for (const [label, text, pattern] of mutations) {
    assert.notEqual(text, base, `${label}: 変異が適用されていない`);
    expectDeployFailure(label, text, pattern);
  }
});

test('check-workflows（M-05）: CI の検査の省略・抜け道を検出する', () => {
  const base = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  /** @type {[string, string, RegExp][]} */
  const mutations = [
    ['release トリガー', base.replace('  pull_request:\n', '  pull_request:\n  release:\n'), /トリガーは push（main）と pull_request だけ/],
    ['pull_request に条件', base.replace('  pull_request:\n', '  pull_request:\n    paths: ["docs/**"]\n'), /pull_request に条件/],
    ['E2E のステップを削除', base.replace(/ {6}- name: E2E\n.*\n.*\n.*\n/, ''), /必須の手順がありません: npm run test:e2e/],
    ['lint のステップを削除', base.replace('      - run: npm run lint\n', ''), /必須の手順がありません: npm run lint/],
    ['検査を if: false', base.replace('      - run: npm run check\n', '      - if: false\n        run: npm run check\n'), /if: は使えません/],
    ['E2E に continue-on-error', base.replace('        run: npm run test:e2e\n', '        run: npm run test:e2e\n        continue-on-error: true\n'), /continue-on-error は使えません/],
    ['許可外のコマンド', base.replace('      - run: npm run lint\n', '      - run: npm run lint\n      - run: echo hi\n'), /許可されていないコマンド/],
    ['検査コマンドの書き換え（|| true で握りつぶし）', base.replace('      - run: npm run check\n', '      - run: npm run check || true\n'), /許可されていないコマンド/],
    ['未知の Action', base.replace('      - run: npm run lint\n', '      - uses: someone/evil-action@0000000000000000000000000000000000000001\n      - run: npm run lint\n'), /許可されていない Action/],
    ['公開用 Action を CI で使う', base.replace('      - run: npm run lint\n', '      - uses: actions/deploy-pages@cd2ce8fcbc39b97be8ca5fce6e763baed58fa128\n      - run: npm run lint\n'), /許可されていない Action/],
    ['secrets の参照', base.replace('      - run: npm run lint\n', '      - run: npm run lint\n        env:\n          T: ${{ secrets.TOKEN }}\n'), /secrets|env/],
  ];
  for (const [label, text, pattern] of mutations) {
    assert.notEqual(text, base, `${label}: 変異が適用されていない`);
    expectWorkflowFailure(label, text, pattern);
  }
});

test('check-workflows（r8）: 第三者監査で見逃しが確認された4種と、その同類をすべて検出する（公開用）', () => {
  const base = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/deploy-pages.yml'), 'utf8');
  /** @type {[string, string, RegExp][]} */
  const mutations = [
    // 第三者監査で報告された4種
    ['checkout に ref（別ブランチを公開）', base.replace('          persist-credentials: false\n', '          persist-credentials: false\n          ref: some-branch\n'), /checkout の入力は persist-credentials: false だけ/],
    ['引用符付きのジョブ条件 "if"', base.replace('  deploy:\n    name:', '  deploy:\n    "if": false\n    name:'), /引用符付きのキー/],
    ['deploy ジョブの permissions を削除', base.replace('    permissions:\n      contents: read\n      deployments: read\n      actions: read\n      pages: write\n      id-token: write\n', ''), /ちょうど5つが必要/],
    ['deploy-pages の artifact_name を固定名にする（M01）', base.replace('          artifact_name: ${{ needs.build.outputs.artifact_name }}\n', '          artifact_name: github-pages\n'), /deploy-pages の入力（with）が許可されたものと違います/],
    ['deploy-pages の artifact_name を deploy で計算し直す（M01）', base.replace('          artifact_name: ${{ needs.build.outputs.artifact_name }}\n', '          artifact_name: github-pages-${{ github.run_id }}-${{ github.run_attempt }}\n'), /deploy-pages の入力（with）が許可されたものと違います/],
    ['deploy-pages の artifact_name を外す（既定の github-pages になる）', base.replace('        with:\n          artifact_name: ${{ needs.build.outputs.artifact_name }}\n', ''), /deploy-pages の入力（with）が許可されたものと違います/],
    // 同類: Action の入力・権限・属性
    ['checkout に repository', base.replace('          persist-credentials: false\n', '          persist-credentials: false\n          repository: someone/other\n'), /checkout の入力は persist-credentials: false だけ/],
    ['checkout に fetch-depth', base.replace('          persist-credentials: false\n', '          persist-credentials: false\n          fetch-depth: 0\n'), /checkout の入力/],
    ['setup-node の入力を変更', base.replace('          node-version-file: .nvmrc\n', '          node-version: 18\n'), /setup-node の入力（with）が許可されたものと違います/],
    ['upload-pages-artifact に入力を追加', base.replace('          path: dist\n', '          path: dist\n          retention-days: 1\n'), /path: dist/],
    ['フロー形式の with', base.replace('        with:\n          path: dist\n', '        with: { path: . }\n'), /フロー形式/],
    ['build の deployments: read を write に', base.replace('      deployments: read\n', '      deployments: write\n'), /contents: read と deployments: read 以外は不可|write/],
    ['build の permissions を削除（公開版との比較ができない）', base.replace('    permissions:\n      contents: read\n      deployments: read\n', ''), /permissions は .*deployments.*read.*にしてください/],
    ['deploy の environment の url を変更', base.replace('      url: ${{ steps.deployment.outputs.page_url }}\n', '      url: https://example.com\n'), /environment/],
    ['deploy-pages の id を削除', base.replace('      - id: deployment\n        uses:', '      - uses:'), /id は deployment/],
    // 同類: 重複キー
    ['トップレベルの permissions を重複', base.replace('concurrency:\n', 'permissions:\n  contents: read\nconcurrency:\n'), /重複/],
    ['トリガー push を重複', base.replace('    branches: [main]\n', '    branches: [main]\n  push:\n    branches: [main]\n'), /重複/],
    ['ステップ内で run を重複', base.replace('        run: npm run check\n', '        run: npm run check\n        run: echo skipped\n'), /重複/],
    ['ジョブを重複（後勝ちで別内容）', `${base}  build:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - run: npm run build\n`, /重複/],
    // 同類: 未知の属性・defaults・shell
    ['トップレベルの defaults', base.replace('concurrency:\n', 'defaults:\n  run:\n    shell: bash\nconcurrency:\n'), /トップレベルに許可されていないキー「defaults」/],
    ['ジョブの defaults', base.replace('    timeout-minutes: 40\n', '    timeout-minutes: 40\n    defaults:\n      run:\n        working-directory: dist\n'), /許可されていない設定「defaults」/],
    ['ジョブの strategy', base.replace('    timeout-minutes: 40\n', '    timeout-minutes: 40\n    strategy:\n      fail-fast: false\n'), /許可されていない設定「strategy」/],
    ['container の無いジョブ（build）に container', base.replace('    timeout-minutes: 15\n', '    timeout-minutes: 15\n    container: node:22\n'), /ジョブ build に container は付けないでください/],
    ['ジョブの if', base.replace('    timeout-minutes: 40\n', '    timeout-minutes: 40\n    if: false\n'), /許可されていない設定「if」/],
    ['ステップの shell', base.replace('        run: npm run check\n', '        run: npm run check\n        shell: sh -c "exit 0"\n'), /許可されていない設定「shell」/],
    ['ステップの timeout-minutes', base.replace('        run: npm run check\n', '        run: npm run check\n        timeout-minutes: 1\n'), /許可されていない設定「timeout-minutes」/],
    // 同類: 必須ステップの欠落・重複・順序
    ['公開版との比較を省略', base.replace(/ {6}- name: 公開版との比較.*\n.*\n.*\n.*\n/, ''), /決められた並び/],
    ['npm audit を省略', base.replace(/^.*\n.*npm audit --audit-level=high\n/m, ''), /決められた並び/],
    ['検査を2回（重複）', base.replace('      - run: npm run lint\n', '      - run: npm run lint\n      - run: npm run lint\n'), /決められた並び/],
    ['順序の入れ替え（E2E を build より前に）', base.replace('        run: npm run build\n', '        run: npm run dist:verify\n').replace('        run: npm run dist:verify\n      - uses: actions/upload-pages', '        run: npm run build\n      - uses: actions/upload-pages'), /決められた並び/],
    // 同類: 連続デプロイ・トークン
    ['concurrency を取り消し方式に', base.replace('  cancel-in-progress: false\n', '  cancel-in-progress: true\n'), /concurrency/],
    ['concurrency を削除', base.replace('concurrency:\n  group: pages\n  cancel-in-progress: false\n', ''), /concurrency/],
    ['トークンを別のステップにも渡す', base.replace('      - run: npm run lint\n', '      - run: npm run lint\n        env:\n          GH_TOKEN: ${{ github.token }}\n'), /env は付けないで/],
    ['公開版との比較の env を変更', base.replace('          GH_TOKEN: ${{ github.token }}\n', '          GH_TOKEN: ${{ github.token }}\n          PM_ROOT: dist\n'), /env は .*GH_TOKEN.*だけ/],
    ['複雑なキー（?）', base.replace('concurrency:\n', '? concurrency\n: x\nconcurrency:\n'), /複雑なキー|解析できない/],
  ];
  for (const [label, text, pattern] of mutations) {
    assert.notEqual(text, base, `${label}: 変異が適用されていない`);
    expectDeployFailure(label, text, pattern);
  }
});

test('check-workflows（1A-4）: 公開物の作成・照合・配信直前の確認の分離を崩す変異をすべて検出する', () => {
  const base = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/deploy-pages.yml'), 'utf8');
  const digestStep = '      - name: 公開物の照合（build ジョブが登録した公開物と同じであること）\n        run: npm run dist:digest -- --expect\n        env:\n          PM_EXPECTED_DIGEST: ${{ needs.build.outputs.digest }}\n';
  const lastDigest = '      - name: 公開物の照合（テスト後も build ジョブのものと同じであること）\n        run: npm run dist:digest -- --expect\n        env:\n          PM_EXPECTED_DIGEST: ${{ needs.build.outputs.digest }}\n';
  const deployCheck = '      - name: 配信直前の公開版との比較（公開中より古いコミットは配信しない。deploy だけの再実行でも動く）\n        run: node scripts/check-published.mjs --require\n        env:\n          GH_TOKEN: ${{ github.token }}\n';
  const deployEnv = '        run: node scripts/check-published.mjs --require\n        env:\n          GH_TOKEN: ${{ github.token }}\n      - name: 配信する公開物の照合';
  const artifactStep = '      - name: 配信する公開物の照合（build ジョブが登録した名前の公開物がちょうど1件で、ID が一致すること）\n        run: node scripts/check-artifact.mjs\n        env:\n          GH_TOKEN: ${{ github.token }}\n          PM_EXPECTED_ARTIFACT_ID: ${{ needs.build.outputs.artifact_id }}\n          PM_PAGES_ARTIFACT: ${{ needs.build.outputs.artifact_name }}\n';
  /** @type {[string, string, RegExp][]} */
  const mutations = [
    ['build ジョブで依存を入れる（第三者のコードが公開物の作成前に動く）', base.replace('      - name: 公開物（dist）の作成\n', '      - run: npm ci --ignore-scripts\n      - name: 公開物（dist）の作成\n'), /build ジョブで依存パッケージを入れてはいけません/],
    ['test ジョブに deployments: read', base.replace('    needs: build\n', '    needs: build\n    permissions:\n      deployments: read\n'), /ジョブ単位の permissions は書かないでください/],
    ['公開物の照合を省略', base.replace(digestStep, ''), /決められた並び/],
    ['テスト後の照合を省略', base.replace(lastDigest, ''), /決められた並び/],
    ['照合の期待値をすり替える', base.replace('          PM_EXPECTED_DIGEST: ${{ needs.build.outputs.digest }}\n', '          PM_EXPECTED_DIGEST: 0000\n'), /env は .*PM_EXPECTED_DIGEST/],
    ['build の outputs を書き換える', base.replace('      digest: ${{ steps.digest.outputs.digest }}\n', '      digest: x\n'), /outputs は/],
    ['build の outputs を削除', base.replace('    outputs:\n      digest: ${{ steps.digest.outputs.digest }}\n', ''), /outputs は/],
    ['test ジョブに outputs を付ける', base.replace('    needs: build\n', '    needs: build\n    outputs:\n      x: y\n'), /outputs は付けないで/],
    ['要約のステップの id を変える', base.replace('        id: digest\n', '        id: other\n'), /id は digest/],
    ['deploy の needs から test を外す', base.replace('    needs: [build, test]\n', '    needs: build\n'), /needs: \[build, test\]/],
    ['配信直前の確認を省略', base.replace(deployCheck, ''), /決められた並び/],
    ['配信直前の確認のトークンを外す', base.replace(deployEnv, '        run: node scripts/check-published.mjs --require\n      - name: 配信する公開物の照合'), /GH_TOKEN/],
    ['deploy で npm run を使う（pre・post スクリプトが動く。L01）', base.replace('        run: node scripts/check-published.mjs --require\n', '        run: npm run published:check\n'), /実行してよいコマンドは node/],
    ['配信直前の確認の --require を外す（GitHub の外として素通りする）', base.replace('        run: node scripts/check-published.mjs --require\n', '        run: node scripts/check-published.mjs\n'), /実行してよいコマンドは node/],
    ['公開物の名前の受け渡しを外す', base.replace('          PM_PAGES_ARTIFACT: ${{ needs.build.outputs.artifact_name }}\n', ''), /env は .*PM_PAGES_ARTIFACT/],
    ['公開物の名前を deploy で計算し直す', base.replace('          PM_PAGES_ARTIFACT: ${{ needs.build.outputs.artifact_name }}\n', '          PM_PAGES_ARTIFACT: github-pages-${{ github.run_id }}-${{ github.run_attempt }}\n'), /env は .*PM_PAGES_ARTIFACT/],
    ['build の outputs から公開物の名前を外す', base.replace('      artifact_name: github-pages-${{ github.run_id }}-${{ github.run_attempt }}\n', ''), /outputs は/],
    ['deploy ジョブで依存を入れる', base.replace('      - id: deployment\n', '      - run: npm ci --ignore-scripts\n      - id: deployment\n'), /実行してよいコマンドは node scripts\/check-published\.mjs --require・node scripts\/check-artifact\.mjs だけ/],
    ['公開物の ID の照合を省略', base.replace(artifactStep, ''), /決められた並び/],
    ['公開物の ID の照合を配信の後に回す', base.replace(artifactStep, '').replace(/( {8}uses: actions\/deploy-pages@[0-9a-f]{40} # v5\.0\.0\n)/, `$1${artifactStep}`), /決められた並び/],
    ['公開物の ID の期待値をすり替える', base.replace('          PM_EXPECTED_ARTIFACT_ID: ${{ needs.build.outputs.artifact_id }}\n', '          PM_EXPECTED_ARTIFACT_ID: 1\n'), /env は .*PM_EXPECTED_ARTIFACT_ID/],
    ['deploy の actions: read を外す', base.replace('      actions: read\n', ''), /ちょうど5つ/],
    ['deploy に actions: write', base.replace('      actions: read\n', '      actions: write\n'), /ちょうど5つ/],
    ['build の outputs から公開物の ID を外す', base.replace('      artifact_id: ${{ steps.upload.outputs.artifact_id }}\n', ''), /outputs は/],
    ['公開物の登録ステップの id を変える', base.replace('      - id: upload\n', '      - id: other\n'), /id は upload/],
    ['WebKit の E2E を省略', base.replace('      - name: E2E・WebKit（dist を対象）\n        run: npm run test:e2e:webkit\n        env:\n          PM_ROOT: dist\n', ''), /決められた並び/],
    ['test ジョブを削除', base.replace(/\n {2}test:\n[\s\S]*?\n(?= {2}deploy:)/, '\n'), /3ジョブが必要|needs/],
  ];
  for (const [label, text, pattern] of mutations) {
    assert.notEqual(text, base, `${label}: 変異が適用されていない`);
    expectDeployFailure(label, text, pattern);
  }
  const ci = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  const noWebkit = ci.replace('      - name: E2E・WebKit\n        run: npm run test:e2e:webkit\n        env:\n          PM_ROOT: dist\n', '');
  assert.notEqual(noWebkit, ci);
  expectWorkflowFailure('CI で WebKit の E2E を省略', noWebkit, /必須の手順がありません: npm run test:e2e:webkit/);
});

test('check-workflows（r8）: CI の同類の見逃しも検出する', () => {
  const base = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  /** @type {[string, string, RegExp][]} */
  const mutations = [
    ["引用符付きのジョブ条件 'if'", base.replace('  static:\n    name:', "  static:\n    'if': false\n    name:"), /引用符付きのキー/],
    ['checkout に ref', base.replace('          persist-credentials: false\n', '          persist-credentials: false\n          ref: other\n'), /checkout の入力は persist-credentials: false だけ/],
    ['公開版との比較を省略', base.replace(/ {6}- name: 公開版との比較.*\n.*\n.*\n.*\n/, ''), /必須の手順がありません: npm run published:check/],
    ['衣装追加の PR の範囲の検査を省略', base.replace(/ {6}- name: 衣装追加の PR の範囲.*\n.*\n/, ''), /必須の手順がありません: npm run pr:scope/],
    ['衣装追加の PR の範囲の検査を飛ばす条件', base.replace('        run: npm run pr:scope\n', "        if: github.actor != 'x'\n        run: npm run pr:scope\n"), /if: は使えません/],
    ['衣装追加の PR の範囲の検査の失敗を無視', base.replace('        run: npm run pr:scope\n', '        run: npm run pr:scope\n        continue-on-error: true\n'), /continue-on-error は使えません/],
    ['static の fetch-depth を外す', base.replace(/ {10}fetch-depth: 2.*\n/, ''), /checkout の入力は/],
    ['static の fetch-depth を変える', base.replace('fetch-depth: 2', 'fetch-depth: 1'), /checkout の入力は/],
    ['e2e の checkout に fetch-depth', base.replace(/( {4}container:[\s\S]*?persist-credentials: false\n)/, '$1          fetch-depth: 2\n'), /checkout の入力は/],
    ['E2E ジョブの needs を削除', base.replace('    needs: static\n', ''), /needs は static/],
    ['E2E ジョブに permissions を追加', base.replace('    needs: static\n', '    needs: static\n    permissions:\n      contents: read\n'), /ジョブ単位の permissions は書かないで/],
    ['static の deployments: read を削除', base.replace('      deployments: read\n', ''), /ジョブ単位の permissions/],
    ['成果物保存の if を変更', base.replace('        if: always()\n', "        if: github.ref == 'refs/heads/main'\n"), /if: は使えません/],
    ['成果物保存の入力を変更', base.replace('          retention-days: 14\n', '          retention-days: 90\n'), /upload-artifact の入力（with）/],
    ['ステップの重複キー（env）', base.replace('        env:\n          PM_ROOT: dist\n      - name: セキュリティ回帰', '        env:\n          PM_ROOT: dist\n        env:\n          PM_ROOT: .\n      - name: セキュリティ回帰'), /重複/],
    ['ジョブの追加', `${base}  extra:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - run: npm run lint\n`, /CI のジョブは static・e2e だけ/],
    ['ジョブの services', base.replace('    needs: static\n', '    needs: static\n    services:\n      db:\n        image: x\n'), /許可されていない設定「services」/],
    ['concurrency の変更', base.replace('  cancel-in-progress: true\n', '  cancel-in-progress: false\n'), /concurrency/],
  ];
  for (const [label, text, pattern] of mutations) {
    assert.notEqual(text, base, `${label}: 変異が適用されていない`);
    expectWorkflowFailure(label, text, pattern);
  }
});

test('check-workflows（第3回）: E2E のコンテナ（Playwright 公式イメージ・digest 固定・root 以外）を崩す変異をすべて検出する', () => {
  const deploy = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/deploy-pages.yml'), 'utf8');
  const ci = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  const image = 'mcr.microsoft.com/playwright:v1.63.0-noble@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27';
  const block = `    container:\n      image: ${image}\n      options: --user 1001 --shm-size=1g\n`;
  assert.ok(deploy.includes(block) && ci.includes(block), '現行のワークフローにコンテナの設定が無い');
  const wrong = /container は image: mcr\.microsoft\.com\/playwright:v1\.63\.0-noble@sha256:[0-9a-f]{64}・options: --user 1001 --shm-size=1g の2つだけ/;
  /** @type {[string, string, RegExp][]} */
  const deployMutations = [
    ['digest を外す（タグだけ）', deploy.replace(`image: ${image}`, 'image: mcr.microsoft.com/playwright:v1.63.0-noble'), wrong],
    ['digest を差し替える', deploy.replace(`image: ${image}`, `image: ${image.replace('eff16c30', 'aaaaaaaa')}`), wrong],
    ['別のイメージ', deploy.replace(`image: ${image}`, `image: ${image.replace('mcr.microsoft.com/playwright', 'docker.io/someone/playwright')}`), wrong],
    ['root で動かす（--user を外す）', deploy.replace('      options: --user 1001 --shm-size=1g\n', '      options: --shm-size=1g\n'), wrong],
    ['特権を足す', deploy.replace('      options: --user 1001 --shm-size=1g\n', '      options: --user 1001 --shm-size=1g --privileged\n'), wrong],
    ['options を外す', deploy.replace('      options: --user 1001 --shm-size=1g\n', ''), wrong],
    ['コンテナに env を足す', deploy.replace('      options: --user 1001 --shm-size=1g\n', '      options: --user 1001 --shm-size=1g\n      env:\n        NODE_OPTIONS: --require ./x.js\n'), wrong],
    ['options を次の行へ続けて特権を足す（YAML では1つの値としてつながる）', deploy.replace('      options: --user 1001 --shm-size=1g\n', '      options: --user 1001 --shm-size=1g\n        --privileged\n'), wrong],
    ['コンテナに volumes を足す（深い行）', deploy.replace('      options: --user 1001 --shm-size=1g\n', '      options: --user 1001 --shm-size=1g\n      volumes:\n        - /:/host\n'), wrong],
    ['test ジョブのコンテナを外す（apt で取得する元の形）', deploy.replace(block, ''), /ジョブ test の container は image: .*現状: なし/],
    ['1行の container（短い書き方）', deploy.replace(block, `    container: ${image}\n`), wrong],
    ['deploy ジョブに container', deploy.replace('    timeout-minutes: 10\n', '    timeout-minutes: 10\n    container: node:22\n'), /ジョブ deploy に container は付けないでください/],
    ['setup-node の npm キャッシュを外す（既定に戻す）', deploy.replace('          package-manager-cache: false\n', ''), /setup-node の入力（with）が許可されたものと違います/],
    ['setup-node の npm キャッシュを有効にする', deploy.replace('          package-manager-cache: false\n', '          package-manager-cache: true\n'), /setup-node の入力（with）が許可されたものと違います/],
    ['test ジョブでブラウザを apt で取り直す', deploy.replace('      - name: E2E（dist を対象）\n', '      - run: npm run browsers:install:ci\n      - name: E2E（dist を対象）\n'), /決められた並び/],
  ];
  for (const [label, text, pattern] of deployMutations) {
    assert.notEqual(text, deploy, `${label}: 変異が適用されていない`);
    expectDeployFailure(label, text, pattern);
  }
  /** @type {[string, string, RegExp][]} */
  const ciMutations = [
    ['e2e のコンテナを外す', ci.replace(block, ''), /ジョブ e2e の container は image: .*現状: なし/],
    ['static に container', ci.replace('    timeout-minutes: 15\n', `    timeout-minutes: 15\n${block}`), /ジョブ static に container は付けないでください/],
    ['e2e でブラウザを apt で取り直す', ci.replace('      - run: npm run build\n      - name: E2E\n', '      - run: npm run browsers:install:ci\n      - run: npm run build\n      - name: E2E\n'), /許可されていないコマンドです: npm run browsers:install:ci/],
    ['e2e を root で動かす', ci.replace('      options: --user 1001 --shm-size=1g\n', '      options: --user 0 --shm-size=1g\n'), wrong],
  ];
  for (const [label, text, pattern] of ciMutations) {
    assert.notEqual(text, ci, `${label}: 変異が適用されていない`);
    expectWorkflowFailure(label, text, pattern);
  }
});

test('check-workflows（第3回）: コンテナの Playwright の版が package-lock.json と違う・確かめられないときは失敗する', () => {
  /** @param {(lock: any) => void | 'remove'} change @param {RegExp} pattern */
  const expectLockFailure = (change, pattern) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-wfl-'));
    withDir(dir, () => {
      fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
      for (const f of ['ci.yml', 'deploy-pages.yml']) fs.copyFileSync(path.join(REPO_ROOT, '.github/workflows', f), path.join(dir, '.github/workflows', f));
      const lock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
      if (change(lock) !== 'remove') fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify(lock));
      const r = run('check-workflows.mjs', ['--root', dir]);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, pattern);
    });
  };
  expectLockFailure((lock) => { lock.packages['node_modules/playwright'].version = '1.64.0'; }, /コンテナの Playwright の版（1\.63\.0）が package-lock\.json の playwright（1\.64\.0）と違います/);
  expectLockFailure((lock) => { lock.packages['node_modules/playwright-core'].version = '1.62.0'; }, /package-lock\.json の playwright-core（1\.62\.0）と違います/);
  expectLockFailure((lock) => { delete lock.packages['node_modules/playwright']; }, /package-lock\.json に playwright の版がありません/);
  expectLockFailure(() => 'remove', /package-lock\.json が無いので、コンテナの Playwright の版を確かめられません/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-wfl-'));
  withDir(dir, () => {
    fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
    for (const f of ['ci.yml', 'deploy-pages.yml']) fs.copyFileSync(path.join(REPO_ROOT, '.github/workflows', f), path.join(dir, '.github/workflows', f));
    fs.writeFileSync(path.join(dir, 'package-lock.json'), '{ broken');
    const r = run('check-workflows.mjs', ['--root', dir]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /package-lock\.json を読めないので/);
  });
});

test('check-workflows: 許可リストに無いワークフローファイルは失敗する', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-wfx-'));
  withDir(dir, () => {
    fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
    seedLock(dir);
    fs.copyFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), path.join(dir, '.github/workflows/ci.yml'));
    fs.writeFileSync(path.join(dir, '.github/workflows/other.yml'), 'name: x\non:\n  push:\n    branches: [main]\npermissions:\n  contents: read\njobs:\n  a:\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - run: npm run lint\n');
    const r = run('check-workflows.mjs', ['--root', dir]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /許可されていないワークフロー/);
  });
});

test('check-workflows: deploy-pages.yml 以外のワークフローには pages/id-token の write を許さない', () => {
  const ci = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  expectWorkflowFailure('ci.yml に pages: write', ci.replace(/\n {2}static:\n/, '\n  static:\n    permissions:\n      pages: write\n      id-token: write\n'), /ジョブ単位の permissions|write/);
});

test('既存の単体テスト（23項目）が引き続き通る', () => {
  const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'tests/unit-audit.cjs')], { encoding: 'utf8', timeout: 60000, env: { ...process.env, PM_ROOT: root } });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const text = `${r.stdout}${r.stderr}`;
  assert.match(text, /23/, '23項目の表示が見つからない');
});
