// @ts-check
/**
 * ランタイム（公開ファイル）のセキュリティ静的スキャン。
 *   node scripts/security-scan.mjs [--root <dir>] [--update-baseline]
 *
 * - 禁止構文（FORBIDDEN_SELECTORS・pm/forbidden-api）と eval 系は 0 件でなければ失敗。コメントでは止められない。
 * - innerHTML / insertAdjacentHTML に渡す HTML は、差し込む値の出どころを全部たどり（lib/eslint-plugin-pm.mjs）、
 *   安全だと確かめられない箇所が1件でもあれば失敗する。基準（tests/fixtures/security-baseline.json）の
 *   「許す件数」は 0 で固定。基準を書き換えても、増やすことはできない。
 * これは静的解析で、限界は lib/eslint-plugin-pm.mjs の先頭と docs/phase0/RESIDUAL_RISKS.md R-02 に書いている。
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

/** @param {string} root */
export async function scan(root) {
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: SCAN_FILES,
        plugins: { pm },
        // コメントで検査を止める・緩める書き方（eslint-disable・/* eslint … */・/* global … */）は受け付けない（P1-R6-M03）
        linterOptions: { noInlineConfig: true },
        languageOptions: { ecmaVersion: 2023, sourceType: 'script', globals: { ...BROWSER_GLOBALS, ...WORKER_GLOBALS, ...APP_MODULE_GLOBALS } },
        rules: { ...SECURITY_CORE_RULES, 'no-restricted-syntax': ['error', ...restrictedSyntax(FORBIDDEN_SELECTORS)], 'pm/forbidden-api': 'error', 'pm/html-output': 'warn' },
      },
    ],
  });
  const results = await eslint.lintFiles(SCAN_FILES);
  /** @type {Record<string, number>} */ const sinks = {};
  /** @type {string[]} */ const forbidden = [];
  /** @type {string[]} */ const unproven = [];
  for (const result of results) {
    const rel = path.relative(root, result.filePath);
    for (const message of result.messages) {
      if (message.ruleId === 'pm/html-output') {
        const [, kind, label, ...rest] = message.message.split(':');
        if (kind === 'sink') sinks[label] = (sinks[label] || 0) + 1;
        else unproven.push(`${rel}:${message.line} ${label}: ${rest.join(':')}`);
      } else if (message.severity === 2 || message.fatal) {
        forbidden.push(`${rel}:${message.line} ${message.ruleId || 'parse'}: ${message.message}`);
      }
    }
  }
  return { sinks, forbidden, unproven, files: results.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const root = resolveRoot(argv);
  const result = await scan(root);
  /** @type {string[]} */ const errors = result.forbidden.map((m) => `禁止構文/危険API: ${m}`);
  errors.push(...result.unproven.map((m) => `安全だと確かめられない HTML の出力: ${m}（文字は esc()、数は num() を通す）`));
  if (argv.includes('--update-baseline')) {
    if (errors.length) {
      process.exitCode = report('セキュリティ静的スキャン（基準は更新していません）', { errors, warnings: [] }, []);
    } else {
      fs.writeFileSync(DEFAULT_BASELINE, `${JSON.stringify({ note: '安全だと確かめられない HTML の出力箇所の、許す件数。0 で固定（増やせない）', counts: { unproven: 0 } }, null, 2)}\n`);
      console.log('基準を更新: unproven 0');
    }
  } else {
    const baseline = fs.existsSync(DEFAULT_BASELINE) ? JSON.parse(fs.readFileSync(DEFAULT_BASELINE, 'utf8')).counts : null;
    if (!baseline || baseline.unproven !== 0 || Object.keys(baseline).length !== 1) errors.push('基準ファイル tests/fixtures/security-baseline.json が無いか、許す件数が 0 ではありません');
    const info = [`対象 ${result.files} ファイル`, `HTML を渡す箇所: ${JSON.stringify(result.sinks)}`, `安全だと確かめられない箇所: ${result.unproven.length}件`];
    process.exitCode = report('セキュリティ静的スキャン', { errors, warnings: [] }, info);
  }
}
