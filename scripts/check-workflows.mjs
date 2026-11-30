// @ts-check
/**
 * GitHub Actions ワークフローの静的チェック（最小権限・危険パターン）。
 *   node scripts/check-workflows.mjs [--root <dir>]
 * YAML パーサを使わない行ベースの簡易検査。実際の Actions 実行の代わりにはならない。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveRoot, report } from './lib/paths.mjs';

/** @param {string} root */
export function checkWorkflows(root) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  const dir = path.join(root, '.github', 'workflows');
  if (!fs.existsSync(dir)) return { errors: ['.github/workflows がありません'], warnings, files: 0 };
  const files = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  if (!files.length) errors.push('有効なワークフローが1つもありません');
  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    const lines = text.split('\n');
    /** @param {string} m */ const err = (m) => errors.push(`${file}: ${m}`);
    if (!/^permissions:\s*$/m.test(text)) err('トップレベルの permissions: がありません（既定権限に依存してしまう）');
    if (/^\s+(?:contents|pull-requests|issues|actions|packages|id-token|deployments|pages|checks|statuses):\s*write\b/m.test(text)) err('write 権限が含まれています（CI は read のみ）');
    if (/permissions:\s*write-all/.test(text)) err('write-all が指定されています');
    if (/^\s*pull_request_target\s*:/m.test(text)) err('pull_request_target は使わない（フォークの信頼できないコードが特権で動く）');
    if (/\$\{\{\s*github\.event\.(?:issue|pull_request|comment|head_commit|review)[^}]*(?:title|body|message|ref|label)[^}]*\}\}/.test(text)) err('信頼できない入力（タイトル・本文等）を式展開しています（スクリプトインジェクション）');
    if (/\bsecrets\.[A-Z_]+/.test(text)) warnings.push(`${file}: secrets を参照しています。必要性を確認してください`);
    if (!/timeout-minutes:/.test(text)) warnings.push(`${file}: timeout-minutes がありません`);
    if (!/persist-credentials:\s*false/.test(text)) err('actions/checkout に persist-credentials: false がありません');
    if (!/npm ci\b/.test(text)) warnings.push(`${file}: npm ci を使っていません（ロックファイル検証のため推奨）`);
    for (const [i, line] of lines.entries()) {
      const m = line.match(/^\s*-?\s*uses:\s*([^\s#]+)(.*)$/);
      if (!m) continue;
      const ref = m[1];
      if (ref.startsWith('./')) continue;
      const pinned = /@[0-9a-f]{40}$/.test(ref);
      if (!pinned) warnings.push(`${file}:${i + 1} ${ref} は完全なコミットSHAで固定されていません（タグ参照。固定は公開リポジトリ上で実施が必要）`);
    }
    if (/\bcurl\b[^\n]*\|\s*(?:ba)?sh/.test(text)) err('curl | sh を実行しています');
  }
  return { errors, warnings, files: files.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = checkWorkflows(resolveRoot(process.argv.slice(2)));
  process.exitCode = report('ワークフロー検査', result, [`対象 ${result.files} ファイル`]);
}
