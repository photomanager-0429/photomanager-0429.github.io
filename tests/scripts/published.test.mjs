// @ts-check
// 公開版との比較（scripts/check-published.mjs）の試験。GitHub API の代わりに、手元の模擬サーバーを使う。
// 実際の GitHub 上での動作: 公開版との比較は PR #132 の CI と公開で成功（docs/phase0/UNVERIFIED.md U-31）。
// 未公開の追加との比較（Phase 1A-2）・デプロイ状態の記録（1A-3）は、ここでの模擬 API の試験のみ（GitHub 上は未確認）。
// デプロイと状態は GraphQL（POST /graphql）で全件読む（第2回 fix3・P1-R2-M03）。模擬サーバーは、試験に書いた REST 風のデプロイ・状態から
// GraphQL の応答を組み立てる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { REPO_ROOT } from '../../scripts/lib/paths.mjs';
import { identityHash } from '../../scripts/check-published.mjs';
import { extractZip } from '../helpers/zip.mjs';
import { publishAll } from '../helpers/app.mjs';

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
/** 公開した 1.01.17（≠ME・≒JOY をまだ公開していない版）の js/groups.js とメンバー。試験で公開版のファイルを省いたときに使う */
const OLD = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-pub17-'));
extractZip(path.join(REPO_ROOT, 'tests/fixtures/release-1.01.17.zip'), OLD);
/** @type {Record<string, string>} */
const DEFAULTS = Object.fromEntries(['js/groups.js', 'data/members.json'].map((rel) => [rel, fs.readFileSync(path.join(OLD, rel), 'utf8')]));
fs.rmSync(OLD, { recursive: true, force: true });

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
 * contents/<ディレクトリ>（一覧）は、files のそのコミットの、そのディレクトリ直下の名前を返す（無ければ 404）。
 * listing の「<コミット>:<ディレクトリ>」で上書きできる（取得と一覧の食い違いの試験用）。
 * デプロイ・状態は GraphQL で答える（REST の /deployments には答えない）。gql で応答を崩せる（異常系の試験用）:
 *   errors（応答に errors を付ける）・repoNull（repository を null に）・http（HTTP の状態コード）・
 *   totalByCall（n 回目の問い合わせの totalCount）・forceNext（毎回1件・続きありと答える）・
 *   emptyNext（空のページで続きありと答える）・noCursor（endCursor を返さない）
 * files に js/groups.js・data/members.json を書かなければ、公開した 1.01.17 のものを返す（undefined と書けば 404）。
 * @param {{deployments?: any[], statuses?: Record<string, any[]>, files?: Record<string, Record<string, string | undefined>>, mode?: string,
 *   compare?: {status: string, commits: string[], total?: number}, listing?: Record<string, string[]>,
 *   gql?: {errors?: any[], repoNull?: boolean, http?: number, totalByCall?: number[], forceNext?: boolean, emptyNext?: boolean, noCursor?: boolean}}} spec
 */
async function mockApi(spec) {
  /** @type {string[]} */ const seen = [];
  /** @type {string[]} */ const auth = [];
  /** @type {any[]} GraphQL の問い合わせ（variables） */ const gql = [];
  /** @type {string[]} 想定と違う GraphQL の問い合わせ（理由） */ const problems = [];
  /** 状態（新しい順）に、省いた created_at を補う（デプロイの作成から1分ずつ後）。キーを書いた試験では、その値をそのまま返す */
  const statusesOf = (/** @type {any} */ d) => {
    const raw = (spec.statuses || {})[String(d && d.id)] || [];
    const t0 = Date.parse(d && d.created_at) || Date.parse('2026-01-01T00:00:00Z');
    return raw.map((/** @type {any} */ st, /** @type {number} */ i) => {
      if (!st || typeof st !== 'object') return st;
      const o = { state: typeof st.state === 'string' ? st.state.toUpperCase() : st.state, createdAt: 'created_at' in st ? st.created_at : new Date(t0 + (raw.length - i) * 60000).toISOString() };
      return o;
    });
  };
  const nodeOf = (/** @type {any} */ d) => {
    if (!d || typeof d !== 'object') return d;
    const sts = statusesOf(d);
    return { databaseId: d.id, createdAt: d.created_at, commitOid: d.sha, environment: 'environment' in d ? d.environment : 'github-pages', statuses: { totalCount: sts.length, pageInfo: { hasNextPage: sts.length > 100 }, nodes: sts.slice(0, 100) } };
  };
  const answerGraphql = (/** @type {any} */ body, /** @type {http.ServerResponse} */ res) => {
    assert.match(String(body.query), /^query\b/, 'GraphQL は読み取りの query だけ');
    assert.doesNotMatch(String(body.query), /mutation/);
    const v = body.variables || {};
    gql.push(v);
    assert.equal(v.owner, 'o'); assert.equal(v.name, 'r');
    assert.deepEqual(v.env, ['github-pages']);
    const g = spec.gql || {};
    if (g.http) { res.writeHead(g.http, g.http === 403 ? { 'x-ratelimit-remaining': '0' } : {}); res.end('{}'); return; }
    if (g.repoNull) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: { repository: null } })); return; }
    const list = spec.deployments || [];
    const start = v.after ? Number(v.after) : 0;
    let nodes = list.slice(start, start + 100).map(nodeOf);
    let next = start + 100 < list.length;
    if (g.forceNext) { nodes = [nodeOf(dep(10000 + gql.length, SHA_A, '2026-01-01T00:00:00Z'))]; next = true; }
    if (g.emptyNext) { nodes = []; next = true; }
    const unique = new Set(list.map((/** @type {any} */ d) => d && d.id)).size;
    const totalCount = g.totalByCall && g.totalByCall[gql.length - 1] !== undefined ? g.totalByCall[gql.length - 1] : g.forceNext ? 99999 : unique;
    /** @type {any} */ const pageInfo = { hasNextPage: next };
    if (!g.noCursor) pageInfo.endCursor = String(start + 100);
    /** @type {any} */ const out = { data: { repository: { deployments: { totalCount, pageInfo, nodes } } } };
    if (g.errors) out.errors = g.errors;
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out));
  };
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    auth.push(String(req.headers.authorization || ''));
    const url = new URL(String(req.url), 'http://x');
    if (req.method === 'POST' && url.pathname === '/graphql') {
      if (spec.mode === 'error500') { res.writeHead(500); res.end('{}'); return; }
      if (spec.mode === 'ratelimit') { res.writeHead(403, { 'x-ratelimit-remaining': '0' }); res.end('{}'); return; }
      if (spec.mode === 'forbidden') { res.writeHead(403, { 'x-ratelimit-remaining': '50' }); res.end('{}'); return; }
      let text = '';
      req.on('data', (c) => { text += c; });
      req.on('end', () => {
        // 問い合わせが想定と違う（mutation・環境の違いなど）ときは 400 を返す。理由は応答に含めず、試験の側で problems から確かめる
        try { answerGraphql(JSON.parse(text), res); } catch (error) { problems.push(error instanceof Error ? error.message : 'unknown'); res.writeHead(400); res.end('{"message":"bad request"}'); }
      });
      return;
    }
    if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
    if (spec.mode === 'error500') { res.writeHead(500); res.end('{}'); return; }
    if (spec.mode === 'ratelimit') { res.writeHead(403, { 'x-ratelimit-remaining': '0' }); res.end('{}'); return; }
    if (spec.mode === 'forbidden') { res.writeHead(403, { 'x-ratelimit-remaining': '50' }); res.end('{}'); return; }
    let m;
    const page = Number(url.searchParams.get('page') || 1);
    const per = Number(url.searchParams.get('per_page') || 30);
    const slice = (/** @type {any[]} */ list) => list.slice((page - 1) * per, page * per);
    if ((m = url.pathname.match(/^\/repos\/o\/r\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/))) {
      const c = spec.compare || { status: 'ahead', commits: [m[2]] };
      const body = { status: c.status, total_commits: c.total ?? c.commits.length, commits: slice(c.commits).map((sha) => ({ sha })) };
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); return;
    }
    if ((m = url.pathname.match(/^\/repos\/o\/r\/contents\/(data|docs|js|data\/[a-z-]+)$/))) {
      const ref = String(url.searchParams.get('ref'));
      const dir = m[1];
      const names = (spec.listing || {})[`${ref}:${dir}`] || Object.keys((spec.files || {})[ref] || {}).filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1));
      if (!names.length) { res.writeHead(404); res.end('{}'); return; }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(names.map((name) => ({ name, type: 'file' })))); return;
    }
    if ((m = url.pathname.match(/^\/repos\/o\/r\/contents\/(.+)$/))) {
      const files = (spec.files || {})[String(url.searchParams.get('ref'))] || {};
      const file = decodeURIComponent(m[1]);
      const body = file in files ? files[file] : DEFAULTS[file];
      if (body === undefined) { res.writeHead(404); res.end('{}'); return; }
      res.writeHead(200, { 'content-type': 'text/plain' }); res.end(body); return;
    }
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(null)));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  return { url: `http://127.0.0.1:${address.port}`, seen, auth, gql, problems, close: () => new Promise((r) => server.close(() => r(null))) };
}

/**
 * @param {string} api @param {string} root @param {Record<string, string>} [extra] 追加・上書きする環境変数
 * @returns {Promise<{code: number, out: string}>}
 */
function runCheck(api, root, extra = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT, '--require', '--root', root], {
      env: { ...process.env, GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: HEAD, GH_TOKEN: 'test-token', GITHUB_API_URL: api, GITHUB_GRAPHQL_URL: `${api}/graphql`, PM_API_RETRY_DELAY_MS: '1', ...extra },
      timeout: 60000,
    }, (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, out: `${stdout}${stderr}` }));
  });
}

const dep = (/** @type {number} */ id, /** @type {string} */ sha, /** @type {string} */ at) => ({ id, sha, created_at: at, environment: 'github-pages' });
/** 配信中のデプロイの状態（新しい順。実際の API と同じ並び） */
const ok = [{ state: 'success' }, { state: 'in_progress' }];

test('published: 公開版と同じなら合格。読み取りの GET だけで、トークンを付けて問い合わせる', async () => {
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`コミット ${SHA_A}`));
    // REST は GET だけ。POST は GraphQL の読み取り（query）だけ（模擬サーバーで mutation でないことを確かめている）
    assert.ok(api.seen.every((s) => s.startsWith('GET ') || s === 'POST /graphql'), api.seen.join('\n'));
    assert.equal(api.gql.length, 1, 'デプロイ1件なら GraphQL は1回');
    assert.deepEqual(api.problems, [], '想定と違う GraphQL の問い合わせがあった');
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
    statuses: { 3: [{ state: 'failure' }, { state: 'in_progress' }], 2: [{ state: 'success' }, { state: 'in_progress' }], 1: [{ state: 'inactive' }, { state: 'success' }] },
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
    assert.ok(api.gql.length === 2 && api.gql[1].after === '100', '2 ページ目を読んでいない');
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

test('published（状態の数・並べ直し）: 状態は作成日時で並べ直す。1件のデプロイの状態が 100 件を超えて読み切れないときは、比較先を確定できないとして止める（2）', async () => {
  // API が古い順に返す想定（最新の success が最後）でも、並べ直して見落とさない
  const at = (/** @type {number} */ i) => new Date(Date.UTC(2026, 11, 1) + i * 1000).toISOString();
  const hundred = [...Array.from({ length: 99 }, (_, i) => ({ state: 'in_progress', created_at: at(i) })), { state: 'success', created_at: at(99) }];
  const ok100 = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: hundred }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } } });
  try {
    const r = await runCheck(ok100.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
  } finally { await ok100.close(); }
  const many = [...hundred, { state: 'inactive', created_at: at(100) }];
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: many }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /デプロイ 1 の状態が多すぎて最後まで読めません（101 件/);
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
    assert.ok(api.gql.length === 2 && api.gql[1].after === '100', '2 ページ目を読んでいない');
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
    assert.match(r.out, /最新の状態が success のデプロイ（配信中の版）が見つかりません/);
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

/** 作業ツリーの複製に、現在のデータとして events-add.json（と任意で訂正記録）を書く */
function treeWith(/** @type {string} */ additions, /** @type {any} */ corrections = undefined) {
  const dir = copyTree();
  fs.writeFileSync(path.join(dir, 'data', 'events-add.json'), additions);
  if (corrections !== undefined) fs.writeFileSync(path.join(dir, 'docs', 'data-corrections.json'), typeof corrections === 'string' ? corrections : JSON.stringify(corrections));
  return dir;
}

/** 追加データの中の1行（試験で記録のハッシュを計算するため） */
const entryOf = (/** @type {string} */ text, /** @type {string} */ id) => JSON.parse(text).events.find((/** @type {any} */ e) => e.id === id);

/**
 * 追加データに、衣装名（work・officialName）を指定した行を足す。sort は ID の順に「最大＋1」から振る（追加ツールと同じ決め方）。
 * @param {{id: string, work: string}[]} rows
 */
function addRows(rows) {
  const j = JSON.parse(ADD);
  const last = j.events[j.events.length - 1];
  let sort = Math.max(...j.events.map((/** @type {any} */ e) => e.sort));
  for (const { id, work } of rows) {
    assert.ok(id.startsWith('pm-test-'), '試験用IDは pm-test- で始める');
    sort += 1;
    j.events.push({ ...last, id, sort, work, officialName: `2026 December 生写真セット(${work})` });
  }
  return `${JSON.stringify(j, null, 2)}\n`;
}

test('range（R-21 の再現）: 未公開の追加 a の公開前に、a を含まない全文で b を追加すると止める', async () => {
  // 公開版 → MID1（a を追加）→ HEAD（公開版＋b。a が消えた）
  const api = await mockApi({ ...published({ [MID1]: { 'data/events-add.json': addIds(['pm-test-a']) } }), compare: { status: 'ahead', commits: [MID1, HEAD] } });
  const dir = treeWith(addIds(['pm-test-b']));
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /未公開の追加との比較: まだ公開されていない追加「pm-test-a」（[^）]*（pm-test-a）・コミット eeeeeee で追加）が、現在のデータから消えました/);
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
    assert.match(r.out, /「pm-test-a」（[^）]*（pm-test-a）・コミット eeeeeee で追加）が、現在のデータから消えました/);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('range: 取り下げ記録（公開中のコミット・その行が最後にあったコミットに結び付けたもの）があれば、未公開の行が無いことを認める', async () => {
  const mid = addIds(['pm-test-a']);
  const api = await mockApi({ ...published({ [MID1]: { 'data/events-add.json': mid } }), compare: { status: 'ahead', commits: [MID1, HEAD] } });
  const dir = treeWith(addIds(['pm-test-b']), { withdraw: [{ id: 'pm-test-a', base: SHA_A, commit: MID1, reason: '月を間違えたため取り下げ', date: '2026-12-07' }], identity: [] });
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /取り下げ記録により、未公開の追加「pm-test-a」が無いことを認めました（理由: 月を間違えたため取り下げ）/);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('range: 訂正記録の形式の誤り（理由なし・ひな形の理由のまま・日付・ハッシュ・壊れた JSON・配列なし）と、公開済みのセットの取り下げは失敗にする', async () => {
  const w = (/** @type {any} */ o) => ({ withdraw: [{ id: 'pm-test-a', base: SHA_A, commit: MID1, reason: '月を間違えたため', date: '2026-12-07', ...o }], identity: [] });
  const cases = /** @type {[any, RegExp][]} */ ([
    [w({ reason: '' }), /理由（reason・5文字以上）がありません/],
    [w({ reason: '（理由）' }), /理由（reason・5文字以上）がありません/],
    [w({ date: 'YYYY-MM-DD' }), /date が YYYY-MM-DD ではありません/],
    [w({ base: 'main' }), /base（書いたときの公開中のコミット）が不正です/],
    [w({ commit: 'abc' }), /commit（その行が最後にあったコミット）が不正です/],
    [{ withdraw: [], identity: [{ id: 'pm-test-a', base: SHA_A, from: 'x', to: 'a'.repeat(64), reason: '名前の誤り', date: '2026-12-07' }] }, /from・to（衣装名のハッシュ）が不正です/],
    ['{ "withdraw": [', /JSON として読めません/],
    [{ withdraw: [] }, /withdraw と identity の配列がありません/],
    [w({ id: JSON.parse(ADD).events[0].id }), /公開済みのセット「.+」は取り下げできません/],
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
    assert.match(r.out, /「pm-test-page2」（[^）]*（pm-test-page2）・コミット 0000000 で追加）が、現在のデータから消えました/);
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
    assert.match(r.out, /デプロイ 7・作成 .*・コミット bbbbbbb・状態（新しい順）: failure, in_progress/);
    assert.match(r.out, /デプロイ 6（比較先）・作成 .*・状態（新しい順）: success, in_progress/);
    assert.match(r.out, /デプロイ 3・/);
    assert.doesNotMatch(r.out, /デプロイ 2・/);
  } finally { await api.close(); }
});

// ---- 第三者監査 P1-H01: 同じ ID の衣装の入れ替わり ----

test('P1-H01（未公開・ID 衝突）: 別の端末で、未公開の衣装 A と同じ ID・同じ sort で衣装 B を作ると止める', async () => {
  // 端末1: 公開版＋A（pm-test-x）をコミット。端末2: 同じ公開データから B を作り、同じ ID・同じ sort になった全文で上書き
  const api = await mockApi({ ...published({ [MID1]: { 'data/events-add.json': addRows([{ id: 'pm-test-x', work: '衣装A' }]) } }), compare: { status: 'ahead', commits: [MID1, HEAD] } });
  const dir = treeWith(addRows([{ id: 'pm-test-x', work: '衣装B' }]));
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /「pm-test-x」（未公開・コミット eeeeeee で追加）の衣装名が「衣装A」から「衣装B」に変わりました/);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('P1-H01（公開済み・古い公開データ）: 公開済みの衣装 A を、古い公開データから作った同じ ID・同じ sort の衣装 B で上書きすると止める', async () => {
  // 公開版に A（pm-test-x）がある。古い公開データ（A を含まない）から作った全文は、A の代わりに同じ ID・同じ sort の B を持つ
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': addRows([{ id: 'pm-test-x', work: '衣装A' }]) } } });
  const dir = treeWith(addRows([{ id: 'pm-test-x', work: '衣装B' }]));
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /「pm-test-x」（公開済み）の衣装名が「衣装A」から「衣装B」に変わりました/);
    assert.doesNotMatch(r.out, /公開版との比較: イベント「pm-test-x」の/); // sort などの結びつきの項目は同じ（従来の検査では通っていた）
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('P1-H01: 名前の誤りを直すなど、変更前後の衣装名に結び付けた訂正記録があれば通す。別の変更には効かない', async () => {
  const before = entryOf(addRows([{ id: 'pm-test-x', work: '衣装A' }]), 'pm-test-x');
  const fixed = entryOf(addRows([{ id: 'pm-test-x', work: '衣装A（訂正）' }]), 'pm-test-x');
  const record = { withdraw: [], identity: [{ id: 'pm-test-x', base: SHA_A, from: identityHash(before), to: identityHash(fixed), reason: '衣装名の誤字を直した', date: '2026-12-07' }] };
  const files = { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': addRows([{ id: 'pm-test-x', work: '衣装A' }]) } };
  for (const [work, code] of /** @type {[string, number][]} */ ([['衣装A（訂正）', 0], ['衣装B', 1]])) {
    const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files });
    const dir = treeWith(addRows([{ id: 'pm-test-x', work }]), record);
    try {
      const r = await runCheck(api.url, dir);
      assert.equal(r.code, code, `${work}: ${r.out}`);
      if (code === 0) assert.match(r.out, /訂正記録により、「pm-test-x」の衣装名の変更（「衣装A」→「衣装A（訂正）」）を認めました/);
      else assert.match(r.out, /今の公開中のコミットに対する訂正記録 1 件のうち 1 件は、今回は使いませんでした/);
    } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('P1-H01: エラーには、意図した変更のときに追記する1件（理由と日付は空欄のひな形）を表示し、ひな形のままでは通らない', async () => {
  const api = await mockApi({ ...published({ [MID1]: { 'data/events-add.json': addRows([{ id: 'pm-test-x', work: '衣装A' }]) } }), compare: { status: 'ahead', commits: [MID1, HEAD] } });
  const dir = treeWith(addRows([{ id: 'pm-test-x', work: '衣装B' }]));
  try {
    const r = await runCheck(api.url, dir);
    const m = r.out.match(/identity に次の1件を追加し、理由と日付を書いてください: (\{.*\})/);
    assert.ok(m, r.out);
    const line = JSON.parse(m[1]);
    fs.writeFileSync(path.join(dir, 'docs', 'data-corrections.json'), JSON.stringify({ withdraw: [], identity: [line] }));
    const again = await runCheck(api.url, dir);
    assert.equal(again.code, 1, again.out);
    assert.match(again.out, /理由（reason・5文字以上）がありません/);
    fs.writeFileSync(path.join(dir, 'docs', 'data-corrections.json'), JSON.stringify({ withdraw: [], identity: [{ ...line, reason: '同じ衣装の名前の誤り', date: '2026-12-07' }] }));
    const fixed = await runCheck(api.url, dir);
    assert.equal(fixed.code, 0, fixed.out);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('P1-H01: 衣装名以外の表示項目（公式URL・追加日）の訂正は止めない', async () => {
  const pub = addRows([{ id: 'pm-test-x', work: '衣装A' }]);
  const j = JSON.parse(pub);
  const e = j.events.find((/** @type {any} */ x) => x.id === 'pm-test-x');
  e.addedDate = '2026-12-31';
  delete e.officialUrl;
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': pub } } });
  const dir = treeWith(`${JSON.stringify(j, null, 2)}\n`);
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 0, r.out);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- 第三者監査 P1-M01: 古い取り下げ記録の再利用（記録は、書いたときの公開中のコミットの間だけ有効） ----

test('P1-M01: 取り下げ記録は、別の公開中のコミット（期限切れ）のものや、別のコミットで消えた行のものでは効かない', async () => {
  const mid = addIds(['pm-test-a']);
  const cases = /** @type {[string, any, RegExp][]} */ ([
    ['期限切れ（base が古い）', { id: 'pm-test-a', base: SHA_C, commit: MID1 }, /訂正記録のうち 1 件は、書いたときの公開中のコミットが今と違うため使いません/],
    ['別のコミットで消えた行の記録', { id: 'pm-test-a', base: SHA_A, commit: MID2 }, /今の公開中のコミットに対する訂正記録 1 件のうち 1 件は、今回は使いませんでした/],
  ]);
  for (const [name, rec, pattern] of cases) {
    const api = await mockApi({ ...published({ [MID1]: { 'data/events-add.json': mid } }), compare: { status: 'ahead', commits: [MID1, HEAD] } });
    const dir = treeWith(addIds(['pm-test-b']), { withdraw: [{ ...rec, reason: '以前に取り下げた記録', date: '2026-11-01' }], identity: [] });
    try {
      const r = await runCheck(api.url, dir);
      assert.equal(r.code, 1, `${name}: ${r.out}`);
      assert.match(r.out, /「pm-test-a」.*現在のデータから消えました/, name);
      assert.match(r.out, pattern, name);
    } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('P1-M01（監査の再現）: 同じ公開中のコミットの間でも、取り下げた後に同じ内容で再追加し、また消えた場合は、前の取り下げ記録は効かない', async () => {
  // MID1: A を追加 → MID2: A を取り下げ（記録は commit: MID1）→ MID3: 同じ内容の A を再追加 → HEAD: A が消えた
  const withA = addIds(['pm-test-a']);
  const api = await mockApi({
    ...published({ [MID1]: { 'data/events-add.json': withA }, [MID2]: { 'data/events-add.json': ADD }, [SHA_C]: { 'data/events-add.json': withA } }),
    compare: { status: 'ahead', commits: [MID1, MID2, SHA_C, HEAD] },
  });
  const dir = treeWith(addIds(['pm-test-b']), { withdraw: [{ id: 'pm-test-a', base: SHA_A, commit: MID1, reason: '月を間違えたため取り下げ', date: '2026-12-07' }], identity: [] });
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /「pm-test-a」.*現在のデータから消えました/);
    assert.match(r.out, new RegExp(`"commit":"${SHA_C}"`)); // 追記する1件は、最後にあったコミット（再追加したコミット）を示す
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('P1-M01（監査の再現）: 期限切れの取り下げ記録は、その ID を再追加して公開した後の検査に影響しない', async () => {
  // 以前の範囲で取り下げた pm-test-a を、その後に再追加して公開した。記録は残したまま
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': addIds(['pm-test-a']) } } });
  const dir = treeWith(addIds(['pm-test-a']), { withdraw: [{ id: 'pm-test-a', base: SHA_C, commit: MID1, reason: '以前に取り下げた記録', date: '2026-11-01' }], identity: [] });
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /取り下げできません/);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('P1-M01: 衣装名の訂正記録も、書いたときの公開中のコミットの間だけ有効（同じ変更前後の名前でも、期限切れの記録は効かない）', async () => {
  const before = entryOf(addRows([{ id: 'pm-test-x', work: '衣装A' }]), 'pm-test-x');
  const after = entryOf(addRows([{ id: 'pm-test-x', work: '衣装B' }]), 'pm-test-x');
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': addRows([{ id: 'pm-test-x', work: '衣装A' }]) } } });
  const dir = treeWith(addRows([{ id: 'pm-test-x', work: '衣装B' }]), { withdraw: [], identity: [{ id: 'pm-test-x', base: SHA_C, from: identityHash(before), to: identityHash(after), reason: '以前に認めた変更', date: '2026-11-01' }] });
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /「pm-test-x」（公開済み）の衣装名が「衣装A」から「衣装B」に変わりました/);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- 第三者監査 P1-M02: 途中のコミットの 404 ----

test('P1-M02: 途中の版の 404 は、ディレクトリ一覧で不存在を確かめる。一覧にあるのに取得できなければ、実行不能（2）で止める', async () => {
  const api = await mockApi({ ...published(), compare: { status: 'ahead', commits: [MID1, HEAD] }, listing: { [`${MID1}:data`]: ['events.json', 'events-add.json'] } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /コミット eeeeeee の data\/events-add\.json は一覧にあるのに取得できません（404）/);
    assert.ok(api.seen.some((x) => x.startsWith(`GET /repos/o/r/contents/data?ref=${MID1}`)), '一覧を確かめていない');
  } finally { await api.close(); }
  const absent = await mockApi({ ...published(), compare: { status: 'ahead', commits: [MID1, HEAD] }, listing: { [`${MID1}:data`]: ['events.json'] } });
  try {
    const r = await runCheck(absent.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /コミット eeeeeee に data\/events-add\.json がありません（一覧で不存在を確認/);
  } finally { await absent.close(); }
});

// ---- 第三者監査 P1-M03: 上限の手前の警告 ----

test('P1-M03: 公開に成功していないコミットが 100 件を超えたら、上限（500 件）の手前で警告する', async () => {
  const commits = Array.from({ length: 101 }, (_, i) => (i + 1).toString(16).padStart(40, '0'));
  const api = await mockApi({ ...published(), compare: { status: 'ahead', commits: [...commits, HEAD] } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /WARN {2}未公開の追加との比較: 公開に成功していないコミットが 102 件あります。500 件を超えると比較できなくなり/);
  } finally { await api.close(); }
});

// ---- 第三者監査 P1-M05: 基準更新の記録は追記のみ（リポジトリの実際の記録には依存しない。P1-M04） ----

/** 試験用の基準更新の記録（内容は任意。追記のみの確認は、件の並びと内容だけを比べる） */
const REC1 = { date: '2026-01-01', version: '1.00.00', reason: '試験用の起点の記録です', files: { 'tests/fixtures/runtime-baseline.json': 'a'.repeat(64) } };
const REC2 = { date: '2026-01-02', version: '1.00.01', reason: '試験用の二件目の記録です', files: { 'tests/fixtures/runtime-baseline.json': 'b'.repeat(64) } };

/** 現在の記録を fixture にした作業ツリーの複製 */
function treeWithRecord(/** @type {any[]} */ changes) {
  const dir = copyTree();
  fs.writeFileSync(path.join(dir, 'docs', 'baseline-changes.json'), JSON.stringify({ changes }, null, 2));
  return dir;
}

/** 公開版（SHA_A）に、基準更新の記録などのファイルを足した模擬 API */
const withPublished = (/** @type {Record<string, string>} */ extra, /** @type {any} */ more = {}) => mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD, ...extra } }, ...more });

test('P1-M05: 公開版の記録への追記は通し、公開済みの記録の書き換え・削除は失敗にする（実際の記録の件数に依存しない）', async () => {
  const cases = /** @type {[string, any[], any[], number, RegExp][]} */ ([
    ['同じ', [REC1], [REC1], 0, /公開版の記録 1 件はそのまま残り、0 件が追記されています/],
    ['追記', [REC1], [REC1, REC2], 0, /公開版の記録 1 件はそのまま残り、1 件が追記されています/],
    ['公開済みの記録のハッシュを書き換え', [REC1], [{ ...REC1, files: { 'tests/fixtures/runtime-baseline.json': 'f'.repeat(64) } }], 1, /公開済みの記録（1 件目）が書き換えられています/],
    ['公開済みの記録を削除', [REC1, REC2], [REC1], 1, /公開版の記録 2 件のうち、1 件が消えています/],
  ]);
  for (const [name, pub, now, code, pattern] of cases) {
    const api = await withPublished({ 'docs/baseline-changes.json': JSON.stringify({ changes: pub }) });
    const dir = treeWithRecord(now);
    try {
      const r = await runCheck(api.url, dir);
      assert.equal(r.code, code, `${name}: ${r.out}`);
      assert.match(r.out, pattern, name);
    } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('P1-M05: 公開版の記録の形式が想定外（changes が無い・壊れた JSON）なら、比較できないので実行不能（2）で止める', async () => {
  for (const text of ['{}', '{ "changes": [']) {
    const api = await withPublished({ 'docs/baseline-changes.json': text });
    const dir = treeWithRecord([REC1]);
    try {
      const r = await runCheck(api.url, dir);
      assert.equal(r.code, 2, `${text}: ${r.out}`);
      assert.match(r.out, /追記のみの確認ができないので公開を止めます/);
    } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test('P1-M05: 公開版の記録が 404 でも、docs/ の一覧にあれば取得不能として実行不能（2）で止める', async () => {
  const api = await withPublished({}, { listing: { [`${SHA_A}:docs`]: ['CI.md', 'baseline-changes.json'] } });
  const dir = treeWithRecord([REC1]);
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /一覧にあるのに取得できません（404）/);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('P1-M05: 公開版に基準記録の検査（check-baselines.mjs）があるのに記録が無ければ、確認を省略せずに止める', async () => {
  const api = await withPublished({ 'scripts/check-baselines.mjs': '// 公開版の検査', 'docs/CI.md': '# CI' });
  const dir = treeWithRecord([REC1]);
  try {
    const r = await runCheck(api.url, dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /公開版には基準記録の検査（scripts\/check-baselines\.mjs）があるのに、docs\/baseline-changes\.json がありません/);
  } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('P1-M05: 公開版に記録も基準記録の検査も無ければ（初回導入）、追記のみの確認を省略する', async () => {
  const api = await withPublished({ 'docs/CI.md': '# CI' });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /公開版に記録も基準記録の検査も無いため、確認を省略しました（記録の起点・初回導入）/);
    assert.ok(api.seen.some((x) => x.startsWith(`GET /repos/o/r/contents/docs?ref=${SHA_A}`)), 'docs/ の一覧を確かめていない');
  } finally { await api.close(); }
});

// ---- 第2回 1A-4・L-07: 配信中のデプロイ＝最新の状態が success ----

test('L-07: 作成日時が新しくても、最新の状態が inactive のデプロイ（後から別のデプロイが成功した）は比較先にしない', async () => {
  // B（後に作成）が先に成功し、A（先に作成）が後から成功して配信中になった。B には inactive が付いている
  const api = await mockApi({
    deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z'), dep(2, SHA_B, '2026-12-02T00:00:00Z')],
    statuses: { 2: [{ state: 'inactive' }, { state: 'success' }, { state: 'in_progress' }], 1: [{ state: 'success' }, { state: 'in_progress' }] },
    files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD }, [SHA_B]: { 'data/events.json': EVENTS, 'data/events-add.json': addWith('pm-test-b-inactive') } },
  });
  try {
    const r = await runCheck(api.url, REPO_ROOT); // B と比べると pm-test-b-inactive の消失で失敗するはず
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`比較先: デプロイ 1（.*コミット ${SHA_A}`));
    assert.match(r.out, /最新の状態が success でないため比較先にしなかったデプロイ: デプロイ 2（最新の状態: inactive）/);
  } finally { await api.close(); }
});

test('L-07: 状態は API の返す順に頼らず、作成日時で並べ直して最新を決める', async () => {
  // API は success を先に返すが、作成日時では inactive の方が新しい（＝配信中ではない）
  const api = await mockApi({
    deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z'), dep(2, SHA_B, '2026-12-02T00:00:00Z')],
    statuses: {
      2: [{ state: 'success', id: 20, created_at: '2026-12-02T00:01:00Z' }, { state: 'inactive', id: 21, created_at: '2026-12-03T00:00:00Z' }],
      1: [{ state: 'success', id: 10, created_at: '2026-12-03T00:00:05Z' }],
    },
    files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD }, [SHA_B]: { 'data/events.json': EVENTS, 'data/events-add.json': addWith('pm-test-b-inactive') } },
  });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`比較先: デプロイ 1（`));
    assert.match(r.out, /デプロイ 2・作成 .*・状態（新しい順）: inactive, success/);
  } finally { await api.close(); }
});

test('L-07: 実行中の自分のデプロイ（waiting・queued・in_progress）は飛ばし、その前の配信中の版と比べる', async () => {
  // deploy ジョブの実行中は、そのジョブの environment のデプロイが最新として存在する
  const api = await mockApi({
    deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z'), dep(2, HEAD, '2026-12-02T00:00:00Z')],
    statuses: { 2: [{ state: 'in_progress' }, { state: 'queued' }, { state: 'waiting' }], 1: ok },
    files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } },
  });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /比較先: デプロイ 1（/);
  } finally { await api.close(); }
});

test('L-07: 最新の状態が success のデプロイが1つも無ければ（すべて inactive など）、実行不能（2）で止める', async () => {
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: [{ state: 'inactive' }, { state: 'success' }] } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /最新の状態が success のデプロイ（配信中の版）が見つかりません/);
  } finally { await api.close(); }
});

// ---- 第2回 fix3・第三者監査 P1-R2-M03: 全件を確かめる（上限で合格させない）・不正な値・GraphQL の異常 ----

const FILES_A = { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD }, [SHA_B]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } };
/** @param {string} at 成功の時刻 その前に in_progress を置く（新しい順） */
const succeededAt = (at) => [{ state: 'success', created_at: at }, { state: 'in_progress', created_at: new Date(Date.parse(at) - 300000).toISOString() }];
/**
 * n 件の履歴（id 1..n・1時間ごと。最新 n だけ SHA_A）。既定では、どれも作成の10分後に成功し、後のデプロイの成功で inactive が付く。
 * stale に入れた id は inactive が付かず success のまま（成功は作成の10分後）。late の id は、2026-12-31 に成功した success のまま。
 * @param {number} n @param {{stale?: number[], late?: number[]}} [o]
 */
function history(n, o = {}) {
  const t = (/** @type {number} */ i) => new Date(Date.parse('2026-06-01T00:00:00Z') + i * 3600000).toISOString();
  const deployments = Array.from({ length: n }, (_, i) => dep(i + 1, i === n - 1 ? SHA_A : SHA_B, t(i)));
  /** @type {Record<string, any[]>} */ const statuses = {};
  for (const d of deployments) {
    const okAt = new Date(Date.parse(d.created_at) + 600000).toISOString();
    if ((o.late || []).includes(d.id)) statuses[d.id] = succeededAt('2026-12-31T00:00:00Z');
    else if (d.id === n || (o.stale || []).includes(d.id)) statuses[d.id] = succeededAt(okAt);
    else statuses[d.id] = [{ state: 'inactive', created_at: new Date(Date.parse(d.created_at) + 3600000 + 600000).toISOString() }, ...succeededAt(okAt)];
  }
  return { deployments, statuses };
}

test('M03: 前に作られたデプロイが、比較先より後に成功していて、どちらも最新の状態が success なら、比較先を確定できないとして止める（2）', async () => {
  const api = await mockApi({
    deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z'), dep(2, SHA_B, '2026-12-02T00:00:00Z')],
    statuses: { 2: succeededAt('2026-12-02T00:10:00Z'), 1: succeededAt('2026-12-03T00:00:00Z') },
    files: FILES_A,
  });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /配信中のデプロイを一つに決められません: デプロイ 2（作成 2026-12-02T00:00:00Z・成功 2026-12-02T00:10:00\.000Z）と、デプロイ 1（作成 2026-12-01T00:00:00Z・成功 2026-12-03T00:00:00\.000Z）/);
  } finally { await api.close(); }
});

test('M03: 成功の時刻が同じでも、どちらが配信中か決められないので止める（2）', async () => {
  const api = await mockApi({
    deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z'), dep(2, SHA_B, '2026-12-02T00:00:00Z')],
    statuses: { 2: succeededAt('2026-12-02T00:10:00Z'), 1: succeededAt('2026-12-02T00:10:00Z') },
    files: FILES_A,
  });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /一つに決められません/);
  } finally { await api.close(); }
});

test('M03: 21 件目以降（どれだけ前でも）の食い違いも拒否する。全件を読む', async () => {
  for (const k of [21, 22, 60, 101, 149]) {
    // 150 件。比較先は最新（id 150）。k 件前のデプロイだけ、比較先より後に成功した success のまま
    const api = await mockApi({ ...history(150, { late: [150 - k] }), files: FILES_A });
    try {
      const r = await runCheck(api.url, REPO_ROOT);
      assert.equal(r.code, 2, `${k} 件前\n${r.out}`);
      assert.match(r.out, new RegExp(`デプロイ 150（.*）と、デプロイ ${150 - k}（`), `${k} 件前`);
      assert.equal(api.gql.length, 2, '全件（2ページ）を読んでいない');
    } finally { await api.close(); }
  }
});

test('M03: 正常な多数の履歴（150 件・古いものは inactive・inactive の付かない古い success が混ざる）は合格する。GraphQL は 2 回だけ', async () => {
  const api = await mockApi({ ...history(150, { stale: [3, 77, 120, 149] }), files: FILES_A });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /比較先: デプロイ 150（.*全 150 件を作成日時の新しい順に並べて 1 件目。成功 .*。全件の状態を確かめ、最新の状態が success のほかの 4 件はどれもこれより前に成功）/);
    assert.match(r.out, /デプロイと状態の読み取り: GraphQL 2 回（全 150 件）/);
    assert.match(r.out, /最新の状態が success のまま残っている古いデプロイ 4 件/);
    assert.equal(api.gql.length, 2);
    assert.deepEqual(api.problems, [], '想定と違う GraphQL の問い合わせがあった');
    assert.ok(!api.seen.some((x) => x.includes('/deployments')), 'REST でデプロイを読んでいる');
  } finally { await api.close(); }
});

test('M03: 前に作られ、比較先より前に成功した success が残っていても（inactive が付かなかった古いもの）、比較先は変えずに通す', async () => {
  const api = await mockApi({
    deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z'), dep(2, SHA_B, '2026-12-02T00:00:00Z')],
    statuses: { 2: succeededAt('2026-12-02T00:10:00Z'), 1: succeededAt('2026-12-01T00:10:00Z') },
    files: FILES_A,
  });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /比較先: デプロイ 2（.*成功 2026-12-02T00:10:00\.000Z。全件の状態を確かめ、最新の状態が success のほかの 1 件はどれもこれより前に成功）/);
    assert.match(r.out, /古いデプロイ 1 件（成功は比較先より前なので、比較先は変えない）: デプロイ 1（作成 2026-12-01T00:00:00Z・成功 2026-12-01T00:10:00\.000Z）/);
  } finally { await api.close(); }
});

test('M03: 状態・デプロイの値が不正なら、0 などとして扱わずに止める（2）', async () => {
  const cases = /** @type {[string, any, RegExp][]} */ ([
    ['状態の作成日時が日付でない', { 1: [{ state: 'success', created_at: 'not-a-date' }] }, /状態（success）の作成日時が不正です: "not-a-date"/],
    ['状態の作成日時が無い', { 1: [{ state: 'success', created_at: null }] }, /作成日時が不正です: null/],
    ['状態の作成日時が数', { 1: [{ state: 'success', created_at: 0 }] }, /作成日時が不正です: 0/],
    ['状態の作成日時が存在しない日（L05。Date.parse は3月2日に補正する）', { 1: [{ state: 'success', created_at: '2026-02-30T00:10:00Z' }] }, /状態（success）の作成日時が不正です: "2026-02-30T00:10:00Z"/],
    ['状態の作成日時に時差が無い（L05。Date.parse は環境の時間帯で読む）', { 1: [{ state: 'success', created_at: '2026-12-01 00:10' }] }, /作成日時が不正です: "2026-12-01 00:10"/],
    ['想定外の状態', { 1: [{ state: 'weird', created_at: '2026-12-01T00:10:00Z' }] }, /状態の値が想定外です: "WEIRD"/],
    ['状態が null', { 1: [null] }, /状態の形式が想定外です/],
    ['同じ時刻に success とほかの状態', { 1: [{ state: 'success', created_at: '2026-12-01T00:10:00Z' }, { state: 'inactive', created_at: '2026-12-01T00:10:00Z' }] }, /同じ時刻（2026-12-01T00:10:00\.000Z）に複数あり（inactive・success）/],
  ]);
  for (const [label, statuses, re] of cases) {
    const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses, files: FILES_A });
    try {
      const r = await runCheck(api.url, REPO_ROOT);
      assert.equal(r.code, 2, `${label}\n${r.out}`);
      assert.match(r.out, re, label);
    } finally { await api.close(); }
  }
  const deps = /** @type {[string, any[], RegExp][]} */ ([
    ['デプロイの ID が文字列', [{ ...dep(1, SHA_A, '2026-12-01T00:00:00Z'), id: '1' }], /デプロイの ID が不正です: "1"/],
    ['デプロイの ID が 0', [{ ...dep(1, SHA_A, '2026-12-01T00:00:00Z'), id: 0 }], /デプロイの ID が不正です: 0/],
    ['デプロイの作成日時が不正', [dep(1, SHA_A, 'yesterday')], /デプロイ 1 の作成日時が不正です/],
    ['デプロイの作成日時が 24 時（L05。Date.parse は翌日0時に補正する）', [dep(1, SHA_A, '2026-11-30T24:00:00Z')], /デプロイ 1 の作成日時が不正です: "2026-11-30T24:00:00Z"/],
    ['コミットが不正', [dep(1, 'xyz', '2026-12-01T00:00:00Z')], /デプロイ 1 のコミットSHAが不正です: "xyz"/],
    ['環境が違う', [{ ...dep(1, SHA_A, '2026-12-01T00:00:00Z'), environment: 'other' }], /デプロイ 1 の環境が github-pages ではありません: "other"/],
    ['同じ ID で中身が違う', [dep(1, SHA_A, '2026-12-01T00:00:00Z'), dep(1, SHA_B, '2026-12-01T00:00:00Z')], /違う内容で重複/],
    ['項目が null', [null], /デプロイの一覧の形式が想定外です/],
  ]);
  for (const [label, deployments, re] of deps) {
    const api = await mockApi({ deployments, statuses: { 1: ok }, files: FILES_A });
    try {
      const r = await runCheck(api.url, REPO_ROOT);
      assert.equal(r.code, 2, `${label}\n${r.out}`);
      assert.match(r.out, re, label);
    } finally { await api.close(); }
  }
});

test('M03: 同じ時刻に並ぶ状態に success が無ければ、success でないデプロイとして飛ばす', async () => {
  const api = await mockApi({
    deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z'), dep(2, SHA_B, '2026-12-02T00:00:00Z')],
    statuses: { 2: [{ state: 'queued', created_at: '2026-12-02T00:01:00Z' }, { state: 'in_progress', created_at: '2026-12-02T00:01:00Z' }], 1: succeededAt('2026-12-01T00:10:00Z') },
    files: FILES_A,
  });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /比較先: デプロイ 1（/);
  } finally { await api.close(); }
});

test('M03: GraphQL の異常・上限に達したとき・読み切れないときは合格させない（2）', async () => {
  const one = { deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: FILES_A };
  for (const [label, gqlSpec, re, calls] of /** @type {[string, any, RegExp, number|undefined][]} */ ([
    ['errors（data があっても）', { errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] }, /FORBIDDEN: Resource not accessible by integration/, 1],
    ['repository が null', { repoNull: true }, /リポジトリ o\/r を読めません/, 1],
    ['HTTP 502（3回）', { http: 502 }, /GraphQL API がエラーを返しました（HTTP 502）（GraphQL・3回試行）/, 3],
    ['レート制限', { http: 403 }, /GraphQL API のレート制限/, 1],
    ['HTTP 401', { http: 401 }, /HTTP 401/, 1],
    ['5000 件（50 ページ）で読み切れない', { forceNext: true }, /デプロイが多すぎて最後まで読めません（5000 件超）/, 50],
    ['空のページの後に続き', { emptyNext: true }, /空のページの後に続きがあります/, 1],
    ['件数が読み直しても合わない', { totalByCall: [5, 5] }, /件数が変わり、読み直しても一致しませんでした/, 2],
  ])) {
    const api = await mockApi({ ...one, gql: gqlSpec });
    try {
      const r = await runCheck(api.url, REPO_ROOT);
      assert.equal(r.code, 2, `${label}\n${r.out}`);
      assert.match(r.out, re, label);
      if (calls !== undefined) assert.equal(api.seen.filter((x) => x === 'POST /graphql').length, calls, `${label}: 問い合わせ回数`);
    } finally { await api.close(); }
  }
  // 続きの位置（endCursor）が無い（150 件）
  const noCursor = await mockApi({ ...history(150), files: FILES_A, gql: { noCursor: true } });
  try {
    const r = await runCheck(noCursor.url, REPO_ROOT);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /endCursor）がありません/);
  } finally { await noCursor.close(); }
  // 2ページ目で件数が変わった（公開が同時に動いた）→ 1回だけ読み直し、合えば合格
  const changed = await mockApi({ ...history(150), files: FILES_A, gql: { totalByCall: [150, 151, 150, 150] } });
  try {
    const r = await runCheck(changed.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.equal(changed.gql.length, 4, '読み直していない');
  } finally { await changed.close(); }
});

// ---- 第2回（2-2）: ≠ME・≒JOY の保護。3グループを公開した後の版を、今のツリーのファイルから作る
const NME = 'data/not-equal-me';
const GROUP_FILES = ['data', NME, 'data/nearly-equal-joy'].flatMap((d) => ['events.json', 'events-add.json', 'members.json'].map((f) => `${d}/${f}`)).concat('js/groups.js');
const PUBLISHED3 = Object.fromEntries(GROUP_FILES.map((f) => [f, publishAll(fs.readFileSync(path.join(REPO_ROOT, f), 'utf8'))]));
const addTo = (/** @type {string} */ text, /** @type {any} */ e) => { const j = JSON.parse(text); j.events.push(e); return `${JSON.stringify(j, null, 2)}\n`; };
const NEW = { id: 'nme-pm-test-a', sort: 9001, category: '通常', period: '2030.January', work: '試験A', officialName: '試験A', officialUrl: '' };
/** @param {Record<string, string | undefined>} published @param {(dir: string) => void} [change] @param {{commits: string[], files: Record<string, Record<string, string>>}} [range] */
async function check3(published, change = () => {}, range) {
  const dir = copyTree();
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { ...PUBLISHED3, ...published }, ...(range ? range.files : {}) }, ...(range ? { compare: { status: 'ahead', commits: [...range.commits, HEAD] } } : {}) });
  try { change(dir); return await runCheck(api.url, dir); } finally { await api.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}
const put = (/** @type {string} */ d, /** @type {string} */ f, /** @type {string} */ text) => fs.writeFileSync(path.join(d, f), text);
const editList = (/** @type {string} */ d, /** @type {string} */ f, /** @type {(list: any[]) => void} */ fn) => { const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')); fn(j); put(d, f, JSON.stringify(j)); };

test('グループ別: 1.01.17 の後に初めて公開するときは「まだ公開したことの無いグループ」として通る', async () => {
  const api = await mockApi({ deployments: [dep(1, SHA_A, '2026-12-01T00:00:00Z')], statuses: { 1: ok }, files: { [SHA_A]: { 'data/events.json': EVENTS, 'data/events-add.json': ADD } } });
  try {
    const r = await runCheck(api.url, REPO_ROOT);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /≠ME: まだ公開したことの無いグループです/);
    assert.match(r.out, /≒JOY: まだ公開したことの無いグループです/);
    assert.doesNotMatch(r.out, /WARN.*(≠ME|≒JOY)/);
  } finally { await api.close(); }
});

test('グループ別: 公開した後は、3グループとも公開版と比べる。公開を止めている間も、衣装・メンバーの ID を守る', async () => {
  const same = await check3({});
  assert.equal(same.code, 0, same.out);
  assert.match(same.out, /≠ME: 公開版: マスター \d+ 件＋追加 \d+ 件・メンバー \d+ 名/);
  const stop = (/** @type {string} */ d) => put(d, 'js/groups.js', PUBLISHED3['js/groups.js'].replace('prefix:"nme-",published:true', 'prefix:"nme-",published:false'));
  const stopped = await check3({}, stop);
  assert.equal(stopped.code, 0, stopped.out);
  /** @type {[string, (d: string) => void, RegExp][]} */
  const cases = [
    ['衣装の削除', (d) => editList(d, `${NME}/events.json`, (l) => { l.pop(); }), /≠ME: 公開版との比較: 既存のイベントID「nme-\d+」が消えました/],
    ['停止中の衣装の削除', (d) => { stop(d); editList(d, `${NME}/events.json`, (l) => { l.pop(); }); }, /≠ME: 公開版との比較: 既存のイベントID/],
    ['メンバー ID の変更', (d) => editList(d, `${NME}/members.json`, (l) => { l[0].id = 'nme-x'; }), /≠ME: 公開版との比較: 公開済みのメンバーID「nme-ogi-hana」が消えました/],
    ['＝LOVE のメンバー ID', (d) => editList(d, 'data/members.json', (l) => { l.pop(); }), /ERROR 公開版との比較: 公開済みのメンバーID/],
    ['衣装名の入れ替わり', (d) => editList(d, `${NME}/events.json`, (l) => { l[3].work = '別の衣装'; }), /≠ME: 未公開の追加との比較: 「nme-004」（公開済み）の衣装名が/],
    ['since の削除', (d) => put(d, 'js/groups.js', PUBLISHED3['js/groups.js'].replaceAll('published:true,since:"1.02.00"', 'published:false')), /グループ「≠ME」の since（初めて公開した版）が変わりました（1\.02\.00 → なし）/],
    ['グループの削除', (d) => put(d, 'js/groups.js', PUBLISHED3['js/groups.js'].replace(/\),\n {4}Object\.freeze\(\{id:"nearly-equal-joy".*\n/, ')\n')), /公開版にあるグループ「≒JOY」（nearly-equal-joy）が、js\/groups\.js から消えました/],
  ];
  for (const [label, change, pattern] of cases) {
    const r = await check3({}, change);
    assert.equal(r.code, 1, `${label}: ${r.out}`);
    assert.match(r.out, pattern, label);
  }
});

test('グループ別: 公開版のファイルを取得できない・読めないときは止める（2）', async () => {
  for (const [file, body] of /** @type {[string, string | undefined][]} */ ([[`${NME}/events.json`, undefined], [`${NME}/events-add.json`, undefined], [`${NME}/members.json`, undefined], [`${NME}/members.json`, '{}'], ['js/groups.js', undefined], ['js/groups.js', 'x']])) {
    const r = await check3({ [file]: body });
    assert.equal(r.code, 2, `${file}: ${r.out}`);
  }
});

test('グループ別（R-21）: ≠ME の未公開の追加が、続けて追加したときに消えたら止める。取り下げの記録があれば通る', async () => {
  const file = `${NME}/events-add.json`;
  const range = { commits: [MID1], files: { [MID1]: { ...PUBLISHED3, [file]: addTo(PUBLISHED3[file], NEW) } } };
  const lost = await check3({}, undefined, range);
  assert.equal(lost.code, 1, lost.out);
  assert.match(lost.out, /≠ME: 未公開の追加との比較: まだ公開されていない追加「nme-pm-test-a」/);
  const kept = await check3({}, (d) => put(d, file, addTo(PUBLISHED3[file], NEW)), range);
  assert.equal(kept.code, 0, kept.out);
  const withdrawn = await check3({}, (d) => put(d, 'docs/data-corrections.json', JSON.stringify({ withdraw: [{ id: NEW.id, base: SHA_A, commit: MID1, reason: '試験で取り下げる', date: '2026-12-28' }], identity: [] })), range);
  assert.equal(withdrawn.code, 0, withdrawn.out);
  assert.match(withdrawn.out, /≠ME: 取り下げ記録により/);
});
