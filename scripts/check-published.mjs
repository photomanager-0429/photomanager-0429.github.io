// @ts-check
/**
 * 公開版との比較（published:check）。r8。
 *   node scripts/check-published.mjs [--root <dir>] [--require]
 *
 * 目的: 一度公開した生写真セット（利用者がデータを登録できたセット）の ID・保護項目が、
 *       変更・削除されていないことを、公開の前に確かめる。PC での基準ファイル更新を不要にする。
 *
 * 比較先の決め方（CDN キャッシュに頼らない）:
 *  1. GitHub の Deployments API で、環境 github-pages のデプロイを作成日時の新しい順に見て、
 *     「success」の状態を持つ最初のデプロイ（＝最後に公開に成功したデプロイ）を選ぶ。
 *     一覧はすべてのページを読み切ってから並べ直す（API が返す並び順に依存しない。r8.2）。状態もページ単位で最後まで読む。
 *  2. そのデプロイのコミット SHA に固定して、data/events.json と data/events-add.json を取得する
 *     （公開用ワークフローは、checkout の ref 指定を禁止しているので、公開物はそのコミットと一致する）。
 *  3. 取得したデータから基準を作り、現在のデータと比べる（固定基準との比較は master:validate が別に行う＝二重保護）。
 *
 * 未公開の追加との比較（Phase 1A-2。RESIDUAL_RISKS R-21）:
 *  公開版との比較は、公開に成功したセットしか守れない。衣装を続けて追加すると、前の追加が公開される前に、
 *  前の追加を含まない全文で上書きされることがある（追加ツールは公開中のデータから全文を作るため）。
 *  また、公開の待機中の実行は新しい実行に置き換えられ、CI も古い実行を取り消すので、途中のコミットの検査は走らないことがある。
 *  そこで、比較 API で「最後に公開に成功したコミット … 現在のコミット（GITHUB_SHA）」の範囲を取り、範囲内の各コミットの
 *  data/events-add.json に一度でも現れた未公開の ID が、現在のデータ（events.json・events-add.json のどちらか）に残っていることを確かめる。
 *  - 未公開の行の項目（sort など）の修正は止めない（まだ利用者のデータが結びついていないため。HOW_TO_ADD_EVENT.md の運用どおり）。
 *  - 意図して未公開の行を取り下げるときは docs/withdrawn-additions.json に ID と理由を書く。公開済みのセットは取り下げられない（R-18）。
 *  - 範囲が「先行」でない（現在のコミットが公開中のコミットより古い・履歴が分かれている）ときは止める（古い版を公開しない）。
 *  - 途中のコミットの events-add.json が無い・JSON として壊れている場合は、その版だけ比較から外して警告する
 *    （止めると、その版が範囲から抜けるまで公開できなくなるため）。
 *
 * デプロイの状態の記録（Phase 1A-3。RESIDUAL_RISKS R-20）: 新しいデプロイ数件の状態をログに出す（比較先の選び方を実データで確かめる材料）。
 *
 * 失敗時は止める（fail closed）: API の失敗・レート制限・公開成功の記録が無い・公開版のデータ（events.json・events-add.json）を
 * 取得できない場合は、終了コード 2 で失敗する。
 * 終了コード: 0=問題なし / 1=公開済みセットの変更・削除、未公開の追加の消失、古いコミットを検出 / 2=実行できない（公開は止まる）
 *
 * 環境変数: GITHUB_REPOSITORY（owner/repo）・GITHUB_SHA（現在のコミット。Actions が設定する）・GH_TOKEN（読み取り専用の github.token）
 *           GITHUB_API_URL（既定 https://api.github.com）・PM_PAGES_ENVIRONMENT（既定 github-pages）・PM_API_RETRY_DELAY_MS（試験用）
 * --require が無く、GitHub Actions の外（GITHUB_REPOSITORY 未設定）なら、何もせずスキップする（ローカル実行用）。
 * Node 標準機能のみを使う（依存パッケージのコードが動く前に実行できる）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveRoot, report, EXIT } from './lib/paths.mjs';
import { loadMasterData, makeBaseline, validateMasterData } from './lib/master-data.mjs';

const LABEL = '公開版との比較';
const RANGE_LABEL = '未公開の追加との比較';
const MAX_DEPLOYMENTS = 100;
/** 取り下げ記録（意図して未公開の行を消すときだけ書く） */
export const WITHDRAWN_FILE = 'docs/withdrawn-additions.json';
/** ログに状態を出す新しいデプロイの件数（1A-3） */
const RECENT_LOG = 5;
/** 比較範囲のコミットを何ページまで読むか（100件×5＝500件。超えたら止める） */
const MAX_RANGE_PAGES = 5;
const SHA_RE = /^[0-9a-f]{40}$/;

class ApiError extends Error {}

/**
 * GitHub API の小さなクライアント（再試行・レート制限の判定つき）。
 * @param {{api: string, token: string, retryDelayMs: number}} cfg
 */
function client(cfg) {
  /**
   * @param {string} pathname
   * @param {{raw?: boolean, allow404?: boolean}} [opt]
   * @returns {Promise<any>}
   */
  return async function request(pathname, opt = {}) {
    const url = `${cfg.api.replace(/\/$/, '')}${pathname}`;
    /** @type {Record<string, string>} */
    const headers = {
      Accept: opt.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'photomanager-published-check',
    };
    if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
    let lastError = '';
    for (let attempt = 1; attempt <= 3; attempt++) {
      /** @type {Response} */ let res;
      try {
        res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
      } catch (error) {
        lastError = `通信に失敗しました（${error instanceof Error ? error.message : String(error)}）`;
        await new Promise((r) => setTimeout(r, cfg.retryDelayMs * attempt));
        continue;
      }
      if (res.status === 404 && opt.allow404) return null;
      if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
        throw new ApiError(`GitHub API のレート制限に達しました（${pathname}）。時間をおいて再実行してください`);
      }
      if (res.status >= 500) {
        lastError = `GitHub API がエラーを返しました（HTTP ${res.status}）`;
        await new Promise((r) => setTimeout(r, cfg.retryDelayMs * attempt));
        continue;
      }
      if (!res.ok) throw new ApiError(`GitHub API がエラーを返しました（HTTP ${res.status}・${pathname}）。権限（deployments: read / contents: read）を確認してください`);
      return opt.raw ? res.text() : res.json();
    }
    throw new ApiError(`${lastError}（${pathname}・3回試行）`);
  };
}

/** 一覧を何ページまで読むか（100件×50＝5000件。超えたら比較できないとして止める） */
const MAX_PAGES = 50;

/**
 * 一覧 API をページ単位で読む（per_page=100）。
 * @param {(p: string, o?: any) => Promise<any>} request
 * @param {string} base 「?」を含む API パス
 * @param {number} page
 */
async function readPage(request, base, page) {
  const list = await request(`${base}&per_page=${MAX_DEPLOYMENTS}&page=${page}`);
  if (!Array.isArray(list)) throw new ApiError(`一覧の形式が想定外です（${base}）`);
  return list;
}

/**
 * デプロイの状態の一覧を、ページ単位で最後まで読む（API が返す順のまま）。
 * success は、そのデプロイが一度公開に成功したことを表す。後のデプロイが成功すると inactive が付くが、
 * 新しい順に見て最初に success を持つデプロイが「いま配信されている版」なので、inactive は判定に使わない。
 * @param {(p: string, o?: any) => Promise<any>} request
 * @param {string} repo
 * @param {number|string} id
 * @returns {Promise<string[]>}
 */
async function readStates(request, repo, id) {
  /** @type {string[]} */ const states = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const statuses = await readPage(request, `/repos/${repo}/deployments/${id}/statuses?`, page);
    for (const s of statuses) states.push(String(s && s.state));
    if (statuses.length < MAX_DEPLOYMENTS) return states;
  }
  throw new ApiError(`デプロイ ${id} の状態が多すぎて最後まで読めません`);
}

/** @param {any} d */
const created = (d) => Date.parse(String(d && d.created_at));

/**
 * 最後に公開に成功したデプロイを探す。
 * API が返す並び順には依存しない（r8.2・第三者監査 M-09）: デプロイ一覧を毎回すべてのページで読み切り、
 * 作成日時の新しい順に並べ直してから、success の状態を持つ最初のデプロイを選ぶ。
 * 一覧の取得は件数÷100 回（このリポジトリでは数回）、状態の取得は新しい方から成功が見つかるまで。
 * 作成日時と公開成功の時刻の順序が食い違う場合の扱い（第三者監査 L-07）は Phase 1 で見直す（RESIDUAL_RISKS R-20）。
 * @param {(p: string, o?: any) => Promise<any>} request
 * @param {string} repo
 * @param {string} environment
 */
export async function findLastSuccessfulDeployment(request, repo, environment) {
  const base = `/repos/${repo}/deployments?environment=${encodeURIComponent(environment)}`;
  /** @type {any[]} */ const all = [];
  for (let page = 1; ; page++) {
    if (page > MAX_PAGES) throw new ApiError(`デプロイが多すぎて最後まで読めません（${MAX_PAGES * MAX_DEPLOYMENTS} 件超）。比較先を確定できないので公開を止めます`);
    const list = await readPage(request, base, page);
    all.push(...list);
    if (list.length < MAX_DEPLOYMENTS) break;
  }
  /** @type {Map<string, any>} */ const byId = new Map();
  for (const d of all) {
    if (!d || !Number.isFinite(created(d))) throw new ApiError(`デプロイ ${d && d.id} の作成日時が不正です`);
    byId.set(String(d.id), d); // ページの境目で重複して返っても1件として扱う
  }
  const sorted = [...byId.values()].sort((a, b) => created(b) - created(a) || Number(b.id) - Number(a.id));
  /** @type {Map<string, string[]>} */ const states = new Map();
  const statesOf = async (/** @type {any} */ d) => {
    const key = String(d.id);
    if (!states.has(key)) states.set(key, await readStates(request, repo, d.id));
    return /** @type {string[]} */ (states.get(key));
  };
  let checked = 0;
  /** @type {any} */ let found = null;
  for (const d of sorted) {
    checked += 1;
    if ((await statesOf(d)).includes('success')) { found = d; break; }
  }
  if (!found) return null;
  if (!SHA_RE.test(String(found.sha))) throw new ApiError(`デプロイ ${found.id} のコミットSHAが不正です`);
  // 1A-3: 新しいデプロイ数件の状態を記録する（比較先の選び方〔L-07〕を実データで確かめる材料）
  /** @type {string[]} */ const recent = [];
  for (const d of sorted.slice(0, RECENT_LOG)) {
    const mark = d === found ? '（比較先）' : '';
    recent.push(`  デプロイ ${d.id}${mark}・作成 ${d.created_at}・コミット ${String(d.sha).slice(0, 7)}・状態（API の返す順）: ${(await statesOf(d)).join(', ') || 'なし'}`);
  }
  return { id: found.id, sha: String(found.sha), createdAt: String(found.created_at), checked, total: sorted.length, recent };
}

/**
 * 比較 API で「公開中のコミット...現在のコミット」の範囲を読む（ページ送りで最後まで）。
 * @param {(p: string, o?: any) => Promise<any>} request
 * @param {string} repo
 * @param {string} base 公開中のコミット
 * @param {string} head 現在のコミット
 * @returns {Promise<{status: string, commits: string[]}>}
 */
export async function readRange(request, repo, base, head) {
  if (base === head) return { status: 'identical', commits: [] };
  /** @type {string[]} */ const shas = [];
  let status = '';
  let total = -1;
  for (let page = 1; page <= MAX_RANGE_PAGES; page++) {
    const r = await request(`/repos/${repo}/compare/${base}...${head}?per_page=100&page=${page}`);
    if (!r || typeof r.status !== 'string' || !Array.isArray(r.commits) || !Number.isInteger(r.total_commits)) {
      throw new ApiError('比較 API の応答の形式が想定外です');
    }
    if (page === 1) { status = r.status; total = r.total_commits; }
    if (status !== 'ahead') return { status, commits: [] };
    for (const c of r.commits) {
      if (!c || !SHA_RE.test(String(c.sha))) throw new ApiError('比較 API が返したコミットSHAが不正です');
      if (!shas.includes(String(c.sha))) shas.push(String(c.sha));
    }
    if (shas.length >= total || r.commits.length < 100) break;
  }
  if (shas.length !== total) {
    throw new ApiError(`公開中のコミットから現在までのコミット（${total} 件）を読み切れません（${shas.length} 件）。比較できないので公開を止めます`);
  }
  return { status, commits: shas };
}

/**
 * 取り下げ記録を読む。無ければ空。形式の誤りは検査の失敗として返す。
 * @param {string} root
 * @returns {{entries: Map<string, string>, errors: string[]}}
 */
export function readWithdrawn(root) {
  /** @type {Map<string, string>} */ const entries = new Map();
  /** @type {string[]} */ const errors = [];
  const file = path.join(root, WITHDRAWN_FILE);
  if (!fs.existsSync(file)) return { entries, errors };
  /** @type {any} */ let json;
  try {
    json = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    errors.push(`${RANGE_LABEL}: ${WITHDRAWN_FILE} を JSON として読めません（${error instanceof Error ? error.message : String(error)}）`);
    return { entries, errors };
  }
  if (!json || typeof json !== 'object' || !Array.isArray(json.withdrawn)) {
    errors.push(`${RANGE_LABEL}: ${WITHDRAWN_FILE} に withdrawn の配列がありません`);
    return { entries, errors };
  }
  json.withdrawn.forEach((/** @type {any} */ w, /** @type {number} */ i) => {
    const where = `${WITHDRAWN_FILE} の ${i + 1} 件目`;
    if (!w || typeof w.id !== 'string' || !w.id.trim()) { errors.push(`${RANGE_LABEL}: ${where} に id がありません`); return; }
    if (typeof w.reason !== 'string' || w.reason.trim().length < 5) { errors.push(`${RANGE_LABEL}: ${where}（${w.id}）に理由（reason・5文字以上）がありません`); return; }
    if (typeof w.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(w.date)) { errors.push(`${RANGE_LABEL}: ${where}（${w.id}）の date が YYYY-MM-DD ではありません`); return; }
    entries.set(w.id, w.reason.trim());
  });
  return { entries, errors };
}

/**
 * 未公開の追加との比較（1A-2）。
 * @param {(p: string, o?: any) => Promise<any>} request
 * @param {string} root
 * @param {{repo: string, head: string}} cfg
 * @param {string} publishedSha
 * @param {Set<string>} publishedIds 公開版のイベント ID（マスター＋追加）
 */
async function checkRange(request, root, cfg, publishedSha, publishedIds) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  /** @type {string[]} */ const info = [];
  const range = await readRange(request, cfg.repo, publishedSha, cfg.head);
  if (range.status === 'behind') {
    errors.push(`${RANGE_LABEL}: このコミット（${cfg.head.slice(0, 7)}）は、公開中のコミット（${publishedSha.slice(0, 7)}）より古いため、公開しません。より新しい版がすでに公開されています（公開中の版はそのままで、問題はありません）。古い実行を再実行した場合は、最新の実行を使ってください`);
    return { errors, warnings, info };
  }
  if (range.status === 'diverged') {
    errors.push(`${RANGE_LABEL}: このコミット（${cfg.head.slice(0, 7)}）は、公開中のコミット（${publishedSha.slice(0, 7)}）を含んでいません（履歴が分かれています）。公開中の変更が消えるおそれがあるので止めます`);
    return { errors, warnings, info };
  }
  if (range.status === 'identical') {
    info.push('範囲: 現在のコミットは公開中のコミットと同じです');
    return { errors, warnings, info };
  }
  if (range.status !== 'ahead') throw new ApiError(`比較 API の状態が想定外です（${range.status}）`);

  /** @type {Map<string, string>} 未公開の ID → 最初に現れたコミット */ const seen = new Map();
  let versions = 0;
  for (const sha of range.commits) {
    if (sha === cfg.head) continue; // 現在のコミットは手元のファイルを使う
    const text = await request(`/repos/${cfg.repo}/contents/data/events-add.json?ref=${encodeURIComponent(sha)}`, { raw: true, allow404: true });
    if (text === null) { warnings.push(`${RANGE_LABEL}: コミット ${sha.slice(0, 7)} に data/events-add.json がありません（この版は比較から外しました）`); continue; }
    /** @type {any} */ let json;
    try { json = JSON.parse(text); } catch {
      warnings.push(`${RANGE_LABEL}: コミット ${sha.slice(0, 7)} の data/events-add.json は JSON として壊れています（この版は比較から外しました）`); continue;
    }
    if (!json || !Array.isArray(json.events)) { warnings.push(`${RANGE_LABEL}: コミット ${sha.slice(0, 7)} の data/events-add.json に events の配列がありません（この版は比較から外しました）`); continue; }
    versions += 1;
    for (const e of json.events) {
      if (!e || typeof e.id !== 'string' || publishedIds.has(e.id) || seen.has(e.id)) continue;
      seen.set(e.id, sha);
    }
  }
  info.push(`範囲: 公開中のコミットから ${range.commits.length} 件のコミット（events-add.json を読んだ版 ${versions} 件・未公開の追加 ${seen.size} 件）`);

  /** @type {Set<string>} */ let current;
  try {
    const data = loadMasterData(root);
    current = new Set([...data.events, ...data.additions].map((e) => String(e && e.id)));
  } catch (error) {
    errors.push(`${RANGE_LABEL}: 現在のデータを読み込めないため比較できません（${error instanceof Error ? error.message : String(error)}）`);
    return { errors, warnings, info };
  }
  const withdrawn = readWithdrawn(root);
  errors.push(...withdrawn.errors);
  for (const [id] of withdrawn.entries) {
    if (publishedIds.has(id)) errors.push(`${RANGE_LABEL}: 公開済みのセット「${id}」は取り下げできません（${WITHDRAWN_FILE} から外してください。公開済みのセットは消せません）`);
  }
  for (const [id, sha] of seen) {
    if (current.has(id)) continue;
    const reason = withdrawn.entries.get(id);
    if (reason !== undefined) { info.push(`取り下げ記録により、未公開の追加「${id}」が無いことを認めました（理由: ${reason}）`); continue; }
    errors.push(`${RANGE_LABEL}: まだ公開されていない追加「${id}」（コミット ${sha.slice(0, 7)} で追加）が、現在のデータから消えました。続けて追加したときの上書きの可能性があります。追加ツールで「${id}」をもう一度入れてから、全文を貼り直してください。意図して取り下げる場合だけ ${WITHDRAWN_FILE} に ID と理由を書いてください`);
  }
  return { errors, warnings, info };
}

/**
 * @param {string} root
 * @param {{repo: string, head: string, token: string, api: string, environment: string, retryDelayMs: number}} cfg
 */
export async function checkPublished(root, cfg) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  /** @type {string[]} */ const info = [];
  const request = client(cfg);
  const deployment = await findLastSuccessfulDeployment(request, cfg.repo, cfg.environment);
  if (!deployment) throw new ApiError(`環境 ${cfg.environment} に、公開に成功したデプロイの記録が見つかりません。比較できないので公開を止めます`);
  info.push(`比較先: デプロイ ${deployment.id}（${deployment.createdAt}）・コミット ${deployment.sha}（全 ${deployment.total} 件を作成日時の新しい順に並べて ${deployment.checked} 件目）`);
  info.push(`新しいデプロイ ${deployment.recent.length} 件の状態:`, ...deployment.recent);

  const ref = encodeURIComponent(deployment.sha);
  const events = await request(`/repos/${cfg.repo}/contents/data/events.json?ref=${ref}`, { raw: true, allow404: true });
  if (events === null) throw new ApiError(`公開版（${deployment.sha}）に data/events.json がありません`);
  // 追加データが無い（404）場合も止める（第三者監査 M-08）。公開版は追加データを使っており、
  // 取得の失敗を「追加 0 件」と扱うと、公開済みの追加セットが比較から漏れるため。
  const additions = await request(`/repos/${cfg.repo}/contents/data/events-add.json?ref=${ref}`, { raw: true, allow404: true });
  if (additions === null) throw new ApiError(`公開版（${deployment.sha}）の data/events-add.json を取得できません（404）。公開済みの追加セットと比較できないので公開を止めます`);

  // 公開版のデータで、現在のツリーの data/ を置き換えた一時ディレクトリを作り、そこから基準を作る
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-published-'));
  try {
    fs.cpSync(path.join(root, 'data'), path.join(tmp, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'data', 'events.json'), events);
    fs.writeFileSync(path.join(tmp, 'data', 'events-add.json'), additions);
    /** @type {ReturnType<typeof loadMasterData>} */ let published;
    try {
      published = loadMasterData(tmp);
    } catch (error) {
      throw new ApiError(`公開版のデータを読み込めません（${error instanceof Error ? error.message : String(error)}）`);
    }
    info.push(`公開版: マスター ${published.events.length} 件＋追加 ${published.additions.length} 件`);
    const result = validateMasterData(root, {
      baseline: makeBaseline(published),
      baselineLabel: LABEL,
      newAdditionNote: 'まだ公開されていない追加です（公開に成功すると、以後は変更・削除が止まります）',
    });
    errors.push(...result.errors.filter((m) => m.startsWith(`${LABEL}:`)));
    warnings.push(...result.warnings.filter((m) => m.startsWith(`${LABEL}:`)));
    const others = result.errors.filter((m) => !m.startsWith(`${LABEL}:`)).length;
    if (others) info.push(`（マスターデータ自体の不備 ${others} 件は master:validate が報告します）`);
    const publishedIds = new Set([...published.events, ...published.additions].map((e) => String(e && e.id)));
    const range = await checkRange(request, root, cfg, deployment.sha, publishedIds);
    errors.push(...range.errors);
    warnings.push(...range.warnings);
    info.push(...range.info);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return { errors, warnings, info };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const root = resolveRoot(argv);
  const required = argv.includes('--require');
  const repo = process.env.GITHUB_REPOSITORY || '';
  if (!repo) {
    if (required) {
      console.error('ENV   公開版との比較を実行できません: GITHUB_REPOSITORY がありません（GitHub Actions の中で実行してください）');
      process.exit(EXIT.ENV);
    }
    console.log('SKIP  公開版との比較: GitHub Actions の外なのでスキップしました（公開用ワークフローと CI では必ず実行されます）');
    process.exit(EXIT.OK);
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    console.error(`ENV   GITHUB_REPOSITORY の形式が不正です: ${repo}`);
    process.exit(EXIT.ENV);
  }
  const head = process.env.GITHUB_SHA || '';
  if (!SHA_RE.test(head)) {
    console.error(`ENV   ${LABEL}を実行できません: GITHUB_SHA（現在のコミット）がありません・形式が不正です（GitHub Actions の中で実行してください）`);
    process.exit(EXIT.ENV);
  }
  const cfg = {
    repo,
    head,
    token: process.env.GH_TOKEN || '',
    api: process.env.GITHUB_API_URL || 'https://api.github.com',
    environment: process.env.PM_PAGES_ENVIRONMENT || 'github-pages',
    retryDelayMs: Number(process.env.PM_API_RETRY_DELAY_MS || 3000),
  };
  try {
    const result = await checkPublished(root, cfg);
    process.exitCode = report(LABEL, result, result.info);
  } catch (error) {
    console.error(`ENV   ${LABEL}を実行できません: ${error instanceof Error ? error.message : String(error)}`);
    console.error('FAIL  公開済みデータと比較できないため、公開を止めます（公開版は前の状態のまま）。時間をおいて再実行してください。');
    process.exit(EXIT.ENV);
  }
}
