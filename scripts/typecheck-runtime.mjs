// @ts-check
/**
 * 公開ランタイム（js/*.js・service-worker.js・tools/add-event.js）の型チェック（ラチェット方式）。
 *   node scripts/typecheck-runtime.mjs [--root <dir>] [--update-baseline]
 *
 * ランタイムのファイルには手を入れない（Phase 0 の制約）ため、ファイル内に JSDoc 型注釈や `// @ts-check` は足さず、
 * 外側の設定から `checkJs` で検査する。既存コードには DOM 要素の絞り込み不足（`getElementById(...).value` など）に由来する
 * 指摘が多数あるため、ファイル別の件数を基準として固定し、**増えたらエラー、減ったら基準の更新を促す**。
 * 指摘の大半は DOM 型の絞り込み（TS2339）であり、実行時の不具合を示すものではない。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, resolveRoot, report, exitEnvironment } from './lib/paths.mjs';

const BASELINE = path.join(REPO_ROOT, 'tests', 'fixtures', 'typecheck-baseline.json');
const require = createRequire(import.meta.url);

/** @param {string} root */
export function runtimeTypecheck(root) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-tsc-'));
  try {
    const config = {
      compilerOptions: { target: 'ES2023', module: 'NodeNext', moduleResolution: 'NodeNext', lib: ['ES2023', 'DOM', 'DOM.Iterable', 'WebWorker'], allowJs: true, checkJs: true, noEmit: true, strict: false, skipLibCheck: true, types: [] },
      files: [path.join(REPO_ROOT, 'types', 'globals.d.ts')],
      include: ['js/*.js', 'service-worker.js', 'tools/add-event.js'].map((p) => path.join(root, p)),
    };
    const configPath = path.join(dir, 'tsconfig.json');
    fs.writeFileSync(configPath, JSON.stringify(config));
    /** @type {string} */ let tsc;
    try { tsc = require.resolve('typescript/bin/tsc'); } catch (error) { return exitEnvironment('ランタイムの型チェック', error); }
    const run = spawnSync(process.execPath, [tsc, '-p', configPath, '--pretty', 'false'], { encoding: 'utf8', timeout: 240000 });
    /** @type {Record<string, number>} */ const perFile = {};
    /** @type {Record<string, number>} */ const perCode = {};
    /** 指摘そのもの（ファイル｜コード｜メッセージ）ごとの件数。行・桁は編集で動くので含めない。 */
    /** @type {Record<string, number>} */ const diagnostics = {};
    /** @type {string[]} */ const unparsed = [];
    const scrub = (/** @type {string} */ text) => text.split(root).join('<root>').split(REPO_ROOT).join('<repo>');
    for (const line of `${run.stdout}${run.stderr}`.split('\n')) {
      if (!/error TS\d+/.test(line)) continue; // 継続行（先頭が空白）や空行は対象外
      const m = line.match(/^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/);
      if (!m) { unparsed.push(line.slice(0, 200)); continue; }
      const rel = path.relative(root, path.resolve(m[1])).split(path.sep).join('/');
      const key = `${rel}|${m[4]}|${scrub(m[5]).trim()}`;
      perFile[rel] = (perFile[rel] || 0) + 1;
      perCode[m[4]] = (perCode[m[4]] || 0) + 1;
      diagnostics[key] = (diagnostics[key] || 0) + 1;
    }
    const total = Object.values(perFile).reduce((a, b) => a + b, 0);
    const abnormal = run.status === null || (run.status !== 0 && run.status !== 1 && run.status !== 2) || (run.status !== 0 && total === 0 && unparsed.length === 0);
    return { perFile, perCode, diagnostics, unparsed, total, crashed: abnormal };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const root = resolveRoot(argv);
  const result = runtimeTypecheck(root);
  if (argv.includes('--update-baseline')) {
    if (result.crashed || result.unparsed.length) exitEnvironment('ランタイムの型チェック', new Error(result.unparsed[0] || 'tsc が異常終了しました'));
    fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
    fs.writeFileSync(BASELINE, `${JSON.stringify({ note: 'ランタイムの型チェック指摘（ファイル｜コード｜メッセージ）ごとの件数。新しい指摘・件数の増加は失敗（ラチェット）。減るのは歓迎。', total: result.total, perFile: result.perFile, perCode: result.perCode, diagnostics: result.diagnostics }, null, 2)}\n`);
    console.log(`基準を更新: 合計 ${result.total} 件`);
  } else {
    if (result.crashed) exitEnvironment('ランタイムの型チェック', new Error('tsc が異常終了しました（診断を取得できない）'));
    /** @type {string[]} */ const errors = [];
    /** @type {string[]} */ const warnings = [];
    for (const line of result.unparsed) errors.push(`解析できない診断（見逃し防止のため失敗扱い）: ${line}`);
    if (!fs.existsSync(BASELINE)) errors.push('基準ファイル tests/fixtures/typecheck-baseline.json がありません（--update-baseline で作成）');
    else {
      const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8')).diagnostics;
      if (!base || typeof base !== 'object') errors.push('基準ファイルが旧形式です（diagnostics がありません）。npm run typecheck:baseline で作り直してください');
      else {
        for (const key of new Set([...Object.keys(base), ...Object.keys(result.diagnostics)])) {
          const now = result.diagnostics[key] || 0;
          const before = base[key] || 0;
          const [file, code, ...message] = key.split('|');
          const label = `${file}: ${code} ${message.join('|')}`;
          if (now > before) errors.push(`${label} が増加 (${before} → ${now})`);
          else if (now < before) warnings.push(`${label} が減少 (${before} → ${now})。npm run typecheck:baseline で基準を下げてください`);
        }
      }
    }
    process.exitCode = report('ランタイムの型チェック', { errors, warnings }, [`指摘 ${result.total} 件（コード別: ${JSON.stringify(result.perCode)}）`]);
  }
}
