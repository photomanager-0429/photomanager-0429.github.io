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
 *     一覧・状態ともページ単位で読み、API が返す並び順は前提にしない（r8.1）。
 *  2. そのデプロイのコミット SHA に固定して、data/events.json と data/events-add.json を取得する
 *     （公開用ワークフローは、checkout の ref 指定を禁止しているので、公開物はそのコミットと一致する）。
 *  3. 取得したデータから基準を作り、現在のデータと比べる（固定基準との比較は master:validate が別に行う＝二重保護）。
 *
 * 失敗時は止める（fail closed）: API の失敗・レート制限・公開成功の記録が無い場合は、終了コード 2 で失敗する。
 * 終了コード: 0=問題なし / 1=公開済みセットの変更・削除を検出 / 2=実行できない（公開は止まる）
 *
 * 環境変数: GITHUB_REPOSITORY（owner/repo）・GH_TOKEN（読み取り専用の github.token）・GITHUB_API_URL（既定 https://api.github.com）
 *           PM_PAGES_ENVIRONMENT（既定 github-pages）・PM_API_RETRY_DELAY_MS（試験用）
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
const MAX_DEPLOYMENTS = 100;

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
 * デプロイが「公開に成功した」状態を持つか（状態の一覧もページ単位で最後まで読む）。
 * success は、そのデプロイが一度公開に成功したことを表す。後のデプロイが成功すると inactive が付くが、
 * 新しい順に見て最初に success を持つデプロイが「いま配信されている版」なので、inactive は判定に使わない。
 * @param {(p: string, o?: any) => Promise<any>} request
 * @param {string} repo
 * @param {number|string} id
 */
async function hasSuccess(request, repo, id) {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const statuses = await readPage(request, `/repos/${repo}/deployments/${id}/statuses?`, page);
    if (statuses.some((s) => s && s.state === 'success')) return true;
    if (statuses.length < MAX_DEPLOYMENTS) return false;
  }
  throw new ApiError(`デプロイ ${id} の状態が多すぎて最後まで読めません`);
}

/** @param {any} d */
const created = (d) => Date.parse(String(d && d.created_at));

/**
 * 最後に公開に成功したデプロイを探す。
 * API が返す並び順を前提にしない: 1ページ目の並びが新しい順なら、新しいページから順に見て最初の成功で止める。
 * 古い順（またはどちらとも言えない）なら、全ページを読んでから作成日時で並べ直す。
 * @param {(p: string, o?: any) => Promise<any>} request
 * @param {string} repo
 * @param {string} environment
 */
export async function findLastSuccessfulDeployment(request, repo, environment) {
  const base = `/repos/${repo}/deployments?environment=${encodeURIComponent(environment)}`;
  const first = await readPage(request, base, 1);
  for (const d of first) {
    if (!Number.isFinite(created(d))) throw new ApiError(`デプロイ ${d && d.id} の作成日時が不正です`);
  }
  const descending = first.every((d, i) => i === 0 || created(first[i - 1]) >= created(d)) && (first.length < 2 || created(first[0]) > created(first[first.length - 1]));
  /** @type {Set<string>} */ const seen = new Set();
  let checked = 0;
  /** @param {any[]} list */
  const scan = async (list) => {
    const sorted = [...list].sort((a, b) => created(b) - created(a) || Number(b.id) - Number(a.id));
    for (const d of sorted) {
      if (seen.has(String(d.id))) continue;
      seen.add(String(d.id));
      checked += 1;
      if (await hasSuccess(request, repo, d.id)) return d;
    }
    return null;
  };
  /** @param {any} d */
  const done = (d) => {
    if (!/^[0-9a-f]{40}$/.test(String(d.sha))) throw new ApiError(`デプロイ ${d.id} のコミットSHAが不正です`);
    return { id: d.id, sha: String(d.sha), createdAt: String(d.created_at), checked, order: descending ? '新しい順' : '並べ直し' };
  };
  if (descending) {
    // 新しい順: ページ内でも作成日時で並べ直してから、最初に成功を持つものを採用。見つからなければ次のページへ
    let list = first;
    let oldest = Math.min(...first.map(created));
    for (let page = 1; page <= MAX_PAGES; page++) {
      if (page > 1) {
        list = await readPage(request, base, page);
        // 次のページに前のページより新しいデプロイがあれば、並び順の前提が崩れている（比較先を誤らないよう止める）
        if (list.some((d) => !Number.isFinite(created(d)) || created(d) > oldest)) throw new ApiError('デプロイ一覧のページ間の並び順が一定しません。比較先を確定できないので公開を止めます');
        if (list.length) oldest = Math.min(oldest, ...list.map(created));
      }
      const found = await scan(list);
      if (found) return done(found);
      if (list.length < MAX_DEPLOYMENTS) return null;
    }
    throw new ApiError(`デプロイが多すぎて最後まで読めません（${MAX_PAGES * MAX_DEPLOYMENTS} 件超）`);
  }
  // 古い順など: 全ページを読んでから並べ直す
  const candidates = [...first];
  for (let page = 2; first.length === MAX_DEPLOYMENTS; page++) {
    if (page > MAX_PAGES) throw new ApiError(`デプロイが多すぎて最後まで読めません（${MAX_PAGES * MAX_DEPLOYMENTS} 件超）`);
    const list = await readPage(request, base, page);
    for (const d of list) if (!Number.isFinite(created(d))) throw new ApiError(`デプロイ ${d && d.id} の作成日時が不正です`);
    candidates.push(...list);
    if (list.length < MAX_DEPLOYMENTS) break;
  }
  const found = await scan(candidates);
  return found ? done(found) : null;
}

/**
 * @param {string} root
 * @param {{repo: string, token: string, api: string, environment: string, retryDelayMs: number}} cfg
 */
export async function checkPublished(root, cfg) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  /** @type {string[]} */ const info = [];
  const request = client(cfg);
  const deployment = await findLastSuccessfulDeployment(request, cfg.repo, cfg.environment);
  if (!deployment) throw new ApiError(`環境 ${cfg.environment} に、公開に成功したデプロイの記録が見つかりません。比較できないので公開を止めます`);
  info.push(`比較先: デプロイ ${deployment.id}（${deployment.createdAt}）・コミット ${deployment.sha}（${deployment.order}で ${deployment.checked} 件目）`);

  const ref = encodeURIComponent(deployment.sha);
  const events = await request(`/repos/${cfg.repo}/contents/data/events.json?ref=${ref}`, { raw: true, allow404: true });
  if (events === null) throw new ApiError(`公開版（${deployment.sha}）に data/events.json がありません`);
  const additions = await request(`/repos/${cfg.repo}/contents/data/events-add.json?ref=${ref}`, { raw: true, allow404: true });

  // 公開版のデータで、現在のツリーの data/ を置き換えた一時ディレクトリを作り、そこから基準を作る
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-published-'));
  try {
    fs.cpSync(path.join(root, 'data'), path.join(tmp, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'data', 'events.json'), events);
    if (additions === null) fs.rmSync(path.join(tmp, 'data', 'events-add.json'), { force: true });
    else fs.writeFileSync(path.join(tmp, 'data', 'events-add.json'), additions);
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
  const cfg = {
    repo,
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
