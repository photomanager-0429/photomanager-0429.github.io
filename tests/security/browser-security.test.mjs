// @ts-check
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, openApp, openMemberByName, openBackupPage, readSnapshot, writeSnapshot, waitReady, pollPage, keyOf } from '../helpers/app.mjs';
import { loadMasterData, positionIdsOf } from '../../scripts/lib/master-data.mjs';

/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
before(async () => { env = await launch(); });
after(async () => { await env.close(); });

const GA = /^https:\/\/(www\.googletagmanager\.com|www\.google-analytics\.com|[a-z0-9.-]*\.google-analytics\.com|[a-z0-9.-]*\.analytics\.google\.com)\//;
const PAYLOAD = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';
const EMPTY = { format: 1, revision: 1, countVersions: {}, countEpoch: 0, history: [], signNotesDone: true, preferences: {}, oshis: {}, notes: {}, counts: {}, signs: {}, wants: {} };

test('CSP の実効: ページ内のスクリプトから見て、インライン実行・eval・インラインハンドラが拒否される', async () => {
  // 注: page.evaluate は DevTools 経由で実行されるため eval 判定が CSP の対象外になる。
  // 実際のページスクリプトと同じ条件にするため、同一オリジン（script-src 'self' で許可）の外部ファイルとして試験コードを読ませる。
  env.server.override('/js/csp-probe.js', {
    status: 200,
    headers: { 'content-type': 'application/javascript' },
    body: `
      (() => {
        const result = { evalBlocked: false, functionBlocked: false, timeoutStringBlocked: false };
        try { eval('window.__eval = 1'); } catch { result.evalBlocked = true; }
        try { new Function('window.__fn = 1')(); } catch { result.functionBlocked = true; }
        try { setTimeout('window.__timeout = 1', 0); } catch { result.timeoutStringBlocked = true; }
        const inline = document.createElement('script');
        inline.textContent = 'window.__inline = 1';
        document.head.appendChild(inline);
        const img = document.createElement('img');
        img.setAttribute('onerror', 'window.__handler = 1');
        img.src = 'x:invalid';
        document.body.appendChild(img);
        window.__probe = result;
      })();`,
  });
  try {
    const s = await env.newSession();
    const { page } = await openApp(s);
    await page.evaluate(() => {
      window.__violations = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(e.violatedDirective));
      const probe = document.createElement('script');
      probe.src = '/js/csp-probe.js';
      document.head.appendChild(probe);
    });
    await pollPage(page, () => !!window.__probe, { message: '試験スクリプトが実行されなかった' });
    await page.waitForTimeout(500);
    const result = await page.evaluate(() => ({ probe: window.__probe, inline: window.__inline, handler: window.__handler, ev: window.__eval, fn: window.__fn, to: window.__timeout, violations: window.__violations }));
    assert.equal(result.inline, undefined, 'インラインスクリプトが実行された');
    assert.equal(result.handler, undefined, 'インラインハンドラが実行された');
    assert.equal(result.ev, undefined, 'eval が実行された');
    assert.equal(result.fn, undefined, 'new Function が実行された');
    assert.equal(result.to, undefined, '文字列の setTimeout が実行された');
    assert.equal(result.probe.evalBlocked, true);
    assert.equal(result.probe.functionBlocked, true);
    assert.ok(result.violations.includes('script-src-elem') || result.violations.includes('script-src'), `CSP 違反イベントが無い: ${result.violations}`);
  } finally {
    env.server.clearOverride('/js/csp-probe.js');
  }
});

test('外部通信: 主要画面を一通り操作しても、許可リスト外のホストへの通信を試みない', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  await page.locator('#openSettingsButton').click();
  for (const name of ['backup', 'memberImages']) await page.locator(`[data-settings-page="${name}"]`).click({ timeout: 3000 }).catch(() => {});
  await page.reload();
  await waitReady(page);
  await page.locator('#eventMatrixDashboardButton').click();
  await page.locator('#matrixEventSelect').waitFor();
  await page.waitForTimeout(1500);
  const unexpected = s.blocked.filter((u) => !GA.test(u));
  assert.deepEqual(unexpected, [], '許可リスト外の外部通信');
  const document = s.requests.filter((p) => !/^\/(?:$|index\.html|css\/|js\/|data\/|icons\/|manifest\.webmanifest|service-worker\.js)/.test(p));
  assert.deepEqual(document, [], '想定外のパスへのリクエスト');
});

test('XSS: events-add.json の悪意ある値を画面に出しても、実行・要素注入されない', async () => {
  const s = await env.newSession();
  env.server.override('/data/events-add.json', {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ events: [
      { id: '2099-xss-test', sort: 9999, category: '通常', period: `2099年 ${PAYLOAD}`, work: `XSS検証 ${PAYLOAD}`, officialName: `名前 ${PAYLOAD}`, officialUrl: `${'java'}script:window.__pwned=1`, addedDate: '2099-01-01' },
      { id: '2099-xss-pos', sort: 9998, category: '通常', period: '2099年', work: 'ポジション検証', positions: [{ id: 'yori', name: `<img src=x onerror="window.__pwned=1">` }] },
      { id: '2099-proto', sort: 9997, category: '通常', period: '2099年', work: 'プロト検証', '__proto__': { polluted: 1 }, 'constructor': { prototype: { polluted: 1 } } },
    ] }),
  });
  try {
    const { page, pageErrors } = await openApp(s);
    const data = loadMasterData(env.root);
    const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
    await openMemberByName(page, member.name);
    await page.waitForTimeout(1500);
    await page.locator('#searchInput').fill('2099');
    await page.waitForTimeout(800);
    const state = await page.evaluate(() => ({
      pwned: /** @type {any} */ (window).__pwned,
      polluted: /** @type {any} */ ({}).polluted,
      injectedImg: document.querySelectorAll('#eventList img[src="x"], #eventList script').length,
      cards: document.querySelectorAll('#eventList .event-card').length,
      links: [...document.querySelectorAll('a[href^="java' + 'script:"]')].length,
      text: (document.getElementById('eventList')?.innerText || '').slice(0, 400),
    }));
    assert.equal(state.pwned, undefined, 'ペイロードが実行された');
    assert.equal(state.polluted, undefined, 'Object.prototype が汚染された');
    assert.equal(state.injectedImg, 0, 'ペイロードから要素が生成された');
    assert.equal(state.links, 0, 'スクリプトURLのリンクが生成された');
    assert.deepEqual(pageErrors, []);
    // 悪意ある値は無害化されて表示されるか、行ごと無視されるかのどちらか（どちらも許容）。実際の挙動を記録する
    console.log(`  [観測] 悪意ある追加データ適用後の表示セット数(検索「2099」): ${state.cards} / 表示文字列: ${JSON.stringify(state.text.replace(/\s+/g, ' ').slice(0, 140))}`);
    assert.ok(state.cards >= 1, '検証用セットが1件も表示されず、テストが空振りしている可能性');
  } finally {
    env.server.clearOverride('/data/events-add.json');
  }
});

test('XSS: メモ・推し等のユーザー入力に HTML を保存しても、再表示で実行・要素注入されない', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  const data = loadMasterData(env.root);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const event = /** @type {NonNullable<typeof data.events[number]>} */ ([...data.events].reverse().find((e) => !(e.excludeMemberIds || []).includes(member.id)));
  // 保存領域に直接、HTML入りのメモを書く（画面の入力欄は経由せず、読み出し時の出力処理を検査する）
  await writeSnapshot(page, { ...EMPTY, notes: { [`${event.id}__${member.id}`]: PAYLOAD } });
  await page.reload();
  await waitReady(page);
  await openMemberByName(page, member.name);
  await page.waitForTimeout(1200);
  const card = page.locator(`#eventList .event-card[data-event-id="${event.id}"]`).first();
  await card.scrollIntoViewIfNeeded();
  await card.locator('.set-card-front, .set-card-top, :scope').first().click({ position: { x: 20, y: 10 } }).catch(() => {});
  await page.waitForTimeout(800);
  const state = await page.evaluate(() => ({
    pwned: /** @type {any} */ (window).__pwned,
    imgs: document.querySelectorAll('#eventList img[src="x"], #eventList script, #managerScreen img[src="x"]').length,
  }));
  assert.equal(state.pwned, undefined);
  assert.equal(state.imgs, 0);
});

test('バックアップの容量制限: 上限を超える件数は拒否し、既存データを変えない', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  const data = loadMasterData(env.root);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const event = /** @type {NonNullable<typeof data.events[number]>} */ (data.events[data.events.length - 1]);
  const key = keyOf(event.id, member.id, 'yori');
  await writeSnapshot(page, { ...EMPTY, counts: { [key]: 3 } });
  await page.reload();
  await waitReady(page);
  await openBackupPage(page);
  /** @type {Record<string, number>} */ const counts = {};
  // アプリの上限: メンバー数 × 全セットのポジション総数 + 3000（js/app.js の backupEntryLimit）
  const everyEvent = [...data.events, ...data.additions];
  const limit = data.members.length * everyEvent.reduce((sum, e) => sum + positionIdsOf(e, data.positions).length, 0) + 3000;
  for (let i = 0; i <= limit; i++) counts[`unknown-event-${i}__${member.id}__yori`] = 1; // 上限+1件
  const body = JSON.stringify({ app: 'equal-love-photo-manager', backupVersion: 2, schemaVersion: 2, exportedAt: '2026-01-01T00:00:00.000Z', data: { counts, signs: {}, wants: {}, notes: {} } });
  assert.ok(body.length < 5 * 1024 * 1024, 'テストデータが5MB制限に先に掛かってしまう');
  await page.locator('#importBackupInput').setInputFiles({ name: 'big.json', mimeType: 'application/json', buffer: Buffer.from(body) });
  await pollPage(page, () => (document.getElementById('backupMessage')?.textContent || '').length > 0);
  const text = await page.locator('#backupMessage').innerText();
  assert.match(text, /多すぎます|中止/);
  assert.equal(await page.locator('#restoreBackupButton').count(), 0);
  assert.equal((await readSnapshot(page)).counts[key], 3);
});

test('キャッシュ管理: 許可外のレスポンス（HTML・エラー・未知のパス）は Service Worker にキャッシュされない', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  await pollPage(page, async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated', { timeout: 15000 });
  await page.reload();
  await waitReady(page);
  await pollPage(page, () => !!navigator.serviceWorker.controller, { timeout: 10000 });

  // 1) events-add.json が HTML として返ってきた場合
  env.server.override('/data/events-add.json', { status: 200, headers: { 'content-type': 'text/html' }, body: '<html>injected</html>' });
  await page.evaluate(() => fetch('/data/events-add.json?x=1').then((r) => r.text()).catch(() => ''));
  await page.evaluate(() => fetch('/data/events-add.json').then((r) => r.text()).catch(() => ''));
  // 2) 500 エラー
  env.server.override('/data/events-add.json', { status: 500, headers: { 'content-type': 'application/json' }, body: '{"error":1}' });
  await page.evaluate(() => fetch('/data/events-add.json').then((r) => r.text()).catch(() => ''));
  // 3) 許可リストに無いパス
  await page.evaluate(() => fetch('/css/not-in-allowlist.css').then((r) => r.text()).catch(() => ''));
  await page.evaluate(() => fetch('/js/rules.js?v=9.9.9').then((r) => r.text()).catch(() => ''));
  await page.waitForTimeout(500);
  env.server.clearOverride('/data/events-add.json');
  const cached = await page.evaluate(async () => {
    /** @type {{url: string, type: string, body: string}[]} */ const out = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const response = await cache.match(request);
        out.push({ url: request.url, type: response?.headers.get('content-type') || '', body: (await response?.clone().text() || '').slice(0, 60) });
      }
    }
    return out;
  });
  assert.ok(cached.length > 0);
  assert.ok(!cached.some((c) => /injected|"error":1/.test(c.body)), `不正な内容がキャッシュされた: ${JSON.stringify(cached.filter((c) => /injected|"error"/.test(c.body)))}`);
  assert.ok(!cached.some((c) => /not-in-allowlist|v=9\.9\.9/.test(c.url)), '許可リスト外のURLがキャッシュされた');
  assert.ok(cached.every((c) => new URL(c.url).origin === env.server.origin), '同一オリジン以外がキャッシュされた');
});

/**
 * members.json を差し替えて表示を観測する共通処理。
 * @param {Record<string, string>} override 先頭メンバーの上書きフィールド
 */
async function observeMembersJson(override) {
  const data = loadMasterData(env.root);
  const members = data.members.map((m, i) => (i === 0 ? { ...m, ...override } : m));
  /** @param {unknown} list */
  const serve = (list) => env.server.override('/data/members.json', { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(list) });
  try {
    // 対照: 無加工のデータを同じ経路（override）で配信すると通常どおり起動する（経路・形式が正しいことの確認）
    serve(data.members);
    const control = await openApp(await env.newSession());
    assert.equal(await control.page.evaluate(() => !!document.getElementById('eventMatrixDashboardButton')?.onclick), true, '対照が起動しない');
    serve(members);
    const s = await env.newSession();
    const { page, pageErrors } = await openApp(s, { wait: false });
    await page.waitForTimeout(2500);
    await page.locator('#openMemberSelectorButton').click({ timeout: 3000 });
    await page.waitForTimeout(800);
    const state = await page.evaluate(() => ({
      pwned: /** @type {any} */ (window).__pwned,
      injected: document.querySelectorAll('#memberGrid img[src="x"], #memberGrid script, #graduatedMemberGrid img[src="x"]').length,
      text: (document.getElementById('memberGrid')?.innerText || '').replace(/\s+/g, ' ').slice(0, 100),
    }));
    return { ...state, pageErrors };
  } finally {
    env.server.clearOverride('/data/members.json');
  }
}

test('XSS: members.json の名前に HTML があっても、文字として表示され実行されない', async () => {
  const state = await observeMembersJson({ name: `名前${PAYLOAD}` });
  assert.equal(state.pwned, undefined, 'ペイロードが実行された');
  assert.equal(state.injected, 0, '名前からタグが生成された');
  assert.match(state.text, /名前<img src=x/, '名前が文字として表示されていない（空振りの可能性）');
});

test('XSS: members.json の emoji に HTML があっても、スクリプトは実行されない（CSP が最後の防御）', async () => {
  const state = await observeMembersJson({ emoji: '<img src=x onerror="window.__pwned=1">' });
  console.log(`  [観測] emoji に <img> を入れた場合: 要素生成=${state.injected}件, 実行=${state.pwned === undefined ? 'なし' : 'あり'}`);
  assert.equal(state.pwned, undefined, 'ペイロードが実行された（CSP の script-src-attr が効いていない）');
});

// 既知の問題 KI-004: members.json の emoji が HTML エスケープされずに挿入される。実行は CSP が阻止するが、要素は生成される。
// データは開発者が管理するため悪用経路は限定的。Phase 0 は実行コードを変更しないため todo として記録（修正は次フェーズ）。
test('XSS: members.json の emoji から要素が生成されない', { todo: '既知の問題 KI-004（次フェーズで修正）' }, async () => {
  const state = await observeMembersJson({ emoji: '<img src=x onerror="window.__pwned=1">' });
  assert.equal(state.injected, 0, 'emoji の HTML がそのまま要素になった');
});
