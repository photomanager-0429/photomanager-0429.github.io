// @ts-check
// 配信する公開物の照合（scripts/check-artifact.mjs・Phase 1A-4）の試験。GitHub API の代わりに、手元の模擬サーバーを使う。
// 実際の GitHub 上での動作は未確認（公開用ワークフローは main への push でだけ動くため。docs/phase0/UNVERIFIED.md U-35）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { REPO_ROOT } from '../../scripts/lib/paths.mjs';

const SCRIPT = path.join(REPO_ROOT, 'scripts', 'check-artifact.mjs');
const HEAD = 'd'.repeat(39) + '4';
const OTHER = 'e'.repeat(39) + '5';

/** @param {number} id @param {{name?: string, expired?: any, sha?: string|null}} [o] */
const art = (id, o = {}) => {
  /** @type {any} */ const a = { id, name: o.name ?? 'github-pages', expired: 'expired' in o ? o.expired : false, created_at: `2026-12-07T00:00:${String(id % 60).padStart(2, '0')}Z` };
  if (o.sha !== null) a.workflow_run = { id: 77, head_sha: o.sha ?? HEAD };
  return a;
};

/**
 * 模擬 API。/repos/o/r/actions/runs/77/artifacts だけに答える。name 指定は無視して全件を返す（自分で絞り込むことの確認）。
 * @param {{artifacts?: any[], mode?: string, total?: number}} spec
 */
async function mockApi(spec) {
  /** @type {string[]} */ const seen = [];
  /** @type {string[]} */ const auth = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    auth.push(String(req.headers.authorization || ''));
    const url = new URL(String(req.url), 'http://x');
    if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
    if (spec.mode === 'error500') { res.writeHead(500); res.end('{}'); return; }
    if (spec.mode === 'forbidden') { res.writeHead(403, { 'x-ratelimit-remaining': '50' }); res.end('{}'); return; }
    if (spec.mode === 'ratelimit') { res.writeHead(403, { 'x-ratelimit-remaining': '0' }); res.end('{}'); return; }
    if (url.pathname !== '/repos/o/r/actions/runs/77/artifacts') { res.writeHead(404); res.end('{}'); return; }
    if (spec.mode === 'malformed') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"artifacts": 1}'); return; }
    const page = Number(url.searchParams.get('page') || 1);
    const per = Number(url.searchParams.get('per_page') || 30);
    const list = spec.artifacts || [];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ total_count: spec.total ?? list.length, artifacts: list.slice((page - 1) * per, page * per) }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
  return { url: `http://127.0.0.1:${addr.port}`, seen, auth, close: () => new Promise((r) => server.close(() => r(undefined))) };
}

/**
 * @param {string} api @param {Record<string, string|undefined>} [extra]
 * @returns {Promise<{code: number, out: string}>}
 */
function run(api, extra = {}) {
  /** @type {Record<string, string>} */
  const env = { ...process.env, GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '77', GITHUB_SHA: HEAD, GH_TOKEN: 'test-token', GITHUB_API_URL: api, PM_EXPECTED_ARTIFACT_ID: '500', PM_API_RETRY_DELAY_MS: '1' };
  for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete env[k]; else env[k] = v; }
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT], { env, timeout: 30000 }, (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` }));
  });
}

test('artifact: build が登録した公開物が最新で残っていれば合格。読み取りの GET だけで、トークンを付けて問い合わせる', async () => {
  const api = await mockApi({ artifacts: [art(500)] });
  try {
    const r = await run(api.url);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /OK {4}配信する公開物の照合/);
    assert.ok(api.seen.every((s) => s.startsWith('GET /repos/o/r/actions/runs/77/artifacts?name=github-pages&')), api.seen.join('\n'));
    assert.ok(api.auth.every((a) => a === 'Bearer test-token'));
  } finally { await api.close(); }
});

test('artifact: 前の試行（Re-run all jobs の前）の公開物は、ID が小さいので妨げにならない。別の名前の公開物も無視する', async () => {
  const api = await mockApi({ artifacts: [art(400, { expired: true }), art(450), art(500), art(900, { name: 'playwright-report' })] });
  try {
    const r = await run(api.url);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /「github-pages」: 3 件/);
  } finally { await api.close(); }
});

test('artifact: build の後に同じ名前の公開物が登録されていたら止める（test ジョブでの置き換え）', async () => {
  const api = await mockApi({ artifacts: [art(500), art(501)] });
  try {
    const r = await run(api.url);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /build ジョブの後に、同じ名前の公開物が登録されています（ID 501）/);
  } finally { await api.close(); }
});

test('artifact: build が登録した公開物が無ければ止める（削除して登録し直した場合）', async () => {
  const api = await mockApi({ artifacts: [art(501)] });
  try {
    const r = await run(api.url);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /ID 500）が、この実行にありません/);
  } finally { await api.close(); }
});

test('artifact: 期限切れ・状態不明・別のコミットのものは止める', async () => {
  for (const [a, re] of /** @type {[any, RegExp][]} */ ([
    [art(500, { expired: true }), /期限切れか、状態が不明/],
    [art(500, { expired: undefined }), /期限切れか、状態が不明/],
    [art(500, { sha: OTHER }), /この実行のコミット.*と一致しません/],
  ])) {
    const api = await mockApi({ artifacts: [a] });
    try {
      const r = await run(api.url);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, re);
    } finally { await api.close(); }
  }
  // コミットを返さない API でも、ID・期限・最新の確認で判定する
  const api = await mockApi({ artifacts: [art(500, { sha: null })] });
  try { assert.equal((await run(api.url)).code, 0); } finally { await api.close(); }
});

test('artifact: 一覧は最後のページまで読む（2ページ目の新しい公開物を見落とさない）', async () => {
  const many = Array.from({ length: 120 }, (_, i) => art(100 + i, { name: i % 2 ? 'other' : 'github-pages' }));
  const api = await mockApi({ artifacts: [...many, art(500), art(600)] });
  try {
    const r = await run(api.url);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /ID 600/);
    assert.ok(api.seen.some((s) => s.includes('&page=2')), api.seen.join('\n'));
  } finally { await api.close(); }
  const api2 = await mockApi({ artifacts: [...many, art(500)] });
  try { assert.equal((await run(api2.url)).code, 0); } finally { await api2.close(); }
});

test('artifact: 照合できないときは終了コード 2 で止める（ID が空・不正、トークンなし、API の失敗・形式の異常）', async () => {
  const api = await mockApi({ artifacts: [art(500)] });
  try {
    for (const extra of /** @type {Record<string, string|undefined>[]} */ ([
      { PM_EXPECTED_ARTIFACT_ID: '' }, { PM_EXPECTED_ARTIFACT_ID: undefined }, { PM_EXPECTED_ARTIFACT_ID: 'abc' }, { PM_EXPECTED_ARTIFACT_ID: '0' },
      { GH_TOKEN: '' }, { GITHUB_RUN_ID: '' }, { GITHUB_SHA: 'x' }, { GITHUB_REPOSITORY: undefined },
    ])) {
      const r = await run(api.url, extra);
      assert.equal(r.code, 2, `${JSON.stringify(extra)}\n${r.out}`);
      assert.match(r.out, /照合できないため、公開を止めます/);
    }
  } finally { await api.close(); }
  for (const mode of ['error500', 'forbidden', 'ratelimit', 'malformed']) {
    const bad = await mockApi({ artifacts: [art(500)], mode });
    try {
      const r = await run(bad.url);
      assert.equal(r.code, 2, `${mode}\n${r.out}`);
    } finally { await bad.close(); }
  }
});
