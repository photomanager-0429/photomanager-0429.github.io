// @ts-check
/**
 * ESLint 設定（flat config）。外部パッケージ（@eslint/js, globals 等）に依存しない。
 *
 * 2段階の厳しさ:
 *  - 既存コード（ランタイム js/ service-worker.js tools/、既存の unit-audit.cjs）… 「推奨ルール相当」は warn。
 *    セキュリティルール（eval 系・危険な DOM 出力）は常に error。Phase 2 の構造改修で warn → error に引き上げる。
 *  - 新規の開発用コード（scripts/ tests/ 本設定）… すべて error。
 *
 * innerHTML 等に差し込む値の確認は npm run security:scan が担当する。ランタイムでは、コメントで検査を止める書き方を受け付けない。
 */
import pm from './scripts/lib/eslint-plugin-pm.mjs';
import {
  APP_MODULE_GLOBALS,
  BROWSER_GLOBALS,
  CORE_RULES,
  FORBIDDEN_SELECTORS,
  NODE_GLOBALS,
  SECURITY_CORE_RULES,
  WORKER_GLOBALS,
  restrictedSyntax,
} from './scripts/lib/lint-shared.mjs';

/** @param {Record<string, any>} rules @param {'warn'|'error'} level */
const withSeverity = (rules, level) =>
  Object.fromEntries(Object.entries(rules).map(([name, value]) => [name, Array.isArray(value) ? [level, ...value.slice(1)] : level]));

const securityRules = {
  ...SECURITY_CORE_RULES,
  'no-restricted-syntax': ['error', ...restrictedSyntax(FORBIDDEN_SELECTORS)],
  'pm/forbidden-api': 'error',
};

export default [
  {
    ignores: ['node_modules/**', 'dist/**', 'build/**', 'test-results/**', '.scratch/**', 'tests/fixtures/**'],
  },

  // ---- ランタイム: ページ側スクリプト（classic script）
  {
    files: ['js/**/*.js', 'tools/add-event.js'],
    plugins: { pm },
    languageOptions: { ecmaVersion: 2023, sourceType: 'script', globals: { ...BROWSER_GLOBALS, ...APP_MODULE_GLOBALS } },
    linterOptions: { noInlineConfig: true },
    rules: {
      ...withSeverity(CORE_RULES, 'warn'),
      // 制御文字を除去する正規表現（[\u0000-\u001f]）は入力サニタイズとして意図的に使われている
      'no-control-regex': 'off',
      ...securityRules,
    },
  },
  // ---- ランタイム: Service Worker
  {
    files: ['service-worker.js'],
    plugins: { pm },
    languageOptions: { ecmaVersion: 2023, sourceType: 'script', globals: WORKER_GLOBALS },
    linterOptions: { noInlineConfig: true },
    rules: { ...withSeverity(CORE_RULES, 'warn'), 'no-control-regex': 'off', ...securityRules },
  },

  // ---- 既存の単体テスト（CommonJS）。原本のまま維持するため警告扱い
  {
    files: ['tests/unit-audit.cjs'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: NODE_GLOBALS },
    rules: { ...withSeverity(CORE_RULES, 'warn'), ...SECURITY_CORE_RULES },
  },

  // ---- 新規の開発用コード（ESM）。すべて error
  {
    files: ['eslint.config.mjs', 'scripts/**/*.mjs', 'tests/**/*.mjs'],
    plugins: { pm },
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      // tests/ の page.evaluate() 内のコードはブラウザ上で動くため、ブラウザのグローバルも許可する
      globals: { ...NODE_GLOBALS, ...BROWSER_GLOBALS, ...APP_MODULE_GLOBALS },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      ...CORE_RULES,
      ...SECURITY_CORE_RULES,
      eqeqeq: ['error', 'always'],
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },
  // ESLint プラグイン自身は AST ノードの型名などを扱うため緩める必要はないが、any 注釈は JSDoc 側で管理する
];
