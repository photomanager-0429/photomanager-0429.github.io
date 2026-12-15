// @ts-check
/**
 * 配信する公開物の照合（Phase 1A-4。docs/phase0/RESIDUAL_RISKS.md R-16・R-25／第三者監査 P1-R2-M01・M02）。
 *   node scripts/check-artifact.mjs
 *
 * 公開用ワークフローの deploy ジョブで、Pages へ配信する直前に実行する。
 * 公開物の名前は、build ジョブが実行・試行ごとに一意に決める（github-pages-<run_id>-<run_attempt>）。
 * deploy ジョブは、その名前を build ジョブの出力で受け取り（deploy だけを再実行しても計算し直さない）、
 * この照合と actions/deploy-pages（artifact_name）の両方に同じ名前を渡す。
 * actions/deploy-pages v4.0.5 は、指定した名前の公開物が複数あると失敗し、1件ならそれを配信する。
 * そこで配信の直前に、次をすべて確かめる。
 *  1. 名前が「github-pages-<この実行の run_id>-<試行番号>」の形であること
 *  2. この実行の公開物の一覧を最後まで読めて、件数（total_count）と中身が食い違わないこと
 *  3. その名前の公開物がちょうど1件で、ID が build ジョブの出力（artifact_id）と一致すること
 *  4. 期限切れでないこと（expired が false）
 *  5. この実行（workflow_run.id＝GITHUB_RUN_ID）の、このコミット（workflow_run.head_sha＝GITHUB_SHA）のものであること
 * 応答の形式が想定と違う（ID が数でない・重複する・件数が合わない・必要な項目が無い など）ときは、合格にせず止める。
 *
 * 終了コード: 0=問題なし / 1=置き換え・削除・重複・別の実行やコミットのものを検出 / 2=照合できない（公開は止まる）
 * 環境変数: GITHUB_REPOSITORY・GITHUB_RUN_ID・GITHUB_SHA（Actions が設定する）・GH_TOKEN（actions: read の github.token）
 *           PM_EXPECTED_ARTIFACT_ID・PM_PAGES_ARTIFACT（build ジョブの出力）・GITHUB_API_URL（既定 https://api.github.com）
 *           PM_API_RETRY_DELAY_MS（試験用）
 * Node 標準機能のみを使う（deploy ジョブでは依存パッケージを入れない。npm も通さず node で直接実行する）。
 */
import { pathToFileURL } from 'node:url';
import { EXIT } from './lib/paths.mjs';

const LABEL = '配信する公開物の照合';
const PER_PAGE = 100;
/** 一覧を何ページまで読むか（100件×10。1回の実行の公開物はふつう数件） */
const MAX_PAGES = 10;
const SHA_RE = /^[0-9a-f]{40}$/;

/** 照合できない（応答の形式・設定の異常）。終了コード 2 */
class CheckError extends Error {}

/** @param {unknown} v @returns {v is number} */
const isId = (v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * @typedef {{api: string, token: string, repo: string, runId: number, sha: string, expected: number, name: string, retryDelayMs: number}} Config
 */

/** @returns {Config} */
export function readConfig(env = process.env) {
  const repo = env.GITHUB_REPOSITORY || '';
  const runId = env.GITHUB_RUN_ID || '';
  const sha = env.GITHUB_SHA || '';
  const expected = env.PM_EXPECTED_ARTIFACT_ID || '';
  const name = env.PM_PAGES_ARTIFACT || '';
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new CheckError(`GITHUB_REPOSITORY がありません・形式が不正です: 「${repo}」（GitHub Actions の中で実行してください）`);
  if (!/^[1-9]\d{0,15}$/.test(runId) || !Number.isSafeInteger(Number(runId))) throw new CheckError(`GITHUB_RUN_ID がありません・形式が不正です: 「${runId}」`);
  if (!SHA_RE.test(sha)) throw new CheckError(`GITHUB_SHA がありません・形式が不正です: 「${sha}」`);
  if (!/^[1-9]\d{0,15}$/.test(expected) || !Number.isSafeInteger(Number(expected))) throw new CheckError(`build ジョブの出力（公開物の ID・PM_EXPECTED_ARTIFACT_ID）がありません・形式が不正です: 「${expected}」。actions/upload-pages-artifact の出力名（artifact_id）とワークフローの outputs を確認してください`);
  const m = /^github-pages-([1-9]\d{0,15})-([1-9]\d{0,5})$/.exec(name);
  if (!m) throw new CheckError(`build ジョブの出力（公開物の名前・PM_PAGES_ARTIFACT）がありません・形式が不正です: 「${name}」（github-pages-<run_id>-<試行番号> の形が必要）`);
  if (m[1] !== runId) throw new CheckError(`公開物の名前「${name}」の実行番号が、この実行（${runId}）と違います`);
  if (!env.GH_TOKEN) throw new CheckError('GH_TOKEN がありません（deploy ジョブの permissions に actions: read が必要です）');
  return {
    api: env.GITHUB_API_URL || 'https://api.github.com',
    token: env.GH_TOKEN,
    repo,
    runId: Number(runId),
    sha,
    expected: Number(expected),
    name,
    retryDelayMs: Number(env.PM_API_RETRY_DELAY_MS || 2000),
  };
}

/**
 * @param {Config} cfg
 * @param {string} pathname
 * @returns {Promise<any>}
 */
async function request(cfg, pathname) {
  const url = `${cfg.api.replace(/\/$/, '')}${pathname}`;
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'photomanager-artifact-check',
    Authorization: `Bearer ${cfg.token}`,
  };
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
    if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) throw new CheckError(`GitHub API のレート制限に達しました（${pathname}）。時間をおいて「Re-run all jobs」で再実行してください`);
    if (res.status >= 500) {
      lastError = `GitHub API がエラーを返しました（HTTP ${res.status}）`;
      await new Promise((r) => setTimeout(r, cfg.retryDelayMs * attempt));
      continue;
    }
    if (!res.ok) throw new CheckError(`GitHub API がエラーを返しました（HTTP ${res.status}・${pathname}）。deploy ジョブの permissions（actions: read）を確認してください`);
    try {
      return await res.json();
    } catch {
      throw new CheckError(`GitHub API の応答が JSON ではありません（${pathname}）`);
    }
  }
  throw new CheckError(`${lastError}（${pathname}・3回試行）`);
}

/**
 * この実行の、指定した名前の公開物の一覧を最後まで読み、形式と件数を確かめる。
 * 件数（total_count）は全ページで同じで、読めた件数とちょうど一致しなければならない。
 * @param {Config} cfg
 * @returns {Promise<any[]>} 読めた公開物（名前での絞り込み前）
 */
export async function listArtifacts(cfg) {
  /** @type {any[]} */ const all = [];
  let total = -1; // 1ページ目の total_count（0 以上）で決める
  for (let page = 1; page <= MAX_PAGES; page++) {
    const body = await request(cfg, `/repos/${cfg.repo}/actions/runs/${cfg.runId}/artifacts?name=${encodeURIComponent(cfg.name)}&per_page=${PER_PAGE}&page=${page}`);
    if (!body || typeof body !== 'object' || !Array.isArray(body.artifacts)) throw new CheckError('公開物の一覧の形式が想定と違います（artifacts が配列ではありません）');
    if (typeof body.total_count !== 'number' || !Number.isSafeInteger(body.total_count) || body.total_count < 0) throw new CheckError(`公開物の一覧の件数（total_count）が不正です: ${JSON.stringify(body.total_count)}`);
    if (page === 1) total = body.total_count;
    else if (total !== body.total_count) throw new CheckError(`公開物の一覧の件数（total_count）がページの途中で変わりました（${total} → ${body.total_count}）`);
    if (body.artifacts.length > PER_PAGE) throw new CheckError(`公開物の一覧の1ページの件数が多すぎます（${body.artifacts.length} 件）`);
    all.push(...body.artifacts);
    if (all.length > total) throw new CheckError(`公開物の一覧が件数（total_count: ${total}）より多く返りました（${all.length} 件）`);
    if (all.length === total) return all;
    if (body.artifacts.length < PER_PAGE) throw new CheckError(`公開物の一覧の件数が合いません（total_count: ${total}・読めたのは ${all.length} 件）`);
  }
  throw new CheckError(`公開物の一覧が ${MAX_PAGES * PER_PAGE} 件を超えています（想定外。公開を止めます）`);
}

/**
 * 一覧から判定する。形式の異常は CheckError（2）、照合の不一致は errors（1）。
 * @param {Config} cfg
 * @param {any[]} artifacts
 * @returns {{errors: string[], info: string[]}}
 */
export function judge(cfg, artifacts) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const info = [];
  const seen = new Set();
  for (const a of artifacts) {
    if (!a || typeof a !== 'object') throw new CheckError(`公開物の一覧に、形式が想定と違う項目があります: ${JSON.stringify(a)}`);
    if (!isId(a.id)) throw new CheckError(`公開物の ID が不正です: ${JSON.stringify(a.id)}`);
    if (typeof a.name !== 'string') throw new CheckError(`公開物（ID ${a.id}）の名前が不正です: ${JSON.stringify(a.name)}`);
    if (seen.has(a.id)) throw new CheckError(`公開物の一覧に、同じ ID（${a.id}）が重複しています`);
    seen.add(a.id);
  }
  const named = artifacts.filter((a) => a.name === cfg.name);
  info.push(`この実行（${cfg.runId}）の公開物 ${artifacts.length} 件のうち「${cfg.name}」: ${named.length} 件（build ジョブの出力: ID ${cfg.expected}）`);
  for (const a of named) {
    const run = a.workflow_run && typeof a.workflow_run === 'object' ? a.workflow_run : {};
    info.push(`  - ID ${a.id}・作成 ${typeof a.created_at === 'string' ? a.created_at : '不明'}・実行 ${String(run.id)}・コミット ${typeof run.head_sha === 'string' ? run.head_sha.slice(0, 7) : '不明'}・期限切れ ${String(a.expired)}`);
  }
  if (named.length === 0) {
    errors.push(`build ジョブが登録した公開物「${cfg.name}」が、この実行にありません（削除・置き換えの可能性）。公開を止めます`);
    return { errors, info };
  }
  if (named.length > 1) {
    errors.push(`「${cfg.name}」という名前の公開物が ${named.length} 件あります（ID ${named.map((a) => a.id).join('・')}）。build ジョブの後に登録された可能性があるため、公開を止めます`);
    return { errors, info };
  }
  const [a] = named;
  if (a.id !== cfg.expected) errors.push(`「${cfg.name}」の ID（${a.id}）が、build ジョブの出力（${cfg.expected}）と一致しません（置き換えの可能性）`);
  if (typeof a.expired !== 'boolean') throw new CheckError(`公開物（ID ${a.id}）の期限切れの状態（expired）が不正です: ${JSON.stringify(a.expired)}`);
  if (a.expired) errors.push(`公開物（ID ${a.id}）は期限切れです。「Re-run all jobs」で作り直してください`);
  const run = a.workflow_run;
  if (!run || typeof run !== 'object') throw new CheckError(`公開物（ID ${a.id}）に実行の情報（workflow_run）がありません`);
  if (!isId(run.id)) throw new CheckError(`公開物（ID ${a.id}）の実行の ID（workflow_run.id）が不正です: ${JSON.stringify(run.id)}`);
  if (typeof run.head_sha !== 'string' || !SHA_RE.test(run.head_sha)) throw new CheckError(`公開物（ID ${a.id}）のコミット（workflow_run.head_sha）が不正です: ${JSON.stringify(run.head_sha)}`);
  if (run.id !== cfg.runId) errors.push(`公開物（ID ${a.id}）の実行（${run.id}）が、この実行（${cfg.runId}）と一致しません`);
  if (run.head_sha !== cfg.sha) errors.push(`公開物（ID ${a.id}）のコミット（${run.head_sha}）が、この実行のコミット（${cfg.sha}）と一致しません`);
  return { errors, info };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const cfg = readConfig();
    const artifacts = await listArtifacts(cfg);
    const { errors, info } = judge(cfg, artifacts);
    for (const line of info) console.log(line);
    for (const message of errors) console.log(`ERROR ${message}`);
    console.log(`${errors.length ? 'FAIL' : 'OK'}    ${LABEL}: エラー${errors.length}件`);
    process.exit(errors.length ? EXIT.FINDING : EXIT.OK);
  } catch (error) {
    const detail = error instanceof CheckError ? error.message : `想定外のエラー: ${error instanceof Error ? error.stack || error.message : String(error)}`;
    console.error(`ENV   ${LABEL}を実行できません: ${detail}`);
    console.error('FAIL  照合できないため、公開を止めます（公開中の版はそのまま）');
    process.exit(EXIT.ENV);
  }
}
