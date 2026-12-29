// @ts-check
/**
 * 衣装追加の PR の範囲の検査（Phase 1A-8・第4回。docs/phase0/RESIDUAL_RISKS.md R-17）。
 *   node scripts/check-pr-scope.mjs [--root <dir>]
 *
 * 追加データ（data/events-add.json と、≠ME・≒JOY の data/<グループ>/events-add.json）を変える PR に、アプリ本体・ワークフロー・
 * 検査・ほかのグループの追加などの変更が混ざっていないことを確かめる。
 * 一覧・メンバー・グループの公開の設定を変える PR は、公開済みのグループを守る決まりと、版番号を上げたかを確かめる。
 * どれも変えない PR（コードの PR）は対象外で、そのまま合格にする。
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
import { DEFAULT_GROUP, dataFolder, parseGroups } from './lib/master-data.mjs';

const LABEL = '衣装追加の PR の範囲';
export const ADDITIONS = 'data/events-add.json';
/** 追加データと同じ PR で変えてはいけないマスター（第三者監査 P1-R4-M01・M02） */
export const MASTER = 'data/events.json';
/** 衣装を追加する PR で変えてよいファイル（HOW_TO_ADD_EVENT.md） */
const CORRECTIONS = 'docs/data-corrections.json';
export const ADDITION_FILES = Object.freeze([ADDITIONS, CORRECTIONS]);
const GROUPS_FILE = 'js/groups.js';
const CONFIG_FILE = 'data/config.json';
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

const ADD_FILE = /^data\/(?:([^/]+)\/)?events-add\.json$/;
const LIST_FILE = /^data\/(?:([^/]+)\/)?(?:events|members)\.json$/;
/** @param {RegExp} pattern @param {string} file そのファイルのグループ（当てはまらなければ空） */
const groupOf = (pattern, file) => { const m = pattern.exec(file); return m ? m[1] || DEFAULT_GROUP : ''; };

/**
 * 版番号を、数字の組として比べる（文字の順では比べない）。形が違えば例外（読めないまま合格にしない）。
 * @param {string} a @param {string} b @returns {number} a が新しければ正・同じなら 0・古ければ負
 */
export function compareVersions(a, b) {
  const parts = [a, b].map((v) => {
    if (!/^\d+\.\d{2}\.\d{2}$/.test(v)) throw new Error(`版番号を読めません: ${JSON.stringify(v)}`);
    return v.split('.').map(Number);
  });
  for (let i = 0; i < 3; i++) if (parts[0][i] !== parts[1][i]) return parts[0][i] - parts[1][i];
  return 0;
}

/**
 * PR の種類を、変わったファイルから決めて確かめる（詳細設計書「PR の5つの種類」）。例外の一覧は持たない（第三者監査 P1-R4-M01）。
 *  A 衣装の追加: 1つのグループの追加データと訂正の記録だけ。ほかの種類とは混ぜない
 *  B 新しいグループの導入: まだ公開したことの無いグループの、一覧・メンバー・空の追加データ（まとめて新しく足す）
 *  C 公開の開始・停止・再開: js/groups.js の published・since。版番号を上げる。since は、一度付けたら変えない
 *  D 一覧の訂正: 1つのグループの一覧・メンバー。版番号を上げる。ファイルは消さない
 *  E そのほか（コード・文書）。B〜E は組み合わせてよい
 * どの種類でも、版番号を今より小さくする PR は止める（戻す時も、新しい番号で出し直す。docs/ROLLBACK.md。第三者監査 P3-R2-F1-L03）
 * @param {Change[]} changes
 * @param {(side: 'base'|'head', file: string) => string | null} [read] main 側・PR 側のファイルの中身（無ければ null）
 * @returns {{errors: string[], warnings: string[], kind: 'other'|'addition'|'data'}}
 */
export function checkScope(changes, read) {
  /** @type {string[]} */ const errors = [];
  /** @param {string} message */ const fail = (message) => errors.push(`${LABEL}: ${message}`);
  const additions = changes.filter((c) => ADD_FILE.test(c.path));
  /** B で新しく足す、まだ公開していないグループの追加データ */
  const fresh = additions.filter((c) => c.status === 'A' && groupOf(ADD_FILE, c.path) !== DEFAULT_GROUP);

  if (additions.length > fresh.length) {
    const target = additions.filter((c) => !fresh.includes(c))[0].path;
    const allowed = [target, CORRECTIONS];
    if (additions.length > 1) fail(`2つ以上のグループの衣装の追加は、同じ PR にできません（${additions.map((c) => c.path).join('・')}）。グループごとに PR を分けてください`);
    for (const c of changes) {
      if (LIST_FILE.test(c.path) && c.path.endsWith('events.json')) {
        fail(`${target} と ${c.path}（マスター）は、同じ PR で変えられません。追加分をマスターへ移す作業は、当面禁止です（古い Service Worker が残る端末で、移した衣装が消えるため。docs/phase0/RESIDUAL_RISKS.md R-29）`);
      } else if (!allowed.includes(c.path)) {
        if (!ADD_FILE.test(c.path)) fail(`${target} と一緒に変えられないファイルが混ざっています: ${JSON.stringify(c.path)}（別の PR に分けてください。一緒に変えてよいのは ${CORRECTIONS} だけ）`);
      } else if (c.status !== 'M' || c.mode !== '100644') {
        fail(`${c.path} は、中身の変更だけにしてください（追加・削除・リンクへの置き換え・実行権限の変更は不可。状態 ${c.status}・モード ${c.mode}）`);
      }
    }
    return { errors, warnings: [], kind: 'addition' };
  }

  const lists = changes.filter((c) => LIST_FILE.test(c.path));
  const groupsChange = changes.find((c) => c.path === GROUPS_FILE);
  const configChange = changes.find((c) => c.path === CONFIG_FILE);
  if (!fresh.length && !lists.length && !groupsChange && !configChange) return { errors, warnings: [], kind: 'other' };
  if (!read) throw new Error('一覧・グループの変更を確かめるための、ファイルの中身を読めません');
  /** @param {'base'|'head'} side @param {string} file */
  const text = (side, file) => {
    const body = read(side, file);
    if (body === null) throw new Error(`${side === 'base' ? 'main' : 'PR'} の ${file} を読めません`);
    return body;
  };
  const version = (/** @type {'base'|'head'} */ side) => String(JSON.parse(text(side, CONFIG_FILE)).version);
  if (!fresh.length && !lists.length && !groupsChange) {
    if (compareVersions(version('head'), version('base')) < 0) fail(`版番号（${CONFIG_FILE}）が、今の main より小さくなっています（${version('base')} → ${version('head')}）。前の内容へ戻すときも、新しい番号で出してください（docs/ROLLBACK.md）`);
    return { errors, warnings: [], kind: 'other' };
  }
  const before = parseGroups(text('base', GROUPS_FILE));
  const after = parseGroups(text('head', GROUPS_FILE));
  let needsVersion = false;

  for (const c of fresh) {
    const group = groupOf(ADD_FILE, c.path);
    if (!after.some((g) => g.id === group)) fail(`${c.path}: js/groups.js に無いグループです`);
    if (before.some((g) => g.id === group && g.since)) fail(`${c.path}: 一度公開したグループのデータを、新しく足し直すことはできません`);
    if (c.mode !== '100644') fail(`${c.path}: ふつうのファイルとして足してください（モード ${c.mode}）`);
    /** @type {any} */ let json = null;
    try { json = JSON.parse(text('head', c.path)); } catch { /* 下で失敗にする */ }
    if (!json || !Array.isArray(json.events) || json.events.length) fail(`${c.path}: 新しいグループの追加データは、空（"events": []）で足してください。衣装の追加は、別の PR にします`);
    for (const name of ['events.json', 'members.json']) {
      const file = `${dataFolder(group)}${name}`;
      if (!lists.some((x) => x.path === file && x.status === 'A')) fail(`${file} が、${c.path} と一緒に足されていません`);
    }
  }
  for (const c of lists) {
    const group = groupOf(LIST_FILE, c.path);
    if (c.status === 'D' || c.mode !== '100644') fail(`${c.path}: 一覧のファイルは、消したり、リンクに置き換えたり、実行権限を付けたりできません（公開を止めるときも残す。状態 ${c.status}・モード ${c.mode}）`);
    else if (c.status === 'A' && !fresh.some((x) => groupOf(ADD_FILE, x.path) === group)) fail(`${c.path}: 新しいグループの一覧は、空の追加データと一緒に足してください`);
    else if (c.status === 'M') needsVersion = true;
  }
  const corrected = [...new Set(lists.filter((c) => c.status === 'M').map((c) => groupOf(LIST_FILE, c.path)))];
  if (corrected.length > 1) fail(`2つ以上のグループの一覧の訂正は、同じ PR にできません（${corrected.join('・')}）`);
  for (const old of before) {
    const now = after.find((g) => g.id === old.id);
    if (!now) { fail(`js/groups.js から、グループ「${old.id}」を消せません`); continue; }
    if (now.prefix !== old.prefix) fail(`js/groups.js の「${old.id}」の接頭辞は変えられません（保存データの結びつきが切れる）`);
    if (old.since && now.since !== old.since) fail(`js/groups.js の「${old.id}」の since（初めて公開した版）は、消す・変えることができません（${old.since} → ${now.since || 'なし'}）`);
    if (old.published !== now.published || old.since !== now.since) needsVersion = true;
  }
  if (needsVersion && compareVersions(version('head'), version('base')) <= 0) fail(`一覧・メンバー・グループの公開の設定を変えるときは、版番号（data/config.json）を上げてください（${version('base')} → ${version('head')}。同じ・小さい版番号では、利用者の端末に新しい一覧が届かない）`);
  return { errors, warnings: [], kind: 'data' };
}

/**
 * 仮のマージコミットと、その1つ目の親（main）の差を読む。
 * @param {string} root
 * @param {string} expectedHead GITHUB_SHA
 * @returns {{changes: Change[], base: string, head: string, read: (side: 'base'|'head', file: string) => string | null}}
 */
export function readMergeDiff(root, expectedHead) {
  /** @param {string[]} args */
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const [merge, ...parents] = git(['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ');
  if (merge !== expectedHead) throw new Error(`checkout したコミット（${merge}）が GITHUB_SHA（${expectedHead}）と違います`);
  if (parents.length !== 2) throw new Error(`仮のマージコミットの親が2つではありません（${parents.length}）。checkout の fetch-depth が 2 か確かめてください`);
  /** @param {'base'|'head'} side @param {string} file */
  const read = (side, file) => {
    const commit = side === 'base' ? parents[0] : merge;
    return git(['ls-tree', '--name-only', '-z', commit, '--', file]) ? git(['show', `${commit}:${file}`]) : null;
  };
  return { changes: parseRawDiff(git(['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames', parents[0], merge])), base: parents[0], head: parents[1], read };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = process.env.GITHUB_EVENT_NAME || '';
  if (event === 'push') {
    process.exitCode = report(LABEL, { errors: [], warnings: [] }, ['対象外: main への push では確かめません（PR の CI で確かめる）']);
  } else {
    try {
      if (event !== 'pull_request') throw new Error(`GitHub Actions の pull_request の中でだけ動きます（GITHUB_EVENT_NAME: ${event || 'なし'}）`);
      const { changes, base, head, read } = readMergeDiff(resolveRoot(), process.env.GITHUB_SHA || '');
      if (!changes.length) throw new Error('main との差が1件もありません（比べ方の誤りの疑い）');
      const result = checkScope(changes, read);
      const kinds = { other: '対象外（衣装・メンバー・グループの設定を変えない PR）', addition: '衣装の追加', data: '一覧・グループの設定の変更（追加データの中身は変えない）' };
      process.exitCode = report(LABEL, result, [`比較: main ${base} → PR の head ${head}`, `変更 ${changes.length} ファイル・種類: ${kinds[result.kind]}`]);
    } catch (error) {
      console.error(`ENV   ${LABEL}を確かめられません: ${error instanceof Error ? error.message.trim() : String(error)}`);
      process.exitCode = EXIT.ENV;
    }
  }
}
