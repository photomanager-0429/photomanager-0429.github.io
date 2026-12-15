// @ts-check
// 配信する公開物の照合（scripts/check-artifact.mjs・Phase 1A-4／第三者監査 P1-R2-M01・M02）の試験。
// GitHub API の代わりに、手元の模擬サーバーを使う。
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
const NAME = 'github-pages-77-1';

/**
 * @param {any} id
 * @param {{name?: any, expired?: any, sha?: any, run?: any, noRun?: boolean}} [o]
 */
const art = (id, o = {}) => {
  /** @type {any} */ const a = { id, name: 'name' in o ? o.name : NAME, expired: 'expired' in o ? o.expired : false, created_at: '2026-12-07T00:00:00Z' };
  if ('expired' in o && o.expired === undefined) delete a.expired;
  if (!o.noRun) a.workflow_run = { id: 'run' in o ? o.run : 77, head_sha: 'sha' in o ? o.sha : HEAD };
  return a;
};

/**
 * 模擬 API。/repos/o/r/actions/runs/77/artifacts だけに答える。name 指定は無視して全件を返す（自分で絞り込むことの確認）。
 * @param {{artifacts?: any[], mode?: string, total?: any, totalByPage?: Record<number, number>}} spec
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
    if (spec.mode === 'malformed') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"total_count": 1, "artifacts": 1}'); return; }
    if (spec.mode === 'notjson') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('<html>'); return; }
    const page = Number(url.searchParams.get('page') || 1);
    const per = Number(url.searchParams.get('per_page') || 30);
    const list = spec.artifacts || [];
    const total = spec.totalByPage?.[page] ?? ('total' in spec ? spec.total : list.length);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ total_count: total, artifacts: list.slice((page - 1) * per, page * per) }));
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
  const env = { ...process.env, GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '77', GITHUB_SHA: HEAD, GH_TOKEN: 'test-token', GITHUB_API_URL: api, PM_EXPECTED_ARTIFACT_ID: '500', PM_PAGES_ARTIFACT: NAME, PM_API_RETRY_DELAY_MS: '1' };
  for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete env[k]; else env[k] = v; }
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT], { env, timeout: 30000 }, (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` }));
  });
}

/**
 * @param {{artifacts?: any[], mode?: string, total?: any, totalByPage?: Record<number, number>}} spec
 * @param {Record<string, string|undefined>} [extra]
 */
async function check(spec, extra) {
  const api = await mockApi(spec);
  try { return { ...(await run(api.url, extra)), seen: api.seen, auth: api.auth }; } finally { await api.close(); }
}

test('artifact: build が登録した名前の公開物がちょうど1件で、ID・実行・コミットが一致すれば合格。GET だけで、トークンを付けて問い合わせる', async () => {
  const r = await check({ artifacts: [art(500)] });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /OK {4}配信する公開物の照合/);
  assert.ok(r.seen.every((s) => s.startsWith(`GET /repos/o/r/actions/runs/77/artifacts?name=${NAME}&per_page=100&page=`)), r.seen.join('\n'));
  assert.ok(r.auth.every((a) => a === 'Bearer test-token'));
});

test('artifact（M01）: 前の試行の公開物（名前が違う）や別の名前の公開物は、選ばない・妨げない', async () => {
  const r = await check({ artifacts: [art(400, { name: 'github-pages-77-1' }), art(500, { name: 'github-pages-77-2' }), art(900, { name: 'playwright-report' })] }, { PM_PAGES_ARTIFACT: 'github-pages-77-2' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /公開物 3 件のうち「github-pages-77-2」: 1 件/);
});

test('artifact（M01）: 同じ名前の公開物が2件以上・0件・ID 違いなら止める（終了コード 1）', async () => {
  for (const [artifacts, re] of /** @type {[any[], RegExp][]} */ ([
    [[art(500), art(501)], /「github-pages-77-1」という名前の公開物が 2 件あります/],
    [[art(499), art(500)], /2 件あります/],
    [[art(501, { name: 'github-pages-77-2' })], /この実行にありません/],
    [[], /この実行にありません/],
    [[art(501)], /ID（501）が、build ジョブの出力（500）と一致しません/],
  ])) {
    const r = await check({ artifacts });
    assert.equal(r.code, 1, `${JSON.stringify(artifacts)}\n${r.out}`);
    assert.match(r.out, re);
  }
});

test('artifact（M02）: 監査で再現された3件 — 件数の食い違い・不正な ID・別の実行の公開物は、合格にしない', async () => {
  const a = await check({ artifacts: [art(500)], total: 2 });
  assert.equal(a.code, 2, a.out);
  assert.match(a.out, /件数が合いません（total_count: 2・読めたのは 1 件）/);
  const b = await check({ artifacts: [art('500x'), art(500, { name: 'other' })] });
  assert.equal(b.code, 2, b.out);
  assert.match(b.out, /公開物の ID が不正です: "500x"/);
  const c = await check({ artifacts: [art(500, { run: 78 })] });
  assert.equal(c.code, 1, c.out);
  assert.match(c.out, /実行（78）が、この実行（77）と一致しません/);
});

test('artifact（M02）: 一覧の形式・件数の異常は、照合できないとして止める（終了コード 2）', async () => {
  for (const [spec, re] of /** @type {[any, RegExp][]} */ ([
    [{ artifacts: [art(500)], total: 0 }, /件数（total_count: 0）より多く返りました/],
    [{ artifacts: [art(500)], total: '1' }, /total_count）が不正です/],
    [{ artifacts: [art(500)], total: -1 }, /total_count）が不正です/],
    [{ artifacts: [art(500)], total: 1.5 }, /total_count）が不正です/],
    [{ artifacts: [art(500)], total: null }, /total_count）が不正です/],
    [{ artifacts: [art(500), art(500)] }, /同じ ID（500）が重複/],
    [{ artifacts: [art(500), null] }, /形式が想定と違う項目/],
    [{ artifacts: [art(0)] }, /ID が不正です: 0/],
    [{ artifacts: [art(-3)] }, /ID が不正です/],
    [{ artifacts: [art(1.5)] }, /ID が不正です/],
    [{ artifacts: [art(500, { name: 5 })] }, /名前が不正です/],
    [{ artifacts: [art(500, { expired: 'false' })] }, /expired）が不正です/],
    [{ artifacts: [art(500, { expired: undefined })] }, /expired）が不正です/],
    [{ artifacts: [art(500, { noRun: true })] }, /workflow_run）がありません/],
    [{ artifacts: [art(500, { run: '77' })] }, /workflow_run\.id）が不正です/],
    [{ artifacts: [art(500, { sha: 'abc' })] }, /workflow_run\.head_sha）が不正です/],
    [{ artifacts: [art(500, { sha: null })] }, /workflow_run\.head_sha）が不正です/],
    [{ mode: 'malformed' }, /artifacts が配列ではありません/],
    [{ mode: 'notjson' }, /JSON ではありません/],
    [{ mode: 'error500' }, /HTTP 500/],
    [{ mode: 'forbidden' }, /HTTP 403/],
    [{ mode: 'ratelimit' }, /レート制限/],
  ])) {
    const r = await check(spec);
    assert.equal(r.code, 2, `${JSON.stringify(spec)}\n${r.out}`);
    assert.match(r.out, re);
    assert.match(r.out, /照合できないため、公開を止めます/);
  }
});

test('artifact: 期限切れ・別のコミットのものは止める（終了コード 1）', async () => {
  const a = await check({ artifacts: [art(500, { expired: true })] });
  assert.equal(a.code, 1, a.out);
  assert.match(a.out, /期限切れです/);
  const b = await check({ artifacts: [art(500, { sha: OTHER })] });
  assert.equal(b.code, 1, b.out);
  assert.match(b.out, /この実行のコミット.*と一致しません/);
});

test('artifact: 一覧は total_count に達するまでページを読む（2ページ目の重複を見落とさない）。途中で件数が変われば止める', async () => {
  const many = Array.from({ length: 120 }, (_, i) => art(100 + i, { name: `other-${i}` }));
  const a = await check({ artifacts: [...many, art(500)] });
  assert.equal(a.code, 0, a.out);
  assert.ok(a.seen.some((s) => s.endsWith('&page=2')), a.seen.join('\n'));
  assert.ok(!a.seen.some((s) => s.endsWith('&page=3')), 'total_count に達した後も読んでいる');
  const b = await check({ artifacts: [art(500), ...many, art(600)] });
  assert.equal(b.code, 1, b.out);
  assert.match(b.out, /2 件あります（ID 500・600）/);
  const c = await check({ artifacts: [...many, art(500)], totalByPage: { 1: 121, 2: 122 } });
  assert.equal(c.code, 2, c.out);
  assert.match(c.out, /ページの途中で変わりました/);
  // ちょうど 100 件で total_count も 100 なら、2ページ目は読まない
  const d = await check({ artifacts: [...many.slice(0, 99), art(500)] });
  assert.equal(d.code, 0, d.out);
  assert.ok(!d.seen.some((s) => s.endsWith('&page=2')));
});

test('artifact: 設定（build ジョブの出力・実行の情報・トークン）が欠けている・不正なら、終了コード 2 で止める', async () => {
  const api = await mockApi({ artifacts: [art(500)] });
  try {
    for (const extra of /** @type {Record<string, string|undefined>[]} */ ([
      { PM_EXPECTED_ARTIFACT_ID: '' }, { PM_EXPECTED_ARTIFACT_ID: undefined }, { PM_EXPECTED_ARTIFACT_ID: 'abc' }, { PM_EXPECTED_ARTIFACT_ID: '0' }, { PM_EXPECTED_ARTIFACT_ID: '500 ' },
      { PM_PAGES_ARTIFACT: '' }, { PM_PAGES_ARTIFACT: undefined }, { PM_PAGES_ARTIFACT: 'github-pages' }, { PM_PAGES_ARTIFACT: 'github-pages-78-1' },
      { PM_PAGES_ARTIFACT: 'github-pages-77-0' }, { PM_PAGES_ARTIFACT: 'github-pages-77-1x' }, { PM_PAGES_ARTIFACT: 'x-github-pages-77-1' },
      { GH_TOKEN: '' }, { GITHUB_RUN_ID: '' }, { GITHUB_RUN_ID: '077' }, { GITHUB_SHA: 'x' }, { GITHUB_REPOSITORY: undefined },
    ])) {
      const r = await run(api.url, extra);
      assert.equal(r.code, 2, `${JSON.stringify(extra)}\n${r.out}`);
      assert.match(r.out, /照合できないため、公開を止めます/);
    }
    assert.equal(api.seen.length, 0, '設定が不正なのに API を呼んでいる');
  } finally { await api.close(); }
});
