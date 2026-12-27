// @ts-check
/**
 * 公開版との比較（published:check）。r8。
 *   node scripts/check-published.mjs [--root <dir>] [--require]
 *
 * 目的: 一度公開した生写真セット（利用者がデータを登録できたセット）の ID・保護項目が、
 *       変更・削除されていないことを、公開の前に確かめる。PC での基準ファイル更新を不要にする。
 *
 * 比較先の決め方（CDN キャッシュに頼らない）:
 *  1. GitHub の GraphQL API で、環境 github-pages のデプロイを状態の履歴ごと全件読み、作成日時の新しい順に並べ直して、
 *     最新の状態が「success」の最初のデプロイ（＝配信中の版）を選ぶ（1A-4・L-07。inactive・実行中は飛ばす）。
 *     API が返す並び順には依存しない（r8.2）。最新の状態が success のほかのデプロイが、どれも比較先より前に成功していることを
 *     全件で確かめ、確かめられなければ止める（第三者監査 P1-R2-M03・第2回 fix3）。
 *  2. そのデプロイのコミット SHA に固定して、js/groups.js と、公開したことのあるグループの一覧・追加・メンバーを取得する
 *     （公開用ワークフローは、checkout の ref 指定を禁止しているので、公開物はそのコミットと一致する）。
 *  3. 取得したデータから基準を作り、現在のデータと比べる（固定基準との比較は master:validate が別に行う＝二重保護）。
 *
 * グループ別の保護（第2回・2-2）: 公開版の js/groups.js に since（初めて公開した版）があるグループは、公開を止めている間も、
 *  衣装・メンバーの ID を守る。グループ・接頭辞・since が消える・変わるのも止める。since が無いグループは、まだ公開したことが
 *  無いので、公開版との比較はせず、未公開の追加との比較だけを行う。メッセージの頭に、グループの名前を付ける（＝LOVE は付けない）。
 *
 * 未公開の追加との比較（Phase 1A-2。RESIDUAL_RISKS R-21）:
 *  公開版との比較は、公開に成功したセットしか守れない。衣装を続けて追加すると、前の追加が公開される前に、
 *  前の追加を含まない全文で上書きされることがある（追加ツールは公開中のデータから全文を作るため）。
 *  また、公開の待機中の実行は新しい実行に置き換えられ、CI も古い実行を取り消すので、途中のコミットの検査は走らないことがある。
 *  そこで、比較 API で「最後に公開に成功したコミット … 現在のコミット（GITHUB_SHA）」の範囲を取り、範囲内の各コミットの
 *  data/events-add.json に一度でも現れた未公開の ID が、現在のデータ（events.json・events-add.json のどちらか）に残っていることを確かめる。
 *  - 未公開の行の項目（sort など）の修正は止めない（まだ利用者のデータが結びついていないため。HOW_TO_ADD_EVENT.md の運用どおり）。
 *  - ただし、同じ ID の衣装名（work・officialName）が基準の版から変わったら止める（P1-H01）。追加ツールは手元の公開データから
 *    ID と sort を決めるので、別の端末や古い公開データからは、同じ ID・同じ sort で別の衣装ができる（公開済みのセットでも起きる）。
 *    基準の版は、公開済みなら公開版、未公開なら範囲で最初に現れた版。
 *  - 意図した取り下げ・衣装名の変更は docs/data-corrections.json に書く。どの記録も、書いたときの公開中のコミット（base）の間だけ
 *    有効で、公開に成功して比較の起点が進むと効かなくなり、検査にも影響しない（期限切れ。P1-M01）。取り下げはさらに「その行が
 *    最後にあったコミット」に、衣装名の変更は変更前後の衣装名に結び付けるので、同じ内容の再追加の後の消失などは通さない。
 *    公開済みのセットは取り下げられない（R-18）。
 *  - 途中の版の 404 は、ディレクトリ一覧で不存在を確かめてから外す。一覧にあるのに取得できなければ止める（P1-M02）。
 *  - 範囲が 100 件・デプロイが 4000 件を超えたら警告する（上限到達時の復旧手順は docs/CI.md。P1-M03）。
 *
 * 基準更新の記録（P1-M05）: 公開版の docs/baseline-changes.json の各件が、現在の記録の先頭に同じ内容で残っていること（追記のみ）。
 *  公開版の記録の形式が想定外なら止める。404 のときは、docs/ の一覧で不存在を確かめ、さらに公開版に基準記録の検査
 *  （scripts/check-baselines.mjs）が無い場合だけ「記録の起点（初回導入）」として確認を省く。検査があるのに記録が無ければ止める。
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
 *           GITHUB_API_URL（既定 https://api.github.com）・GITHUB_GRAPHQL_URL（既定 <GITHUB_API_URL>/graphql。デプロイの一覧に使う）
 *           PM_PAGES_ENVIRONMENT（既定 github-pages）・PM_API_RETRY_DELAY_MS（試験用）
 * --require が無く、GitHub Actions の外（GITHUB_REPOSITORY 未設定）なら、何もせずスキップする（ローカル実行用）。
 * Node 標準機能のみを使う（依存パッケージのコードが動く前に実行できる）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveRoot, report, EXIT } from './lib/paths.mjs';
import { DEFAULT_GROUP, dataFolder, loadMasterData, makeBaseline, ownsId, parseGroups, readGroups, validateMasterData } from './lib/master-data.mjs';
import { parseTimestamp } from './lib/dates.mjs';

const LABEL = '公開版との比較';
const RANGE_LABEL = '未公開の追加との比較';
/** 訂正記録（意図して未公開の行を取り下げる・衣装名を変えるときだけ書く） */
export const CORRECTIONS_FILE = 'docs/data-corrections.json';
/** 基準更新の記録（公開版の記録への追記だけであることを確かめる。P1-M05） */
const BASELINE_RECORD = 'docs/baseline-changes.json';
/** 範囲のコミットがこの件数を超えたら警告する（上限 500 件の手前。P1-M03） */
const RANGE_WARN = 100;
/** デプロイがこの件数を超えたら警告する（上限 5000 件の手前。P1-M03） */
const DEPLOY_WARN = 4000;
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

/**
 * GraphQL API（読み取りの query だけ）。HTTP の失敗・レート制限は REST と同じく止める。
 * 応答に errors が1件でもあれば、data が返っていても合格にせず止める（部分的な結果で判断しない）。
 * @param {{graphql: string, token: string, retryDelayMs: number}} cfg
 */
function graphqlClient(cfg) {
  /**
   * @param {string} query
   * @param {Record<string, unknown>} variables
   * @returns {Promise<any>} data
   */
  return async function graphql(query, variables) {
    /** @type {Record<string, string>} */
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'photomanager-published-check' };
    if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
    let lastError = '';
    for (let attempt = 1; attempt <= 3; attempt++) {
      /** @type {Response} */ let res;
      try {
        res = await fetch(cfg.graphql, { method: 'POST', headers, body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(20000) });
      } catch (error) {
        lastError = `通信に失敗しました（${error instanceof Error ? error.message : String(error)}）`;
        await new Promise((r) => setTimeout(r, cfg.retryDelayMs * attempt));
        continue;
      }
      if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) throw new ApiError('GitHub GraphQL API のレート制限に達しました。時間をおいて再実行してください');
      if (res.status >= 500) {
        lastError = `GitHub GraphQL API がエラーを返しました（HTTP ${res.status}）`;
        await new Promise((r) => setTimeout(r, cfg.retryDelayMs * attempt));
        continue;
      }
      if (!res.ok) throw new ApiError(`GitHub GraphQL API がエラーを返しました（HTTP ${res.status}）。権限（deployments: read）を確認してください`);
      /** @type {any} */ let body;
      try { body = await res.json(); } catch { throw new ApiError('GitHub GraphQL API の応答が JSON ではありません'); }
      if (!body || typeof body !== 'object') throw new ApiError('GitHub GraphQL API の応答の形式が想定外です');
      if (body.errors !== undefined) {
        const list = Array.isArray(body.errors) ? body.errors : [body.errors];
        const text = list.map((/** @type {any} */ e) => `${e && e.type ? `${e.type}: ` : ''}${e && e.message ? e.message : JSON.stringify(e)}`).join(' ／ ');
        throw new ApiError(`GitHub GraphQL API がエラーを返しました（${text || '内容なし'}）。部分的な結果では判断しないので公開を止めます`);
      }
      if (!body.data || typeof body.data !== 'object') throw new ApiError('GitHub GraphQL API の応答に data がありません');
      return body.data;
    }
    throw new ApiError(`${lastError}（GraphQL・3回試行）`);
  };
}

/** 一覧を何ページまで読むか（100件×50＝5000件。超えたら比較できないとして止める） */
const MAX_PAGES = 50;

/** GitHub のデプロイの状態（GraphQL の DeploymentStatusState。これ以外の値が来たら、比較先を確定できないとして止める） */
const DEPLOY_STATES = new Set(['ERROR', 'FAILURE', 'INACTIVE', 'IN_PROGRESS', 'PENDING', 'QUEUED', 'SUCCESS', 'WAITING']);

/** @param {unknown} v @returns {v is number} */
const isId = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
/** @param {unknown} v @returns {v is number} */
const isCount = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
/** 日時は形と範囲を厳しく確かめて読む（Date.parse の補正・環境の時間帯に頼らない。第三者監査 P1-R2-L05）。 @param {unknown} v */
const timeOf = (v) => parseTimestamp(v);
/** @param {number} t */
const iso = (t) => new Date(t).toISOString();

/**
 * 環境のデプロイを、状態の履歴ごと、すべて読む（第三者監査 P1-R2-M03・fix3）。
 * REST では状態をデプロイ1件ごとに問い合わせるため、全件を確かめると呼び出しがデプロイの数だけ増える（2026-12 時点で 137 件）。
 * GraphQL なら、デプロイ 100 件とそれぞれの状態 100 件までを1回で読める
 * （点数は「接続ごとの要求数の合計 ÷ 100」で、100 ＋ 100×1 … ではなく 1＋100＝101 → 1 点。GITHUB_TOKEN の上限は 1 時間 1,000 点）。
 * 状態の並び順は API に頼らず、自分で作成日時の順に並べる。
 * 次の場合は、比較先を確定できないとして止める（終了コード 2）:
 *  - GraphQL のエラー・リポジトリを読めない・形式の異常・値の不正（ID・作成日時・コミット・環境・状態の値）
 *  - デプロイが MAX_PAGES ページ（5000 件）で読み切れない・状態が 100 件を超える（最後まで読めない）
 *  - 読んでいる間に件数（totalCount）が変わる（公開が同時に動いた）。1回だけ読み直し、それでも合わなければ止める
 */
const DEPLOYMENTS_QUERY = `query ($owner: String!, $name: String!, $env: [String!], $after: String) {
  repository(owner: $owner, name: $name) {
    deployments(environments: $env, first: 100, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes {
        databaseId
        createdAt
        commitOid
        environment
        statuses(first: 100) { totalCount pageInfo { hasNextPage } nodes { state createdAt } }
      }
    }
  }
}`;

/**
 * @typedef {{state: string, at: number}} DeployState
 * @typedef {{id: number, sha: string, createdAt: string, at: number, states: DeployState[]}} Deploy
 */

/**
 * @param {(q: string, v: Record<string, unknown>) => Promise<any>} graphql
 * @param {string} repo owner/name
 * @param {string} environment
 * @returns {Promise<{deployments: Deploy[], queries: number}>}
 */
async function readDeployments(graphql, repo, environment) {
  const [owner, name] = repo.split('/');
  let queries = 0;
  for (let attempt = 1; attempt <= 2; attempt++) {
    /** @type {any[]} */ const nodes = [];
    let total = -1;
    let after = null;
    let changed = false;
    let complete = false;
    for (let page = 1; page <= MAX_PAGES; page++) {
      queries += 1;
      const data = await graphql(DEPLOYMENTS_QUERY, { owner, name, env: [environment], after });
      if (!data.repository || typeof data.repository !== 'object') throw new ApiError(`リポジトリ ${repo} を読めません（名前・権限を確認してください）`);
      const conn = data.repository.deployments;
      if (!conn || typeof conn !== 'object' || !Array.isArray(conn.nodes) || !conn.pageInfo || typeof conn.pageInfo.hasNextPage !== 'boolean') throw new ApiError('デプロイの一覧の形式が想定外です');
      if (!isCount(conn.totalCount)) throw new ApiError(`デプロイの件数（totalCount）が不正です: ${JSON.stringify(conn.totalCount)}`);
      if (conn.nodes.length > 100) throw new ApiError(`デプロイの一覧の1ページの件数が多すぎます（${conn.nodes.length} 件）`);
      if (page === 1) total = conn.totalCount;
      else if (conn.totalCount !== total) { changed = true; break; }
      nodes.push(...conn.nodes);
      if (!conn.pageInfo.hasNextPage) { complete = true; break; }
      if (!conn.nodes.length) throw new ApiError('デプロイの一覧で、空のページの後に続きがあります（想定外）');
      if (typeof conn.pageInfo.endCursor !== 'string' || !conn.pageInfo.endCursor) throw new ApiError('デプロイの一覧の続きの位置（endCursor）がありません');
      after = conn.pageInfo.endCursor;
    }
    if (!complete && !changed) throw new ApiError(`デプロイが多すぎて最後まで読めません（${MAX_PAGES * 100} 件超）。比較先を確定できないので公開を止めます`);
    if (!changed) {
      const deployments = validateDeployments(nodes, environment);
      if (deployments.length === total) return { deployments, queries };
      changed = true;
    }
    if (attempt === 2) break;
  }
  throw new ApiError('デプロイを読んでいる間に件数が変わり、読み直しても一致しませんでした（公開が同時に動いた可能性）。比較先を確定できないので公開を止めます。少し待って再実行してください');
}

/**
 * @param {any[]} nodes
 * @param {string} environment
 * @returns {Deploy[]}
 */
function validateDeployments(nodes, environment) {
  /** @type {Map<number, {key: string, d: Deploy}>} */ const byId = new Map();
  for (const n of nodes) {
    if (!n || typeof n !== 'object') throw new ApiError(`デプロイの一覧の形式が想定外です: ${JSON.stringify(n)}`);
    if (!isId(n.databaseId)) throw new ApiError(`デプロイの ID が不正です: ${JSON.stringify(n.databaseId)}`);
    const id = n.databaseId;
    const at = timeOf(n.createdAt);
    if (!Number.isFinite(at)) throw new ApiError(`デプロイ ${id} の作成日時が不正です: ${JSON.stringify(n.createdAt)}`);
    if (typeof n.commitOid !== 'string' || !SHA_RE.test(n.commitOid)) throw new ApiError(`デプロイ ${id} のコミットSHAが不正です: ${JSON.stringify(n.commitOid)}`);
    if (n.environment !== environment) throw new ApiError(`デプロイ ${id} の環境が ${environment} ではありません: ${JSON.stringify(n.environment)}`);
    const st = n.statuses;
    if (!st || typeof st !== 'object' || !Array.isArray(st.nodes) || !st.pageInfo || typeof st.pageInfo.hasNextPage !== 'boolean' || !isCount(st.totalCount)) throw new ApiError(`デプロイ ${id} の状態の一覧の形式が想定外です`);
    if (st.pageInfo.hasNextPage || st.totalCount !== st.nodes.length) throw new ApiError(`デプロイ ${id} の状態が多すぎて最後まで読めません（${st.totalCount} 件。1回に 100 件まで）。比較先を確定できないので公開を止めます`);
    /** @type {DeployState[]} */ const states = [];
    for (const x of st.nodes) {
      if (!x || typeof x !== 'object') throw new ApiError(`デプロイ ${id} の状態の形式が想定外です: ${JSON.stringify(x)}`);
      if (typeof x.state !== 'string' || !DEPLOY_STATES.has(x.state)) throw new ApiError(`デプロイ ${id} の状態の値が想定外です: ${JSON.stringify(x.state)}`);
      const t = timeOf(x.createdAt);
      if (!Number.isFinite(t)) throw new ApiError(`デプロイ ${id} の状態（${x.state.toLowerCase()}）の作成日時が不正です: ${JSON.stringify(x.createdAt)}`);
      states.push({ state: x.state.toLowerCase(), at: t });
    }
    states.sort((a, b) => b.at - a.at || (a.state < b.state ? -1 : a.state > b.state ? 1 : 0));
    const d = { id, sha: n.commitOid, createdAt: n.createdAt, at, states };
    const key = JSON.stringify([n.createdAt, n.commitOid, states]);
    const prev = byId.get(id);
    // 同じデプロイが重複して返っても、中身が同じなら1件として扱う。中身が違えば止める
    if (prev && prev.key !== key) throw new ApiError(`デプロイ ${id} が、一覧の中で違う内容で重複しています`);
    byId.set(id, { key, d });
  }
  return [...byId.values()].map((x) => x.d).sort((a, b) => b.at - a.at || b.id - a.id);
}

/**
 * デプロイの最新の状態。同じ時刻に違う状態が並び、その中に success があれば、success かどうか決められないので止める。
 * @param {Deploy} d
 * @returns {{state: string, at: number}}
 */
function latestOf(d) {
  if (!d.states.length) return { state: 'なし', at: NaN };
  const top = d.states[0].at;
  const tied = [...new Set(d.states.filter((x) => x.at === top).map((x) => x.state))];
  if (tied.length > 1 && tied.includes('success')) throw new ApiError(`デプロイ ${d.id} の最新の状態が同じ時刻（${iso(top)}）に複数あり（${tied.join('・')}）、success かどうか決められません。比較先を確定できないので公開を止めます`);
  return { state: tied.sort().join('/'), at: top };
}

/**
 * 配信中のデプロイ（比較先）を探す（1A-4・L-07、第三者監査 M-09・P1-R2-M03）。
 * 環境のデプロイを、状態の履歴ごと全件読み（readDeployments）、API の並び順には頼らず、作成日時の新しい順（同時刻なら ID の大きい順）に並べる。
 * 比較先 = 最新の状態が success のデプロイのうち、いちばん新しく作られたもの。
 * 最新の状態が inactive（後から別のデプロイが成功した）・実行中（waiting・queued・in_progress・pending）・failure・error のものは飛ばす。
 * 正当性の確認（全件・上限なし）: 最新の状態が success のほかのデプロイが、どれも比較先より前に成功していること。
 * 同時かそれより後に成功したものが1件でもあれば、作成の順と成功の順が食い違っていて、どちらが配信中か決められないので止める（終了コード 2）。
 * 成功が比較先より前のもの（inactive の付かずに残った古い success）は、作成・成功のどちらの順でも比較先の方が新しいので、比較先は変えない。
 * @param {(q: string, v: Record<string, unknown>) => Promise<any>} graphql
 * @param {string} repo
 * @param {string} environment
 */
export async function findLastSuccessfulDeployment(graphql, repo, environment) {
  const { deployments, queries } = await readDeployments(graphql, repo, environment);
  const latest = new Map(deployments.map((d) => [d.id, latestOf(d)]));
  const at = (/** @type {Deploy} */ d) => /** @type {{state: string, at: number}} */ (latest.get(d.id));
  const index = deployments.findIndex((d) => at(d).state === 'success');
  if (index < 0) return null;
  const found = deployments[index];
  const foundAt = at(found).at;
  const others = deployments.filter((d, i) => i !== index && at(d).state === 'success');
  const rival = others.find((d) => at(d).at >= foundAt);
  if (rival) {
    throw new ApiError(`配信中のデプロイを一つに決められません: デプロイ ${found.id}（作成 ${found.createdAt}・成功 ${iso(foundAt)}）と、デプロイ ${rival.id}（作成 ${rival.createdAt}・成功 ${iso(at(rival).at)}）が、どちらも最新の状態が success で、作成の順と成功の順が食い違っています（または同時）。比較先を確定できないので公開を止めます（docs/CI.md）`);
  }
  const skipped = deployments.slice(0, index).filter((d) => d.states.some((x) => x.state === 'success')).map((d) => `デプロイ ${d.id}（最新の状態: ${at(d).state}）`);
  const stale = others.map((d) => `デプロイ ${d.id}（作成 ${d.createdAt}・成功 ${iso(at(d).at)}）`);
  // 1A-3: 新しいデプロイ数件の状態を記録する（比較先の選び方〔L-07〕を実データで確かめる材料）
  const recent = deployments.slice(0, RECENT_LOG).map((d) => `  デプロイ ${d.id}${d === found ? '（比較先）' : ''}・作成 ${d.createdAt}・コミット ${d.sha.slice(0, 7)}・状態（新しい順）: ${d.states.map((x) => x.state).join(', ') || 'なし'}`);
  return { id: found.id, sha: found.sha, createdAt: found.createdAt, succeededAt: iso(foundAt), checked: index + 1, total: deployments.length, others: others.length, queries, recent, skipped, stale };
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

/** キーを並べ替えた JSON（同じ内容なら同じ文字列になる） */
export function canonical(/** @type {unknown} */ value) {
  /** @type {(v: any) => any} */
  const sort = (v) => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v;
  return JSON.stringify(sort(value));
}
const sha256 = (/** @type {string} */ text) => crypto.createHash('sha256').update(text).digest('hex');
/** 衣装の同一性（衣装名）のハッシュ。ID が同じでも、ここが変われば別の衣装とみなす（P1-H01） */
export const identityHash = (/** @type {any} */ entry) => sha256(canonical({ work: entry && entry.work !== undefined ? entry.work : null, officialName: entry && entry.officialName !== undefined ? entry.officialName : null }));
const nameOf = (/** @type {any} */ e) => String((e && (e.work || e.officialName)) || '（名前なし）');

/**
 * 訂正記録（docs/data-corrections.json）を読む。無ければ空。形式の誤りは検査の失敗として返す。
 *  どの記録も base（書いたときの公開中のコミット）を持ち、base が今の公開中のコミットと同じ間だけ有効（P1-M01）。
 *  withdraw: まだ公開されていない行を意図して取り下げる。commit（その行が最後にあったコミット）に結び付ける。
 *  identity: 同じ ID の衣装名を意図して変える。from・to（変更前後の衣装名のハッシュ）に結び付ける。
 * @param {string} root
 * @returns {{withdraw: {id: string, base: string, commit: string, reason: string}[], identity: {id: string, base: string, from: string, to: string, reason: string}[], errors: string[]}}
 */
export function readCorrections(root) {
  /** @type {{id: string, base: string, commit: string, reason: string}[]} */ const withdraw = [];
  /** @type {{id: string, base: string, from: string, to: string, reason: string}[]} */ const identity = [];
  /** @type {string[]} */ const errors = [];
  const file = path.join(root, CORRECTIONS_FILE);
  if (!fs.existsSync(file)) return { withdraw, identity, errors };
  /** @type {any} */ let json;
  try {
    json = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    errors.push(`${RANGE_LABEL}: ${CORRECTIONS_FILE} を JSON として読めません（${error instanceof Error ? error.message : String(error)}）`);
    return { withdraw, identity, errors };
  }
  if (!json || typeof json !== 'object' || !Array.isArray(json.withdraw) || !Array.isArray(json.identity)) {
    errors.push(`${RANGE_LABEL}: ${CORRECTIONS_FILE} に withdraw と identity の配列がありません`);
    return { withdraw, identity, errors };
  }
  const H64 = /^[0-9a-f]{64}$/;
  /** @param {any} w @param {string} where */
  const common = (w, where) => {
    if (!w || typeof w.id !== 'string' || !w.id.trim()) { errors.push(`${RANGE_LABEL}: ${where} に id がありません`); return false; }
    if (typeof w.reason !== 'string' || w.reason.trim().length < 5 || w.reason.includes('（理由）')) { errors.push(`${RANGE_LABEL}: ${where}（${w.id}）に理由（reason・5文字以上）がありません`); return false; }
    if (typeof w.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(w.date)) { errors.push(`${RANGE_LABEL}: ${where}（${w.id}）の date が YYYY-MM-DD ではありません`); return false; }
    if (!SHA_RE.test(String(w.base))) { errors.push(`${RANGE_LABEL}: ${where}（${w.id}）の base（書いたときの公開中のコミット）が不正です`); return false; }
    return true;
  };
  json.withdraw.forEach((/** @type {any} */ w, /** @type {number} */ i) => {
    const where = `${CORRECTIONS_FILE} の withdraw ${i + 1} 件目`;
    if (!common(w, where)) return;
    if (!SHA_RE.test(String(w.commit))) { errors.push(`${RANGE_LABEL}: ${where}（${w.id}）の commit（その行が最後にあったコミット）が不正です`); return; }
    withdraw.push({ id: w.id, base: w.base, commit: w.commit, reason: w.reason.trim() });
  });
  json.identity.forEach((/** @type {any} */ w, /** @type {number} */ i) => {
    const where = `${CORRECTIONS_FILE} の identity ${i + 1} 件目`;
    if (!common(w, where)) return;
    if (!H64.test(String(w.from)) || !H64.test(String(w.to))) { errors.push(`${RANGE_LABEL}: ${where}（${w.id}）の from・to（衣装名のハッシュ）が不正です`); return; }
    identity.push({ id: w.id, base: w.base, from: w.from, to: w.to, reason: w.reason.trim() });
  });
  return { withdraw, identity, errors };
}

/**
 * ファイルが 404 のとき、ディレクトリ一覧で本当に無いことを確かめる（P1-M02）。
 * 一覧にファイルがあるのに取得できない（食い違い）なら、取得不能として止める。一覧も 404 ならフォルダごと無い（不存在）とみなす。
 * @param {(p: string, o?: any) => Promise<any>} request @param {string} repo @param {string} sha @param {string} file
 */
async function confirmAbsent(request, repo, sha, file) {
  const dir = path.posix.dirname(file);
  const listing = await request(`/repos/${repo}/contents/${dir}?ref=${encodeURIComponent(sha)}`, { allow404: true });
  if (listing === null) return;
  if (!Array.isArray(listing)) throw new ApiError(`コミット ${sha.slice(0, 7)} の ${dir}/ の一覧の形式が想定外です`);
  if (listing.some((f) => f && f.name === path.posix.basename(file))) {
    throw new ApiError(`コミット ${sha.slice(0, 7)} の ${file} は一覧にあるのに取得できません（404）。比較できないので公開を止めます。時間をおいて再実行してください`);
  }
}

/**
 * 未公開の追加との比較（1A-2）と、衣装の同一性の確認（P1-H01）。
 * @param {(p: string, o?: any) => Promise<any>} request
 * @param {string} root
 * @param {{repo: string, head: string}} cfg
 * @param {string} publishedSha
 * @param {{status: string, commits: string[]}} range 公開中のコミットから現在までの範囲（readRange の結果）
 * @param {{group: string, groups: import('./lib/master-data.mjs').Group[], entries: any[], introducing: boolean}} target
 *   entries: 公開版のイベント（マスター＋追加）・introducing: まだ公開したことの無いグループ
 */
async function checkAdditions(request, root, cfg, publishedSha, range, target) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  /** @type {string[]} */ const info = [];
  const { group, entries: publishedEntries } = target;
  const file = `${dataFolder(group)}events-add.json`;
  const isDefault = group === DEFAULT_GROUP;
  // 範囲そのものの問題（古いコミットなど）は3グループで同じなので、＝LOVE のときだけ報告する
  if (!isDefault && range.status !== 'ahead') return { errors, warnings, info };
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
  if (isDefault && range.commits.length > RANGE_WARN) {
    warnings.push(`${RANGE_LABEL}: 公開に成功していないコミットが ${range.commits.length} 件あります。${MAX_RANGE_PAGES * 100} 件を超えると比較できなくなり、公開が止まります（復旧手順は docs/CI.md）`);
  }

  /** @type {Map<string, any>} */ const published = new Map(publishedEntries.map((e) => [String(e && e.id), e]));
  /** @type {Map<string, {sha: string, entry: any}>} 未公開の ID → 範囲で最初に現れた版 */ const first = new Map();
  /** @type {Map<string, {sha: string, entry: any}>} 未公開の ID → 範囲で最後に現れた版 */ const last = new Map();
  let versions = 0;
  for (const sha of range.commits) { // 比較 API は古い順に返す
    if (sha === cfg.head) continue; // 現在のコミットは手元のファイルを使う
    const text = await request(`/repos/${cfg.repo}/contents/${file}?ref=${encodeURIComponent(sha)}`, { raw: true, allow404: true });
    if (text === null) {
      await confirmAbsent(request, cfg.repo, sha, file);
      if (!target.introducing) warnings.push(`${RANGE_LABEL}: コミット ${sha.slice(0, 7)} に ${file} がありません（一覧で不存在を確認。この版は比較から外しました）`);
      continue;
    }
    /** @type {any} */ let json;
    try { json = JSON.parse(text); } catch {
      warnings.push(`${RANGE_LABEL}: コミット ${sha.slice(0, 7)} の ${file} は JSON として壊れています（この版は比較から外しました）`); continue;
    }
    if (!json || !Array.isArray(json.events)) { warnings.push(`${RANGE_LABEL}: コミット ${sha.slice(0, 7)} の ${file} に events の配列がありません（この版は比較から外しました）`); continue; }
    versions += 1;
    for (const e of json.events) {
      if (!e || typeof e.id !== 'string' || published.has(e.id)) continue;
      if (!first.has(e.id)) first.set(e.id, { sha, entry: e });
      last.set(e.id, { sha, entry: e });
    }
  }
  info.push(`範囲: 公開中のコミットから ${range.commits.length} 件のコミット（events-add.json を読んだ版 ${versions} 件・未公開の追加 ${first.size} 件）`);

  /** @type {Map<string, any>} */ let current;
  try {
    const data = loadMasterData(root, group);
    current = new Map([...data.events, ...data.additions].map((e) => [String(e && e.id), e]));
  } catch (error) {
    errors.push(`${RANGE_LABEL}: 現在のデータを読み込めないため比較できません（${error instanceof Error ? error.message : String(error)}）`);
    return { errors, warnings, info };
  }
  const corrections = readCorrections(root);
  if (isDefault) errors.push(...corrections.errors); // 記録のファイルは3グループで1つ
  corrections.withdraw = corrections.withdraw.filter((w) => ownsId(target.groups, group, w.id));
  corrections.identity = corrections.identity.filter((w) => ownsId(target.groups, group, w.id));
  // 有効なのは、書いたときの公開中のコミットが今と同じ記録だけ。それ以外（期限切れ）は検査に影響させない（P1-M01）
  const withdraws = corrections.withdraw.filter((w) => w.base === publishedSha);
  const identities = corrections.identity.filter((w) => w.base === publishedSha);
  const expired = corrections.withdraw.length + corrections.identity.length - withdraws.length - identities.length;
  for (const w of withdraws) {
    if (published.has(w.id)) errors.push(`${RANGE_LABEL}: 公開済みのセット「${w.id}」は取り下げできません（${CORRECTIONS_FILE} の withdraw から外してください。公開済みのセットは消せません）`);
  }
  let used = 0;

  // 未公開の行の消失（R-21）。取り下げ記録は、公開中のコミットと消えた行の内容に結び付ける（P1-M01）
  for (const [id, seen] of first) {
    if (current.has(id)) continue;
    const lost = /** @type {{sha: string, entry: any}} */ (last.get(id));
    // 取り下げ記録は「その行が最後にあったコミット」に結び付ける。取り下げた後に同じ内容で再追加して、また消えた場合は効かない
    const match = withdraws.find((w) => w.id === id && w.commit === lost.sha);
    if (match) { used += 1; info.push(`取り下げ記録により、未公開の追加「${id}」が無いことを認めました（理由: ${match.reason}）`); continue; }
    const line = JSON.stringify({ id, base: publishedSha, commit: lost.sha, reason: '（理由）', date: 'YYYY-MM-DD' });
    errors.push(`${RANGE_LABEL}: まだ公開されていない追加「${id}」（${nameOf(lost.entry)}・コミット ${seen.sha.slice(0, 7)} で追加）が、現在のデータから消えました。続けて追加したときの上書きの可能性があります。追加ツールで「${nameOf(lost.entry)}」をもう一度入れてから、全文を貼り直してください。意図して取り下げる場合だけ、${CORRECTIONS_FILE} の withdraw に次の1件を追加し、理由と日付を書いてください: ${line}`);
  }

  // 同じ ID の衣装の入れ替わり（P1-H01）。基準の版は、公開済みなら公開版、未公開なら範囲で最初に現れた版
  /** @type {[string, any, string][]} */ const references = [];
  for (const [id, entry] of published) references.push([id, entry, '公開済み']);
  for (const [id, seen] of first) references.push([id, seen.entry, `未公開・コミット ${seen.sha.slice(0, 7)} で追加`]);
  for (const [id, before, where] of references) {
    const now = current.get(id);
    if (!now) continue; // 消失は上（未公開）と公開版との比較（公開済み）が扱う
    const from = identityHash(before);
    const to = identityHash(now);
    if (from === to) continue;
    const match = identities.find((w) => w.id === id && w.from === from && w.to === to);
    if (match) { used += 1; info.push(`訂正記録により、「${id}」の衣装名の変更（「${nameOf(before)}」→「${nameOf(now)}」）を認めました（理由: ${match.reason}）`); continue; }
    const line = JSON.stringify({ id, base: publishedSha, from, to, reason: '（理由）', date: 'YYYY-MM-DD' });
    errors.push(`${RANGE_LABEL}: 「${id}」（${where}）の衣装名が「${nameOf(before)}」から「${nameOf(now)}」に変わりました。別の端末や古い公開データで同じ ID が作られ、別の衣装で上書きされた可能性があります。先に追加した「${nameOf(before)}」を同じ ID に戻し、新しい衣装には別の ID（2本目など）を付けてください。名前の誤りを直すなど意図した変更の場合だけ、${CORRECTIONS_FILE} の identity に次の1件を追加し、理由と日付を書いてください: ${line}`);
  }
  if (expired) info.push(`訂正記録のうち ${expired} 件は、書いたときの公開中のコミットが今と違うため使いません（期限切れ。消さなくても検査に影響しません）`);
  const current_ = withdraws.length + identities.length;
  if (current_ > used) info.push(`今の公開中のコミットに対する訂正記録 ${current_} 件のうち ${current_ - used} 件は、今回は使いませんでした`);
  return { errors, warnings, info };
}

/**
 * 公開版の基準更新の記録を取得する。404 のときは、docs/ の一覧で不存在を確かめ、公開版に基準記録の検査
 * （scripts/check-baselines.mjs）があるかも調べる（P1-M05）。一覧にあるのに取得できなければ止める。
 * @param {(p: string, o?: any) => Promise<any>} request @param {string} repo @param {string} ref
 * @returns {Promise<{text: string|null, checkerPublished: boolean}>}
 */
async function readPublishedRecord(request, repo, ref) {
  const text = await request(`/repos/${repo}/contents/${BASELINE_RECORD}?ref=${ref}`, { raw: true, allow404: true });
  if (text !== null) return { text, checkerPublished: true };
  const listing = await request(`/repos/${repo}/contents/docs?ref=${ref}`, { allow404: true });
  if (listing !== null) {
    if (!Array.isArray(listing)) throw new ApiError('公開版の docs/ の一覧の形式が想定外です');
    if (listing.some((f) => f && f.name === 'baseline-changes.json')) {
      throw new ApiError(`公開版の ${BASELINE_RECORD} は一覧にあるのに取得できません（404）。追記のみの確認ができないので公開を止めます。時間をおいて再実行してください`);
    }
  }
  const checker = await request(`/repos/${repo}/contents/scripts/check-baselines.mjs?ref=${ref}`, { raw: true, allow404: true });
  return { text: null, checkerPublished: checker !== null };
}

/**
 * 基準更新の記録（docs/baseline-changes.json）が、公開版の記録への追記だけであること（P1-M05）。
 * 公開版の記録の各件が、現在の記録の先頭から同じ順・同じ内容で残っていなければ失敗にする。
 * @param {{text: string|null, checkerPublished: boolean}} published 公開版の記録（readPublishedRecord の結果）
 * @param {string} root
 */
export function checkRecordAppendOnly(published, root) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const info = [];
  const label = '基準更新の記録（追記のみ）';
  if (published.text === null) {
    if (published.checkerPublished) {
      errors.push(`${label}: 公開版には基準記録の検査（scripts/check-baselines.mjs）があるのに、${BASELINE_RECORD} がありません（一覧で不存在を確認）。記録が消された可能性があり、追記のみの確認ができないので止めます`);
    } else {
      info.push(`${label}: 公開版に記録も基準記録の検査も無いため、確認を省略しました（記録の起点・初回導入）`);
    }
    return { errors, info };
  }
  /** @type {any} */ let pub;
  try { pub = JSON.parse(published.text); } catch (error) {
    throw new ApiError(`公開版の ${BASELINE_RECORD} を JSON として読めません（${error instanceof Error ? error.message : String(error)}）。追記のみの確認ができないので公開を止めます`);
  }
  if (!pub || typeof pub !== 'object' || !Array.isArray(pub.changes)) {
    throw new ApiError(`公開版の ${BASELINE_RECORD} に changes の配列がありません。追記のみの確認ができないので公開を止めます`);
  }
  /** @type {any} */ let now = null;
  try { now = JSON.parse(fs.readFileSync(path.join(root, BASELINE_RECORD), 'utf8')); } catch { /* 下で失敗にする */ }
  const before = pub.changes;
  const after = now && Array.isArray(now.changes) ? now.changes : null;
  if (!after) { errors.push(`${label}: 現在の ${BASELINE_RECORD} を読めません`); return { errors, info }; }
  if (after.length < before.length) errors.push(`${label}: 公開版の記録 ${before.length} 件のうち、${before.length - after.length} 件が消えています。記録は末尾への追記だけにしてください`);
  for (let i = 0; i < Math.min(before.length, after.length); i++) {
    if (canonical(before[i]) !== canonical(after[i])) errors.push(`${label}: 公開済みの記録（${i + 1} 件目）が書き換えられています。記録は書き換えず、末尾に追記してください`);
  }
  if (!errors.length) info.push(`${label}: 公開版の記録 ${before.length} 件はそのまま残り、${after.length - before.length} 件が追記されています`);
  return { errors, info };
}

/**
 * @param {string} root
 * @param {{repo: string, head: string, token: string, api: string, graphql: string, environment: string, retryDelayMs: number}} cfg
 */
export async function checkPublished(root, cfg) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  /** @type {string[]} */ const info = [];
  const request = client(cfg);
  const deployment = await findLastSuccessfulDeployment(graphqlClient(cfg), cfg.repo, cfg.environment);
  if (!deployment) throw new ApiError(`環境 ${cfg.environment} に、最新の状態が success のデプロイ（配信中の版）が見つかりません。比較できないので公開を止めます`);
  info.push(`比較先: デプロイ ${deployment.id}（${deployment.createdAt}）・コミット ${deployment.sha}（全 ${deployment.total} 件を作成日時の新しい順に並べて ${deployment.checked} 件目。成功 ${deployment.succeededAt}。全件の状態を確かめ、最新の状態が success のほかの ${deployment.others} 件はどれもこれより前に成功）`);
  info.push(`デプロイと状態の読み取り: GraphQL ${deployment.queries} 回（全 ${deployment.total} 件）`);
  info.push(`新しいデプロイ ${deployment.recent.length} 件の状態:`, ...deployment.recent);
  if (deployment.skipped.length) info.push(`成功したことはあるが、最新の状態が success でないため比較先にしなかったデプロイ: ${deployment.skipped.join('・')}`);
  if (deployment.stale.length) info.push(`最新の状態が success のまま残っている古いデプロイ ${deployment.stale.length} 件（成功は比較先より前なので、比較先は変えない）: ${deployment.stale.slice(0, 5).join('・')}${deployment.stale.length > 5 ? ' ほか' : ''}`);
  if (deployment.total > DEPLOY_WARN) warnings.push(`${LABEL}: デプロイの記録が ${deployment.total} 件あります。${MAX_PAGES * 100} 件を超えると比較先を確定できなくなり、公開が止まります（復旧手順は docs/CI.md）`);

  const ref = encodeURIComponent(deployment.sha);
  /** 公開版のファイル。取得できなければ止める（「0件」と扱うと、公開済みのものが比較から漏れるため。第三者監査 M-08） @param {string} file */
  const published = async (file) => {
    const text = await request(`/repos/${cfg.repo}/contents/${file}?ref=${ref}`, { raw: true, allow404: true });
    if (text === null) throw new ApiError(`公開版（${deployment.sha}）の ${file} を取得できません（404）。公開済みのデータと比較できないので公開を止めます`);
    return /** @type {string} */ (text);
  };
  /** @type {import('./lib/master-data.mjs').Group[]} */ let before;
  try { before = parseGroups(await published('js/groups.js')); } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(`公開版の js/groups.js を読めません（${error instanceof Error ? error.message : String(error)}）`);
  }
  /** @type {import('./lib/master-data.mjs').Group[]} */ let groups;
  try { groups = readGroups(root); } catch (error) {
    errors.push(`${LABEL}: ${error instanceof Error ? error.message : String(error)}`);
    return { errors, warnings, info };
  }
  for (const old of before) {
    const now = groups.find((g) => g.id === old.id);
    if (!now) errors.push(`${LABEL}: 公開版にあるグループ「${old.name}」（${old.id}）が、js/groups.js から消えました`);
    else if (now.prefix !== old.prefix) errors.push(`${LABEL}: グループ「${old.name}」の ID の接頭辞が変わりました（${old.prefix} → ${now.prefix}）`);
    else if (old.since && now.since !== old.since) errors.push(`${LABEL}: グループ「${old.name}」の since（初めて公開した版）が変わりました（${old.since} → ${now.since || 'なし'}）。公開済みの ID を守るために使うので、公開を止めるときも消さないでください`);
  }
  const range = await readRange(request, cfg.repo, deployment.sha, cfg.head);

  for (const group of groups) {
    const label = group.id === DEFAULT_GROUP ? '' : `${group.name}: `;
    const introducing = group.id !== DEFAULT_GROUP && !before.find((g) => g.id === group.id)?.since;
    /** @type {any[]} */ let entries = [];
    if (introducing) info.push(`${label}まだ公開したことの無いグループです（公開版の js/groups.js で確認）。公開済みの ID はありません`);
    else {
      const folder = dataFolder(group.id);
      const events = await published(`${folder}events.json`);
      const additions = await published(`${folder}events-add.json`);
      const members = await published(`${folder}members.json`);
      // 公開版のデータで、現在のツリーの data/ を置き換えた一時ディレクトリを作り、そこから基準を作る
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-published-'));
      try {
        fs.cpSync(path.join(root, 'data'), path.join(tmp, 'data'), { recursive: true });
        fs.writeFileSync(path.join(tmp, folder, 'events.json'), events);
        fs.writeFileSync(path.join(tmp, folder, 'events-add.json'), additions);
        /** @type {ReturnType<typeof loadMasterData>} */ let old;
        /** @type {any} */ let oldMembers;
        try {
          old = loadMasterData(tmp, group.id);
          oldMembers = JSON.parse(members);
          if (!Array.isArray(oldMembers) || !oldMembers.length || oldMembers.some((m) => !m || typeof m.id !== 'string')) throw new Error('members.json の形式が想定外です');
        } catch (error) {
          throw new ApiError(`${label}公開版のデータを読み込めません（${error instanceof Error ? error.message : String(error)}）`);
        }
        entries = [...old.events, ...old.additions];
        info.push(`${label}公開版: マスター ${old.events.length} 件＋追加 ${old.additions.length} 件・メンバー ${oldMembers.length} 名`);
        const result = validateMasterData(root, {
          group: group.id,
          baseline: makeBaseline(old),
          baselineLabel: LABEL,
          newAdditionNote: 'まだ公開されていない追加です（公開に成功すると、以後は変更・削除が止まります）',
        });
        errors.push(...result.errors.filter((m) => m.startsWith(`${LABEL}:`)).map((m) => label + m));
        warnings.push(...result.warnings.filter((m) => m.startsWith(`${LABEL}:`)).map((m) => label + m));
        // メンバーは ID が残っていることだけを確かめる（卒業・改名は、固定の基準の更新と記録で確かめる）
        const now = new Set((result.data?.members || []).map((m) => m.id));
        for (const m of oldMembers) if (!now.has(m.id)) errors.push(`${label}${LABEL}: 公開済みのメンバーID「${m.id}」が消えました（IDの変更・削除は保存データを孤立させる）`);
        const others = result.errors.filter((m) => !m.startsWith(`${LABEL}:`)).length;
        if (others) info.push(`${label}（マスターデータ自体の不備 ${others} 件は master:validate が報告します）`);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
    const result = await checkAdditions(request, root, cfg, deployment.sha, range, { group: group.id, groups, entries, introducing });
    errors.push(...result.errors.map((m) => label + m));
    warnings.push(...result.warnings.map((m) => label + m));
    info.push(...result.info.map((m) => label + m));
  }
  const appendOnly = checkRecordAppendOnly(await readPublishedRecord(request, cfg.repo, ref), root);
  errors.push(...appendOnly.errors);
  info.push(...appendOnly.info);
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
    graphql: process.env.GITHUB_GRAPHQL_URL || `${(process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '')}/graphql`,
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
