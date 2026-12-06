// @ts-check
// 公開版との比較（scripts/check-published.mjs）の試験。GitHub API の代わりに、手元の模擬サーバーを使う。
// 実際の GitHub 上での動作: 公開版との比較は PR #132 の CI と公開で成功（docs/phase0/UNVERIFIED.md U-31）。
// 未公開の追加との比較（Phase 1A-2）・デプロイ状態の記録（1A-3）は、ここでの模擬 API の試験のみ（GitHub 上は未確認）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { REPO_ROOT } from '../../scripts/lib/paths.mjs';

const SCRIPT = path.join(REPO_ROOT, 'scripts', 'check-published.mjs');
const SHA_A = 'a'.repeat(39) + '1';
const SHA_B = 'b'.repeat(39) + '2';
const SHA_C = 'c'.repeat(39) + '3';
/** 現在のコミット（GITHUB_SHA） */
const HEAD = 'd'.repeat(39) + '4';
/** 範囲の途中のコミット */
const MID1 = 'e'.repeat(39) + '5';
const MID2 = 'f'.repeat(39) + '6';
const readData = (/** @type {string} */ rel) => fs.readFileSync(path.join(REPO_ROOT, 'data', rel), 'utf8');
const EVENTS = readData('events.json');
const ADD = readData('events-add.json');

/**
 * 追加データに1件足した文字列（公開版 265 件目などに使う）。
 * ID は実データと衝突しない「pm-test-」で始まるものだけを使う（実際の衣装追加でテストが壊れないように）。
 * @param {string} id @param {number} [sortDelta]
 */
function addWith(id, sortDelta = 1) {
  assert.ok(id.startsWith('pm-test-'), '試験用IDは pm-test- で始める');
  const j = JSON.parse(ADD);
  const last = j.events[j.events.length - 1];
  j.events.push({ ...last, id, sort: Math.max(...j.events.map((/** @type {any} */ e) => e.sort)) + sortDelta, work: `${last.work}（${id}）`, officialName: `${last.officialName}（${id}）` });
  return `${JSON.stringify(j, null, 2)}\n`;
}

/** 作業ツリーの複製（node_modules 等を除く） */
function copyTree() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-pub-'));
  fs.cpSync(REPO_ROOT, dir, { recursive: true, filter: (src) => !/[\\/](node_modules|dist|build|\.git|test-results)([\\/]|$)/.test(src.slice(REPO_ROOT.length)) });
  return dir;
}

/**
 * 模擬 GitHub API。
 * compare を省略すると「公開中のコミットから 1 件先行（現在のコミットだけ）」として答える。
 * @param {{deployments?: any[], statuses?: Record<string, any[]>, files?: Record<string, Record<string, string>>, mode?: string,
 *   compare?: {status: string, commits: string[], total?: number}}} spec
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
    if (spec.mode === 'ratelimit') { res.writeHead(403, { 'x-ratelimit-remaining': '0' }); res.end('{}'); return; }
    if (spec.mode === 'forbidden') { res.writeHead(403, { 'x-ratelimit-remaining': '50' }); res.end('{}'); return; }
    let m;
    const page = Number(url.searchParams.get('page') || 1);
    const per = Number(url.searchParams.get('per_page') || 30);
    const slice = (/** @type {any[]} */ list) => list.slice((page - 1) * per, page * per);
    if (url.pathname === '/repos/o/r/deployments') {
      assert.equal(url.searchParams.get('environment'), 'github-pages');
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(slice(spec.deployments || []))); return;
    }
    if ((m = url.pathname.match(/^\/repos\/o\/r\/deployments\/(\d+)\/statuses$/))) {
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(slice((spec.statuses || {})[m[1]] || []))); return;
    }
    if ((m = url.pathname.match(/^\/repos\/o\/r\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/))) {
      const c = spec.compare || { status: 'ahead', commits: [m[2]] };
      const body = { status: c.status, total_commits: c.total ?? c.commits.length, commits: slice(c.commits).map((sha) => ({ sha })) };
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); return;
    }
    if ((m = url.pathname.match(/^\/repos\/o\/r\/contents\/(.+)$/))) {
      const body = ((spec.files || {})[String(url.searchParams.get('ref'))] || {})[decodeURIComponent(m[1])];
      if (body === undefined) { res.writeHead(404); res.end('{}'); return; }
      res.writeHead(200, { 'content-type': 'text/plain' }); res.end(body); return;
    }
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(null)));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  return { url: `http://127.0.0.1:${address.port}`, seen, auth, close: () => new Promise((r) => server.close(() => r(null))) };
}

/**
 * @param {string} api @param {string} root @param {Record<string, string>} [extra] 追加・上書きする環境変数
 * @returns {Promise<{code: number, out: string}>}
 */
function runCheck(api, root, extra = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, '--require', '--root', root], {
      env: { ...process.env, GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: HEAD, GH_TOKEN: 'test-token', GITHUB_API_URL: api, PM_API_RETRY_DELAY_MS: '1', ...extra },
      timeout: 60000,
    }, (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` }));
  });
}

const dep = (/** @type {number} */ id, /** @type {string} */ sha, /** @type {string} */ at) => ({ id, sha, created_at: at, environment: 'github-pages' });
const ok = [{ state: 'in_progress' }, { state: 'success' }];

test('published: 公開版と同じなら合格。読み取りの GET だけで、トークンを付けて問い合わせる', async () => {
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`コミット ${SHA_A}`));
    assert.ok(api.seen.every((s) => s.startsWith('GET ')), api.seen.join('\n'));
    assert.ok(api.auth.every((a) => a === 'Bearer test-token'));
  } finally { await api.close(); }
});

test('published（第三者監査の例）: 固定基準 264 件・公開版 265 件で、265 件目を削除すると失敗する', async () => {
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': addWith('pm-test-published') } } });
  try {
    const r = await runCheck(api.url, REPO_ROOT); // 現在のツリーには pm-test-published が無い（実データと衝突しない試験用ID）
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /公開版との比較: 既存のイベントID「pm-test-published」が消えました/);
  } finally { await api.close(); }
});

test('published: 公開済みの追加セットの sort 変更を検出する', async () => {
  const dir = copyTree();
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': addWith('pm-test-published') } } });
  try {
    fs.writeFileSync(path.join(dir, 'data', 'events-add.json'), addWith('pm-test-published', 5));
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /公開版との比較: イベント「pm-test-published」の sort が変わりました/);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('published: まだ公開されていない追加は警告だけで通る（iPhone からの追加）', async () => {
  const dir = copyTree();
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } } });
  try {
    fs.writeFileSync(path.join(dir, 'data', 'events-add.json'), addWith('pm-test-published'));
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /WARN {2}公開版との比較: 基準に無い追加イベント「pm-test-published」/);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('published: 最新のデプロイが失敗していれば、その前の「公開に成功した」デプロイと比べる', async () => {
  // 新しい順: 3（失敗・X を含む）→ 2（成功・Y を含む）→ 1（成功・古い）
  const files = {
    [SHA_C]: { 'data/events.json': EVENTS, 'data/events-add.json': addWith('pm-test-x-failed') },
    [SHA_B]: { 'data/events.json': EVENTS, 'data/events-add.json': addWith('pm-test-y-published') },
    [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD },
  };
  const api = await mockApi({
    deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z'), dep(3, SHA_C, '2026-12-03T00:00:00Z'), dep(2, SHA_B, '2026-12-02T00:00:00Z')],
    statuses: { 3: [{ state: 'in_progress' }, { state: 'failure' }], 2: [{ state: 'success' }, { state: 'inactive' }], 1: [{ state: 'success' }, { state: 'inactive' }] },
    files,
  });
  try {
    const r = await runCheck(api.url, REPO_ROOT); // y-published が無い → 失敗（x-failed は公開されていないので問題にしない）
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /「pm-test-y-published」が消えました/);
    assert.doesNotMatch(r.out, /pm-test-x-failed/);
    assert.match(r.out, new RegExp(`コミット ${SHA_B}`));
    assert.match(r.out, /作成日時の新しい順に並べて/);
  } finally { await api.close(); }
});

/** n 件のデプロイ（id 1..n、作成日時は id 順に新しくなる）を作る */
function manyDeployments(/** @type {number} */ n) {
  return Array.from({ length: n }, (_, i) => dep(i + 1, i + 1 === n ? SHA_B : SHA_A, new Date(Date.UTC(2026, 0, 1) + (i + 1) * 3600_000).toISOString()));
}

test('published（ページ送り）: 新しい順の API で、最新 100 件がすべて失敗なら 2 ページ目の成功を比較先にする', async () => {
  // 150 件・新しい順。最新 100 件（id 150..51）は失敗、id 50 が成功（SHA_C の内容）
  const list = manyDeployments(150).reverse().map((d) => ({ ...d, sha: d.id === 50 ? SHA_C : SHA_A }));
  /** @type {Record<string, any[]>} */ const statuses = {};
  for (const d of list) statuses[d.id] = d.id > 50 ? [{ state: 'failure' }] : [{ state: 'success' }, { state: 'inactive' }];
  const api = await mockApi({ deployments: list, statuses, files: { [SHA_C]: { 'data/events.json': EVENTS, 'data/events-add.json': addWith('pm-test-page2') }, [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 1, r.out); // pm-test-page2 が消えている → 2 ページ目の成功版と比べた証拠
    assert.match(r.out, /デプロイ 50（/);
    assert.match(r.out, /「pm-test-page2」が消えました/);
    assert.ok(api.seen.some((x) => /deployments\?.*page=2/.test(x)), '2 ページ目を読んでいない');
  } finally { await api.close(); }
});

test('published（並び順）: API が古い順に返しても、全ページを読んで最新の成功を比較先にする（古い版と比べない）', async () => {
  // 120 件・古い順（id 1..120）。すべて成功。最新は id 120（SHA_B：pm-test-latest を含む）
  const list = manyDeployments(120);
  /** @type {Record<string, any[]>} */ const statuses = {};
  for (const d of list) statuses[d.id] = [{ state: 'success' }];
  const api = await mockApi({ deployments: list, statuses, files: { [SHA_B]: { 'data/events.json': EVENTS, 'data/events-add.json': addWith('pm-test-latest') }, [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 1, r.out); // 最新版にある pm-test-latest が無い → 失敗。古い版と比べていれば通ってしまう
    assert.match(r.out, /デプロイ 120（/);
    assert.match(r.out, /全 120 件を作成日時の新しい順に並べて 1 件目/);
  } finally { await api.close(); }
});

test('published（状態のページ送り）: 状態が 100 件を超えても、2 ページ目の success を見落とさない', async () => {
  const many = [...Array.from({ length: 100 }, () => ({ state: 'in_progress' })), { state: 'success' }];
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: many }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.ok(api.seen.some((x) => /statuses\?.*page=2/.test(x)), '状態の 2 ページ目を読んでいない');
  } finally { await api.close(); }
});

test('published（M-09）: 1 ページ目に成功があっても、2 ページ目により新しい成功があればそちらを比較先にする（並び順に依存しない）', async () => {
  // 1 ページ目（100 件）は新しい順に見えるが、2 ページ目に、それより新しい成功デプロイ（SHA_B・pm-test-newer を含む）が混ざる
  const list = manyDeployments(150).reverse().map((d) => ({ ...d, sha: SHA_A }));
  list[120] = { ...list[120], id: 999, sha: SHA_B, created_at: '2030-01-01T00:00:00Z' };
  /** @type {Record<string, any[]>} */ const statuses = {};
  for (const d of list) statuses[d.id] = [{ state: 'success' }];
  const api = await mockApi({ deployments: list, statuses, files: { [SHA_B]: { 'data/events.json': EVENTS, 'data/events-add.json': addWith('pm-test-newer') }, [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 1, r.out); // 最新の成功版にある pm-test-newer が無い → 失敗。1 ページ目で止まっていれば通ってしまう
    assert.match(r.out, /デプロイ 999（/);
    assert.match(r.out, /全 150 件を作成日時の新しい順に並べて 1 件目/);
    assert.ok(api.seen.some((x) => /deployments\?.*page=2/.test(x)), '2 ページ目を読んでいない');
  } finally { await api.close(); }
});

test('published: ページの境目で同じデプロイが重複して返っても、1 件として扱う', async () => {
  const list = manyDeployments(100).reverse();
  const withDup = [...list, list[99], ...manyDeployments(0)];
  /** @type {Record<string, any[]>} */ const statuses = {};
  for (const d of list) statuses[d.id] = d.id === 100 ? [{ state: 'success' }] : [{ state: 'failure' }];
  const api = await mockApi({ deployments: withDup, statuses, files: { [SHA_B]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /全 100 件を/);
  } finally { await api.close(); }
});

test('published: 公開に成功した記録が無ければ、実行不能（2）で止める（初回・環境の削除など）', async () => {
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: [{ state: 'failure' }] } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /公開に成功したデプロイの記録が見つかりません/);
  } finally { await api.close(); }
  const empty = await mockApi({ deployments: [] });
  try {
    const r = await runCheck(empty.url, REPO_ROOT);
    assert.equal(r.code, 2, r.out);
  } finally { await empty.close(); }
});

test('published: API の障害（再試行後も 5xx）・レート制限・権限不足は、すべて実行不能（2）で止める', async () => {
  for (const [mode, pattern] of /** @type {[string, RegExp][]} */ ([['error500', /HTTP 500.*3回試行/], ['ratelimit', /レート制限/], ['forbidden', /HTTP 403.*権限/]])) {
    const api = await mockApi({ mode });
    try {
      const r = await runCheck(api.url, REPO_ROOT);
      assert.equal(r.code, 2, `${mode}: ${r.out}`);
      assert.match(r.out, pattern, mode);
      assert.match(r.out, /公開を止めます/);
    } finally { await api.close(); }
  }
});

test('published（M-08）: 公開版の events-add.json を取得できない（404）なら、追加 0 件とみなさず実行不能（2）で止める', async () => {
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events.json': EVENTS } } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /events-add\.json を取得できません（404）/);
    assert.match(r.out, /公開を止めます/);
  } finally { await api.close(); }
});

test('published: 公開版に events.json が無い・JSON が壊れているなら、実行不能（2）で止める', async () => {
  const a = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events-add.json': ADD } } });
  try {
    const r = await runCheck(a.url, REPO_ROOT);
    assert.equal(r.code, 2, r.out);
  } finally { await a.close(); }
  const b = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events.json': '{ broken', 'data/events-add.json': ADD } } });
  try {
    const r = await runCheck(b.url, REPO_ROOT);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /公開版のデータを読み込めません/);
  } finally { await b.close(); }
});

test('published: GitHub Actions の外で --require なしなら、スキップ（ローカル実行用）', async () => {
  const r = await new Promise((resolve) => {
    const env = { ...process.env }; delete env.GITHUB_REPOSITORY;
    execFile(process.execPath, [SCRIPT], { env }, (error, stdout) => resolve({ code: error ? Number(error.code ?? 1) : 0, out: stdout }));
  });
  assert.equal(/** @type {any} */ (r).code, 0);
  assert.match(/** @type {any} */ (r).out, /SKIP/);
});

// ---- Phase 1A-2: 未公開の追加との比較（範囲の比較）----

/**
 * 追加データに複数件足した文字列。ID は pm-test- で始まるものだけ。
 * @param {string[]} ids @param {Record<string, number>} [sortBump] ID ごとに sort をずらす量
 */
function addIds(ids, sortBump = {}) {
  const j = JSON.parse(ADD);
  const last = j.events[j.events.length - 1];
  let sort = Math.max(...j.events.map((/** @type {any} */ e) => e.sort));
  for (const id of ids) {
    assert.ok(id.startsWith('pm-test-'), '試験用IDは pm-test- で始める');
    sort += 1;
    j.events.push({ ...last, id, sort: sort + (sortBump[id] || 0), work: `${last.work}（${id}）`, officialName: `${last.officialName}（${id}）` });
  }
  return `${JSON.stringify(j, null, 2)}\n`;
}

/** 公開版（SHA_A）＝現行データ。範囲の途中のコミットの events-add.json を files に足して使う */
const published = (/** @type {Record<string, Record<string, string>>} */ more = {}) => ({
  deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok },
  files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD }, ...more },
});

/** 作業ツリーの複製に、現在のデータとして events-add.json（と任意で取り下げ記録）を書く */
function treeWith(/** @type {string} */ additions, /** @type {any} */ withdrawn = undefined) {
  const dir = copyTree();
  fs.writeFileSync(path.join(dir, 'data', 'events-add.json'), additions);
  if (withdrawn !== undefined) fs.writeFileSync(path.join(dir, 'docs', 'withdrawn-additions.json'), typeof withdrawn === 'string' ? withdrawn : JSON.stringify(withdrawn));
  return dir;
}

test('range（R-21 の再現）: 未公開の追加 a の公開前に、a を含まない全文で b を追加すると止める', async () => {
  // 公開版 → MID1（a を追加）→ HEAD（公開版＋b。a が消えた）
  const api = await mockApi({ ...published({ [MID1]: { 'data/events-add.json': addIds(['pm-test-a']) } }), compare: { status: 'ahead', commits: [MID1, HEAD] } });
  const dir = treeWith(addIds(['pm-test-b']));
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /未公開の追加との比較: まだ公開されていない追加「pm-test-a」（コミット eeeeeee で追加）が、現在のデータから消えました/);
    assert.doesNotMatch(r.out, /「pm-test-b」.*消えました/);
    assert.ok(api.seen.some((x) => x.includes(`/compare/${SHA_A}...${HEAD}`)), '公開中のコミットから現在までの範囲を問い合わせていない');
    assert.ok(!api.seen.some((x) => x.includes(`ref=${HEAD}`)), '現在のコミットは手元のファイルを使う（API で取らない）');
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('range: a と b の両方を含めて貼り直せば通る（未公開の行の sort の修正は止めない）', async () => {
  const api = await mockApi({ ...published({ [MID1]: { 'data/events-add.json': addIds(['pm-test-a']) } }), compare: { status: 'ahead', commits: [MID1, HEAD] } });
  const dir = treeWith(addIds(['pm-test-a', 'pm-test-b'], { 'pm-test-a': 7 }));
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /範囲: 公開中のコミットから 2 件のコミット（events-add\.json を読んだ版 1 件・未公開の追加 1 件）/);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('range: 途中の実行が取り消されていても、範囲の全コミットを見るので、2 つ前の版で消えた追加も見つける', async () => {
  // MID1（a を追加）→ MID2（a を失い c を追加）→ HEAD（c と d）。直前（MID2）と比べるだけでは a の消失を見逃す
  const api = await mockApi({
    ...published({ [MID1]: { 'data/events-add.json': addIds(['pm-test-a']) }, [MID2]: { 'data/events-add.json': addIds(['pm-test-c']) } }),
    compare: { status: 'ahead', commits: [MID1, MID2, HEAD] },
  });
  const dir = treeWith(addIds(['pm-test-c', 'pm-test-d']));
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /「pm-test-a」（コミット eeeeeee で追加）が、現在のデータから消えました/);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('range: 取り下げ記録に ID と理由があれば、未公開の行が無いことを認める', async () => {
  const api = await mockApi({ ...published({ [MID1]: { 'data/events-add.json': addIds(['pm-test-a']) } }), compare: { status: 'ahead', commits: [MID1, HEAD] } });
  const dir = treeWith(addIds(['pm-test-b']), { withdrawn: [{ id: 'pm-test-a', reason: '月を間違えたため取り下げ', date: '2026-12-07' }] });
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /取り下げ記録により、未公開の追加「pm-test-a」が無いことを認めました（理由: 月を間違えたため取り下げ）/);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('range: 取り下げ記録の形式の誤り（理由なし・日付の誤り・壊れた JSON）と、公開済みのセットの取り下げは失敗にする', async () => {
  const cases = /** @type {[any, RegExp][]} */ ([
    [{ withdrawn: [{ id: 'pm-test-a', reason: '', date: '2026-12-07' }] }, /理由（reason・5文字以上）がありません/],
    [{ withdrawn: [{ id: 'pm-test-a', reason: '月を間違えたため', date: '12/07' }] }, /date が YYYY-MM-DD ではありません/],
    ['{ "withdrawn": [', /JSON として読めません/],
    [{ list: [] }, /withdrawn の配列がありません/],
    [{ withdrawn: [{ id: JSON.parse(ADD).events[0].id, reason: '公開済みを消したい', date: '2026-12-07' }] }, /公開済みのセット「.+」は取り下げできません/],
  ]);
  for (const [record, pattern] of cases) {
    const api = await mockApi({ ...published({ [MID1]: { 'data/events-add.json': addIds(['pm-test-a']) } }), compare: { status: 'ahead', commits: [MID1, HEAD] } });
    const dir = treeWith(addIds(['pm-test-a']), record);
    try {
      const r = await runCheck(api.url, dir);
      assert.equal(r.code, 1, `${pattern}: ${r.out}`);
      assert.match(r.out, pattern);
    } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('range: 現在のコミットが公開中より古い（behind）・履歴が分かれている（diverged）なら止める（古い版を公開しない）', async () => {
  for (const [status, pattern] of /** @type {[string, RegExp][]} */ ([['behind', /公開中のコミット（aaaaaaa）より古いため、公開しません/], ['diverged', /公開中のコミット（aaaaaaa）を含んでいません/]])) {
    const api = await mockApi({ ...published(), compare: { status, commits: [] } });
    try {
      const r = await runCheck(api.url, REPO_ROOT);
      assert.equal(r.code, 1, `${status}: ${r.out}`);
      assert.match(r.out, pattern);
    } finally { await api.close(); }
  }
});

test('range: 現在のコミットが公開中のコミットと同じなら、範囲を問い合わせずに通す（最新の実行の出し直し）', async () => {
  const api = await mockApi(published());
  try {
    const r = await runCheck(api.url, REPO_ROOT, { GITHUB_SHA: SHA_A });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /範囲: 現在のコミットは公開中のコミットと同じです/);
    assert.ok(!api.seen.some((x) => x.includes('/compare/')), r.out);
  } finally { await api.close(); }
});

test('range（ページ送り）: 範囲が 100 件を超えても全ページを読み、2 ページ目のコミットで消えた追加も見つける', async () => {
  const commits = Array.from({ length: 150 }, (_, i) => (i + 1).toString(16).padStart(40, '0'));
  commits.push(HEAD);
  const lostAt = commits[130];
  const api = await mockApi({ ...published({ [lostAt]: { 'data/events-add.json': addIds(['pm-test-page2']) } }), compare: { status: 'ahead', commits } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /「pm-test-page2」（コミット 0000000 で追加）が、現在のデータから消えました/);
    assert.ok(api.seen.some((x) => /compare\/.*page=2/.test(x)), '範囲の 2 ページ目を読んでいない');
    assert.match(r.out, /コミット 0000000 に data\/events-add\.json がありません/); // 他のコミットは 404（警告して比較から外す）
  } finally { await api.close(); }
});

test('range: 範囲のコミットを読み切れない（件数の食い違い）なら、実行不能（2）で止める', async () => {
  const api = await mockApi({ ...published(), compare: { status: 'ahead', commits: [MID1, HEAD], total: 120 } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /コミット（120 件）を読み切れません（2 件）/);
  } finally { await api.close(); }
});

test('range: 途中の版の events-add.json が壊れている・無い場合は、その版だけ外して警告する（公開が永久に止まらないように）', async () => {
  const api = await mockApi({ ...published({ [MID1]: { 'data/events-add.json': '{ "events": [' } }), compare: { status: 'ahead', commits: [MID1, MID2, HEAD] } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /WARN {2}未公開の追加との比較: コミット eeeeeee の data\/events-add\.json は JSON として壊れています/);
    assert.match(r.out, /WARN {2}未公開の追加との比較: コミット fffffff に data\/events-add\.json がありません/);
  } finally { await api.close(); }
});

test('range: GITHUB_SHA が無い・形式が不正なら、実行不能（2）で止める', async () => {
  const api = await mockApi(published());
  try {
    for (const sha of ['', 'main', 'D'.repeat(40)]) {
      const r = await runCheck(api.url, REPO_ROOT, { GITHUB_SHA: sha });
      assert.equal(r.code, 2, `${sha}: ${r.out}`);
      assert.match(r.out, /GITHUB_SHA/);
    }
  } finally { await api.close(); }
});

test('range: 比較 API の応答の形式が想定外なら、実行不能（2）で止める', async () => {
  const api = await mockApi({ ...published(), compare: { status: 'unknown-state', commits: [HEAD] } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /比較 API の状態が想定外です/);
  } finally { await api.close(); }
});

// ---- Phase 1A-3: デプロイの状態の記録 ----

test('deploy log: 新しいデプロイ最大 5 件の作成日時・コミット・状態をログに出し、比較先に印を付ける', async () => {
  const list = manyDeployments(7);
  /** @type {Record<string, any[]>} */ const statuses = {};
  for (const d of list) statuses[d.id] = d.id === 7 ? [{ state: 'failure' }, { state: 'in_progress' }] : [{ state: 'inactive' }, { state: 'success' }];
  statuses[6] = [{ state: 'success' }, { state: 'in_progress' }];
  const api = await mockApi({ deployments: list, statuses, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /新しいデプロイ 5 件の状態:/);
    assert.match(r.out, /デプロイ 7・作成 .*・コミット bbbbbbb・状態（API の返す順）: failure, in_progress/);
    assert.match(r.out, /デプロイ 6（比較先）・作成 .*・状態（API の返す順）: success, in_progress/);
    assert.match(r.out, /デプロイ 3・/);
    assert.doesNotMatch(r.out, /デプロイ 2・/);
  } finally { await api.close(); }
});
