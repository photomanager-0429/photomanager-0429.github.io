// @ts-check
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, openApp, openMemberByName, openBackupPage, readSnapshot, writeSnapshot, waitReady, waitTop, pollPage, keyOf } from '../helpers/app.mjs';
import { loadMasterData, positionIdsOf } from '../../scripts/lib/master-data.mjs';

/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
before(async () => { env = await launch(); });
after(async () => { await env.close(); });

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

test('外部通信: 主要画面を一通り操作しても、外部のホストへの通信を1件も試みない', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  await page.locator('#openSettingsButton').click();
  for (const name of ['backup', 'memberImages']) await page.locator(`[data-settings-page="${name}"]`).click({ timeout: 3000 }).catch(() => {});
  await page.reload();
  await waitReady(page);
  await page.locator('#eventMatrixDashboardButton').click();
  await page.locator('#matrixEventSelect').waitFor();
  await page.waitForTimeout(1500);
  assert.deepEqual(s.blocked, [], '外部通信の試行がある');
  const document = s.requests.filter((p) => !/^\/(?:$|index\.html|css\/|js\/|data\/|icons\/|fonts\/zen-maru-gothic-[57]00\.woff2$|manifest\.webmanifest|service-worker\.js)/.test(p));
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
    await page.locator('#openCollectionSearchButton').click();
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
    await page.locator('#quickInputDashboardButton').click({ timeout: 3000 }); // 「メンバーを選ぶ」の画面。ホームのカードも一緒に確かめる
    await page.waitForTimeout(800);
    const state = await page.evaluate(() => ({
      pwned: /** @type {any} */ (window).__pwned,
      injected: document.querySelectorAll('#memberGrid img[src="x"], #memberGrid script, #graduatedMemberGrid img[src="x"], #homeMemberList img[src="x"], #homeMemberList script, #homeGraduatedList img[src="x"]').length,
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

test('XSS（KI-004）: members.json の emoji・名前に HTML があっても、どの画面でも要素が生成されず、文字として表示される', async () => {
  const data = loadMasterData(env.root);
  const evil = '<img src=x class="pm-injected">';
  const first = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const graduated = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status !== 'active'));
  const members = data.members.map((m) => (m.id === first.id || m.id === graduated.id ? { ...m, name: `${m.name}${evil}`, emoji: evil } : m));
  env.server.override('/data/members.json', { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(members) });
  try {
    const { page, pageErrors } = await openApp(await env.newSession());
    /** 画面の中に、差し込んだ HTML から生成された要素が無いこと（文字として出ていれば seen が true）。 @param {string} where */
    const check = async (where) => {
      await page.waitForTimeout(300);
      const r = await page.evaluate(() => ({ injected: document.querySelectorAll('.pm-injected').length, seen: document.body.innerText.includes('pm-injected') || [...document.querySelectorAll('option')].some((o) => (o.textContent || '').includes('pm-injected')) }));
      assert.equal(r.injected, 0, `${where}: HTML がそのまま要素になった`);
      assert.equal(r.seen, true, `${where}: 文字として表示されていない（空振りの可能性）`);
    };
    const home = async () => { await page.reload(); await waitReady(page); };
    await check('ホームのメンバー'); await page.locator('#quickInputDashboardButton').click(); await check('メンバー選択'); await page.keyboard.press('Escape');
    await page.locator('#homeMemberList > *', { hasText: first.name }).first().click(); await check('メンバーの一覧');
    await page.locator('nav [data-page="stats"], [data-page="stats"]').first().click(); await check('統計（1人）');
    await home(); await page.locator('#allMembersDashboardButton').click(); await page.waitForTimeout(500);
    // 全メンバー表示の開いた中（メンバーごとの行）
    await page.locator('#eventList .event-card').first().locator('button, summary').filter({ hasText: /人分/ }).first().click(); await check('全メンバー表示');
    await home(); await page.locator('#quickInputDashboardButton').click(); await page.locator('#memberGrid > *', { hasText: first.name }).first().click();
    await page.locator('#quickPage .mode-page-head').waitFor(); await check('クイック入力');
    assert.match(await page.locator('#quickPage .mode-page-head').innerText(), /pm-injected.*pm-injected/s, 'クイック入力の見出しに、絵文字と名前が文字として出ていない');
    await home(); await page.locator('#eventMatrixDashboardButton').click(); await check('イベント表');
    await home(); await page.locator('[data-home-page="missing"]').click(); await check('未所持一覧');
    await page.locator('[data-open-filter="missing"]').first().click(); await page.locator('#sheetMissingMember').waitFor(); await check('未所持一覧の絞り込み');
    /** 選択肢に、現役・卒業の2人の絵文字と名前が、文字として出ていること @param {string} selector @param {number} [selects] 選択欄の数 */
    const options = async (selector, selects = 1) => assert.equal(await page.locator(`${selector} option`).evaluateAll((els) => els.filter((el) => ((el.textContent || '').match(/<img src=x class="pm-injected">/g) || []).length === 2).length), 2 * selects, `${selector}: 選択肢の文字が欠けている`);
    await options('#sheetMissingMember');
    await home(); await page.locator('[data-home-page="stats"]').click(); await check('統計');
    await home(); await page.locator('[data-home-page="enclosed"]').click();
    await page.locator('#enclosedAddButton').click(); await page.waitForTimeout(300); await check('封入生写真');
    await options('select:has(optgroup[label="卒業メンバー"]):visible', 2); // 一覧の絞り込みと、記録の編集欄
    await home(); await page.locator('#openSettingsButton').click(); await page.locator('[data-settings-page="memberImages"]').click(); await check('メンバー画像設定');
    await home(); await page.locator('#openSettingsButton').click(); await page.locator('[data-settings-page="oshi"]').click(); await check('推し設定');
    await page.locator(`.oshi-rank-select[data-member="${first.id}"]`).selectOption('favorite'); await page.waitForTimeout(500);
    assert.equal(await page.locator('.oshi-focus-card').count(), 1, '推しのカードが出ていない（空振り）'); await check('推し設定（推しのカード）');
    await home(); await check('TOP の推しの近道');
    assert.deepEqual(pageErrors, []);
  } finally {
    env.server.clearOverride('/data/members.json');
  }
});

test('XSS（R-02）: マスターデータ・設定・端末の保存データの、文字でない項目（色・種類・件数・履歴）に HTML があっても、どの画面でも要素が生成されない', async () => {
  const data = loadMasterData(env.root);
  const evil = `"'><img src=x class="pm-injected">`;
  const first = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const json = { 'content-type': 'application/json' };
  const colors = ['accent', 'accent2', 'accent3', 'soft', 'soft2', 'soft3'];
  const members = data.members.map((m) => (m.id === first.id ? { ...m, ...Object.fromEntries(colors.map((c) => [c, `#abcdef${evil}`])) } : m));
  env.server.override('/data/members.json', { status: 200, headers: json, body: JSON.stringify(members) });
  env.server.override('/data/positions.json', { status: 200, headers: json, body: JSON.stringify([...data.positions, { id: `x${evil}`, name: `種類${evil}` }]) });
  const config = JSON.parse(await (await fetch(`${env.server.origin}/data/config.json`)).text());
  env.server.override('/data/config.json', { status: 200, headers: json, body: JSON.stringify({ ...config, version: `1${evil}`, dataUpdatedAt: `2026${evil}`, appName: evil, maxAutoBackups: evil }) });
  try {
    const { page } = await openApp(await env.newSession());
    const history = [{ app: 'equal-love-photo-manager', backupVersion: 2, schemaVersion: evil, exportedAt: '2026-01-01T00:00:00.000Z', reason: evil, data: { counts: { length: evil } } }];
    await writeSnapshot(page, { ...EMPTY, revision: 5, oshis: { [first.id]: 'favorite' }, history, notes: { [`x${evil}`]: evil }, counts: { [`x${evil}`]: evil } });
    let screens = 0;
    /** @param {string} where */
    const check = async (where) => {
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => document.querySelectorAll('.pm-injected').length), 0, `${where}: HTML がそのまま要素になった`);
      screens++;
    };
    const home = async () => { await page.reload(); await waitReady(page); };
    /** @param {string} name */
    const settings = async (name) => { await home(); await page.locator('#openSettingsButton').click(); await page.locator(`[data-settings-page="${name}"]`).click(); await check(name); };
    await home(); await check('TOP');
    await openMemberByName(page, first.name); await check('メンバーの一覧');
    await page.locator('nav [data-page="stats"]').click(); await check('統計（1人）');
    await home(); await page.locator('[data-home-page="missing"]').click(); await check('未所持一覧');
    assert.equal(await page.locator('.missing-pill', { hasText: 'pm-injected' }).count() > 0, true, '種類の名前が、文字として出ていない（空振り）');
    await page.locator('[data-open-filter="missing"]').click(); await page.locator('#sheetPosition').waitFor(); await check('未所持一覧の絞り込み');
    await home(); await page.locator('#eventMatrixDashboardButton').click(); await check('イベント表');
    for (const name of ['oshi', 'memberImages', 'backup', 'about']) await settings(name);
    assert.equal(screens, 10);
  } finally {
    for (const name of ['members', 'positions', 'config']) env.server.clearOverride(`/data/${name}.json`);
  }
});

test('起動できなかった時の画面: 原因の文字に HTML があっても、文字として表示される', async () => {
  const script = '/js/storage.js';
  const original = await (await fetch(`${env.server.origin}${script}`)).text();
  env.server.override(script, { status: 200, headers: { 'content-type': 'application/javascript' }, body: `${original}\n;window.PhotoStorage={LEGACY:{},createStore(){throw new Error('<img src=x class="pm-injected">')}};` });
  try {
    const s = await env.newSession();
    const { page } = await openApp(s, { wait: false });
    await page.locator('.fatal-error').waitFor();
    assert.equal(await page.locator('.fatal-error code').evaluate((el) => el.textContent), '<img src=x class="pm-injected">');
    assert.equal(await page.locator('.pm-injected').count(), 0);
  } finally {
    env.server.clearOverride(script);
  }
});

test('XSS（形式3）: 復元したメモ・表示設定・作成元の版・履歴の理由に HTML があっても、どの画面でも要素が生成されず、実行されない', async () => {
  const s = await env.newSession({ serviceWorkers: 'block' });
  const { page, pageErrors } = await openApp(s);
  const bad = '"><img src=x onerror="window.__probe=1"><script>window.__probe=1</script>';
  await page.evaluate(() => { window.__probe = 0; });
  const part = (/** @type {string} */ p) => ({ dataVersion: bad, signNotesDone: true, data: { counts: { [`${p}2026-09-01__${p}emiri__yori`]: 2 }, signs: {}, wants: {}, oshis: { [`${p}emiri`]: 'favorite' }, notes: { [`${p}2026-09-01__${p}emiri`]: bad }, preferences: { memberId: bad, search: bad, category: bad, yearFilter: bad, ownership: bad, sort: bad, quickOrder: bad, quickEventId: bad, matrixSearch: bad, oshiOnly: bad } } });
  const file = { app: 'equal-love-photo-manager', backupVersion: 3, schemaVersion: 3, reason: bad, exportedAt: '2026-12-01T00:00:00.000Z', sourceVersion: bad, groups: { 'equal-love': part(''), 'not-equal-me': part('nme-') } };
  const clean = async (/** @type {string} */ where) => {
    await page.waitForTimeout(400);
    assert.deepEqual(await page.evaluate(() => [window.__probe || 0, document.querySelectorAll('img[src="x"],body script:not([src])').length]), [0, 0], where);
  };
  await page.locator('#openSettingsButton').click(); await page.locator('[data-settings-page="backup"]').click();
  await page.locator('#importBackupInput').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
  await page.locator('#restoreBackupButton').waitFor(); await clean('復元の確認');
  await Promise.all([page.waitForEvent('load'), page.locator('#restoreBackupButton').click()]); await waitReady(page); await clean('TOP');
  for (const open of ['[data-home-page="missing"]', '[data-home-page="stats"]', '#eventMatrixDashboardButton', '#quickInputDashboardButton', '#allMembersDashboardButton']) { await page.locator(open).click(); await clean(open); await page.reload(); await waitReady(page); }
  await page.locator('#openSettingsButton').click(); await page.locator('[data-settings-page="backup"]').click(); await page.locator('[data-scope-group="not-equal-me"]').waitFor(); await clean('バックアップ');
  // ≠ME の画面と、3グループを選ぶトップでも同じ
  await page.goto(`${s.origin}/?group=not-equal-me`); await waitReady(page); await clean('≠ME の TOP');
  for (const open of ['[data-home-page="missing"]', '[data-home-page="stats"]', '#eventMatrixDashboardButton', '#quickInputDashboardButton', '#allMembersDashboardButton']) { await page.locator(open).click(); await clean(`≠ME ${open}`); await page.reload(); await waitReady(page); }
  await page.goto(`${s.origin}/?group=%22%3E%3Cimg%20src%3Dx%20onerror%3D%22window.__probe%3D1%22%3E#backup`); await waitTop(page); await clean('トップ');
  assert.deepEqual(pageErrors, []);
});
