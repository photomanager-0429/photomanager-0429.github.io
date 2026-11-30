// @ts-check
/**
 * GitHub Actions ワークフローの静的チェック（最小権限・危険パターン・必須の防御手順）。
 *   node scripts/check-workflows.mjs [--root <dir>]
 *
 * YAML パーサ（依存ライブラリ）を使わず、インデントでジョブ・ステップを区切る簡易解析。
 * 「何かが書かれていれば通る」ではなく、許可リスト方式（想定外は失敗）とステップ単位の確認にしてある。
 * 実際の Actions 実行の代わりにはならない（docs/phase0/UNVERIFIED.md）。
 *
 * 規則:
 *  - トップレベル permissions は `contents: read` だけ。ジョブ単位の permissions は、書くなら同じ内容だけ。
 *    唯一の例外: deploy-pages.yml の `deploy` ジョブだけは `pages: write` と `id-token: write`（ちょうどこの2つ）を許可する。
 *    そのジョブはチェックアウトもシェル実行もせず、actions/deploy-pages だけを使うこと。
 *  - deploy-pages.yml は push（main）だけで動き、`pull_request` では動かない。公開するのは dist だけ（upload path: dist）。
 *  - `write` / `write-all` / read-all は、どのキーでも失敗（security-events・attestations なども含む）。
 *  - pull_request_target・workflow_run は使わない。信頼できない入力の式展開・curl|sh も失敗。
 *  - すべての uses は完全なコミットSHAで固定（./ のローカルアクションは除く）。
 *  - すべての actions/checkout のステップに `persist-credentials: false`（ステップ単位）。
 *  - `npm ci` / `npm install` は `--ignore-scripts` を付ける（行単位）。
 *  - `npm ci` を使うワークフローは、`npm audit --audit-level=<low|moderate|high|critical>` のステップを持つ。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveRoot, report } from './lib/paths.mjs';

/** 引用符の中身を除いた行（メッセージ文中の "npm install" を命令と誤認しないため）。 @param {string} line */
const unquote = (line) => line.replace(/"[^"]*"|'[^']*'/g, '""');
/** 命令位置（行頭・run: の直後・; & | の直後）にある npm の呼び出し。 */
const NPM_INSTALL = /(?:^|[;&|]\s*|(?:^|\s)run:\s*|^\s*-?\s*)npm\s+(?:ci|install|i)\b/m;
const NPM_CI = /(?:^|[;&|]\s*|(?:^|\s)run:\s*|^\s*-?\s*)npm\s+ci\b/m;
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
 * `permissions:` ブロックの中身（キー: 値）を取り出す。
 * @param {string[]} lines
 * @param {number} start
 * @returns {{entries: Record<string, string>, inline: string}}
 */
function readPermissions(lines, start) {
  const head = lines[start].trim();
  const inline = head.replace(/^permissions:\s*/, '');
  /** @type {Record<string, string>} */ const entries = {};
  const base = indentOf(lines[start]);
  for (let i = start + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (indentOf(lines[i]) <= base) break;
    const m = lines[i].trim().match(/^([A-Za-z-]+):\s*(\S+)\s*$/);
    if (m) entries[m[1]] = m[2];
    else entries[`?${lines[i].trim()}`] = '?';
  }
  return { entries, inline };
}

/** 公開用ワークフロー（唯一 pages: write / id-token: write を許す）。 */
const DEPLOY_FILE = 'deploy-pages.yml';
const DEPLOY_JOB = 'deploy';

/**
 * jobs 直下のジョブ（インデント2のキー）ごとに、行のまとまりを返す。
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
 * steps 配列を、各ステップの行のまとまりに分ける。
 * @param {string[]} lines
 */
function splitSteps(lines) {
  /** @type {{start: number, text: string}[]} */ const steps = [];
  let stepIndent = -1;
  /** @type {string[] | null} */ let current = null;
  let startLine = 0;
  const flush = () => { if (current) steps.push({ start: startLine, text: current.join('\n') }); current = null; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*steps:\s*$/.test(line)) { flush(); stepIndent = -2; continue; }
    if (stepIndent === -1) continue;
    if (!line.trim()) { if (current) current.push(line); continue; }
    const ind = indentOf(line);
    if (stepIndent === -2) { if (/^\s*- /.test(line)) stepIndent = ind; else continue; }
    if (ind < stepIndent) { flush(); stepIndent = -1; continue; }
    if (ind === stepIndent && /^\s*- /.test(line)) { flush(); current = [line]; startLine = i + 1; continue; }
    if (current) current.push(line);
  }
  flush();
  return steps;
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
    const raw = fs.readFileSync(path.join(dir, file), 'utf8');
    const lines = raw.split('\n').map(stripComment);
    const text = lines.join('\n');
    /** @param {string} m */ const err = (m) => errors.push(`${file}: ${m}`);

    // --- permissions（許可リスト）
    const top = lines.findIndex((l) => /^permissions:/.test(l));
    if (top < 0) err('トップレベルの permissions: がありません（既定権限に依存してしまう）');
    else {
      const p = readPermissions(lines, top);
      const keys = Object.keys(p.entries);
      if (p.inline) err(`permissions: は \`contents: read\` だけのブロックで書いてください（${p.inline} は不可）`);
      else if (keys.length !== 1 || p.entries.contents !== 'read') err(`トップレベルの permissions は \`contents: read\` だけ許可します（現状: ${JSON.stringify(p.entries)}）`);
    }
    const jobs = splitJobs(lines);
    const jobAt = (/** @type {number} */ i) => jobs.find((j) => i > j.start && i < j.end)?.name || '';
    /** 例外として許可した permissions ブロックの行（write 検査から除く）。 @type {Set<number>} */ const allowedPermLines = new Set();
    for (const [i, line] of lines.entries()) {
      if (i === top || !/^\s+permissions:/.test(line)) continue;
      const p = readPermissions(lines, i);
      const keys = Object.keys(p.entries).sort();
      const isDeployJob = file === DEPLOY_FILE && jobAt(i) === DEPLOY_JOB;
      if (isDeployJob) {
        if (p.inline || keys.join(',') !== 'id-token,pages' || p.entries.pages !== 'write' || p.entries['id-token'] !== 'write') err(`${DEPLOY_JOB} ジョブの permissions は pages: write と id-token: write のちょうど2つだけ許可します（${i + 1}行目: ${JSON.stringify(p.entries)} ${p.inline}）`);
        else for (let k = i; k <= i + keys.length; k++) allowedPermLines.add(k);
      } else if (p.inline || keys.some((k) => k !== 'contents' || p.entries[k] !== 'read')) {
        err(`ジョブ単位の permissions は \`contents: read\` 以外を許可しません（${i + 1}行目: ${JSON.stringify(p.entries)} ${p.inline}）`);
      }
    }
    const textNoAllowed = lines.map((l, i) => (allowedPermLines.has(i) ? '' : l)).join('\n');
    if (/^\s*[A-Za-z-]+:\s*write\b/m.test(textNoAllowed) || /write-all/.test(text)) err('write 権限（write / write-all）が含まれています（許可されている例外以外）');
    if (/^\s*(?:pull_request_target|workflow_run)\s*:/m.test(text)) err('pull_request_target / workflow_run は使わない（信頼できないコードが特権で動く恐れ）');
    if (/\$\{\{\s*github\.event\.(?:issue|pull_request|comment|head_commit|review)[^}]*(?:title|body|message|ref|label)[^}]*\}\}/.test(text)) err('信頼できない入力（タイトル・本文等）をスクリプトへ展開しています（インジェクションの恐れ）');
    if (/\bsecrets\.[A-Z_]+/.test(text)) warnings.push(`${file}: secrets を参照しています。必要性を確認してください`);
    if (!/timeout-minutes:/.test(text)) warnings.push(`${file}: timeout-minutes がありません`);
    if (/\bcurl\b[^\n]*\|\s*(?:ba)?sh/.test(text)) err('curl | sh を実行しています');

    // --- 公開用ワークフロー専用の規則
    if (file === DEPLOY_FILE) {
      const onBlock = lines.slice(lines.findIndex((l) => /^on:/.test(l)), lines.findIndex((l) => /^permissions:/.test(l)));
      if (onBlock.some((l) => /\b(?:pull_request|pull_request_target|workflow_dispatch|schedule|issue_comment)\b/.test(l))) err('公開用ワークフローは push（main）だけで動かしてください（他のトリガは不可）');
      if (!onBlock.some((l) => /branches:\s*\[\s*main\s*\]/.test(l))) err('公開用ワークフローのトリガは `push: branches: [main]` にしてください');
      const dj = jobs.find((j) => j.name === DEPLOY_JOB);
      const bj = jobs.find((j) => j.name === 'build');
      if (!dj || !bj) err('公開用ワークフローには build ジョブと deploy ジョブが必要です');
      else {
        const dtext = lines.slice(dj.start, dj.end).join('\n');
        const btext = lines.slice(bj.start, bj.end).join('\n');
        if (/^\s*-?\s*run:/m.test(dtext) || /actions\/checkout/.test(dtext)) err('deploy ジョブ（書き込み権限あり）でシェル実行・チェックアウトをしてはいけません');
        if (!/needs:\s*build/.test(dtext)) err('deploy ジョブは needs: build が必要です');
        if (!/environment:[\s\S]*name:\s*github-pages/.test(dtext)) err('deploy ジョブは environment（name: github-pages）が必要です');
        if (!/actions\/deploy-pages@/.test(dtext)) err('deploy ジョブは actions/deploy-pages を使ってください');
        if (/permissions:/.test(btext)) err('build ジョブには permissions を追加しないでください（トップレベルの contents: read のみ）');
        if (!/\bnpm run check\b/.test(btext)) err('公開前に npm run check を実行してください（build ジョブ）');
        if (!/\bnpm run build\b/.test(btext)) err('build ジョブで npm run build（dist の生成）を実行してください');
        if (!/actions\/upload-pages-artifact@[\s\S]*?path:\s*dist\s*$/m.test(btext)) err('公開するのは dist だけにしてください（upload-pages-artifact の path: dist）');
      }
    }

    // --- ステップ単位
    const steps = splitSteps(lines);
    if (!steps.length) warnings.push(`${file}: steps を解析できませんでした`);
    for (const step of steps) {
      const uses = step.text.match(/^\s*-?\s*uses:\s*(\S+)/m) || step.text.match(/^\s+uses:\s*(\S+)/m);
      if (uses) {
        const ref = uses[1];
        if (!ref.startsWith('./') && !/@[0-9a-f]{40}$/.test(ref)) err(`${step.start}行目 ${ref} は完全なコミットSHAで固定されていません`);
        if (/@(?:(.)\1{39}|0123456789abcdef0123456789abcdef01234567)$/.test(ref)) err(`${step.start}行目 ${ref} は仮の値です（実在するコミットSHAに置き換えてください）`);
        if (/^actions\/checkout@/.test(ref) && !/^\s*persist-credentials:\s*false\s*$/m.test(step.text)) err(`${step.start}行目 actions/checkout に persist-credentials: false がありません（ステップ単位で必須）`);
      }
      for (const line of step.text.split('\n')) {
        if (NPM_INSTALL.test(unquote(line)) && !/--ignore-scripts/.test(line)) err(`${step.start}行目付近 npm のインストールに --ignore-scripts がありません: ${line.trim()}`);
      }
    }
    const code = lines.map(unquote).join('\n');
    if (NPM_CI.test(code) && !/\bnpm\s+audit\s+--audit-level=(?:low|moderate|high|critical)\b/.test(text)) err('npm ci を使うのに npm audit --audit-level=… のステップがありません');
    if (!NPM_CI.test(code) && NPM_INSTALL.test(code)) warnings.push(`${file}: npm ci ではなく npm install を使っています（ロックファイル検証のため npm ci を推奨）`);
  }
  return { errors, warnings, files: files.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = checkWorkflows(resolveRoot(process.argv.slice(2)));
  process.exitCode = report('ワークフロー検査', result, [`対象 ${result.files} ファイル`]);
}
