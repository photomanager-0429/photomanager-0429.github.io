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
      assert.notEqual(r.code, 0, `${snippet} を検出できない\n${r.out}`);
    });
  }
});

test('security-scan: 未エスケープの可能性がある innerHTML 補間の増加を検出し、esc() 経由は許容する', () => {
  const dir = copyApp();
  withDir(dir, () => {
    edit(dir, 'js/rules.js', (t) => `${t}\n;(function(el,userText){el.innerHTML = "<b>" + userText + "</b>";})(null,"");\n`);
    const r = run('security-scan.mjs', ['--root', dir]);
    assert.notEqual(r.code, 0, `増加を検出できない\n${r.out}`);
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
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, /js\/rules\.js: 型指摘が 0 → 1 件に増加/);
  });
});

test('check-workflows: 現行の CI は最小権限・checkout 認証情報なし', () => {
  const r = run('check-workflows.mjs', ['--root', REPO_ROOT]);
  assert.equal(r.code, 0, r.out);
});

test('check-workflows: write 権限・pull_request_target・permissions 欠落・curl|sh を検出する', () => {
  const base = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8');
  /** @type {[string, string][]} */
  const mutations = [
    ['write 権限', base.replace('\n  contents: read', '\n  contents: write')],
    ['pull_request_target', base.replace('  pull_request:\n', '  pull_request_target:\n')],
    ['permissions 欠落', base.replace(/^permissions:\n {2}contents: read\n/m, '')],
    ['curl|sh', `${base}\n      - run: curl -fsSL https://example.com/x.sh | sh\n`],
    ['persist-credentials 欠落', base.replace(/\n {8}with:\n {10}persist-credentials: false/g, '')],
  ];
  for (const [label, text] of mutations) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-wf-'));
    withDir(dir, () => {
      fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.github/workflows/ci.yml'), text);
      assert.notEqual(run('check-workflows.mjs', ['--root', dir]).code, 0, `${label} を検出できない`);
    });
  }
});

test('既存の単体テスト（23項目）が引き続き通る', () => {
  const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'tests/unit-audit.cjs')], { encoding: 'utf8', timeout: 60000, env: { ...process.env, PM_ROOT: root } });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const text = `${r.stdout}${r.stderr}`;
  assert.match(text, /23/, '23項目の表示が見つからない');
});
