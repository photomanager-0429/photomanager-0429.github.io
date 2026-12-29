// @ts-check
/**
 * 見た目の回帰（Phase 3・第3回・Ver.1.03.00）。画像の1点ずつの比較は、作業環境と CI で絵文字や文字の描き方が違い、直していないのに失敗するので使わない。
 * 代わりに、崩れた時に必ず変わる数で確かめる: 横のはみ出し・押す所の大きさ・文字の切れ・文字の濃さ・最初のカードまでの高さ・開いた直後の色。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, openApp, waitReady } from '../helpers/app.mjs';

/** @typedef {import('playwright').Page} Page */
const GROUPS = ['equal-love', 'not-equal-me', 'nearly-equal-joy'];
/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
before(async () => { env = await launch(); });
after(async () => { await env.close(); });

/** 見えている所の崩れを集める（空なら問題なし）。 @param {Page} page */
const problems = (page) => page.evaluate(() => {
  /** @type {Set<string>} */ const out = new Set();
  const pen = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d', { willReadFrequently: true }));
  const rgba = (/** @type {string} */ c) => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = '#000'; pen.fillStyle = c; pen.fillRect(0, 0, 1, 1); const d = pen.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (/** @type {number[]} */ a, /** @type {number[]} */ b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
  const light = (/** @type {number[]} */ c) => { const [r, g, b] = c.slice(0, 3).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  // 後ろの色。グラデーションは、使っている色を全部調べて、いちばん読みにくい所で決める
  const behind = (/** @type {Element} */ e) => {
    /** @type {number[][][]} */ const chain = [];
    for (let q = /** @type {Element | null} */ (e); q; q = q.parentElement) {
      const s = getComputedStyle(q), colors = s.backgroundImage.includes('gradient') ? (s.backgroundImage.match(/rgba?\([^)]*\)|color\([^)]*\)/g) || []).map(rgba) : [rgba(s.backgroundColor)];
      chain.push(colors); if (colors.every((c) => c[3] > 0.99)) break;
    }
    return chain.reverse().reduce((under, colors) => colors.flatMap((c) => under.map((b) => over(c, b))), [[255, 255, 255, 1]]);
  };
  // 押す所の中央が、固定で出ている別のもの（お知らせの帯など）に隠れていないか
  for (const e of document.querySelectorAll('.hero button,.hero a,.bottom-nav button,.filter-action-button,#memberSidebar button')) {
    const r = e.getBoundingClientRect(); if (r.width < 2 || r.top < 0 || r.bottom > innerHeight || !e.checkVisibility()) continue;
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (top && !e.contains(top) && !top.closest('.utility-sheet-overlay,.member-selector-overlay')) out.add(`隠れて押せない ${e.id || e.textContent?.trim()} ← ${top.id || top.className}`);
  }
  const wide = document.documentElement.scrollWidth - innerWidth; if (wide > 0) out.add(`横に ${wide}px はみ出し`);
  for (const e of document.querySelectorAll('body *')) {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e), name = e.id || String(e.getAttribute('class') || e.tagName);
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight * 2 || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || e.closest('.undo-snack,.fx-layer,.toast')) continue;
    if (e.matches('button,a,select,input:not([type=checkbox]):not([type=file])') && r.right > 0 && r.left < innerWidth && (r.height < 32 || r.width < 32)) out.add(`押す所が小さい ${name} ${Math.round(r.width)}x${Math.round(r.height)}`);
    if (e.matches('.bottom-nav button,.group-tabs a,.home-tile b,.ownership-chip b,.slot-label,.filter-action-button b') && e.scrollWidth > e.clientWidth + 1 && s.display !== 'inline') out.add(`文字が切れている ${name}「${e.textContent?.trim()}」`);
    if (e.matches(':disabled') || ![...e.childNodes].some((n) => n.nodeType === 3 && /[^\s\p{Extended_Pictographic}\ufe0f]/u.test(n.textContent || ''))) continue;
    const ink = rgba(s.color), size = parseFloat(s.fontSize), need = size >= 24 || (size >= 18.6 && Number(s.fontWeight) >= 700) ? 3 : 4.5;
    const ratio = Math.min(...behind(e).map((b) => { const x = light(over(ink, b)), y = light(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }));
    if (ratio < need) out.add(`字が薄い ${name}「${e.textContent?.trim().slice(0, 12)}」 ${ratio.toFixed(1)}`);
  }
  return [...out];
});
/** @param {string} group @param {string} theme @param {number} width @param {number} height */
async function open(group, theme, width, height) {
  const s = await env.newSession({ serviceWorkers: 'block' }); const { page } = await openApp(s, { path: `/?group=${group}` });
  await page.setViewportSize({ width, height }); await page.evaluate((t) => localStorage.setItem('photo-manager-top-theme', t), theme); await page.reload(); await waitReady(page); await page.waitForTimeout(350);
  return { s, page };
}

for (const theme of ['light', 'dark']) for (const [width, height] of [[320, 568], [390, 844], [1280, 800]]) test(`見た目: 3グループの主な画面が、幅 ${width}・${theme === 'dark' ? '黒' : '白'}い背景で崩れない`, async () => {
  for (const group of GROUPS) {
    const { s, page } = await open(group, theme, width, height); /** @type {string[]} */ const bad = [];
    const check = async (/** @type {string} */ name) => { await page.waitForTimeout(250); bad.push(...(await problems(page)).map((x) => `${group} ${name}: ${x}`)); };
    const nav = (/** @type {string} */ x) => page.locator(`.bottom-nav [data-page="${x}"]`).click();
    await check('ホーム');
    for (const i of [0, 4]) { await page.locator('#homeMemberList > *').nth(i).click(); await page.locator('#eventList .plus').first().click(); await check(`一覧 ${i}`); await nav('stats'); await check(`統計 ${i}`); await nav('home'); }
    await page.locator('#homeMemberList > *').first().click(); await page.locator('#openCollectionFilterButton').click(); await check('絞り込み'); await page.keyboard.press('Escape');
    await page.locator('#openCollectionSearchButton').click(); await check('検索'); await nav('quick'); await check('クイック入力'); await nav('missing'); await check('未所持'); await nav('home');
    await page.locator('#allMembersDashboardButton').click(); await check('全メンバー'); await nav('home'); await page.locator('#eventMatrixDashboardButton').click(); await check('イベント表');
    await s.context.close(); assert.deepEqual(bad, []);
  }
});

test('見た目: 最初のカードまでの高さが、決めた範囲に収まる（上の段が増えたら気付く）', async () => {
  const { page } = await open('equal-love', 'light', 390, 844); const top = (/** @type {string} */ q) => page.locator(q).first().evaluate((e) => Math.round(e.getBoundingClientRect().top));
  assert.ok(await top('#homeMemberList > *') <= 330, `ホーム ${await top('#homeMemberList > *')}`);
  await page.locator('#homeMemberList > *').first().click(); await page.locator('#eventList .event-card').first().waitFor(); assert.ok(await top('#eventList .event-card') <= 230, `一覧 ${await top('#eventList .event-card')}`);
});

test('見た目: 開いた直後（中身がそろう前）の色が、そろった後と同じ。別のグループの色や、作りかけの中身を見せない', async () => {
  const vars = () => { const s = getComputedStyle(document.documentElement); return ['--accent', '--accent-ink', '--on-accent', '--soft', '--member-bg', '--page', '--brand'].map((n) => `${n} ${s.getPropertyValue(n).trim()}`); };
  for (const theme of ['light', 'dark']) for (const group of GROUPS) {
    const { s, page } = await open(group, theme, 390, 844); /** @type {() => void} */ let release = () => {}; const gate = new Promise((resolve) => { release = () => resolve(null); });
    await page.route(/events\.json/, async (r) => { await gate; await r.continue(); });
    await page.reload({ waitUntil: 'commit' }); await page.locator('#homeScreen:not(.hidden)').waitFor({ state: 'attached' });
    const early = await page.evaluate(vars); assert.equal(await page.locator('#homeScreen > .wrap').evaluate((e) => getComputedStyle(e).opacity), '0', '作りかけの中身が見えている');
    release(); await waitReady(page); await page.waitForTimeout(350); assert.deepEqual(early, await page.evaluate(vars), `${group} ${theme}`);
    assert.equal(await page.locator('#homeScreen > .wrap').evaluate((e) => getComputedStyle(e).opacity), '1'); await s.context.close();
  }
});

test('見た目: 開くのに失敗した時も、案内が見える（中身を隠したままにしない）', async () => {
  const s = await env.newSession({ serviceWorkers: 'block' }); await s.context.route(/events\.json/, (r) => r.fulfill({ status: 500, body: 'x' }));
  const { page } = await openApp(s, { wait: false }); await page.locator('.fatal-error h1').waitFor(); assert.equal(await page.evaluate(() => document.documentElement.classList.contains('booting')), false);
  assert.equal(await page.locator('#fatalReloadButton').evaluate((e) => e.checkVisibility({ opacityProperty: true })), true);
});

test('見た目（監査 A-L4）: 端末の保存領域が返事をしない時も、隠したままにせず、案内を出す', async () => {
  const s = await env.newSession({ serviceWorkers: 'block' }); await s.context.addInitScript(() => { const open = IDBFactory.prototype.open; /** @type {any} */ (window).pmOpen = open; IDBFactory.prototype.open = /** @type {any} */ (function (/** @type {any[]} */ ...args) { const q = /** @type {any} */ ({}); /** @type {any} */ (window).pmLate = () => { const r = open.apply(indexedDB, /** @type {any} */ (args)); for (const k of ['onsuccess', 'onerror', 'onupgradeneeded']) r[/** @type {'onsuccess'} */ (k)] = (/** @type {any} */ e) => { q.result = r.result; q.transaction = r.transaction; q[k]?.(e); }; IDBFactory.prototype.open = open; }; return q; }); });
  const { page } = await openApp(s, { wait: false }); await page.waitForTimeout(3000); assert.equal(await page.evaluate(() => document.documentElement.classList.contains('booting')), true);
  await page.locator('#actionToast:not(.hidden)', { hasText: '開くのに時間がかかっています' }).waitFor({ timeout: 12000 }); assert.equal(await page.evaluate(() => document.documentElement.classList.contains('booting')), false);
  // 遅れて開けたら、案内を残さない（監査 A2-L4）
  await page.evaluate(() => /** @type {any} */ (window).pmLate()); await waitReady(page); await page.locator('#actionToast.hidden').waitFor({ state: 'attached', timeout: 3000 }); assert.ok(await page.locator('#homeMemberList > *').count());
});

test('見た目（監査 A2-L1・B2-L2）: 左の列の書き換えに失敗しても、保存は成功のまま。知らせは「取り消す」を隠さない', async () => {
  const { s, page } = await open('equal-love', 'light', 1280, 800); await page.locator('#homeMemberList > *').first().click(); await page.evaluate(() => document.querySelector('#memberSidebar button small')?.remove());
  await page.locator('#eventList .plus').first().click(); await page.waitForTimeout(500); assert.equal(await page.locator('#eventList .num').first().innerText(), '1'); await s.context.close();
  for (const width of [320, 390]) {
    const now = await open('equal-love', 'light', width, 700); await now.page.locator('#homeMemberList > *').first().click(); await now.page.locator('#eventList .plus').first().click(); await now.page.locator('.undo-snack.open').waitFor(); await now.page.waitForTimeout(450);
    const clear = await now.page.evaluate(() => { const toast = /** @type {HTMLElement} */ (document.getElementById('actionToast')); toast.textContent = '新しい生写真セットが3件あります。下のメニューの「一覧」を押すと出ます'; toast.classList.remove('hidden'); const a = toast.getBoundingClientRect(), b = /** @type {Element} */ (document.querySelector('.undo-snack')).getBoundingClientRect(); return a.bottom <= b.top; });
    assert.equal(clear, true, String(width)); await now.s.context.close();
  }
});

test('見た目（監査 B-M1）: オフラインの帯が、グループの切り替え・見出し・下のメニューに重ならない', async () => {
  for (const [width, height] of [[320, 568], [390, 844], [1280, 800]]) {
    const { s, page } = await open('equal-love', 'light', width, height); await s.context.setOffline(true); await page.locator('#offlineBanner:not(.hidden)').waitFor();
    const clear = async (/** @type {string} */ where) => assert.deepEqual(await page.evaluate(() => {
      const a = /** @type {HTMLElement} */ (document.getElementById('offlineBanner')).getBoundingClientRect();
      return [...document.querySelectorAll('.hero, .bottom-nav')].filter((e) => { const b = e.getBoundingClientRect(); return b.height && a.top < b.bottom && b.top < a.bottom; }).map((e) => e.className);
    }), [], `${width} ${where}`);
    await clear('ホーム'); assert.deepEqual((await problems(page)).filter((x) => /隠れて/.test(x)), []); await page.locator('#homeMemberList > *').first().click(); await clear('一覧'); await s.context.close();
  }
});

test('見た目（監査 B-M2）: メンバーを見た後に、ホームで背景の色を変えても、グループの色のまま', async () => {
  const { page } = await open('equal-love', 'light', 390, 844); const accent = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  await page.locator('#homeMemberList > *').nth(2).click(); await page.locator('.bottom-nav [data-page="home"]').click();
  await page.locator('#openSettingsButton').click(); await page.locator('#settingsSheetOverlay [data-app-theme="dark"]').click(); const now = await accent();
  await page.reload(); await waitReady(page); assert.equal(now, await accent());
});

test('見た目（監査 B-M3）: PC の左の列の枚数が、登録・取り消し・クイック入力ですぐ変わり、押すとそのメンバーが開く。キーボードで選んでも場所を失わない', async () => {
  const { page } = await open('equal-love', 'light', 1280, 800); const row = (/** @type {number} */ i) => page.locator('#memberSidebar button').nth(i); const name = (/** @type {number} */ i) => row(i).locator('b').innerText();
  await page.locator('#homeMemberList > *').first().click(); assert.match(await row(0).innerText(), /・0枚/); await page.locator('#eventList .plus').first().click(); await page.locator('#memberSidebar button').first().filter({ hasText: '・1枚' }).waitFor({ timeout: 3000 });
  await page.locator('#undoSnackButton, .undo-snack-button').first().click(); await page.locator('#memberSidebar button').first().filter({ hasText: '・0枚' }).waitFor({ timeout: 3000 });
  await row(3).focus(); await page.keyboard.press('Enter'); assert.equal(await page.locator('#memberTitle').innerText().then((t) => t.replace(/^\S+\s/, '')), await name(3)); assert.equal(await row(3).getAttribute('aria-current'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement?.closest('#memberSidebar') !== null), true, '場所を失った');
  await page.locator('#quickInputDashboardButton').click(); await page.locator('#quickPage .quick-stepper button:last-child').first().click(); await row(3).filter({ hasText: '・1枚' }).waitFor({ timeout: 3000 });
});

test('見た目（監査 B-L3・L5）: 起動中は下のメニューを押せない見た目にする。画面の名前・読み上げの名前・近道・まとめて解除が正しい', async () => {
  const { s, page } = await open('equal-love', 'light', 390, 844);
  for (const [id, label] of /** @type {[string, string][]} */ ([['openSettingsButton', '設定を開く'], ['backButton', '戻る'], ['quickMemberSwitchButton', 'メンバー'], ['openCollectionSearchButton', '検索'], ['openCollectionFilterButton', '絞り込み'], ['backToGroupsLink', 'グループを選ぶ画面へ戻る']])) assert.match((await page.locator(`#${id}`).getAttribute('aria-label')) || String(await page.locator(`#${id}`).textContent()), new RegExp(label), id);
  await page.locator('#openSettingsButton').click(); const items = await page.locator('#settingsSheetOverlay [data-settings-page], #settingsSheetOverlay [data-home-page]').evaluateAll((l) => l.map((e) => /** @type {HTMLElement} */ (e).dataset.settingsPage || /** @type {HTMLElement} */ (e).dataset.homePage)); await page.keyboard.press('Escape');
  const titles = /** @type {Record<string, RegExp>} */ ({ backup: /^バックアップ/, help: /^使い方/, legal: /^利用上の注意/, about: /^バージョン/, memberImages: /画像/, enclosed: /封入/, missing: /^未所持/, oshi: /^推し/ }); let n = 0;
  for (const key of items) { if (!key || !titles[key]) continue; n++; await page.locator('#openSettingsButton').click(); await page.locator(`#settingsSheetOverlay [data-settings-page="${key}"], #settingsSheetOverlay [data-home-page="${key}"]`).first().click(); assert.match(await page.locator('#memberTitle').innerText(), titles[key]); assert.equal(await page.locator(`#${key}Page`).isVisible(), true); await page.locator('.bottom-nav [data-page="home"]').click(); await page.waitForTimeout(150); }
  assert.ok(n >= 4, `調べた画面が少ない（${items}）`);
  // 推しの近道
  await page.evaluate(async () => { /** @type {IDBDatabase} */ const db = await new Promise((r) => { const q = indexedDB.open('equal-love-photo-manager-collection'); q.onsuccess = () => r(q.result); }); const box = db.transaction('snapshots', 'readwrite').objectStore('snapshots'); const v = await new Promise((r) => { const q = box.get('collection'); q.onsuccess = () => r(q.result); }); v.oshis = { hana: 'favorite' }; v.revision++; await new Promise((r) => { box.put(v, 'collection').onsuccess = r; }); db.close(); });
  await page.reload(); await waitReady(page); await page.locator('#homeShortcuts button').first().click(); assert.match(await page.locator('#memberTitle').innerText(), /大場花菜/);
  // まとめて解除
  await page.locator('#openCollectionFilterButton').click(); await page.locator('#sheetYear').selectOption('2024'); await page.locator('#sheetSort').selectOption('asc'); await page.locator('#applyFilterSheetButton').click(); assert.equal(await page.locator('.active-filter-chip').count(), 2);
  await page.locator('#openCollectionFilterButton').click(); await page.locator('#clearFilterSheetButton').click(); await page.locator('#applyFilterSheetButton').click(); assert.equal(await page.locator('.active-filter-chip').count(), 0);
  // 起動中
  /** @type {() => void} */ let release = () => {}; const gate = new Promise((r) => { release = () => r(null); }); await page.route(/events\.json/, async (r) => { await gate; await r.continue(); });
  await page.reload({ waitUntil: 'commit' }); await page.locator('#bottomNav:not(.hidden)').waitFor(); assert.equal(await page.locator('#bottomNav').evaluate((e) => getComputedStyle(e).pointerEvents), 'none'); release(); await waitReady(page); await page.waitForTimeout(200);
  assert.equal(await page.locator('#bottomNav').evaluate((e) => getComputedStyle(e).pointerEvents), 'auto'); await s.context.close();
});

test('見た目: 更新のお知らせが出ていても、「取り消す」を押せる', async () => {
  for (const width of [320, 390, 1280]) {
    const { s, page } = await open('equal-love', 'light', width, 700); await page.locator('#homeMemberList > *').first().click(); await page.evaluate(() => document.getElementById('updateBanner')?.classList.remove('hidden'));
    await page.locator('#eventList .plus').first().click(); await page.locator('.undo-snack.open').waitFor(); await page.waitForTimeout(450); await page.locator('.undo-snack-button').click({ timeout: 2000 }); await page.waitForTimeout(300);
    assert.equal(await page.locator('#eventList .num').first().innerText(), '0', String(width)); await s.context.close();
  }
});
