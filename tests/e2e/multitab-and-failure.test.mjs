// @ts-check
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, openApp, openMemberByName, readSnapshot, slot, keyOf, pollPage } from '../helpers/app.mjs';
import { loadMasterData } from '../../scripts/lib/master-data.mjs';

/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
before(async () => { env = await launch(); });
after(async () => { await env.close(); });

function pick() {
  const data = loadMasterData(env.root);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const event = /** @type {NonNullable<typeof data.events[number]>} */ ([...data.events].reverse().find((e) => !(e.excludeMemberIds || []).includes(member.id)));
  return { member, event };
}

/** @param {ReturnType<typeof slot>} target @param {number} expected */
async function waitCount(target, expected, timeout = 6000) {
  const start = Date.now();
  let last = NaN;
  while (Date.now() - start < timeout) {
    last = await target.count();
    if (last === expected) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(last, expected);
}

/**
 * 一覧の描き直しが落ち着くのを待つ。2つ目のタブは、メンバーを開いた直後に、もう片方のタブの保存に気付いて一覧を1回描き直す
 * （1.02.00 からの動き）。その途中のマスをつかむと、画面から外れて失敗する。
 * @param {import('playwright').Page} page
 */
const settled = (page) => page.evaluate(() => new Promise((resolve) => {
  const list = /** @type {HTMLElement} */ (document.getElementById('eventList')); /** @type {any} */ let timer;
  const wait = () => { clearTimeout(timer); timer = setTimeout(() => { watch.disconnect(); resolve(null); }, 500); };
  const watch = new MutationObserver(wait); watch.observe(list, { childList: true }); wait();
}));

test('複数タブ: 別タブの操作が保存領域で直列化され、片方の更新を失わない', async () => {
  const s = await env.newSession();
  const a = await openApp(s);
  const b = await openApp(s);
  const { member, event } = pick();
  await openMemberByName(a.page, member.name);
  await openMemberByName(b.page, member.name);
  await Promise.all([settled(a.page), settled(b.page)]);
  const ta = slot(a.page, event.id, 'yori');
  const tb = slot(b.page, event.id, 'yori');
  await ta.row.scrollIntoViewIfNeeded();
  await tb.row.scrollIntoViewIfNeeded();
  // 両タブで同時に5回ずつ（合計10回）
  const [ha, hb] = await Promise.all([ta.plus.elementHandle(), tb.plus.elementHandle()]);
  assert.ok(ha && hb);
  await Promise.all([
    a.page.evaluate((el) => { for (let i = 0; i < 5; i++) /** @type {HTMLElement} */ (el).click(); }, ha),
    b.page.evaluate((el) => { for (let i = 0; i < 5; i++) /** @type {HTMLElement} */ (el).click(); }, hb),
  ]);
  await a.page.waitForTimeout(1200);
  const snap = await readSnapshot(a.page);
  const saved = snap.counts[keyOf(event.id, member.id, 'yori')] || 0;
  assert.equal(saved, 10, `片方の更新が失われた可能性: 保存値 ${saved}（期待 10）`);
  assert.deepEqual([...a.pageErrors, ...b.pageErrors], []);
});

test('複数タブ: 一方の変更がもう一方の画面に反映される（再読み込みなし）', async () => {
  const s = await env.newSession();
  const a = await openApp(s);
  const b = await openApp(s);
  const { member, event } = pick();
  await openMemberByName(a.page, member.name);
  await openMemberByName(b.page, member.name);
  await Promise.all([settled(a.page), settled(b.page)]);
  const ta = slot(a.page, event.id, 'chuu');
  const tb = slot(b.page, event.id, 'chuu');
  await ta.row.scrollIntoViewIfNeeded();
  await tb.row.scrollIntoViewIfNeeded();
  await ta.plus.click();
  await ta.plus.click();
  await waitCount(ta, 2);
  await waitCount(tb, 2, 8000);
});

test('保存失敗: 保存が失敗したら画面の枚数を戻し、保存領域は変更されない（ロールバック）', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  const { member, event } = pick();
  await openMemberByName(page, member.name);
  const target = slot(page, event.id, 'yori');
  await target.row.scrollIntoViewIfNeeded();
  await target.plus.click();
  await waitCount(target, 1);
  const before = await readSnapshot(page);
  // 以降の書き込みを失敗させる（保存処理自体は改変しない。ブラウザ API を失敗させるだけ）
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () { throw new DOMException('テスト用の保存失敗', 'QuotaExceededError'); };
  });
  await target.plus.click();
  await page.waitForTimeout(800);
  await waitCount(target, 1);
  const after = await readSnapshot(page);
  assert.equal(after.counts[keyOf(event.id, member.id, 'yori')], 1);
  assert.equal(after.revision, before.revision, '失敗した保存で revision が進んでいる');
});

test('保存失敗: 失敗中に−しても、保存済みの値は消えない', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  const { member, event } = pick();
  await openMemberByName(page, member.name);
  const target = slot(page, event.id, 'hiki');
  await target.row.scrollIntoViewIfNeeded();
  await target.plus.click();
  await target.plus.click();
  await waitCount(target, 2);
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () { throw new DOMException('テスト用の保存失敗', 'QuotaExceededError'); };
  });
  await target.minus.click();
  await page.waitForTimeout(800);
  await waitCount(target, 2);
  assert.equal((await readSnapshot(page)).counts[keyOf(event.id, member.id, 'hiki')], 2);
});

test('保存失敗の通知: 失敗したことが利用者に分かる表示が出る', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  const { member, event } = pick();
  await openMemberByName(page, member.name);
  const target = slot(page, event.id, 'yori');
  await target.row.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () { throw new DOMException('テスト用の保存失敗', 'QuotaExceededError'); };
  });
  await target.plus.click();
  const notice = await pollPage(page, () => {
    const t = document.getElementById('actionToast');
    const u = document.querySelector('.undo-snack-text');
    const text = `${t ? t.textContent : ''} ${u ? u.textContent : ''}`.trim();
    return text || false;
  }, { timeout: 4000, message: '失敗通知が表示されなかった' });
  assert.match(String(notice), /保存|失敗|できません|戻/);
});
