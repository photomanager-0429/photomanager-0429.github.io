// @ts-check
/**
 * 衣装追加の PR の範囲の検査（Phase 1A-8・第4回。docs/phase0/RESIDUAL_RISKS.md R-17）。
 *   node scripts/check-pr-scope.mjs [--root <dir>]
 *
 * data/events-add.json（追加データ）を変える PR に、アプリ本体・ワークフロー・検査などの変更が混ざっていないことを確かめる。
 * 追加データを変えない PR（コードの PR）は対象外で、そのまま合格にする。
 *
 * 必須のチェックに paths の条件を付けると、動かなかったチェックが「待ち」のまま残るので、常に動かして中で判定する。
 *
 * 比べ方: CI が checkout した仮のマージコミット（親は main・PR の head の順）と、1つ目の親（main）の差を git で読む。
 *   - checkout の fetch-depth: 2 が必要。親を読めない・親が2つでない・GITHUB_SHA と違うときは止める（終了コード 2）。
 *   - 名前の変更は、削除と追加に分けて両方を数える（--no-renames）。
 *
 * 限界: この検査も PR のコードで動くので、検査ごと書き換える PR は止められない（監査で確かめる）。
 * 終了コード: 0=問題なし・対象外 / 1=混ざっている / 2=実行できない
 * Node 標準機能と git だけを使う。
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolveRoot, report, EXIT } from './lib/paths.mjs';

const LABEL = '衣装追加の PR の範囲';
export const ADDITIONS = 'data/events-add.json';
/** 追加データと同じ PR で変えてはいけないマスター（第三者監査 P1-R4-M01・M02） */
export const MASTER = 'data/events.json';
/** 衣装を追加する PR で変えてよいファイル（HOW_TO_ADD_EVENT.md） */
export const ADDITION_FILES = Object.freeze([ADDITIONS, 'docs/data-corrections.json']);
/** @typedef {{path: string, status: string, mode: string}} Change status は git の1文字（A・M・D・T）。mode は変更後 */

/**
 * git diff-tree -r -z --no-renames の出力を読む。形が違えば例外（読めないまま合格にしない）。
 * @param {string} raw
 * @returns {Change[]}
 */
export function parseRawDiff(raw) {
  if (raw === '') return [];
  if (!raw.endsWith('\0')) throw new Error('git の差分の終わりが不正です');
  const parts = raw.slice(0, -1).split('\0');
  if (parts.length % 2 !== 0) throw new Error('git の差分の項目の数が不正です');
  /** @type {Change[]} */ const changes = [];
  for (let i = 0; i < parts.length; i += 2) {
    const m = /^:[0-7]{6} ([0-7]{6}) [0-9a-f]{40,64} [0-9a-f]{40,64} ([AMDT])$/.exec(parts[i]);
    if (!m || !parts[i + 1]) throw new Error(`git の差分を読めません: ${JSON.stringify(parts[i])}`);
    changes.push({ path: parts[i + 1], status: m[2], mode: m[1] });
  }
  return changes;
}

/**
 * 追加データを変える PR は、衣装追加の PR として確かめる。例外の一覧は持たない（第三者監査 P1-R4-M01）。
 * @param {Change[]} changes
 * @returns {{errors: string[], warnings: string[], kind: 'other'|'addition'}}
 */
export function checkScope(changes) {
  /** @type {string[]} */ const errors = [];
  if (!changes.some((c) => c.path === ADDITIONS)) return { errors, warnings: [], kind: 'other' };
  for (const c of changes) {
    if (c.path === MASTER) {
      errors.push(`${LABEL}: ${ADDITIONS} と ${MASTER}（マスター）は、同じ PR で変えられません。追加分をマスターへ移す作業は、当面禁止です（古い Service Worker が残る端末で、移した衣装が消えるため。docs/phase0/RESIDUAL_RISKS.md R-29）`);
    } else if (!ADDITION_FILES.includes(c.path)) {
      errors.push(`${LABEL}: ${ADDITIONS} と一緒に変えられないファイルが混ざっています: ${JSON.stringify(c.path)}（別の PR に分けてください。一緒に変えてよいのは ${ADDITION_FILES.filter((f) => f !== ADDITIONS).join('・')} だけ）`);
    } else if (c.status !== 'M' || c.mode !== '100644') {
      errors.push(`${LABEL}: ${c.path} は、中身の変更だけにしてください（追加・削除・リンクへの置き換え・実行権限の変更は不可。状態 ${c.status}・モード ${c.mode}）`);
    }
  }
  return { errors, warnings: [], kind: 'addition' };
}

/**
 * 仮のマージコミットと、その1つ目の親（main）の差を読む。
 * @param {string} root
 * @param {string} expectedHead GITHUB_SHA
 * @returns {{changes: Change[], base: string, head: string}}
 */
export function readMergeDiff(root, expectedHead) {
  /** @param {string[]} args */
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const [merge, ...parents] = git(['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ');
  if (merge !== expectedHead) throw new Error(`checkout したコミット（${merge}）が GITHUB_SHA（${expectedHead}）と違います`);
  if (parents.length !== 2) throw new Error(`仮のマージコミットの親が2つではありません（${parents.length}）。checkout の fetch-depth が 2 か確かめてください`);
  return { changes: parseRawDiff(git(['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames', parents[0], merge])), base: parents[0], head: parents[1] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = process.env.GITHUB_EVENT_NAME || '';
  if (event === 'push') {
    process.exitCode = report(LABEL, { errors: [], warnings: [] }, ['対象外: main への push では確かめません（PR の CI で確かめる）']);
  } else {
    try {
      if (event !== 'pull_request') throw new Error(`GitHub Actions の pull_request の中でだけ動きます（GITHUB_EVENT_NAME: ${event || 'なし'}）`);
      const { changes, base, head } = readMergeDiff(resolveRoot(), process.env.GITHUB_SHA || '');
      if (!changes.length) throw new Error('main との差が1件もありません（比べ方の誤りの疑い）');
      const result = checkScope(changes);
      const kinds = { other: `対象外（${ADDITIONS} を変えない PR）`, addition: '衣装の追加' };
      process.exitCode = report(LABEL, result, [`比較: main ${base} → PR の head ${head}`, `変更 ${changes.length} ファイル・種類: ${kinds[result.kind]}`]);
    } catch (error) {
      console.error(`ENV   ${LABEL}を確かめられません: ${error instanceof Error ? error.message.trim() : String(error)}`);
      process.exitCode = EXIT.ENV;
    }
  }
}
