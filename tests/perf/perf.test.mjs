// @ts-check
/**
 * 性能の「測定コード」。結果は build/perf/perf-results.json に書き出す。
 *
 * 重要: ここで得られる数値は、この実行環境（ヘッドレス Chromium・CPU制限なし）での参考値であり、
 * 利用者の実機（スマートフォン等）の性能を表さない。合否の閾値は設けていない（測定が完走し、値が記録されることだけを確認する）。
 * 実機での計測手順は docs/phase0/DEVICE_CHECKS.md を参照。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, openApp, openMemberByName, openBackupPage, writeSnapshot, readSnapshot, waitReady, slot, keyOf, pollPage } from '../helpers/app.mjs';
import { loadMasterData, eventAvailableForMember, positionIdsOf } from '../../scripts/lib/master-data.mjs';
import { REPO_ROOT } from '../../scripts/lib/paths.mjs';

/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
/** @type {ReturnType<typeof loadMasterData>} */ let data;
/** @type {Record<string, any>} */ const results = { note: '参考値。ヘッドレスChromium・この実行環境での測定であり、実機の性能ではない', measuredAt: new Date().toISOString(), cases: {} };
before(async () => { env = await launch(); data = loadMasterData(env.root); });
after(async () => {
  await env.close();
  const dir = path.join(REPO_ROOT, 'build', 'perf');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'perf-results.json'), `${JSON.stringify(results, null, 2)}\n`);
  console.log(`  性能測定の結果: ${path.join('build', 'perf', 'perf-results.json')}`);
});

const EMPTY = { format: 1, revision: 1, countVersions: {}, countEpoch: 0, history: [], signNotesDone: true, preferences: {}, oshis: {}, notes: {}, counts: {}, signs: {}, wants: {} };
/** @param {number[]} values */
const stats = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (/** @type {number} */ q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { n: values.length, minMs: Math.round(sorted[0]), medianMs: Math.round(at(0.5)), maxMs: Math.round(sorted[sorted.length - 1]) };
};
/** 全メンバー × 全対象セット × 全ポジションを 1〜3 枚で埋めた大量データ。 */
function fullCounts() {
  /** @type {Record<string, number>} */ const counts = {};
  let i = 0;
  for (const member of data.members) for (const event of [...data.events, ...data.additions]) {
    if (!eventAvailableForMember(member, event)) continue;
    for (const p of positionIdsOf(event, data.positions)) counts[keyOf(event.id, member.id, p)] = (i++ % 3) + 1;
  }
  return counts;
}
/** @param {import('playwright').Page} page */
async function settledCards(page) {
  let last = -1; let stable = 0; const start = Date.now();
  while (Date.now() - start < 30000) {
    const n = await page.locator('#eventList .event-card').count();
    stable = n === last ? stable + 1 : 0; last = n;
    if (stable >= 3) return n;
    await page.waitForTimeout(50);
  }
  return last;
}

test('初回起動: 初期化完了までの時間（初回=キャッシュなし / 2回目=Service Worker キャッシュあり）', async () => {
  const cold = [];
  const warm = [];
  for (let i = 0; i < 3; i++) {
    const s = await env.newSession();
    const page = await s.context.newPage();
    const t0 = Date.now();
    await page.goto(s.origin);
    await waitReady(page);
    cold.push(Date.now() - t0);
    await pollPage(page, async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated', { timeout: 15000 });
    const t1 = Date.now();
    await page.reload();
    await waitReady(page);
    warm.push(Date.now() - t1);
    await s.context.close();
  }
  results.cases.startup = { cold: stats(cold), warm: stats(warm), measure: 'goto/reload から「ボタンのハンドラ配線完了」まで' };
  assert.equal(cold.length, 3);
});

test('所持枚数の変更: ＋タップから画面反映・保存完了までの時間', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const event = /** @type {NonNullable<typeof data.events[number]>} */ ([...data.events].reverse().find((e) => !(e.excludeMemberIds || []).includes(member.id)));
  await openMemberByName(page, member.name);
  const target = slot(page, event.id, 'yori');
  await target.row.scrollIntoViewIfNeeded();
  const handle = await target.plus.elementHandle();
  assert.ok(handle);
  // ページ内で計測する（Playwright のクリック待機のオーバーヘッドを含めないため）
  const timings = await page.evaluate(async ({ el, key, name }) => {
    /** @type {{ui: number, saved: number}[]} */ const out = [];
    const readSaved = () => new Promise((resolve) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => {
        const g = r.result.transaction('snapshots', 'readonly').objectStore('snapshots').get('collection');
        g.onsuccess = () => { r.result.close(); resolve((g.result?.counts?.[key]) || 0); };
      };
    });
    const row = /** @type {HTMLElement} */ (el).closest('.pos-row');
    for (let i = 1; i <= 20; i++) {
      const t0 = performance.now();
      /** @type {HTMLElement} */ (el).click();
      let ui = -1;
      while (true) {
        if (ui < 0 && Number(row?.querySelector('.num')?.textContent) === i) ui = performance.now() - t0;
        if (ui >= 0 && (await readSaved()) === i) break;
        await new Promise((r) => requestAnimationFrame(r));
      }
      out.push({ ui, saved: performance.now() - t0 });
      await new Promise((r) => setTimeout(r, 30));
    }
    return out;
  }, { el: handle, key: keyOf(event.id, member.id, 'yori'), name: 'equal-love-photo-manager-collection' });
  const ui = timings.map((t) => t.ui);
  const saved = timings.map((t) => t.saved);
  results.cases.tap = { uiUpdate: stats(ui), savedToIndexedDb: stats(saved), measure: 'ページ内で click() から、表示が i 枚になるまで／IndexedDB の値が i になるまで（フレーム単位の誤差を含む）' };
  assert.equal(ui.length, 20);
});

test('一覧表示速度: メンバーを開いてからセット一覧が出そろうまで（空データ / 大量データ）', async () => {
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  /** @type {Record<string, any>} */ const out = {};
  for (const [label, counts] of /** @type {[string, Record<string, number>][]} */ ([['empty', {}], ['full', fullCounts()]])) {
    const s = await env.newSession();
    const { page } = await openApp(s);
    await writeSnapshot(page, { ...EMPTY, counts });
    /** @type {number[]} */ const first = [];
    /** @type {number[]} */ const all = [];
    for (let i = 0; i < 3; i++) {
      await page.reload();
      await waitReady(page);
      await page.locator('#openMemberSelectorButton').click();
      const t0 = Date.now();
      await page.locator('#memberGrid > *', { hasText: member.name }).first().click();
      await page.locator('#eventList .event-card').first().waitFor();
      first.push(Date.now() - t0);
      await settledCards(page);
      all.push(Date.now() - t0);
    }
    out[label] = { keys: Object.keys(counts).length, firstCard: stats(first), allCards: stats(all) };
    await s.context.close();
  }
  results.cases.listRender = { ...out, measure: 'メンバー選択のクリックから 最初のカード表示／カード数が安定するまで' };
  assert.ok(out.full.keys > 8000);
});

test('大量データ: 全メンバー全セット分（約8千件）を保存領域へ登録しても起動・保存できる', async () => {
  const counts = fullCounts();
  const s = await env.newSession();
  const { page, pageErrors } = await openApp(s);
  const t0 = Date.now();
  await writeSnapshot(page, { ...EMPTY, counts });
  const writeMs = Date.now() - t0;
  const t1 = Date.now();
  await page.reload();
  await waitReady(page);
  const startMs = Date.now() - t1;
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const event = /** @type {NonNullable<typeof data.events[number]>} */ (data.events[0]);
  await openMemberByName(page, member.name);
  const target = slot(page, event.id, 'yori');
  await target.row.scrollIntoViewIfNeeded();
  const before = await target.count();
  const t2 = Date.now();
  await target.plus.click();
  const key = keyOf(event.id, member.id, 'yori');
  while (((await readSnapshot(page)).counts[key] || 0) !== before + 1) await page.waitForTimeout(5);
  results.cases.largeData = { keys: Object.keys(counts).length, rawWriteMs: writeMs, startupMs: startMs, tapSavedMs: Date.now() - t2, snapshotBytes: JSON.stringify(counts).length };
  assert.deepEqual(pageErrors, []);
});

test('バックアップ: 大量データでの生成（ダウンロード）と読み込み確認（検証）の時間・サイズ', async () => {
  const counts = fullCounts();
  const s = await env.newSession();
  const { page } = await openApp(s);
  await writeSnapshot(page, { ...EMPTY, counts });
  await page.reload();
  await waitReady(page);
  await openBackupPage(page);
  const t0 = Date.now();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#exportBackupButton').click()]);
  const file = fs.readFileSync(/** @type {string} */ (await download.path()));
  const exportMs = Date.now() - t0;
  const t1 = Date.now();
  await page.locator('#importBackupInput').setInputFiles({ name: 'big.json', mimeType: 'application/json', buffer: file });
  await pollPage(page, () => !!document.getElementById('restoreBackupButton'), { timeout: 20000 });
  const verifyMs = Date.now() - t1;
  results.cases.backup = { keys: Object.keys(counts).length, fileBytes: file.length, limitBytes: 5 * 1024 * 1024, exportMs, importVerifyMs: verifyMs };
  assert.ok(file.length < 5 * 1024 * 1024, '最大規模のバックアップが5MB上限を超える');
});
