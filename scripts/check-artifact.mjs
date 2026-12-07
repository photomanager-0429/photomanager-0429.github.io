// @ts-check
/**
 * 配信する公開物の照合（Phase 1A-4。docs/phase0/RESIDUAL_RISKS.md R-16）。
 *   node scripts/check-artifact.mjs
 *
 * 公開用ワークフローの deploy ジョブで、Pages へ配信する直前に実行する。
 * actions/deploy-pages は、この実行の中の「github-pages」という名前の公開物のうち最新のものを配信する。
 * test ジョブ（依存パッケージのコードが動く）が、何らかの方法で同じ名前の公開物を登録し直すと、
 * 検査していない公開物が配信される。そこで、配信の直前に次のことを確かめる。
 *  1. build ジョブが登録した公開物（ジョブの出力 artifact_id）が、この実行に残っていて、期限切れでないこと
 *  2. 同じ名前の公開物のうち、それが最新（ID が最大）であること（後から登録されたものが無いこと）
 *  3. その公開物が、この実行のコミット（GITHUB_SHA）のものであること（API が返す場合）
 * 前の試行（Re-run all jobs の前）の公開物は、ID が小さいので妨げにならない。
 *
 * 終了コード: 0=問題なし / 1=置き換え・削除・別のコミットのものを検出 / 2=実行できない（公開は止まる）
 * 環境変数: GITHUB_REPOSITORY・GITHUB_RUN_ID・GITHUB_SHA（Actions が設定する）・GH_TOKEN（actions: read の github.token）
 *           PM_EXPECTED_ARTIFACT_ID（build ジョブの出力）・GITHUB_API_URL（既定 https://api.github.com）
 *           PM_PAGES_ARTIFACT（既定 github-pages）・PM_API_RETRY_DELAY_MS（試験用）
 * Node 標準機能のみを使う（deploy ジョブでは依存パッケージを入れない）。
 */
import { pathToFileURL } from 'node:url';
import { EXIT } from './lib/paths.mjs';

const LABEL = '配信する公開物の照合';
/** 一覧を何ページまで読むか（100件×10。1回の実行の公開物はふつう数件） */
const MAX_PAGES = 10;

class CheckError extends Error {}

/**
 * @typedef {{api: string, token: string, repo: string, runId: string, sha: string, expected: string, name: string, retryDelayMs: number}} Config
 */

/** @returns {Config} */
export function readConfig(env = process.env) {
  const cfg = {
    api: env.GITHUB_API_URL || 'https://api.github.com',
    token: env.GH_TOKEN || '',
    repo: env.GITHUB_REPOSITORY || '',
    runId: env.GITHUB_RUN_ID || '',
    sha: env.GITHUB_SHA || '',
    expected: env.PM_EXPECTED_ARTIFACT_ID || '',
    name: env.PM_PAGES_ARTIFACT || 'github-pages',
    retryDelayMs: Number(env.PM_API_RETRY_DELAY_MS || 2000),
  };
  if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.repo)) throw new CheckError(`GITHUB_REPOSITORY がありません・形式が不正です: 「${cfg.repo}」（GitHub Actions の中で実行してください）`);
  if (!/^\d+$/.test(cfg.runId)) throw new CheckError(`GITHUB_RUN_ID がありません・形式が不正です: 「${cfg.runId}」`);
  if (!/^[0-9a-f]{40}$/.test(cfg.sha)) throw new CheckError(`GITHUB_SHA がありません・形式が不正です: 「${cfg.sha}」`);
  if (!/^[1-9]\d*$/.test(cfg.expected)) throw new CheckError(`build ジョブの出力（公開物の ID・PM_EXPECTED_ARTIFACT_ID）がありません・形式が不正です: 「${cfg.expected}」。actions/upload-pages-artifact の出力名（artifact_id）とワークフローの outputs を確認してください`);
  if (!cfg.token) throw new CheckError('GH_TOKEN がありません（deploy ジョブの permissions に actions: read が必要です）');
  return cfg;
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
    return res.json();
  }
  throw new CheckError(`${lastError}（${pathname}・3回試行）`);
}

/**
 * この実行の、指定した名前の公開物をすべて読む（ページを最後まで）。
 * @param {Config} cfg
 * @returns {Promise<any[]>}
 */
export async function listArtifacts(cfg) {
  /** @type {any[]} */ const all = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const body = await request(cfg, `/repos/${cfg.repo}/actions/runs/${cfg.runId}/artifacts?name=${encodeURIComponent(cfg.name)}&per_page=100&page=${page}`);
    if (!body || !Array.isArray(body.artifacts) || typeof body.total_count !== 'number') throw new CheckError('公開物の一覧の形式が想定と違います（artifacts・total_count がありません）');
    all.push(...body.artifacts);
    if (body.artifacts.length < 100 || all.length >= body.total_count) {
      // API の name 指定に頼らず、名前は自分でも絞り込む
      return all.filter((a) => a && a.name === cfg.name);
    }
  }
  throw new CheckError(`公開物の一覧が ${MAX_PAGES * 100} 件を超えています（想定外。公開を止めます）`);
}

/**
 * @param {Config} cfg
 * @param {any[]} artifacts
 * @returns {{errors: string[], info: string[]}}
 */
export function judge(cfg, artifacts) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const info = [];
  const expected = Number(cfg.expected);
  info.push(`この実行（${cfg.runId}）の「${cfg.name}」: ${artifacts.length} 件（build ジョブの出力: ${expected}）`);
  for (const a of [...artifacts].sort((x, y) => Number(y.id) - Number(x.id))) {
    const sha = a.workflow_run && typeof a.workflow_run.head_sha === 'string' ? a.workflow_run.head_sha.slice(0, 7) : '不明';
    info.push(`  - ID ${a.id}・作成 ${a.created_at || '不明'}・コミット ${sha}・期限切れ ${a.expired === true ? 'はい' : 'いいえ'}`);
  }
  const mine = artifacts.filter((a) => Number(a.id) === expected);
  if (mine.length !== 1) {
    errors.push(`build ジョブが登録した公開物（ID ${expected}）が、この実行にありません（削除・置き換えの可能性）。公開を止めます`);
    return { errors, info };
  }
  const newer = artifacts.filter((a) => Number(a.id) > expected);
  if (newer.length) errors.push(`build ジョブの後に、同じ名前の公開物が登録されています（ID ${newer.map((a) => a.id).join('・')}）。検査していない公開物が配信される恐れがあるため、公開を止めます`);
  const [a] = mine;
  if (a.expired !== false) errors.push(`build ジョブが登録した公開物（ID ${expected}）は期限切れか、状態が不明です（expired: ${JSON.stringify(a.expired)}）。「Re-run all jobs」で作り直してください`);
  const head = a.workflow_run && a.workflow_run.head_sha;
  if (head !== undefined && head !== cfg.sha) errors.push(`公開物（ID ${expected}）のコミット（${String(head)}）が、この実行のコミット（${cfg.sha}）と一致しません`);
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
