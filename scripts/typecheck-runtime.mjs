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
import { REPO_ROOT, resolveRoot, report } from './lib/paths.mjs';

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
    const tsc = require.resolve('typescript/bin/tsc');
    const run = spawnSync(process.execPath, [tsc, '-p', configPath, '--pretty', 'false'], { encoding: 'utf8', timeout: 240000 });
    /** @type {Record<string, number>} */ const perFile = {};
    /** @type {Record<string, number>} */ const perCode = {};
    for (const line of `${run.stdout}${run.stderr}`.split('\n')) {
      const m = line.match(/^(.+?)\(\d+,\d+\): error (TS\d+):/);
      if (!m) continue;
      const rel = path.relative(root, path.resolve(m[1])).split(path.sep).join('/');
      perFile[rel] = (perFile[rel] || 0) + 1;
      perCode[m[2]] = (perCode[m[2]] || 0) + 1;
    }
    return { perFile, perCode, total: Object.values(perFile).reduce((a, b) => a + b, 0), crashed: run.status === null || (run.status !== 0 && run.status !== 2 && run.status !== 1) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const root = resolveRoot(argv);
  const result = runtimeTypecheck(root);
  if (argv.includes('--update-baseline')) {
    fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
    fs.writeFileSync(BASELINE, `${JSON.stringify({ note: 'ランタイムの型チェック指摘のファイル別件数。増やさない（ラチェット）', perFile: result.perFile, perCode: result.perCode }, null, 2)}\n`);
    console.log(`基準を更新: 合計 ${result.total} 件`);
  } else {
    /** @type {string[]} */ const errors = [];
    /** @type {string[]} */ const warnings = [];
    if (result.crashed) errors.push('tsc が異常終了しました');
    if (!fs.existsSync(BASELINE)) warnings.push('基準ファイルが無いため増加検出をスキップしました');
    else {
      const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8')).perFile;
      for (const file of new Set([...Object.keys(base), ...Object.keys(result.perFile)])) {
        const now = result.perFile[file] || 0;
        const before = base[file] || 0;
        if (now > before) errors.push(`${file}: 型指摘が ${before} → ${now} 件に増加`);
        else if (now < before) warnings.push(`${file}: ${before} → ${now} 件に減少。npm run typecheck:baseline で基準を下げてください`);
      }
    }
    process.exitCode = report('ランタイムの型チェック', { errors, warnings }, [`指摘 ${result.total} 件（コード別: ${JSON.stringify(result.perCode)}）`]);
  }
}
