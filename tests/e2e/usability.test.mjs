// @ts-check
/**
 * Ver1.03.00（第3回）：操作性と速さ。
 *  - 「戻る」で1つ前の画面へ戻る（絞り込み・スクロールの位置も）。グループの外へは出ない
 *  - 下から出る画面を、指の速さに合わせて閉じる。画面は縦だけに動き、拡大は残す
 *  - 追加データの通信を待たずに開き、新しい分は、次に画面を移る時に入れ替える。壊れた応答で前回の内容を失わない
 *  - 未所持一覧をメンバーごとに開け閉めする
 *  - 文字の読みやすさ（全メンバーの色・白と黒）
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, openApp, openBackupPage, readSnapshot, waitReady, pollPage, HOME } from '../helpers/app.mjs';
import { resolveRoot } from '../../scripts/lib/paths.mjs';

/** @typedef {import('playwright').Page} Page */
/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
before(async () => { env = await launch(); });
after(async () => { await env.close(); });

/** @param {Page} page */
const where = (page) => page.evaluate(() => [document.getElementById('homeScreen')?.classList.contains('hidden') ? `${document.getElementById('memberTitle')?.textContent}｜${document.getElementById('memberSub')?.textContent}` : 'ホーム', history.state?.depth || 0]);
/** 今いる画面が決まったものになるまで待つ @param {Page} page @param {RegExp} name @param {number} depth */
async function at(page, name, depth) {
  const start = Date.now(); let now = await where(page);
  while (Date.now() - start < 4000 && !(name.test(String(now[0])) && now[1] === depth)) { await page.waitForTimeout(50); now = await where(page); }
  assert.match(String(now[0]), name); assert.equal(now[1], depth);
}
const nav = (/** @type {Page} */ page, /** @type {string} */ to) => page.locator(`.bottom-nav [data-page="${to}"]`).click();
const member = (/** @type {Page} */ page, /** @type {number} */ i) => page.locator('#homeMemberList > *, #homeGraduatedList > *').nth(i).click();

test('戻る: 1つ前の画面へ戻り、絞り込みとスクロールの位置も元に戻る。進むでもう一度開ける', async () => {
  const s = await env.newSession();
  const { page, pageErrors } = await openApp(s);
  await member(page, 0); await page.locator('[data-ownership="none"]').click();
  await page.evaluate(() => window.scrollTo(0, 1500)); await page.waitForTimeout(250);
  const left = await page.evaluate(() => window.scrollY); // 離れる直前の位置（落ちた時に、覚える側か戻す側かを見分ける）
  await nav(page, 'stats'); await nav(page, 'missing'); await at(page, /未所持一覧/, 3);
  await page.goBack(); await at(page, /統計/, 2);
  await page.locator('#backButton').click(); await at(page, /大谷映美里｜生写真/, 1);
  assert.equal(await page.locator('[data-ownership="none"]').getAttribute('aria-pressed'), 'true');
  const back = await pollPage(page, () => Math.abs(window.scrollY - 1500) < 5).catch(() => false);
  assert.ok(back, `スクロールの位置が戻らない: ${JSON.stringify({ left, now: await page.evaluate(() => [window.scrollY, document.documentElement.scrollHeight]) })}`);
  await page.goBack(); await at(page, /ホーム/, 0);
  await page.goForward(); await at(page, /大谷映美里｜生写真/, 1);
  assert.deepEqual(pageErrors, []);
});

test('戻る: 前の画面をスクロールした直後に素早く戻っても、戻った先の位置を失わない（R-39）', async () => {
  const { page } = await openApp(await env.newSession());
  await member(page, 0); await page.waitForTimeout(300); await page.evaluate(() => window.scrollTo(0, 1500)); await page.waitForTimeout(300);
  await nav(page, 'stats'); await page.waitForTimeout(300);
  // 位置を戻す処理（描画の2コマ後）が遅れる端末を再現する。その間に、前の画面のスクロールの保存（0.16秒後）が届く
  await page.evaluate(() => { const raf = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (cb) => { setTimeout(() => raf(cb), 250); return 0; }; window.scrollTo(0, 300); });
  await page.waitForTimeout(40); await page.evaluate(() => /** @type {HTMLElement} */ (document.getElementById('backButton')).click());
  await at(page, /大谷映美里｜生写真/, 1); await page.waitForTimeout(900);
  assert.equal(await page.evaluate(() => window.scrollY), 1500);
});

test('戻る: 別のメンバーへ移った後に戻ると、前のメンバーとその絞り込みになる', async () => {
  const { page } = await openApp(await env.newSession());
  await member(page, 0); await page.locator('[data-ownership="none"]').click();
  await page.locator('#quickMemberSwitchButton').click(); await page.locator('#memberGrid > *').nth(1).click(); await at(page, /大場花菜/, 2);
  assert.equal(await page.locator('[data-ownership="none"]').getAttribute('aria-pressed'), 'false');
  await page.goBack(); await at(page, /大谷映美里/, 1);
  assert.equal(await page.locator('[data-ownership="none"]').getAttribute('aria-pressed'), 'true');
});

test('戻る: ホームのボタンは一度に戻る。← を続けて2回押しても、途中で読み込み直しても、グループの外へ出ない', async () => {
  const { page } = await openApp(await env.newSession());
  await member(page, 1); await nav(page, 'stats'); await nav(page, 'missing'); await nav(page, 'home'); await at(page, /ホーム/, 0);
  await member(page, 2); await at(page, /./, 1);
  await page.evaluate(() => { const b = /** @type {HTMLElement} */ (document.getElementById('backButton')); b.click(); b.click(); });
  await page.waitForTimeout(500); await at(page, /ホーム/, 0); assert.match(page.url(), /group=equal-love/);
  await member(page, 1); await nav(page, 'stats'); await at(page, /統計/, 2);
  await page.reload(); await waitReady(page); await at(page, /ホーム/, 0);
  await member(page, 3); await at(page, /齋藤樹愛羅/, 1); await page.goBack(); await at(page, /ホーム/, 0); assert.match(page.url(), /group=equal-love/);
});

test('戻る: 下から出た画面を開いている時は、それだけを閉じて、今の画面に残る', async () => {
  const { page } = await openApp(await env.newSession());
  await member(page, 1); await page.locator('#openCollectionFilterButton').click(); await page.locator('#sheetSort').waitFor(); await page.goBack();
  await at(page, /大場花菜/, 1); assert.equal(await page.locator('#filterSheetOverlay').isVisible(), false);
});

test('履歴に書くのは画面の種類と絞り込みだけ（枚数・メモなどの記録を入れない）', async () => {
  const { page } = await openApp(await env.newSession());
  await member(page, 0); await page.locator('#eventList .plus').first().click(); await nav(page, 'stats');
  const state = await page.evaluate(() => history.state);
  assert.deepEqual(Object.keys(state).sort(), ['depth', 'key', 'photoManagerScreen', 'view']);
  assert.deepEqual(Object.keys(state.view).sort(), ['category', 'memberId', 'missingMemberId', 'mode', 'newFilter', 'oshiOnly', 'ownership', 'page', 'pageMemberId', 'search', 'sort', 'yearFilter']);
});

test('グループの切り替え: ホームの上の名前から、選ぶ画面を通らずに移れる', async () => {
  const { page } = await openApp(await env.newSession());
  for (const [name, id] of [['≠ME', 'not-equal-me'], ['≒JOY', 'nearly-equal-joy'], ['＝LOVE', 'equal-love']]) {
    await page.locator('#groupTabs a', { hasText: name }).click(); await page.waitForURL(new RegExp(`group=${id}`)); await waitReady(page);
    assert.equal(await page.locator('#groupTabs a[aria-current]').textContent(), name); assert.equal(await page.locator('#homeGroupName').textContent(), name);
  }
});

/** 指で縦に動かす。時刻はブラウザの中で測られるので、送る側では待ちを挟むだけ @param {import('playwright').CDPSession} cdp @param {number} x @param {number} from @param {number[]} offsets @param {number} gap */
async function drag(cdp, x, from, offsets, gap) {
  const send = (/** @type {'touchStart'|'touchMove'|'touchEnd'} */ type, /** @type {number|null} */ y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === null ? [] : [{ x, y }] });
  const all = [send('touchStart', from)];
  for (const d of offsets) { await new Promise((r) => setTimeout(r, gap)); all.push(send('touchMove', from + d)); }
  await new Promise((r) => setTimeout(r, 8)); all.push(send('touchEnd', null)); await Promise.all(all);
}

test('下から出る画面: 速く払うと短くても閉じ、ゆっくり少しなら戻り、長く下げると閉じる。上へ戻して離すと閉じない', async () => {
  const s = await env.newSession(); const { page } = await openApp(s);
  const cdp = await s.context.newCDPSession(page); await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const sheet = page.locator('#settingsSheetOverlay .utility-sheet');
  const run = async (/** @type {number[]} */ offsets, /** @type {number} */ gap) => {
    await page.locator('#openSettingsButton').click(); await page.waitForTimeout(400);
    const y = await sheet.evaluate((e) => e.getBoundingClientRect().top + 12);
    await drag(cdp, 195, y, offsets, gap); await page.waitForTimeout(500);
    const open = await page.locator('#settingsSheetOverlay').isVisible();
    if (open) { assert.equal(await sheet.evaluate((e) => e.style.transform), '', '動かした跡が残った'); await page.keyboard.press('Escape'); }
    return open;
  };
  assert.equal(await run([18, 36, 54, 72, 90], 10), false, '速く払っても閉じない');
  assert.equal(await run([10, 20, 30, 40, 50, 50, 50], 60), true, '少し動かしただけで閉じた');
  assert.equal(await run([20, 50, 80, 110, 140, 170, 190, 190], 60), false, '長く下げても閉じない');
  assert.equal(await run([20, 80, 140, 180, 150, 110, 60, 20], 25), true, '戻して離したのに閉じた');
});

test('画面は縦だけに動く。拡大は残し、ぼかしの重ねは使わない', async () => {
  const s = await env.newSession(); const { page } = await openApp(s);
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).touchAction), 'pan-y pinch-zoom');
  // 端まで来た時に、画面の外が見えるまで引っ張れない
  assert.deepEqual(await page.evaluate(() => [document.documentElement, document.body].map((e) => getComputedStyle(e).overscrollBehaviorY)), ['none', 'none']);
  const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
  assert.doesNotMatch(String(viewport), /user-scalable|maximum-scale/);
  for (const to of ['collection', 'missing', 'stats', 'home']) { await nav(page, to); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0, to); }
  assert.doesNotMatch(fs.readFileSync(path.join(resolveRoot([]), 'css', 'style.css'), 'utf8'), /backdrop-filter:\s*blur/);
  assert.equal(await page.evaluate(() => { document.documentElement.classList.add('zoomed'); return getComputedStyle(document.documentElement).touchAction; }), 'auto');
});

test('追加データ: 通信が遅くても待たずに開き、新しい衣装は、見ている画面に割り込まず、次に画面を移る時に出す。壊れた応答では、前回の内容を残す', async () => {
  const s = await env.newSession(); const { page, pageErrors } = await openApp(s);
  await pollPage(page, async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated', { timeout: 20000 });
  await page.reload(); await waitReady(page); await pollPage(page, () => !!navigator.serviceWorker.controller);
  const original = fs.readFileSync(path.join(resolveRoot([]), 'data', 'events-add.json'), 'utf8');
  const more = JSON.parse(original); more.events.push({ id: 'pm-test-fresh', category: '通常', period: '2099.January', work: 'テスト用の衣装', sort: 999999, addedDate: '2099-01-01' });
  /** @type {{body: string, delay: number}} */ const answer = { body: JSON.stringify(more), delay: 1500 };
  let asked = 0;
  await s.context.route('**/data/events-add.json', async (route) => { asked++; const { body, delay } = answer; await new Promise((r) => setTimeout(r, delay)); await route.fulfill({ body, contentType: 'application/json' }).catch(() => {}); });
  const start = Date.now(); await page.goto(s.origin + HOME); await waitReady(page);
  assert.ok(Date.now() - start < 1400, `通信を待った（${Date.now() - start}ms）`);
  // 見ている一覧には割り込ませない（監査 A-M1）。知らせだけを出し、次に画面を移った時に入れ替える
  await member(page, 0); await page.evaluate(() => scrollTo(0, 1500)); await page.waitForTimeout(300);
  const under = () => page.evaluate(() => { const r = [...document.querySelectorAll('#eventList .plus')].map((e) => e.getBoundingClientRect()).find((q) => q.top > 250 && q.bottom < innerHeight - 120); const e = r && document.elementFromPoint(r.left + 9, r.top + 9)?.closest('[data-event-id]'); return [e?.getAttribute('data-event-id'), Math.round(r?.top || 0)]; });
  const before = await under(); await page.locator('#actionToast:not(.hidden)', { hasText: '新しい生写真セットが1件あります' }).waitFor({ timeout: 8000 });
  await page.waitForTimeout(400); assert.deepEqual(await under(), before, '見ている一覧がずれた'); assert.equal(await page.locator('[data-event-id="pm-test-fresh"]').count(), 0);
  await nav(page, 'collection'); assert.equal(await page.locator('[data-event-id="pm-test-fresh"]').count(), 1, '画面を移っても出ない');
  await page.waitForTimeout(500); assert.equal(await page.locator('[data-event-id="pm-test-fresh"]').evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; }), true, '案内のとおりに押しても、新しいセットが見えない');
  assert.match(String(await page.locator('#dataUpdateLabel').textContent()), /2099\/01\/01/);
  // 壊れた応答: 前回の内容（1件多いまま）で開き続ける
  for (const body of ['{ "events": [', '<html>メンテナンス中</html>', '{}', 'null', '{"message":"Not Found"}', '{"events":[{"id":"nme-2026-x","work":"別のグループ"}]}']) {
    Object.assign(answer, { body, delay: 0 }); const before = asked;
    await page.goto(s.origin + HOME); await waitReady(page); await page.waitForTimeout(500); assert.ok(asked > before, '裏で確かめていない');
    await page.goto(s.origin + HOME); await waitReady(page); await member(page, 0); assert.equal(await page.locator('[data-event-id="pm-test-fresh"]').count(), 1, `失われた: ${body}`);
    await nav(page, 'home');
  }
  assert.deepEqual(pageErrors, []);
});

test('未所持一覧: はじめは1人目だけ開き、名前の行で開け閉めできる。件数の合計は全員分', async () => {
  const { page } = await openApp(await env.newSession()); await nav(page, 'missing');
  const heads = page.locator('.missing-member-head');
  assert.deepEqual(await heads.evaluateAll((l) => l.map((h) => h.getAttribute('aria-expanded'))), ['true', ...Array(11).fill('false')]);
  await page.waitForTimeout(400); const first = await page.locator('.missing-event-item').count(); assert.ok(first > 200);
  const total = await heads.locator('span:last-of-type').allInnerTexts().then((l) => l.reduce((sum, t) => sum + Number(t.replace(/\D/g, '')), 0));
  assert.match(await page.locator('#missingSummary').innerText(), new RegExp(`12人・\\d+イベント・${total}種類`));
  await heads.nth(3).click(); await page.waitForTimeout(400); assert.equal(await heads.nth(3).getAttribute('aria-expanded'), 'true'); assert.ok(await page.locator('.missing-event-item').count() > first);
  await heads.nth(0).click(); assert.equal(await heads.nth(0).getAttribute('aria-expanded'), 'false');
  await nav(page, 'stats'); await page.goBack(); await at(page, /未所持/, 1); assert.deepEqual((await heads.evaluateAll((l) => l.map((h) => h.getAttribute('aria-expanded')))).slice(0, 4), ['false', 'false', 'false', 'true']);
  // 絞り込んで件数が少ない時は、まとめて開いておく
  await page.locator('#missingSearchInput').fill('初期制服'); await pollPage(page, () => document.querySelectorAll('.missing-event-item').length < 30);
  assert.ok((await heads.evaluateAll((l) => l.filter((h) => h.getAttribute('aria-expanded') === 'true'))).length > 3);
});

for (const theme of ['light', 'dark']) {
  test(`文字の読みやすさ（${theme === 'dark' ? '黒' : '白'}い背景）: 3グループの全メンバーで、見出し・ボタン・マスの文字と地の色の差が 4.5 以上`, async () => {
    for (const group of ['equal-love', 'not-equal-me', 'nearly-equal-joy']) {
      const s = await env.newSession(); const { page } = await openApp(s, { path: `/?group=${group}` });
      await page.evaluate((t) => localStorage.setItem('photo-manager-top-theme', t), theme); await page.reload(); await waitReady(page);
      const count = await page.locator('#homeMemberList > *, #homeGraduatedList > *').count();
      for (let i = 0; i < count; i++) {
        await member(page, i); await page.locator('#eventList .plus').first().click(); await pollPage(page, () => !!document.querySelector('.slot-cell.owned')); await page.waitForTimeout(350);
        const bad = await page.evaluate(() => {
          const pen = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d', { willReadFrequently: true }));
          const read = (/** @type {string} */ c) => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = c; pen.fillRect(0, 0, 1, 1); const d = pen.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
          const lum = (/** @type {number[]} */ c) => { const [r, g, b] = c.map((v) => { const n = v / 255; return n <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
          /** 文字の後ろに見える色（グラデーションは、使っている色を全部） @param {Element|null} e @returns {number[][]} */
          const behind = (e) => { for (let q = e; q; q = q.parentElement) { const cs = getComputedStyle(q); const list = cs.backgroundImage.includes('gradient') ? (cs.backgroundImage.match(/rgba?\([^)]*\)/g) || []) : [cs.backgroundColor]; const colors = list.map(read); if (colors.length && colors.every((c) => c[3] > 0.99)) return colors; } return [[255, 255, 255, 1]]; };
          const targets = ['#memberTitle', '#memberSub', '#compRateText', '#ownedTotal', '.ownership-chip.selected b', '.ownership-chip:not(.selected) b', '.year-divider b', '.year-divider i', '.event-card .work', '.event-card .period', '.set-status', '.slot-cell.owned .slot-label', '.slot-cell.owned .num', '.slot-cell:not(.owned) .num', '.slot-cell .plus', '.bottom-nav .active'];
          return targets.flatMap((sel) => { const e = document.querySelector(sel); if (!e) return [`${sel} が無い`]; const fg = lum(read(getComputedStyle(e).color)); const worst = Math.min(...behind(e).map((b) => { const l = lum(b); return (Math.max(fg, l) + 0.05) / (Math.min(fg, l) + 0.05); })); return worst < 4.5 ? [`${sel} ${worst.toFixed(2)}`] : []; });
        });
        assert.deepEqual(bad, [], await page.locator('#memberTitle').innerText()); await nav(page, 'home'); await at(page, /ホーム/, 0);
      }
      await s.context.close();
    }
  });
}

test('絵文字が2つのメンバーでも、丸い枠からはみ出さない（ホームの近道・統計・PCの左の列・取り消しの帯）', async () => {
  const s = await env.newSession(); const { page } = await openApp(s, { path: '/?group=not-equal-me' });
  const pair = await page.locator('#homeMemberList > *').evaluateAll((l) => l.findIndex((b) => /🦈/u.test(b.textContent || ''))); assert.ok(pair >= 0);
  /** 絵文字の幅が、丸い枠の中に収まるか（2つの絵文字の四隅ではなく、横幅と高さで見る） @param {string} selector */
  const fits = (selector) => page.locator(selector).first().evaluate((e) => { const range = document.createRange(); range.selectNodeContents(e); const r = range.getBoundingClientRect(), box = e.getBoundingClientRect(); return { pair: e.classList.contains('emoji-pair'), text: e.textContent, ok: r.width <= box.width * 0.94 && r.left >= box.left && r.right <= box.right, width: [r.width, box.width] }; });
  const check = async (/** @type {string} */ selector) => { const r = await fits(selector); assert.ok(r.pair && r.ok, `${selector}: ${JSON.stringify(r)}`); };
  await member(page, pair); await page.locator('#eventList .plus').first().click(); await page.locator('.undo-snack.open').waitFor(); await check('.undo-snack-mark');
  await nav(page, 'stats'); await check('.stats-member-avatar');
  await page.setViewportSize({ width: 1280, height: 800 }); await nav(page, 'collection'); await page.locator('.member-sidebar .member-pill-mark').first().waitFor(); await check('.member-sidebar .member-pill-mark.emoji-pair');
  await page.setViewportSize({ width: 390, height: 844 }); await nav(page, 'home'); await page.locator('#openSettingsButton').click(); await page.locator('[data-settings-page="oshi"]').click(); await check('.oshi-setting-avatar.emoji-pair');
  await nav(page, 'home'); await page.locator('.home-section-head [data-home-page="memberImages"]').click(); const preview = await page.locator('.member-image-setting-preview').first().evaluate((e) => [/** @type {HTMLElement} */ (e.firstElementChild).getBoundingClientRect().width, e.clientWidth]); assert.ok(preview[0] <= preview[1], `画像設定: ${preview}`);
  await page.locator('.oshi-rank-select').first().evaluate((e) => { const list = [...document.querySelectorAll('.oshi-rank-select')]; const t = /** @type {HTMLSelectElement} */ (list.find((x) => /** @type {HTMLElement} */ (x).dataset.member === 'nme-ogi-hana') || e); t.value = 'favorite'; t.dispatchEvent(new Event('change')); });
  await nav(page, 'home'); await page.locator('.home-shortcut-avatar').waitFor(); await check('.home-shortcut-avatar');
  // 肌の色つき・つなげた絵文字は、1つと数える
  await page.goto(s.origin + HOME); await waitReady(page); await page.setViewportSize({ width: 1280, height: 800 }); await nav(page, 'collection');
  assert.equal(await page.locator('.member-sidebar .member-pill-mark', { hasText: '👌🏻' }).evaluate((e) => e.classList.contains('emoji-pair')), false);
});

test('一覧の上: 並び順・カテゴリ・年代は1つのシートで選び、選んだ条件が印とボタンで見える（1つずつ外せる・まとめて戻せる）', async () => {
  const { page } = await openApp(await env.newSession()); await member(page, 1);
  const first = () => page.locator('#eventList .year-divider b').first().innerText(); const newest = await first(); const all = await page.locator('[data-ownership=""] small').innerText();
  const chips = () => page.locator('#collectionFilterChips .active-filter-chip').allInnerTexts();
  assert.equal(await page.locator('.active-filter-row').evaluate((e) => /** @type {HTMLElement} */ (e).offsetHeight), 0, '条件が無いのに、行が出ている');
  await page.locator('#openCollectionFilterButton').click();
  const label = await page.locator('#sheetCategory option[value="イベント"]').innerText(); const expected = (label.match(/（(\d+)セット）/) || [])[1];
  await page.locator('#sheetCategory').selectOption('イベント'); await page.locator('#sheetSort').selectOption('asc'); await page.locator('#applyFilterSheetButton').click();
  assert.deepEqual((await chips()).map((x) => x.replace(/\s*×$/, '')), ['イベント', '古い順']); assert.equal(await page.locator('#collectionFilterCount').innerText(), '2');
  assert.equal(await page.locator('[data-ownership=""] small').innerText(), expected); assert.notEqual(await first(), newest);
  await page.locator('[data-filter-key="sort"]').click(); assert.equal((await chips()).length, 1);
  await page.locator('#resetCollectionViewButton').click(); assert.deepEqual(await chips(), []); assert.equal(await page.locator('[data-ownership=""] small').innerText(), all); assert.equal(await first(), newest);
  await page.locator('#openCollectionFilterButton').click(); assert.equal(await page.locator('#sheetSort').inputValue(), 'desc'); assert.equal(await page.locator('#sheetCategory').inputValue(), '');
});

test('一覧の上: 検索欄は虫めがねで開け閉めする。閉じると検索も終わる（見えない検索が残らない）', async () => {
  const { page } = await openApp(await env.newSession()); await member(page, 1);
  const all = await page.locator('[data-ownership=""] small').innerText(); const button = page.locator('#openCollectionSearchButton');
  assert.equal(await page.locator('#searchInput').isVisible(), false); assert.equal(await button.getAttribute('aria-expanded'), 'false');
  await button.click(); assert.equal(await page.evaluate(() => document.activeElement?.id), 'searchInput'); assert.equal(await button.getAttribute('aria-expanded'), 'true');
  await page.keyboard.type('浴衣'); await page.locator('#resetCollectionViewButton:not(.is-idle)').waitFor(); assert.notEqual(await page.locator('[data-ownership=""] small').innerText(), all);
  await nav(page, 'stats'); assert.equal(await button.isVisible(), false); await page.goBack(); await at(page, /大場花菜/, 1);
  assert.equal(await page.locator('#searchInput').inputValue(), '浴衣'); assert.equal(await page.locator('#searchInput').isVisible(), true, '検索が効いているのに、検索欄が見えない');
  await button.click(); assert.equal(await page.locator('#searchInput').isVisible(), false); assert.equal(await page.locator('[data-ownership=""] small').innerText(), all);
});

test('下のメニューの「入力」: メンバーの画面からはそのメンバーで、ホームからはメンバーを選んで始まる', async () => {
  const { page } = await openApp(await env.newSession()); const input = page.locator('#quickInputDashboardButton');
  await input.click(); await page.locator('#memberSelectorOverlay:not(.hidden)').waitFor(); await page.locator('#memberGrid > *').nth(1).click(); await at(page, /大場花菜｜クイック入力/, 1);
  assert.equal(await input.getAttribute('aria-current'), 'page'); await nav(page, 'home'); await member(page, 0); await input.click(); await at(page, /大谷映美里｜クイック入力/, 2);
});

test('文字: 丸い文字のファイルが読めなくても使える。読めた時は、メンバー名とセット名の漢字がすべて入っている', async () => {
  const s = await env.newSession({ serviceWorkers: 'block' }); await s.context.route('**/*.woff2', (r) => r.abort());
  const { page } = await openApp(s); await member(page, 0); assert.ok(await page.locator('#eventList .event-card').count()); await s.context.close();
  for (const group of ['equal-love', 'not-equal-me', 'nearly-equal-joy']) {
    const { page: p } = await openApp(await env.newSession(), { path: `/?group=${group}` });
    const missing = await p.evaluate(async () => {
      await Promise.all([document.fonts.load('500 20px "Zen Maru PM"', '生'), document.fonts.load('700 20px "Zen Maru PM"', '生')]);
      const base = document.documentElement.dataset.group === 'equal-love' ? 'data' : `data/${document.documentElement.dataset.group}`;
      const text = await Promise.all(['members', 'events'].map((n) => fetch(`./${base}/${n}.json`).then((r) => r.text())));
      const pen = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d', { willReadFrequently: true })); pen.canvas.width = pen.canvas.height = 40;
      const draw = (/** @type {string} */ c, /** @type {string} */ font) => { pen.clearRect(0, 0, 40, 40); pen.font = font; pen.fillText(c, 4, 32); return pen.getImageData(0, 0, 40, 40).data.join(); };
      return [...new Set(text.join('').match(/[\u4e00-\u9fff]/g) || [])].filter((c) => draw(c, '700 30px "Zen Maru PM", serif') !== draw(c, '700 30px "Zen Maru PM", monospace') || draw(c, '700 30px "Zen Maru PM", serif') === draw(c, '700 30px serif'));
    });
    assert.deepEqual(missing, [], group);
  }
});

test('追加データ（監査 A-M2・A-L1）: 開いているセットが裏で取り下げられても、クイック入力・イベント表のセットは変わらない。応答が交互に変わっても、読み込みを繰り返さない', async () => {
  const original = JSON.parse(fs.readFileSync(path.join(resolveRoot([]), 'data', 'events-add.json'), 'utf8')), more = structuredClone(original);
  more.events.push({ id: 'pm-test-gone', category: '通常', period: '2099.January', work: '取り下げる衣装', sort: 999999, addedDate: '2099-01-01' });
  for (const where of ['quick', 'matrix']) {
    const s = await env.newSession(); let body = JSON.stringify(more), delay = 0, asked = 0;
    await s.context.route('**/data/events-add.json', async (route) => { asked++; const now = body; await new Promise((r) => setTimeout(r, delay)); await route.fulfill({ body: now, contentType: 'application/json' }).catch(() => {}); });
    const { page } = await openApp(s); await pollPage(page, async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated', { timeout: 20000 });
    await page.reload(); await waitReady(page); await pollPage(page, () => !!navigator.serviceWorker.controller); await page.reload(); await waitReady(page);
    body = JSON.stringify(original); delay = 2000; await page.goto(s.origin + HOME); await waitReady(page);
    const select = where === 'quick' ? '#quickEventSelect' : '#matrixEventSelect', plus = where === 'quick' ? '#quickPage .quick-stepper button:last-child' : '.matrix-plus';
    if (where === 'quick') { await member(page, 1); await page.locator('#quickInputDashboardButton').click(); } else await page.locator('#eventMatrixDashboardButton').click();
    await page.locator(select).selectOption('pm-test-gone'); await page.waitForTimeout(2600);
    assert.equal(await page.locator(select).inputValue(), 'pm-test-gone', '見ているセットが変わった'); await page.locator(plus).first().click(); await page.waitForTimeout(400);
    assert.deepEqual(Object.keys((await readSnapshot(page)).counts).map((k) => k.split('__')[0]), ['pm-test-gone'], '別のセットに入った');
    await nav(page, 'stats'); assert.match(await page.locator('#actionToast:not(.hidden)').innerText(), /開いていたセットは、一覧から外れました/);
    // 応答が毎回変わる
    let n = 0; delay = 0; await s.context.unroute('**/data/events-add.json'); await s.context.route('**/data/events-add.json', async (route) => { asked++; await route.fulfill({ body: JSON.stringify(n++ % 2 ? original : more), contentType: 'application/json' }).catch(() => {}); });
    asked = 0; await page.goto(s.origin + HOME); await waitReady(page); await page.waitForTimeout(2500); assert.ok(asked >= 1 && asked <= 5, `読み込みを繰り返した（${asked}回）`); await s.context.close();
  }
});

test('戻る（監査 A-L3）: たくさん画面を移った後でも、ホームへ戻れば「戻る」で古い画面が開かない', async () => {
  const { page } = await openApp(await env.newSession()); await member(page, 0); for (let i = 0; i < 32; i++) await nav(page, i % 2 ? 'collection' : 'stats');
  // 上限を超えた後も、「戻る」は1つずつ（監査 A2-M1）。別のメンバーの画面へ飛ばない
  for (const i of [2, 3]) { await page.locator('#quickMemberSwitchButton').click(); await page.locator('#memberGrid > *').nth(i).click(); await nav(page, 'stats'); }
  assert.ok(await page.evaluate(() => history.state.depth) <= 30); const seen = []; const title = () => page.evaluate(() => `${document.getElementById('memberTitle')?.textContent?.split(' ').pop()} ${[...document.querySelectorAll('.bottom-nav [aria-current]')].map((e) => e.getAttribute('data-page'))}`);
  for (let i = 0; i < 7; i++) { seen.push(await title()); await page.locator('#backButton').click(); await page.waitForTimeout(700); }
  assert.deepEqual(seen, ['齋藤樹愛羅 stats', '齋藤樹愛羅 collection', '音嶋莉沙 stats', '音嶋莉沙 collection', '大谷映美里 collection', '大谷映美里 stats', '大谷映美里 collection']);
  await nav(page, 'home'); await page.waitForTimeout(500); assert.equal(await page.evaluate(() => history.state?.photoManagerScreen ?? null), null, 'ホームの場所まで戻っていない'); assert.equal(await page.locator('#homeScreen').isVisible(), true);
});

test('復元（監査 A-L5）: 形式2のファイルでも、記録が空の時はもう一度確かめる。やめれば何も変わらない', async () => {
  const { page } = await openApp(await env.newSession()); await member(page, 0); await page.locator('#eventList .plus').first().click(); await page.waitForTimeout(400); const before = (await readSnapshot(page)).counts;
  await nav(page, 'home'); await openBackupPage(page); /** @type {string[]} */ const seen = [];
  page.removeAllListeners('dialog'); page.on('dialog', (d) => { seen.push(d.message()); void (/本当に続けますか/.test(d.message()) ? d.dismiss() : d.accept()); });
  await page.locator('#importBackupInput').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'equal-love-photo-manager', backupVersion: 2, schemaVersion: 2, exportedAt: '2026-01-01T00:00:00.000Z', data: { counts: {}, signs: {}, wants: {}, oshis: {}, notes: {} } })) });
  await page.locator('#restoreBackupButton').click(); await page.waitForTimeout(500); assert.ok(seen.some((m) => /＝LOVEは、ファイルの中の記録が空です/.test(m)), seen.join('|')); assert.deepEqual((await readSnapshot(page)).counts, before);
});

test('下から出る画面（監査 B-L2）: グループを選ぶトップの設定も、下へ払うと閉じる', async () => {
  const s = await env.newSession(); const { page } = await openApp(s, { path: '/', wait: false }); await page.locator('.group-card').first().waitFor();
  const cdp = await s.context.newCDPSession(page); await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await page.locator('#topSettingsButton').click(); await page.waitForTimeout(400); const y = await page.locator('#topSettingsOverlay .utility-sheet').evaluate((e) => e.getBoundingClientRect().top + 12);
  await drag(cdp, 195, y, [18, 36, 54, 72, 90], 10); await page.waitForTimeout(500); assert.equal(await page.locator('#topSettingsOverlay').isVisible(), false);
  await page.locator('#topSettingsButton').click(); assert.equal(await page.locator('#topSettingsOverlay .utility-sheet').evaluate((e) => e.style.transform), '', '動かした跡が残った');
});

test('戻る（監査 A3-L1）: 30画面を超えた後に、シートを「戻る」で閉じても・まとめて戻っても、その後の「戻る」は1つ前の画面', async () => {
  const { page } = await openApp(await env.newSession()); await member(page, 0); for (let i = 0; i < 30; i++) await nav(page, i % 2 ? 'collection' : 'stats');
  const title = () => page.evaluate(() => `${document.getElementById('memberTitle')?.textContent?.split(' ').pop()} ${[...document.querySelectorAll('.bottom-nav [aria-current]')].map((e) => e.getAttribute('data-page'))}`);
  await page.locator('#openCollectionFilterButton').click(); await page.goBack(); await page.waitForTimeout(300); assert.equal(await page.locator('#filterSheetOverlay').isVisible(), false); assert.equal(await title(), '大谷映美里 collection');
  await nav(page, 'missing'); await page.goBack(); await page.waitForTimeout(300); assert.equal(await title(), '大谷映美里 collection');
  // まとめて戻ってから、別のメンバーで、また上限まで進む
  await page.evaluate(() => history.go(-5)); await page.waitForTimeout(500);
  for (const i of [2, 3, 4, 5]) { await page.locator('#quickMemberSwitchButton').click(); await page.locator('#memberGrid > *').nth(i).click(); await nav(page, 'stats'); }
  const seen = []; for (let i = 0; i < 5; i++) { seen.push(await title()); await page.goBack(); await page.waitForTimeout(300); }
  assert.deepEqual(seen, ['髙松瞳 stats', '髙松瞳 collection', '佐々木舞香 stats', '佐々木舞香 collection', '齋藤樹愛羅 stats']);
});

test('ホームのシート: 「戻る」はシートだけを閉じる。× で閉じた後・そこから画面を開いた後の「戻る」に、余分な1回が残らない', async () => {
  const s = await env.newSession(); const { page } = await openApp(s, { path: '/', wait: false }); await page.locator('.group-card').first().click(); await waitReady(page);
  const open = () => page.locator('#settingsSheetOverlay').isVisible(), home = () => page.locator('#homeScreen').isVisible();
  await page.locator('#openSettingsButton').click(); assert.equal(await open(), true); await page.goBack(); await page.waitForTimeout(300); assert.deepEqual([await open(), await home()], [false, true]);
  // シートから画面を開く → 戻ると、ホーム（シートは出ない）
  await page.locator('#openSettingsButton').click(); await page.locator('#settingsSheetOverlay [data-settings-page="help"]').click(); await page.waitForTimeout(200); assert.equal(await page.locator('#helpPage').isVisible(), true);
  await page.goBack(); await page.waitForTimeout(300); assert.deepEqual([await open(), await home()], [false, true]); assert.equal(await page.evaluate(() => history.state), null, '目印が残り、「戻る」が1回余分に要る');
  // メンバーを選ぶ画面からも同じ
  await page.locator('#quickInputDashboardButton').click(); await page.locator('#memberGrid > *').first().click(); await at(page, /クイック入力/, 1); await page.goBack(); await page.waitForTimeout(300); assert.equal(await home(), true);
  // × で閉じた後に、すぐもう一度開く。それでも「戻る」はシートだけを閉じる
  for (let i = 0; i < 3; i++) { await page.locator('#openSettingsButton').click(); await page.locator('#closeSettingsSheetButton').click(); }
  await page.locator('#openSettingsButton').click(); await page.waitForTimeout(300); await page.goBack(); await page.waitForTimeout(300); assert.deepEqual([await open(), await home()], [false, true]);
  await page.locator('#openSettingsButton').click(); await page.locator('#closeSettingsSheetButton').click(); await page.waitForTimeout(400); assert.equal(await page.evaluate(() => history.state), null);
  await page.goBack(); await page.locator('#groupTop:not(.hidden)').waitFor();
});

test('シートとキーボード: 開くと場所が中へ移り、Tab で外へ出ず、閉じると元のボタンへ戻る（トップの設定も）', async () => {
  const s = await env.newSession(); const { page } = await openApp(s); const inside = (/** @type {string} */ q) => page.evaluate((sel) => !!document.activeElement?.closest(sel), q), id = () => page.evaluate(() => document.activeElement?.id);
  for (const [button, sheet] of [['#openSettingsButton', '#settingsSheetOverlay'], ['#quickInputDashboardButton', '#memberSelectorOverlay']]) {
    await page.locator(button).focus(); await page.keyboard.press('Enter'); assert.equal(await inside(sheet), true, sheet);
    for (const key of ['Tab', 'Shift+Tab', 'Shift+Tab', ...Array(16).fill('Tab')]) { await page.keyboard.press(key); assert.equal(await inside(sheet), true, `${sheet} ${key}`); }
    await page.keyboard.press('Escape'); assert.equal(`#${await id()}`, button); await page.waitForTimeout(300);
  }
  await page.goto(`${s.origin}/`); await page.locator('#topSettingsButton').click(); for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); assert.equal(await inside('#topSettingsOverlay'), true); }
});

test('復元: 枚数だけ・メモだけが空になるファイルでも、何が消えるかを知らせて、もう一度確かめる', async () => {
  const { page } = await openApp(await env.newSession()); await member(page, 0); await page.locator('#eventList .plus').first().click(); await page.waitForTimeout(400); const counts = (await readSnapshot(page)).counts, key = Object.keys(counts)[0].split('__');
  await nav(page, 'home'); await openBackupPage(page); /** @type {string[]} */ let seen = []; page.removeAllListeners('dialog'); page.on('dialog', (d) => { seen.push(d.message()); void (/本当に続けますか/.test(d.message()) ? d.dismiss() : d.accept()); });
  const base = { counts: {}, signs: {}, wants: {}, oshis: {}, notes: { [`${key[0]}__${key[1]}`]: 'メモ' } };
  for (const file of [{ app: 'equal-love-photo-manager', backupVersion: 2, schemaVersion: 2, exportedAt: '2026-01-01T00:00:00.000Z', data: base },
    { app: 'equal-love-photo-manager', backupVersion: 3, schemaVersion: 3, reason: 'manual', exportedAt: '2026-12-01T00:00:00.000Z', sourceVersion: '1.02.00', groups: { 'equal-love': { dataVersion: '', signNotesDone: true, data: { ...base, preferences: {} } } } }]) {
    seen = []; await page.locator('#importBackupInput').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
    await page.locator('#restoreBackupButton').click(); await page.waitForTimeout(500); assert.ok(seen.some((m) => /＝LOVEは、ファイルの中の枚数が空です/.test(m)), seen.join('|')); assert.deepEqual((await readSnapshot(page)).counts, counts);
  }
});
