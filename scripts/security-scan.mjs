// @ts-check
/**
 * ランタイム（公開ファイル）のセキュリティ静的スキャン（ラチェット方式）。
 *   node scripts/security-scan.mjs [--root <dir>] [--update-baseline]
 *
 * - 禁止構文（FORBIDDEN_SELECTORS）と eval 系は 0 件でなければ失敗。
 * - innerHTML / insertAdjacentHTML の出力箇所は、補間の分類ごとに件数を数え、
 *   基準（tests/fixtures/security-baseline.json）を超えて増えたら失敗する。減るのは歓迎（警告）。
 * これは静的解析のヒューリスティックであり、XSS が無いことの証明ではない（docs/phase0/RESIDUAL_RISKS.md 参照）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { APP_MODULE_GLOBALS, BROWSER_GLOBALS, FORBIDDEN_SELECTORS, SECURITY_CORE_RULES, WORKER_GLOBALS, restrictedSyntax } from './lib/lint-shared.mjs';
import { REPO_ROOT, resolveRoot, report, exitEnvironment } from './lib/paths.mjs';

const DEFAULT_BASELINE = path.join(REPO_ROOT, 'tests', 'fixtures', 'security-baseline.json');
/** @type {typeof import('eslint').ESLint} */ let ESLint;
/** @type {any} */ let pm;
try {
  ({ ESLint } = await import('eslint'));
  pm = (await import('./lib/eslint-plugin-pm.mjs')).default;
} catch (error) {
  exitEnvironment('セキュリティ静的スキャン', error);
}

const SCAN_FILES = ['js/**/*.js', 'service-worker.js', 'tools/add-event.js'];
const UNSAFE = ['data', 'other', 'whole-data', 'whole-other', 'whole-helper'];

/** @param {string} root */
export async function scan(root) {
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: SCAN_FILES,
        plugins: { pm },
        languageOptions: { ecmaVersion: 2023, sourceType: 'script', globals: { ...BROWSER_GLOBALS, ...WORKER_GLOBALS, ...APP_MODULE_GLOBALS } },
        rules: { ...SECURITY_CORE_RULES, 'no-restricted-syntax': ['error', ...restrictedSyntax(FORBIDDEN_SELECTORS)], 'pm/html-sink-interpolation': 'warn' },
      },
    ],
  });
  const results = await eslint.lintFiles(SCAN_FILES);
  /** @type {Record<string, number>} */ const counts = {};
  /** @type {string[]} */ const forbidden = [];
  /** @type {string[]} */ const details = [];
  for (const result of results) {
    const rel = path.relative(root, result.filePath);
    for (const message of result.messages) {
      if (message.ruleId === 'pm/html-sink-interpolation') {
        const [, category, sink] = message.message.split(':');
        const key = `${sink}:${category}`;
        counts[key] = (counts[key] || 0) + 1;
        if (UNSAFE.includes(category)) details.push(`${rel}:${message.line} [${key}] ${message.message.split(':').slice(3).join(':')}`);
      } else if (message.severity === 2 || message.fatal) {
        forbidden.push(`${rel}:${message.line} ${message.ruleId || 'parse'}: ${message.message}`);
      }
    }
  }
  return { counts, forbidden, details, files: results.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const root = resolveRoot(argv);
  const result = await scan(root);
  if (argv.includes('--update-baseline')) {
    fs.mkdirSync(path.dirname(DEFAULT_BASELINE), { recursive: true });
    fs.writeFileSync(DEFAULT_BASELINE, `${JSON.stringify({ note: '未エスケープの可能性がある出力箇所の件数。増やさない（ラチェット）', counts: result.counts }, null, 2)}\n`);
    console.log(`基準を更新: ${JSON.stringify(result.counts)}`);
  } else {
    /** @type {string[]} */ const errors = result.forbidden.map((m) => `禁止構文/危険API: ${m}`);
    /** @type {string[]} */ const warnings = [];
    const baseline = fs.existsSync(DEFAULT_BASELINE) ? JSON.parse(fs.readFileSync(DEFAULT_BASELINE, 'utf8')).counts : null;
    if (!baseline) errors.push('基準ファイル tests/fixtures/security-baseline.json がありません（増加検出ができない。--update-baseline で作成）');
    else {
      for (const key of new Set([...Object.keys(baseline), ...Object.keys(result.counts)])) {
        const now = result.counts[key] || 0;
        const before = baseline[key] || 0;
        const unsafe = UNSAFE.includes(key.split(':')[1]);
        if (now > before) (unsafe ? errors : warnings).push(`${key}: ${before} → ${now}件に増加${unsafe ? '（未エスケープの可能性。esc() を通すか、基準更新の理由を記録）' : ''}`);
        else if (now < before) warnings.push(`${key}: ${before} → ${now}件に減少。npm run security:baseline で基準を下げてください`);
      }
    }
    const info = [`対象 ${result.files} ファイル`, `出力箇所の分類: ${JSON.stringify(result.counts)}`];
    if (argv.includes('--details')) info.push(...result.details);
    process.exitCode = report('セキュリティ静的スキャン', { errors, warnings }, info);
  }
}
