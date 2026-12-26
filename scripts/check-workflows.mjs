// @ts-check
/**
 * GitHub Actions ワークフローの静的チェック（許可リスト方式・r8）。
 *   node scripts/check-workflows.mjs [--root <dir>]
 *
 * YAML パーサ（依存ライブラリ）を使わず、インデントでジョブ・ステップを区切る簡易解析。
 * 解析しにくい書き方（アンカー・別名・引用符付きキー・重複キー・複数行の run・インラインの on: など）は
 * それ自体を失敗にして、「解析できないから見逃す」を「解析できないから止める」に変えている（M-05）。
 * 正式な YAML パーサへの移行は Phase 1 以降（docs/phase0/UNVERIFIED.md U-25）。
 *
 * 各ワークフローの「あるべき姿」を下の SPEC に完全に書き下し、実物と1項目ずつ照合する:
 *  - ファイル（ci.yml・deploy-pages.yml だけ）、トップレベルのキー、トリガー、concurrency
 *  - ジョブの集合（過不足なし）、ジョブの設定（runs-on・timeout-minutes・needs・permissions・environment・outputs・container）
 *  - E2E のジョブのコンテナ（第3回）: Playwright 公式イメージを digest で固定し、--user 1001 で動かす。版は package-lock.json と一致
 *  - ステップの並び（欠落・重複・順序の入れ替え・追加をすべて検出）と、各ステップの設定
 *    （Action は名前と完全なコミットSHAの組、with・env・if・continue-on-error・id の値まで固定）
 *  - permissions: トップレベルは contents: read だけ。ジョブ単位は SPEC に書いたものと完全一致
 *    （公開版との比較のための deployments: read、公開物の照合のための actions: read、公開用の pages: write / id-token: write）
 *  - 公開用ワークフロー（Phase 1A-4）: build（依存なしで公開物を作り、要約を出力）・test（同じ公開物を照合して検査）・
 *    deploy（配信直前の公開版との比較と公開物の照合だけを実行して配信）の3ジョブ。deploy で動かしてよいコマンドは
 *    node scripts/check-published.mjs --require・node scripts/check-artifact.mjs だけ（npm を通さない）。
 *    公開物の名前は build が実行・試行ごとに一意に決めて出力し、deploy の照合と deploy-pages の両方に同じ出力を渡す
 * あわせて、pull_request_target・workflow_run・secrets・信頼できない入力の式展開・curl|sh は一律で失敗。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveRoot, report } from './lib/paths.mjs';

const CI_FILE = 'ci.yml';
const DEPLOY_FILE = 'deploy-pages.yml';
const DEPLOY_JOB = 'deploy';

/** 許可する Action（名前 → 完全なコミットSHA）。版を上げるときはここと各ワークフローを同時に更新する。 */
const ACTIONS = Object.freeze({
  // 第3回: Node 24 で動く版へ更新（GitHub は Node 20 を 2026-09 に廃止。SHA の出どころと確認方法は docs/phase0/UNVERIFIED.md U-39）
  'actions/checkout': 'df4cb1c069e1874edd31b4311f1884172cec0e10', // v6.0.3
  'actions/setup-node': '48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e', // v6.4.0
  'actions/upload-artifact': '043fb46d1a93c77aae656e7c1c64a875d1fc6a0a', // v7.0.1
  'actions/upload-pages-artifact': 'fc324d3547104276b827a68afc52ff2a11cc49c9', // v5.0.0
  'actions/deploy-pages': 'cd2ce8fcbc39b97be8ca5fce6e763baed58fa128', // v5.0.0
});
/**
 * E2E を動かすコンテナ（第3回）。Playwright 公式イメージを digest で固定し、root では動かさない。
 * イメージの版は package-lock.json の playwright と一致しなければならない（ブラウザの版がずれると E2E が動かない）。
 */
export const PLAYWRIGHT_IMAGE = 'mcr.microsoft.com/playwright:v1.63.0-noble@sha256:eff16c30e6f3f4af0a03fa4b706120d5e9b0891c344a27d64559aff5900a4a27';
const CONTAINER = Object.freeze({ image: PLAYWRIGHT_IMAGE, options: '--user 1001 --shm-size=1g' });
const IMAGE_PATTERN = /^mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-noble@sha256:[0-9a-f]{64}$/;
/** ファイルごとに使ってよい Action。 */
const ACTIONS_BY_FILE = Object.freeze({
  [CI_FILE]: ['actions/checkout', 'actions/setup-node', 'actions/upload-artifact'],
  [DEPLOY_FILE]: ['actions/checkout', 'actions/setup-node', 'actions/upload-pages-artifact', 'actions/deploy-pages'],
});

const LOCK_CHECK = 'test -f package-lock.json || (echo "package-lock.json がありません。ローカルで npm install を実行してコミットしてください" && exit 1)';
const TOKEN_ENV = { GH_TOKEN: '${{ github.token }}' };
const DIST_ENV = { PM_ROOT: 'dist' };
const DIGEST_ENV = { PM_EXPECTED_DIGEST: '${{ needs.build.outputs.digest }}' };
/** 公開物の名前: 実行・試行ごとに一意（同じ名前の公開物が複数あると deploy-pages が失敗するため。P1-R2-M01）。build で決めて出力で渡す */
const ARTIFACT_NAME = 'github-pages-${{ github.run_id }}-${{ github.run_attempt }}';
const ARTIFACT_ENV = { GH_TOKEN: '${{ github.token }}', PM_EXPECTED_ARTIFACT_ID: '${{ needs.build.outputs.artifact_id }}', PM_PAGES_ARTIFACT: '${{ needs.build.outputs.artifact_name }}' };
/** deploy ジョブ（書き込み権限あり）で実行してよいコマンド（依存のない自前スクリプトだけ） */
const DEPLOY_RUNS = ['node scripts/check-published.mjs --require', 'node scripts/check-artifact.mjs'];

/**
 * @typedef {{sig: string, with?: Record<string, string>, deepWith?: boolean, env?: Record<string, string>, if?: string, coe?: string, id?: string}} StepSpec
 * @typedef {{permissions?: Record<string, string>, needs?: string, environment?: Record<string, string>, outputs?: Record<string, string>, container?: Record<string, string>, steps: StepSpec[]}} JobSpec
 * @typedef {{triggers: Record<string, string[]>, concurrency: Record<string, string>, jobs: Record<string, JobSpec>}} FileSpec
 */
const CHECKOUT = { sig: 'uses:actions/checkout', with: { 'persist-credentials': 'false' } };
// static だけ: 仮のマージコミットの親（main）との差を読むため、2コミット分を取る（衣装追加の PR の範囲の検査。第4回）
const CHECKOUT_WITH_BASE = { sig: 'uses:actions/checkout', with: { 'persist-credentials': 'false', 'fetch-depth': '2' } };
// package-manager-cache: false: setup-node v5 以降は条件しだいで npm のキャッシュを自動で使うので、明示して止める（キャッシュ経由の改ざんを避ける）
const SETUP_NODE = { sig: 'uses:actions/setup-node', with: { 'node-version-file': '.nvmrc', 'package-manager-cache': 'false' } };

/** @type {Record<string, FileSpec>} */
const SPEC = {
  [CI_FILE]: {
    triggers: { push: ['branches: [main]'], pull_request: [] },
    concurrency: { group: 'ci-${{ github.ref }}', 'cancel-in-progress': 'true' },
    jobs: {
      static: {
        permissions: { contents: 'read', deployments: 'read' },
        steps: [
          CHECKOUT_WITH_BASE, SETUP_NODE,
          { sig: `run:${LOCK_CHECK}` },
          { sig: 'run:npm run pr:scope' },
          { sig: 'run:npm run published:check', env: TOKEN_ENV },
          { sig: 'run:npm ci --ignore-scripts' },
          { sig: 'run:npm audit --audit-level=high' },
          { sig: 'run:npm run check' },
          { sig: 'run:npm run lint' },
          { sig: 'run:npm run typecheck' },
          { sig: 'run:npm run test:unit' },
          { sig: 'run:npm run test:static' },
          { sig: 'run:npm run build' },
        ],
      },
      e2e: {
        needs: 'static',
        container: CONTAINER,
        steps: [
          CHECKOUT, SETUP_NODE,
          { sig: 'run:test -f package-lock.json' },
          { sig: 'run:npm ci --ignore-scripts' },
          { sig: 'run:npm run build' },
          { sig: 'run:npm run test:e2e', env: DIST_ENV },
          { sig: 'run:npm run test:e2e:webkit', env: DIST_ENV },
          { sig: 'run:npm run test:security', env: DIST_ENV },
          { sig: 'run:npm run test:perf', coe: 'true' },
          { sig: 'uses:actions/upload-artifact', if: 'always()', with: { name: 'phase0-results', path: '|', 'if-no-files-found': 'ignore', 'retention-days': '14' }, deepWith: true },
        ],
      },
    },
  },
  [DEPLOY_FILE]: {
    triggers: { push: ['branches: [main]'] },
    concurrency: { group: 'pages', 'cancel-in-progress': 'false' },
    jobs: {
      // build: 依存パッケージを入れずに公開物を作り、検証・要約・登録する（第三者のコードは動かない。R-16）
      build: {
        permissions: { contents: 'read', deployments: 'read' },
        outputs: { digest: '${{ steps.digest.outputs.digest }}', artifact_id: '${{ steps.upload.outputs.artifact_id }}', artifact_name: ARTIFACT_NAME },
        steps: [
          CHECKOUT, SETUP_NODE,
          { sig: 'run:npm run published:check', env: TOKEN_ENV },
          { sig: 'run:npm run build' },
          { sig: 'run:npm run dist:verify' },
          { sig: 'run:npm run dist:digest -- --output', id: 'digest' },
          { sig: 'uses:actions/upload-pages-artifact', with: { path: 'dist', name: ARTIFACT_NAME }, id: 'upload' },
        ],
      },
      // test: 依存を入れて検査・テストする。公開物は build のものと要約で照合する（トークン・追加の権限なし）
      test: {
        needs: 'build',
        container: CONTAINER,
        steps: [
          CHECKOUT, SETUP_NODE,
          { sig: 'run:npm ci --ignore-scripts' },
          { sig: 'run:npm audit --audit-level=high' },
          { sig: 'run:npm run check' },
          { sig: 'run:npm run lint' },
          { sig: 'run:npm run typecheck' },
          { sig: 'run:npm run test:unit' },
          { sig: 'run:npm run test:static' },
          { sig: 'run:npm run build' },
          { sig: 'run:npm run dist:digest -- --expect', env: DIGEST_ENV },
          { sig: 'run:npm run test:e2e', env: DIST_ENV },
          { sig: 'run:npm run test:e2e:webkit', env: DIST_ENV },
          { sig: 'run:npm run test:security', env: DIST_ENV },
          { sig: 'run:npm run dist:verify' },
          { sig: 'run:npm run dist:digest -- --expect', env: DIGEST_ENV },
        ],
      },
      // deploy: 配信直前に公開版との比較（公開中より古いコミットを止める。deploy だけの再実行でも動く。M-07）
      //         → 配信する公開物の照合（build が登録した ID が最新で残っていること。test での置き換えを止める）→ 配信
      [DEPLOY_JOB]: {
        needs: '[build, test]',
        permissions: { contents: 'read', deployments: 'read', actions: 'read', pages: 'write', 'id-token': 'write' },
        environment: { name: 'github-pages', url: '${{ steps.deployment.outputs.page_url }}' },
        steps: [
          CHECKOUT, SETUP_NODE,
          // npm を通さず node で直接実行する（package.json の pre・post スクリプトが動かないように。L01）
          { sig: 'run:node scripts/check-published.mjs --require', env: TOKEN_ENV },
          { sig: 'run:node scripts/check-artifact.mjs', env: ARTIFACT_ENV },
          { sig: 'uses:actions/deploy-pages', id: 'deployment', with: { artifact_name: '${{ needs.build.outputs.artifact_name }}' } },
        ],
      },
    },
  },
};

/** ci.yml が必ず含むコマンド（並びの検査に加えて、欠落を分かりやすく報告するため）。 */
const CI_REQUIRED = ['npm ci --ignore-scripts', 'npm audit --audit-level=high', 'npm run pr:scope', 'npm run published:check', 'npm run check', 'npm run lint', 'npm run typecheck', 'npm run test:unit', 'npm run test:static', 'npm run build', 'npm run test:e2e', 'npm run test:e2e:webkit', 'npm run test:security'];
/** ci.yml で使ってよいコマンド。 */
const CI_ALLOWED_RUNS = Object.values(SPEC[CI_FILE].jobs).flatMap((j) => j.steps.filter((s) => s.sig.startsWith('run:')).map((s) => s.sig.slice(4)));

const TOP_KEYS = ['name', 'on', 'permissions', 'concurrency', 'jobs'];
const JOB_KEYS = ['name', 'runs-on', 'timeout-minutes', 'needs', 'permissions', 'environment', 'outputs', 'container', 'steps'];
const STEP_KEYS = ['name', 'id', 'uses', 'with', 'run', 'env', 'if', 'continue-on-error'];

const indentOf = (/** @type {string} */ line) => line.length - line.trimStart().length;

/**
 * 行末コメントを除去（引用符内の # は残す簡易処理）。
 * @param {string} line
 */
function stripComment(line) {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i).trimEnd();
  }
  return line.trimEnd();
}

/**
 * `key:` ブロックの直下（1段深いインデント）の「キー: 値」を取り出す。
 * @param {string[]} lines
 * @param {number} start
 * @returns {{entries: Record<string, string>, inline: string, end: number}}
 */
function readBlock(lines, start) {
  const inline = lines[start].trim().replace(/^[A-Za-z_-]+:\s*/, '');
  /** @type {Record<string, string>} */ const entries = {};
  const base = indentOf(lines[start]);
  let child = -1;
  let i = start + 1;
  for (; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const ind = indentOf(lines[i]);
    if (ind <= base) break;
    if (child < 0) child = ind;
    if (ind !== child) continue; // さらに深い行（値の中身）は呼び出し側で扱う
    const m = lines[i].trim().match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (m) entries[m[1]] = m[2];
    else entries[`?${lines[i].trim()}`] = '?';
  }
  return { entries, inline, end: i };
}

/**
 * jobs 直下のジョブごとに、行のまとまりを返す。
 * @param {string[]} lines
 * @returns {{name: string, start: number, end: number}[]}
 */
function splitJobs(lines) {
  const jobsAt = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (jobsAt < 0) return [];
  /** @type {{name: string, start: number, end: number}[]} */ const jobs = [];
  for (let i = jobsAt + 1; i < lines.length; i++) {
    if (lines[i].trim() && indentOf(lines[i]) === 0) { if (jobs.length) jobs[jobs.length - 1].end = i; break; }
    const m = lines[i].match(/^ {2}([A-Za-z0-9_-]+):\s*$/);
    if (m) { if (jobs.length) jobs[jobs.length - 1].end = i; jobs.push({ name: m[1], start: i, end: lines.length }); }
  }
  return jobs;
}

/**
 * @typedef {{line: number, keys: Record<string, string>, nested: Record<string, Record<string, string>>, deep: Set<string>, bad: string[], uses: string, ref: string, run: string, sig: string}} Step
 */

/**
 * ジョブの steps を1ステップずつ解析する。
 * @param {string[]} lines
 * @param {number} start ジョブ見出しの行
 * @param {number} end
 * @returns {{steps: Step[], found: boolean}}
 */
function parseSteps(lines, start, end) {
  const at = lines.slice(start, end).findIndex((l) => /^ {4}steps:\s*$/.test(l));
  if (at < 0) return { steps: [], found: false };
  /** @type {Step[]} */ const steps = [];
  /** @type {Step | null} */ let step = null;
  let current = '';
  const itemIndent = 6;
  const keyIndent = 8;
  /** @param {Step} s @param {string} text */
  const setKey = (s, text) => {
    const m = text.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!m) { s.bad.push(text); return ''; }
    s.keys[m[1]] = m[2];
    return m[1];
  };
  for (let i = start + at + 1; i < end; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const ind = indentOf(line);
    if (ind < itemIndent) break;
    if (ind === itemIndent && line.trim().startsWith('- ')) {
      step = { line: i + 1, keys: {}, nested: {}, deep: new Set(), bad: [], uses: '', ref: '', run: '', sig: '' };
      steps.push(step);
      current = setKey(step, line.trim().slice(2));
      continue;
    }
    if (!step) continue;
    if (ind === keyIndent) { current = setKey(step, line.trim()); continue; }
    if (ind > keyIndent && current) {
      if (ind === keyIndent + 2) {
        const m = line.trim().match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
        if (m) { (step.nested[current] ||= {})[m[1]] = m[2]; continue; }
      }
      step.deep.add(current);
      continue;
    }
    step.bad.push(line.trim());
  }
  for (const s of steps) {
    const usesValue = s.keys.uses || '';
    const at2 = usesValue.lastIndexOf('@');
    s.uses = at2 > 0 ? usesValue.slice(0, at2) : usesValue;
    s.ref = at2 > 0 ? usesValue.slice(at2 + 1) : '';
    s.run = s.keys.run || '';
    s.sig = s.keys.uses !== undefined ? `uses:${s.uses}` : s.keys.run !== undefined ? `run:${s.run}` : '?';
  }
  return { steps, found: true };
}

/**
 * 同じ階層での重複キーを探す（YAML では後勝ちになり、検査と実際の動作が食い違う原因になる）。
 * @param {string[]} lines
 * @returns {string[]}
 */
function findDuplicateKeys(lines) {
  /** @type {{indent: number, keys: Set<string>}[]} */ const stack = [];
  /** @type {string[]} */ const found = [];
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    const ind = indentOf(line);
    let content = line.trim();
    let col = ind;
    const isItem = content.startsWith('- ');
    if (isItem) { content = content.slice(2).trimStart(); col = ind + 2; }
    const m = content.match(/^([A-Za-z0-9_-]+)\s*:(?:\s|$)/);
    if (!m) continue;
    while (stack.length && stack[stack.length - 1].indent > col) stack.pop();
    if (isItem) {
      while (stack.length && stack[stack.length - 1].indent >= col) stack.pop();
      stack.push({ indent: col, keys: new Set([m[1]]) });
      continue;
    }
    const top = stack[stack.length - 1];
    if (top && top.indent === col) {
      if (top.keys.has(m[1])) found.push(`${i + 1}行目「${m[1]}」`);
      top.keys.add(m[1]);
    } else {
      stack.push({ indent: col, keys: new Set([m[1]]) });
    }
  }
  return found;
}

/** @param {Record<string, string>} a @param {Record<string, string>} b */
const sameMap = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());

/**
 * コンテナのイメージの Playwright の版が、package-lock.json の playwright と一致するか（第3回）。
 * @param {string} root
 * @returns {string[]} 問題
 */
export function checkPlaywrightImage(root) {
  const m = IMAGE_PATTERN.exec(PLAYWRIGHT_IMAGE);
  if (!m) return [`コンテナのイメージの形が正しくありません（mcr.microsoft.com/playwright:v<版>-noble@sha256:<64桁> だけ）: ${PLAYWRIGHT_IMAGE}`];
  const lockPath = path.join(root, 'package-lock.json');
  if (!fs.existsSync(lockPath)) return ['package-lock.json が無いので、コンテナの Playwright の版を確かめられません'];
  /** @type {any} */ let lock;
  try { lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')); } catch (error) {
    return [`package-lock.json を読めないので、コンテナの Playwright の版を確かめられません（${error instanceof Error ? error.message : String(error)}）`];
  }
  const problems = [];
  for (const name of ['playwright', 'playwright-core']) {
    const version = lock?.packages?.[`node_modules/${name}`]?.version;
    if (typeof version !== 'string') problems.push(`package-lock.json に ${name} の版がありません（コンテナの版と照合できない）`);
    else if (version !== m[1]) problems.push(`コンテナの Playwright の版（${m[1]}）が package-lock.json の ${name}（${version}）と違います。イメージのタグと digest を ${version} のものに更新してください（ブラウザの版がずれると E2E が動かない）`);
  }
  return problems;
}

/** @param {string} root */
export function checkWorkflows(root) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  const dir = path.join(root, '.github', 'workflows');
  if (!fs.existsSync(dir)) return { errors: ['.github/workflows がありません'], warnings, files: 0 };
  const files = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  if (!files.length) errors.push('有効なワークフローが1つもありません');
  for (const file of files) {
    /** @param {string} m */ const err = (m) => errors.push(`${file}: ${m}`);
    const spec = SPEC[file];
    if (!spec) { err(`許可されていないワークフローです（${CI_FILE} と ${DEPLOY_FILE} だけ。追加するときは scripts/check-workflows.mjs の許可リストも更新する）`); continue; }
    const raw = fs.readFileSync(path.join(dir, file), 'utf8');
    const lines = raw.split('\n').map(stripComment);
    const text = lines.join('\n');
    const isDeploy = file === DEPLOY_FILE;

    // --- 解析しにくい書き方は、それ自体を失敗にする
    if (/(^|[\s:[,])[&*][A-Za-z0-9_-]+/m.test(text.replace(/"[^"]*"|'[^']*'/g, '""')) || /^\s*<<\s*:/m.test(text)) err('YAML のアンカー・別名・マージキー（& * <<）は使わないでください（検査で解析できない）');
    if (/\t/.test(raw)) err('タブ文字は使わないでください（インデントの解析が狂う）');
    for (const [i, line] of lines.entries()) {
      if (/^\s*(?:-\s+)?["'][^"']*["']\s*:/.test(line)) err(`${i + 1}行目 引用符付きのキーは使わないでください（検査で解析できない）: ${line.trim()}`);
      if (/^\s*(?:-\s+)?\?\s/.test(line)) err(`${i + 1}行目 複雑なキー（?）は使わないでください`);
      if (/^\s*(?:-\s+)?[A-Za-z0-9_-]+\s*:\s*\{/.test(line)) err(`${i + 1}行目 フロー形式の対応表（{ }）は使わないでください: ${line.trim()}`);
    }
    for (const dup of findDuplicateKeys(lines)) err(`同じ階層に同じキーが重複しています: ${dup}（YAML では後の値が使われ、検査と実際の動作が食い違う）`);

    // --- トップレベル
    for (const line of lines) {
      const m = line.match(/^([A-Za-z_-]+):/);
      if (m && !TOP_KEYS.includes(m[1])) err(`トップレベルに許可されていないキー「${m[1]}」があります（${TOP_KEYS.join('・')} だけ）`);
      if (/^\S/.test(line) && !m && line.trim()) err(`トップレベルに解析できない行があります: ${line.trim()}`);
    }

    // --- トリガー（許可リスト）
    const onAt = lines.findIndex((l) => /^on:/.test(l));
    if (onAt < 0) err('on: がありません');
    else {
      const on = readBlock(lines, onAt);
      if (on.inline) err(`on: はブロックで書いてください（\`on: ${on.inline}\` は不可）`);
      const allowed = Object.keys(spec.triggers);
      const extra = Object.keys(on.entries).filter((t) => !allowed.includes(t));
      if (extra.length) {
        if (isDeploy) err(`公開用ワークフローは push（main）だけで動かしてください（他のトリガは不可: ${extra.join(', ')}）`);
        else err(`CI のトリガーは push（main）と pull_request だけ許可します（不可: ${extra.join(', ')}）`);
      }
      for (const t of allowed) {
        const at = lines.findIndex((l, i) => i > onAt && i < on.end && new RegExp(`^ {2}${t}:`).test(l));
        if (at < 0) { err(`トリガー ${t} がありません`); continue; }
        const sub = readBlock(lines, at);
        const subLines = lines.slice(at + 1, sub.end).filter((l) => l.trim()).map((l) => l.trim());
        if (t === 'push' && (sub.inline || subLines.join('|') !== spec.triggers.push.join('|'))) err('トリガは `push: branches: [main]` にしてください（ブランチは main だけ・他の条件は不可）');
        if (t === 'pull_request' && (sub.inline || subLines.length)) err('pull_request に条件を付けないでください');
      }
    }

    // --- concurrency（公開用は同時に動かさない＝比較から配信までの間に別の公開が割り込まない。公開版との比較の前提）
    const concAt = lines.findIndex((l) => /^concurrency:/.test(l));
    const conc = concAt < 0 ? null : readBlock(lines, concAt);
    if (!conc || conc.inline || !sameMap(conc.entries, spec.concurrency)) {
      err(`concurrency は ${JSON.stringify(spec.concurrency)} にしてください${isDeploy ? '（公開の実行を同時に動かさず、比較から配信までの間に別の公開が割り込まないようにするため）' : ''}（現状: ${conc ? JSON.stringify(conc.entries) : 'なし'}）`);
    }

    // --- permissions（トップレベル）
    const top = lines.findIndex((l) => /^permissions:/.test(l));
    if (top < 0) err('トップレベルの permissions: がありません（既定権限に依存してしまう）');
    else {
      const p = readBlock(lines, top);
      const keys = Object.keys(p.entries);
      if (p.inline) err(`permissions: は \`contents: read\` だけのブロックで書いてください（${p.inline} は不可）`);
      else if (keys.length !== 1 || p.entries.contents !== 'read') err(`トップレベルの permissions は \`contents: read\` だけ許可します（現状: ${JSON.stringify(p.entries)}）`);
    }
    if (/write-all|read-all/.test(text)) err('write-all / read-all は使わないでください');
    if (/^\s*(?:pull_request_target|workflow_run)\s*:/m.test(text)) err('pull_request_target / workflow_run は使わない（信頼できないコードが特権で動く恐れ）');
    if (/\$\{\{\s*github\.event\.(?:issue|pull_request|comment|head_commit|review)[^}]*(?:title|body|message|ref|label)[^}]*\}\}/.test(text)) err('信頼できない入力（タイトル・本文等）をスクリプトへ展開しています（インジェクションの恐れ）');
    if (/\bsecrets\.[A-Za-z_]+/.test(text)) err('secrets を参照しています（このリポジトリのワークフローはシークレットを使わない）');
    if (/\bcurl\b[^\n]*\|\s*(?:ba)?sh/.test(text)) err('curl | sh を実行しています');

    // --- ジョブ
    const jobs = splitJobs(lines);
    if (!jobs.length) err('jobs がありません');
    const wantJobs = Object.keys(spec.jobs);
    for (const job of jobs) if (!wantJobs.includes(job.name)) err(isDeploy ? `公開用ワークフローのジョブは build・test・deploy だけです（${job.name} は不可）` : `CI のジョブは ${wantJobs.join('・')} だけです（${job.name} は不可）`);
    for (const name of wantJobs) if (!jobs.some((j) => j.name === name)) err(isDeploy ? `公開用ワークフローには build・test・deploy の3ジョブが必要です（${name} がありません）` : `ジョブ ${name} がありません`);

    /** @type {Set<string>} */ const runsInFile = new Set();
    for (const job of jobs) {
      const jspec = spec.jobs[job.name];
      const jobLines = lines.slice(job.start + 1, job.end);
      for (const line of jobLines) {
        const m = line.match(/^ {4}([A-Za-z_-]+):/);
        if (m && !JOB_KEYS.includes(m[1])) err(`ジョブ ${job.name} に許可されていない設定「${m[1]}」があります（${JOB_KEYS.join('・')} だけ）`);
        if (/^ {4}\S/.test(line) && !m) err(`ジョブ ${job.name} に解析できない行があります: ${line.trim()}`);
      }
      if (!jobLines.some((l) => /^ {4}timeout-minutes:\s*\d+\s*$/.test(l))) err(`ジョブ ${job.name} に timeout-minutes がありません`);
      if (!jobLines.some((l) => /^ {4}runs-on:\s*ubuntu-latest\s*$/.test(l))) err(`ジョブ ${job.name} の runs-on は ubuntu-latest にしてください`);
      if (!jspec) continue;

      // needs
      const needsLine = jobLines.find((l) => /^ {4}needs:/.test(l));
      const needs = needsLine ? needsLine.replace(/^ {4}needs:\s*/, '').trim() : '';
      if (needs !== (jspec.needs || '')) err(job.name === DEPLOY_JOB && isDeploy ? `deploy ジョブは needs: ${jspec.needs} が必要です（検査・テストに通ったものだけを配信する。現状: ${needs || 'なし'}）` : `ジョブ ${job.name} の needs は ${jspec.needs || 'なし'} にしてください（現状: ${needs || 'なし'}）`);

      // permissions（ジョブ単位。SPEC と完全一致。書かないジョブは書かない）
      const pIndex = lines.findIndex((l, i) => i > job.start && i < job.end && /^ {4}permissions:/.test(l));
      const want = jspec.permissions;
      if (pIndex < 0) {
        if (want && job.name === DEPLOY_JOB) err(`${DEPLOY_JOB} ジョブの permissions は contents: read・deployments: read・actions: read・pages: write・id-token: write のちょうど5つが必要です（ありません）`);
        else if (want) err(`ジョブ ${job.name} の permissions は ${JSON.stringify(want)} にしてください（ありません）`);
      } else {
        const p = readBlock(lines, pIndex);
        if (!want) err(`ジョブ単位の permissions は書かないでください（${job.name}: ${JSON.stringify(p.entries)}。トップレベルの contents: read だけで動かす）`);
        else if (p.inline || !sameMap(p.entries, want)) {
          if (job.name === DEPLOY_JOB) err(`${DEPLOY_JOB} ジョブの permissions は contents: read・deployments: read・actions: read・pages: write・id-token: write のちょうど5つだけ許可します（現状: ${JSON.stringify(p.entries)} ${p.inline}）`);
          else err(`ジョブ単位の permissions は ${JSON.stringify(want)} 以外を許可しません（${job.name}: ${JSON.stringify(p.entries)} ${p.inline}）。contents: read と deployments: read 以外は不可`);
        }
      }

      // environment
      const eIndex = lines.findIndex((l, i) => i > job.start && i < job.end && /^ {4}environment:/.test(l));
      if (jspec.environment) {
        const e = eIndex < 0 ? null : readBlock(lines, eIndex);
        if (!e || e.inline || !sameMap(e.entries, jspec.environment)) err('deploy ジョブは environment（name: github-pages・url: 配信先）が必要です（変更不可）');
      } else if (eIndex >= 0) err(`ジョブ ${job.name} に environment は付けないでください`);

      // outputs（ジョブの出力。SPEC と完全一致。公開物の要約を build から test へ渡すためだけに使う）
      const oIndex = lines.findIndex((l, i) => i > job.start && i < job.end && /^ {4}outputs:/.test(l));
      if (jspec.outputs) {
        const o = oIndex < 0 ? null : readBlock(lines, oIndex);
        if (!o || o.inline || !sameMap(o.entries, jspec.outputs)) err(`ジョブ ${job.name} の outputs は ${JSON.stringify(jspec.outputs)} にしてください（公開物の要約の受け渡し。現状: ${o ? JSON.stringify(o.entries) : 'なし'}）`);
      } else if (oIndex >= 0) err(`ジョブ ${job.name} に outputs は付けないでください`);

      // container（E2E を動かすジョブだけ。イメージ・起動の設定は SPEC と完全一致。第3回）
      const cIndex = lines.findIndex((l, i) => i > job.start && i < job.end && /^ {4}container:/.test(l));
      if (jspec.container) {
        const c = cIndex < 0 ? null : readBlock(lines, cIndex);
        const deeper = c ? lines.slice(cIndex + 1, c.end).some((l) => l.trim() && indentOf(l) > 6) : false;
        if (!c || c.inline || deeper || !sameMap(c.entries, jspec.container)) err(`ジョブ ${job.name} の container は image: ${jspec.container.image}・options: ${jspec.container.options} の2つだけにしてください（Playwright 公式イメージを digest で固定し、root では動かさない。env・credentials・volumes・ports などは不可。現状: ${c ? JSON.stringify(c.entries) : 'なし'}${c && c.inline ? ` ${c.inline}` : ''}）`);
      } else if (cIndex >= 0) err(`ジョブ ${job.name} に container は付けないでください（E2E を動かすジョブだけ）`);

      // steps
      const { steps, found } = parseSteps(lines, job.start, job.end);
      if (!found || !steps.length) { err(`ジョブ ${job.name} の steps を解析できませんでした`); continue; }
      for (const step of steps) {
        const where = `${step.line}行目（${job.name}）`;
        for (const b of step.bad) err(`${where} 解析できない行があります: ${b}`);
        for (const key of Object.keys(step.keys)) if (!STEP_KEYS.includes(key)) err(`${where} ステップに許可されていない設定「${key}」があります（${STEP_KEYS.join('・')} だけ）`);
        const hasUses = step.keys.uses !== undefined;
        const hasRun = step.keys.run !== undefined;
        if (hasUses === hasRun) { err(`${where} ステップには uses か run のどちらか1つが必要です`); continue; }
        if (hasUses) {
          const full = step.keys.uses;
          if (!full.startsWith('./') && !/@[0-9a-f]{40}$/.test(full)) err(`${where} ${full} は完全なコミットSHAで固定されていません`);
          if (/@(?:(.)\1{39}|0123456789abcdef0123456789abcdef01234567)$/.test(full)) err(`${where} ${full} は仮の値です（実在するコミットSHAに置き換えてください）`);
          const allowedHere = /** @type {Record<string, string[]>} */ (ACTIONS_BY_FILE)[file] || [];
          const known = /** @type {Record<string, string>} */ (ACTIONS)[step.uses];
          if (!allowedHere.includes(step.uses)) err(`${where} 許可されていない Action です: ${step.uses}（${file} で使えるのは ${allowedHere.join('・')}）`);
          else if (known !== step.ref) err(`${where} ${step.uses} のSHAが許可リストと異なります（許可: ${known}）`);
          if (step.uses === 'actions/checkout' && step.nested.with?.['persist-credentials'] !== 'false') err(`${where} actions/checkout に persist-credentials: false がありません（ステップ単位で必須）`);
        }
        if (hasRun) {
          const cmd = step.run;
          if (!cmd || /^[|>][+-]?\d*$/.test(cmd) || step.deep.has('run')) { err(`${where} 複数行の run（| や >）は使わないでください（1行のコマンドだけ）`); continue; }
          if (/\bnpm\s+(?:ci|install|i)\b/.test(cmd.replace(/"[^"]*"|'[^']*'/g, '""')) && !/--ignore-scripts/.test(cmd)) err(`${where} npm のインストールに --ignore-scripts がありません: ${cmd}`);
          if (!isDeploy && !CI_ALLOWED_RUNS.includes(cmd)) err(`${where} 許可されていないコマンドです: ${cmd}`);
          runsInFile.add(cmd);
        }
      }

      // ステップの並び（欠落・重複・順序・追加）と各ステップの設定
      const sigs = steps.map((s) => s.sig);
      const wantSigs = jspec.steps.map((s) => s.sig);
      if (isDeploy && job.name === 'build') {
        if (!sigs.includes('run:npm run build')) err('build ジョブで npm run build（dist の生成）を実行してください');
        if (steps.some((s) => /\bnpm\s+(?:ci|install|i)\b/.test(s.run))) err('build ジョブで依存パッケージを入れてはいけません（公開物は第三者のコードが動く前に作る。R-16）');
      }
      if (isDeploy && job.name === 'test') {
        if (!sigs.includes('run:npm run check')) err('公開前に npm run check を実行してください（test ジョブ）');
      }
      if (isDeploy && job.name === DEPLOY_JOB) {
        for (const s of steps) if (s.keys.run !== undefined && !DEPLOY_RUNS.includes(s.run)) err(`deploy ジョブ（書き込み権限あり）で実行してよいコマンドは ${DEPLOY_RUNS.join('・')} だけです（${s.run} は不可。依存のインストール・他のコマンドは動かさない）`);
      }
      if (JSON.stringify(sigs) !== JSON.stringify(wantSigs)) {
        err(`${job.name} ジョブの手順が決められた並びと一致しません（検査の省略・重複・追加の手順・順番の入れ替えは不可）\n      期待: ${wantSigs.join(' → ')}\n      実際: ${sigs.join(' → ')}`);
      }
      const n = Math.min(steps.length, jspec.steps.length);
      for (let k = 0; k < n; k++) {
        const step = steps[k];
        const want2 = jspec.steps[k];
        if (step.sig !== want2.sig) continue; // 並びの不一致は上で報告済み
        const where = `${step.line}行目（${job.name}）`;
        // with: Action ごとに入力を固定
        const w = step.nested.with || {};
        const wantWith = want2.with || {};
        if (step.keys.with !== undefined && !want2.with) err(`${where} ${step.uses || step.run} に with は付けないでください（入力の変更は不可）`);
        else if (want2.with && (!sameMap(w, wantWith) || Boolean(step.deep.has('with')) !== Boolean(want2.deepWith))) {
          if (step.uses === 'actions/upload-pages-artifact') err(`${where} upload-pages-artifact の入力は path: dist と、実行・試行ごとに一意の name だけにしてください（許可: ${JSON.stringify(wantWith)}・現状: ${JSON.stringify(w)}）`);
          else if (step.uses === 'actions/checkout') err(`${where} actions/checkout の入力は persist-credentials: false だけにしてください（${file} の ${job.name} で許可するのは ${JSON.stringify(wantWith)}。ref・repository・path などは不可。現状: ${JSON.stringify(w)}）`);
          else err(`${where} ${step.uses} の入力（with）が許可されたものと違います（許可: ${JSON.stringify(wantWith)}・現状: ${JSON.stringify(w)}）`);
        }
        // env
        const env = step.nested.env || {};
        if (step.keys.env !== undefined || want2.env) {
          if (!want2.env) err(`${where} env は付けないでください（許可は E2E・セキュリティ回帰の PM_ROOT: dist、公開版との比較の GH_TOKEN、公開物の照合の PM_EXPECTED_DIGEST だけ。現状: ${JSON.stringify(env)}）`);
          else if (step.keys.env || !sameMap(env, want2.env)) {
            if (want2.env.PM_ROOT) err(`${where} ${step.run} には env: PM_ROOT: dist が必要です（公開物を対象にテストする。それ以外の env は不可。現状: ${JSON.stringify(env)}）`);
            else err(`${where} ${step.run} の env は ${JSON.stringify(want2.env)} だけにしてください（現状: ${JSON.stringify(env)}）`);
          }
        }
        // if / continue-on-error / id
        if (step.keys.if !== undefined || want2.if) {
          if (step.keys.if !== want2.if) err(`${where} if: は使えません（許可は ${CI_FILE} の成果物保存ステップの always() だけ。検査の飛ばし防止）`);
        }
        if (step.keys['continue-on-error'] !== undefined || want2.coe) {
          if (step.keys['continue-on-error'] !== want2.coe) err(`${where} continue-on-error は使えません（許可は ${CI_FILE} の性能測定ステップだけ。失敗の握りつぶし防止）`);
        }
        if ((step.keys.id ?? '') !== (want2.id ?? '')) err(`${where} id は ${want2.id || '付けない'} にしてください`);
      }
      // 並びに合わない（余分・位置違いの）ステップの if / continue-on-error / env も、個別に報告する
      for (const [k, step] of steps.entries()) {
        if (k < n && step.sig === jspec.steps[k].sig) continue; // 上で照合済み
        const where = `${step.line}行目（${job.name}）`;
        if (step.keys.if !== undefined) err(`${where} if: は使えません（許可は ${CI_FILE} の成果物保存ステップの always() だけ。検査の飛ばし防止）`);
        if (step.keys['continue-on-error'] !== undefined) err(`${where} continue-on-error は使えません（許可は ${CI_FILE} の性能測定ステップだけ。失敗の握りつぶし防止）`);
        if (step.keys.env !== undefined) err(`${where} env は付けないでください（並びに合わないステップ）`);
      }
    }
    if (!isDeploy) {
      if (!runsInFile.has('npm audit --audit-level=high')) err('npm ci を使うのに npm audit --audit-level=… のステップがありません');
      for (const cmd of CI_REQUIRED) if (!runsInFile.has(cmd)) err(`CI に必須の手順がありません: ${cmd}（検査の省略防止）`);
    }
  }
  errors.push(...checkPlaywrightImage(root));
  if (!files.includes(CI_FILE)) errors.push(`${CI_FILE} がありません`);
  if (!files.includes(DEPLOY_FILE)) warnings.push(`${DEPLOY_FILE} がありません（公開しない構成）`);
  return { errors: [...new Set(errors)], warnings, files: files.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = checkWorkflows(resolveRoot(process.argv.slice(2)));
  process.exitCode = report('ワークフロー検査', result, [`対象 ${result.files} ファイル`]);
}
