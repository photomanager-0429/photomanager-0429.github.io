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
  for (const rel of ['package.json', 'CHANGELOG.md']) if (fs.existsSync(path.join(root, rel))) fs.copyFileSync(path.join(root, rel), path.join(dir, rel));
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
    edit(dir, 'index.html', (t) => t.replace('./js/app.js?v=1.01.14', './js/app.js?v=1.01.13'));
    const r = run('version.mjs', ['check', '--root', dir]);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /1\.01\.13|不一致|index\.html/);
  });
});

test('version: CACHE_NAME が版と食い違うと失敗する（旧キャッシュが更新されない事故の防止）', () => {
  const dir = copyApp();
  withDir(dir, () => {
    edit(dir, 'service-worker.js', (t) => t.replace('public-v10114', 'public-v10113'));
    assert.notEqual(run('version.mjs', ['check', '--root', dir]).code, 0);
  });
});

test('version: write で全箇所が一括更新され、再チェックが通る（元の版には影響しない）', () => {
  const dir = copyApp();
  withDir(dir, () => {
    const w = run('version.mjs', ['write', '1.01.99', '--root', dir]);
    assert.equal(w.code, 0, w.out);
    assert.equal(run('version.mjs', ['check', '--root', dir]).code, 0);
    assert.match(fs.readFileSync(path.join(dir, 'service-worker.js'), 'utf8'), /public-v10199/);
    assert.match(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'), /app\.js\?v=1\.01\.99/);
    assert.match(fs.readFileSync(path.join(root, 'service-worker.js'), 'utf8'), /public-v10114/, '元のツリーが変更された');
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

test('security-scan: 現行ツリーは基準内', () => {
  const r = run('security-scan.mjs', ['--root', root]);
  assert.equal(r.code, 0, r.out);
});

test('security-scan: eval・document.write・outerHTML・インラインハンドラ属性の追加を検出する', () => {
  for (const snippet of ['eval("1")', 'new Function("1")', 'document.write("x")', 'el.outerHTML = x', 'el.setAttribute("onclick","x()")']) {
    const dir = copyApp();
    withDir(dir, () => {
      edit(dir, 'js/rules.js', (t) => `${t}\n;(function(el,x){${snippet}})(null,1);\n`);
      const r = run('security-scan.mjs', ['--root', dir]);
      assert.equal(r.code, 1, `${snippet} を検出できない（終了コード ${r.code}）\n${r.out}`);
      assert.match(r.out, /ERROR/, r.out);
    });
  }
});

test('security-scan: 未エスケープの可能性がある innerHTML 補間の増加を検出し、esc() 経由は許容する', () => {
  const dir = copyApp();
  withDir(dir, () => {
    edit(dir, 'js/rules.js', (t) => `${t}\n;(function(el,userText){el.innerHTML = "<b>" + userText + "</b>";})(null,"");\n`);
    const r = run('security-scan.mjs', ['--root', dir]);
    assert.equal(r.code, 1, `増加を検出できない（終了コード ${r.code}）\n${r.out}`);
    assert.match(r.out, /innerHTML/, r.out);
  });
  const dir2 = copyApp();
  withDir(dir2, () => {
    edit(dir2, 'js/rules.js', (t) => `${t}\n;(function(el,userText,esc){el.innerHTML = \`<b>\${esc(userText)}</b>\`;})(null,"",String);\n`);
    const r = run('security-scan.mjs', ['--root', dir2]);
    assert.equal(r.code, 0, r.out);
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

/** ci.yml を変異させたものを検査し、終了コード1＋期待メッセージを確認する。 */
function expectWorkflowFailure(/** @type {string} */ label, /** @type {string} */ text, /** @type {RegExp} */ pattern) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-wf-'));
  withDir(dir, () => {
    fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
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
    fs.copyFileSync(path.join(REPO_ROOT, '.github/workflows/deploy-pages.yml'), path.join(okDir, '.github/workflows/deploy-pages.yml'));
    fs.copyFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), path.join(okDir, '.github/workflows/ci.yml'));
    const r = run('check-workflows.mjs', ['--root', okDir]);
    assert.equal(r.code, 0, r.out);
  });
  /** @type {[string, string, RegExp][]} */
  const mutations = [
    ['deploy に contents: write を追加', base.replace('      pages: write\n', '      pages: write\n      contents: write\n'), /ちょうど2つ/],
    ['deploy の id-token を削除', base.replace('      id-token: write\n', ''), /ちょうど2つ/],
    ['deploy に別の write を追加', base.replace('      pages: write\n', '      pages: write\n      packages: write\n'), /ちょうど2つ/],
    ['build ジョブに write を追加', base.replace('    timeout-minutes: 15\n', '    timeout-minutes: 15\n    permissions:\n      pages: write\n'), /contents: read.*以外|permissions/],
    ['トップレベルに pages: write', base.replace(/^permissions:\n {2}contents: read\n/m, 'permissions:\n  contents: read\n  pages: write\n'), /トップレベルの permissions/],
    ['pull_request トリガ', base.replace('  push:\n    branches: [main]\n', '  pull_request:\n  push:\n    branches: [main]\n'), /push（main）だけ/],
    ['main 以外のブランチ', base.replace('branches: [main]', 'branches: [main, phase0]'), /branches: \[main\]/],
    ['deploy ジョブでシェル実行', base.replace('      - id: deployment\n', '      - run: echo hi\n      - id: deployment\n'), /シェル実行・チェックアウト/],
    ['deploy ジョブでチェックアウト', base.replace('      - id: deployment\n', '      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683\n      - id: deployment\n'), /シェル実行・チェックアウト/],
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
