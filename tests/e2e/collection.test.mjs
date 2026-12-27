// @ts-check
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, openApp, openMemberByName, readSnapshot, slot, keyOf, pollPage } from '../helpers/app.mjs';
import { loadMasterData } from '../../scripts/lib/master-data.mjs';

/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
before(async () => { env = await launch(); });
after(async () => { await env.close(); });

/** 表示の枚数が期待値になるまで待つ（描画は非同期）。 @param {ReturnType<typeof slot>} target @param {number} expected */
async function waitCount(target, expected) {
  const start = Date.now();
  let last = NaN;
  while (Date.now() - start < 5000) {
    last = await target.count();
    if (last === expected) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(last, expected);
}

/**
 * 保存領域の値が期待値に収束するまで待つ（表示の更新と IndexedDB のコミットは同時とは限らない）。
 * 収束しなければ失敗。収束までの遅れを標準出力に出す。
 * @param {import('playwright').Page} page @param {string} key @param {number} expected
 */
async function waitSaved(page, key, expected) {
  const start = Date.now();
  let last;
  while (Date.now() - start < 4000) {
    last = (await readSnapshot(page)).counts[key];
    if (last === expected) {
      const lag = Date.now() - start;
      if (lag > 60) console.log(`  [観測] 表示の更新後、保存値が反映されるまで ${lag}ms かかった（キー末尾: ${key.slice(-12)}）`);
      return lag;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(last, expected, `保存値が ${expected} に収束しなかった`);
}

/**
 * 使い方の案内（初めて一覧を開いた 0.7 秒後に1回だけ出る）が出終わるまで待つ。
 * 案内は取り消しの帯と同じ場所に出る。重なった時に取り消しが優先されることは groups.test.mjs で確かめる（KI-010。Ver.1.01.17 で修正）。
 * 利用者の普段の操作（案内は最初の1回だけ）と同じ状態にしてから、取り消しを確かめる。
 * @param {import('playwright').Page} page
 */
async function waitSlotHint(page) {
  await pollPage(page, () => /長押しで、1枚減らせます/.test(document.querySelector('.undo-snack-text b')?.textContent || ''), { message: '使い方の案内が出ない' });
}

/** 現役メンバー1名と、そのメンバーが対象になる先頭セットを選ぶ。 */
function pick() {
  const data = loadMasterData(env.root);
  const member = data.members.find((m) => m.status === 'active');
  assert.ok(member);
  const event = [...data.events].reverse().find((e) => !(e.excludeMemberIds || []).includes(member.id));
  assert.ok(event);
  return { member, event };
}

test('生写真の登録: ＋で枚数が増え、保存領域の正しいキーに書かれる', async () => {
  const s = await env.newSession();
  const { page, pageErrors } = await openApp(s);
  const { member, event } = pick();
  await openMemberByName(page, member.name);
  const target = slot(page, event.id, 'yori');
  await target.row.scrollIntoViewIfNeeded();
  await target.plus.click();
  await waitCount(target, 1);
  const snap = await readSnapshot(page);
  assert.equal(snap.counts[keyOf(event.id, member.id, 'yori')], 1);
  assert.deepEqual(pageErrors, []);
});

test('削除（−）と取り消し: 1枚減らし、↶取り消すで元の枚数と保存値に戻る', async () => {
  const s = await env.newSession();
  const { page, pageErrors } = await openApp(s);
  const { member, event } = pick();
  await openMemberByName(page, member.name);
  await waitSlotHint(page);
  const target = slot(page, event.id, 'chuu');
  await target.row.scrollIntoViewIfNeeded();
  for (let i = 0; i < 3; i++) await target.plus.click();
  await pollPage(page, () => document.querySelectorAll('.undo-snack').length > 0);
  await waitCount(target, 3);
  await target.minus.click();
  await waitCount(target, 2);
  await waitSaved(page, keyOf(event.id, member.id, 'chuu'), 2);
  await page.locator('.undo-snack-button').click();
  await pollPage(page, () => /取り消しました/.test(document.querySelector('.undo-snack-text b')?.textContent || ''));
  await waitCount(target, 3);
  await waitSaved(page, keyOf(event.id, member.id, 'chuu'), 3);
  assert.deepEqual(pageErrors, []);
});

test('0枚から−を押しても負の値にならず、保存領域に不正値を作らない', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  const { member, event } = pick();
  await openMemberByName(page, member.name);
  const target = slot(page, event.id, 'hiki');
  await target.row.scrollIntoViewIfNeeded();
  await target.minus.click();
  await target.minus.click();
  await page.waitForTimeout(400);
  assert.equal(await target.count(), 0);
  const snap = await readSnapshot(page);
  const value = snap ? snap.counts[keyOf(event.id, member.id, 'hiki')] : undefined;
  assert.ok(value === undefined || value === 0, `不正な保存値: ${value}`);
});

test('連続タップ: 20回連打しても表示と保存値が一致し、取りこぼし・二重計上がない', async () => {
  const s = await env.newSession();
  const { page, pageErrors } = await openApp(s);
  const { member, event } = pick();
  await openMemberByName(page, member.name);
  const target = slot(page, event.id, 'yori');
  await target.row.scrollIntoViewIfNeeded();
  const handle = await target.plus.elementHandle();
  assert.ok(handle);
  // 待たずに連続でクリックイベントを送る（人間の連打より厳しい条件）
  await page.evaluate((el) => { for (let i = 0; i < 20; i++) /** @type {HTMLElement} */ (el).click(); }, handle);
  // 保存は1枚ずつ順番に行い、表示は保存が終わるたびに更新する。混んでいると 0.8 秒では終わらないので、時間ではなく、
  // 保存値が20になるまで待つ（第2回 fix3b で「表示19・保存20」になったのは、表示を読んだ後に最後の1枚の保存が終わったため）
  const key = keyOf(event.id, member.id, 'yori');
  const saved = async () => (await readSnapshot(page)).counts[key] || 0;
  const start = Date.now();
  while (await saved() < 20 && Date.now() - start < 20000) await page.waitForTimeout(50);
  assert.equal(await saved(), 20, '20回押した分がすべて保存されていない（取りこぼし・二重計上）');
  while (await target.count() !== 20 && Date.now() - start < 21000) await page.waitForTimeout(50);
  assert.equal(await target.count(), 20, '表示が保存値に追いつかない');
  // 落ち着いた後に、表示も保存値も動かない
  await page.waitForTimeout(500);
  assert.deepEqual([await target.count(), await saved()], [20, 20]);
  assert.deepEqual(pageErrors, []);
});

test('連続した−→取り消しを繰り返しても枚数が増減しすぎない', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  const { member, event } = pick();
  await openMemberByName(page, member.name);
  await waitSlotHint(page);
  const target = slot(page, event.id, 'yori');
  await target.row.scrollIntoViewIfNeeded();
  for (let i = 0; i < 5; i++) await target.plus.click();
  for (let i = 0; i < 3; i++) {
    await target.minus.click();
    await page.locator('.undo-snack-button').click();
    await page.waitForTimeout(150);
  }
  await waitCount(target, 5);
  assert.equal((await readSnapshot(page)).counts[keyOf(event.id, member.id, 'yori')], 5);
});
