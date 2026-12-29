// @ts-check
/**
 * ESLint 設定（eslint.config.mjs）とセキュリティスキャン（scripts/security-scan.mjs）で共有する定義。
 * 外部パッケージ（@eslint/js, globals 等）には依存しない。
 */

/** @param {string} names @param {'readonly'|'writable'} [mode] */
const toGlobals = (names, mode = 'readonly') => Object.fromEntries(names.split(/\s+/).filter(Boolean).map((name) => [name, mode]));

const ES_BUILTINS = toGlobals(`
  Array ArrayBuffer Atomics BigInt BigInt64Array BigUint64Array Boolean DataView Date Error EvalError FinalizationRegistry
  Float32Array Float64Array Function Infinity Int16Array Int32Array Int8Array Intl JSON Map Math NaN Number Object Promise Proxy
  RangeError ReferenceError Reflect RegExp Set SharedArrayBuffer String Symbol SyntaxError TypeError URIError Uint16Array
  Uint32Array Uint8Array Uint8ClampedArray WeakMap WeakRef WeakSet globalThis isFinite isNaN parseFloat parseInt undefined
  decodeURI decodeURIComponent encodeURI encodeURIComponent escape unescape AggregateError
`);

/** ブラウザ（ページ）のグローバル。 */
export const BROWSER_GLOBALS = {
  ...ES_BUILTINS,
  ...toGlobals(`
    window self document navigator location history screen console alert confirm prompt
    localStorage sessionStorage indexedDB IDBKeyRange IDBObjectStore IDBDatabase IDBTransaction IDBRequest IDBCursor IDBIndex IDBFactory
    fetch Request Response Headers URL URLSearchParams Blob File FileReader FormData AbortController AbortSignal
    caches Cache CacheStorage BroadcastChannel structuredClone queueMicrotask
    setTimeout clearTimeout setInterval clearInterval requestAnimationFrame cancelAnimationFrame requestIdleCallback cancelIdleCallback
    performance PerformanceObserver MutationObserver ResizeObserver IntersectionObserver
    Image HTMLElement Element Node NodeList Event CustomEvent KeyboardEvent MouseEvent TouchEvent PointerEvent DOMException DOMParser
    atob btoa TextEncoder TextDecoder crypto matchMedia getComputedStyle createImageBitmap OffscreenCanvas
    Notification ServiceWorkerRegistration devicePixelRatio innerWidth innerHeight scrollTo scrollY scrollX
    CSS Option Worker MessageChannel MessageEvent XMLHttpRequest WebAssembly Audio
  `),
};

/** アプリ本体が window 経由で公開する共有モジュール（js/*.js が定義し、app.js が参照する）。 */
export const APP_MODULE_GLOBALS = toGlobals('PhotoRules PhotoGroups PhotoStorage PhotoBackup PhotoImageSafety PhotoStore PhotoMaster PhotoTop PhotoUi');

/** Service Worker のグローバル。 */
export const WORKER_GLOBALS = {
  ...ES_BUILTINS,
  ...toGlobals(`
    self caches clients registration skipWaiting fetch Request Response Headers URL Blob console
    setTimeout clearTimeout setInterval clearInterval structuredClone queueMicrotask indexedDB
    ExtendableEvent FetchEvent
  `),
};

/** Node.js（開発用スクリプト・テストランナー側）のグローバル。 */
export const NODE_GLOBALS = {
  ...ES_BUILTINS,
  ...toGlobals(`
    process Buffer console URL URLSearchParams setTimeout clearTimeout setInterval clearInterval setImmediate clearImmediate
    queueMicrotask structuredClone TextEncoder TextDecoder AbortController AbortSignal performance fetch Blob DOMException EventTarget
    __dirname __filename module require exports global
  `),
};

/** 「推奨ルール」相当（外部パッケージを使わず自前で列挙）。 */
export const CORE_RULES = /** @type {const} */ ({
  'constructor-super': 'error',
  'for-direction': 'error',
  'getter-return': 'error',
  'no-async-promise-executor': 'error',
  'no-case-declarations': 'error',
  'no-class-assign': 'error',
  'no-compare-neg-zero': 'error',
  'no-cond-assign': ['error', 'except-parens'],
  'no-const-assign': 'error',
  'no-constant-binary-expression': 'error',
  'no-constant-condition': ['error', { checkLoops: false }],
  'no-debugger': 'error',
  'no-delete-var': 'error',
  'no-dupe-args': 'error',
  'no-dupe-class-members': 'error',
  'no-dupe-else-if': 'error',
  'no-dupe-keys': 'error',
  'no-duplicate-case': 'error',
  'no-empty': ['error', { allowEmptyCatch: true }],
  'no-empty-character-class': 'error',
  'no-empty-pattern': 'error',
  'no-ex-assign': 'error',
  'no-extra-boolean-cast': 'error',
  'no-fallthrough': 'error',
  'no-func-assign': 'error',
  'no-global-assign': 'error',
  'no-import-assign': 'error',
  'no-invalid-regexp': 'error',
  'no-irregular-whitespace': 'error',
  'no-loss-of-precision': 'error',
  'no-misleading-character-class': 'error',
  'no-new-native-nonconstructor': 'error',
  'no-nonoctal-decimal-escape': 'error',
  'no-obj-calls': 'error',
  'no-octal': 'error',
  'no-prototype-builtins': 'error',
  'no-redeclare': 'error',
  'no-regex-spaces': 'error',
  'no-self-assign': 'error',
  'no-setter-return': 'error',
  'no-shadow-restricted-names': 'error',
  'no-sparse-arrays': 'error',
  'no-this-before-super': 'error',
  'no-undef': 'error',
  'no-unexpected-multiline': 'error',
  'no-unreachable': 'error',
  'no-unsafe-finally': 'error',
  'no-unsafe-negation': 'error',
  'no-unsafe-optional-chaining': 'error',
  'no-unused-labels': 'error',
  'no-unused-private-class-members': 'error',
  'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
  'no-useless-backreference': 'error',
  'no-useless-catch': 'error',
  'no-useless-escape': 'error',
  'no-with': 'error',
  'require-yield': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error',
});

/** セキュリティ上 0 件でなければならない構文（検出したらエラー）。 */
export const FORBIDDEN_SELECTORS = [
  { id: 'outerHTML-assign', selector: "AssignmentExpression[left.type='MemberExpression'][left.property.name='outerHTML']" },
  { id: 'document-write', selector: "CallExpression[callee.type='MemberExpression'][callee.object.name='document'][callee.property.name=/^(write|writeln)$/]" },
  { id: 'srcdoc-assign', selector: "AssignmentExpression[left.type='MemberExpression'][left.property.name='srcdoc']" },
  { id: 'inline-handler-attribute', selector: "CallExpression[callee.property.name='setAttribute'][arguments.0.value=/^on/i]" },
  { id: 'createContextualFragment', selector: "CallExpression[callee.property.name='createContextualFragment']" },
  { id: 'importScripts', selector: "CallExpression[callee.name='importScripts']" },
  { id: 'computed-html-property', selector: "AssignmentExpression > MemberExpression.left[computed=true][property.value=/^(outerHTML|srcdoc)$/]" },
  { id: 'html-property-key', selector: "ObjectExpression > Property[key.name=/^(innerHTML|outerHTML|srcdoc)$/], ObjectExpression > Property[key.value=/^(innerHTML|outerHTML|srcdoc)$/]" },
  { id: 'html-parser', selector: "CallExpression[callee.property.name=/^(setHTMLUnsafe|parseHTMLUnsafe|parseFromString)$/]" },
  { id: 'html-setter-alias', selector: "MemberExpression[property.name=/^(insertAdjacentHTML|setHTMLUnsafe)$/]:not(CallExpression > MemberExpression.callee)" },
];

/** ESLint 標準ルールのうちセキュリティに関わるもの（常にエラー）。 */
export const SECURITY_CORE_RULES = /** @type {const} */ ({
  'no-eval': 'error',
  'no-implied-eval': 'error',
  'no-new-func': 'error',
  'no-script-url': 'error',
  'no-proto': 'error',
  'no-extend-native': 'error',
  'no-caller': 'error',
  'no-iterator': 'error',
  'no-global-assign': 'error',
});

/**
 * no-restricted-syntax 用の定義を作る。メッセージ先頭の「SECURITY:<id>」をスキャンが集計に使う。
 * @param {{id: string, selector: string}[]} list
 */
export const restrictedSyntax = (list) => list.map(({ id, selector }) => ({ selector, message: `SECURITY:${id}` }));

/** ランタイム（公開ファイル）の lint 対象。 */
export const RUNTIME_FILE_GLOBS = ['js/**/*.js', 'service-worker.js', 'tools/add-event.js'];
