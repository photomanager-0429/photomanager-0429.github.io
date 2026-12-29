// @ts-check
/**
 * 前の版と今の版で、全画面の HTML と、同じ操作をした後の保存データが同じことを確かめる（Phase 2 第1回から常設）。
 *   npm run compare:release -- <前の版の公開物（dist）のフォルダ> [今の版のフォルダ。省略するとリポジトリ直下]
 *
 * - 違いが出た画面・保存データは、その場所と前後の文字を出して、終了コード 1 で終わる。
 * - 版番号と、バージョン情報の一番新しい項目だけは、版ごとに違うので比べない。日時は決まった文字に置き換えて比べる。
 * - 決めた変更は tests/compare/decided.mjs に1つずつ書く。書いていない違いは、すべて「違う」と出る。
 * - CI では動かさない（前の版の公開物が要るため）。内部の作りを変える時に、手元で動かす。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { HOME, launch, openApp, openBackupPage, openMemberByName, readSnapshot, writeSnapshot, waitReady, keyOf, slot, pollPage } from '../helpers/app.mjs';
import { loadMasterData, positionIdsOf } from '../../scripts/lib/master-data.mjs';
import { REPO_ROOT } from '../../scripts/lib/paths.mjs';
import { makePng } from '../helpers/png.mjs';
import { applyDecided } from './decided.mjs';

const [oldArg, newArg] = process.argv.slice(2);
if (!oldArg) {
  console.error('使い方: npm run compare:release -- <前の版の公開物（dist）のフォルダ> [今の版のフォルダ]');
  process.exit(2);
}
const OLD = path.resolve(oldArg);
const NEW = path.resolve(newArg || REPO_ROOT);
const data = loadMasterData(REPO_ROOT);
const recent = [...data.events, ...data.additions].sort((x, y) => Number(y.sort) - Number(x.sort));
const [a, b, c] = data.members.filter((m) => m.status === 'active');
const g = /** @type {typeof a} */ (data.members.find((m) => m.status !== 'active'));
/** @type {Record<string, number>} */ const counts = {};
/** @type {Record<string, string>} */ const notes = {};
recent.slice(0, 40).forEach((e, i) => {
  for (const m of [a, b, g]) positionIdsOf(e, data.positions).forEach((p, j) => { if ((i + j) % 3 || (m === a && i < 6)) counts[keyOf(e.id, m.id, p)] = 1 + (i % 12); });
  if (i < 5) notes[`${e.id}__${a.id}`] = `メモ<b>${i}</b>&"'`;
});
const EXPORTED = '2026-01-02T03:04:05.000Z';
const backup = { app: 'equal-love-photo-manager', backupVersion: 2, schemaVersion: 2, exportedAt: EXPORTED, reason: '手動<i>', data: { counts, signs: {}, wants: {}, notes: {}, oshis: {} } };

/** 版番号・日時・一番新しい更新履歴だけを、決まった文字に置き換える。 @param {string} text */
const settle = (text) => text
  .replace(/<div class="panel about-notes">[\s\S]*?<h3>Ver1\.01\.15/, 'NOTES')
  .replace(/1\.0(?:1\.1[67]|2\.00)/g, 'V')
  .replace(/20\d\d-\d\d-\d\dT[\d:.]+Z/g, (m) => (m === EXPORTED ? m : 'TIME'));

/** 画面の HTML。読み込む js の数は版で違うので、<script src> と、その後ろの改行は除く（ページの中で動く） */
function bodyWithoutScripts() {
  const body = /** @type {HTMLElement} */ (document.body.cloneNode(true));
  for (const script of body.querySelectorAll('script[src]')) {
    const next = script.nextSibling;
    if (next?.nodeType === Node.TEXT_NODE && !(next.textContent || "").trim()) next.remove();
    script.remove();
  }
  return body.innerHTML;
}

/** @param {string} root @returns {Promise<Record<string, string>>} */
async function tour(root) {
  const env = await launch({ root });
  /** @type {Record<string, string>} */ const out = {};
  const s = await env.newSession();
  const { page, pageErrors } = await openApp(s);
  page.removeAllListeners('dialog');
  /** @type {string[]} */ const dialogs = [];
  page.on('dialog', (d) => { dialogs.push(`${d.type()}: ${d.message()}`); void (d.type() === 'prompt' ? d.accept('全削除') : d.accept()); });
  const base = await readSnapshot(page);
  await writeSnapshot(page, { ...(base || {}), format: 1, revision: (base?.revision || 0) + 1, countVersions: {}, countEpoch: 0, history: [backup], signNotesDone: true, preferences: {}, oshis: { [a.id]: 'favorite', [b.id]: 'oshi', [g.id]: 'interest' }, notes, counts, signs: {}, wants: {} });
  const home = async () => { await page.reload(); await waitReady(page); };
  // 自動で閉じる帯（使い方の案内など）は、閉じてから写す。閉じる瞬間と重なると、同じ版どうしでも違いが出るため
  /** @param {string} name */
  const snap = async (name) => { await page.waitForTimeout(1200); await pollPage(page, () => !document.querySelector('.undo-snack.open'), { timeout: 15000 }); out[`画面 ${name}`] = settle(await page.evaluate(bodyWithoutScripts)); };
  /** @param {string} selector */
  const click = (selector) => page.locator(selector).first().click();

  await home(); await snap('TOP');
  await click('#quickInputDashboardButton'); await snap('メンバー選択');
  for (const m of [a, c, g]) {
    await home(); await openMemberByName(page, m.name); await snap(`一覧 ${m.id}`);
    for (const k of ['unowned', 'almost', 'none', 'owned', 'complete']) { await click(`[data-ownership="${k}"]`); await snap(`一覧 ${m.id} ${k}`); }
    if (await page.locator('[data-category-menu]').count()) { await click('[data-category-menu]'); await snap(`カテゴリ ${m.id}`); await click('[data-category-choice="コラボ"]'); } else { await click('#openCollectionFilterButton'); await snap(`カテゴリ ${m.id}`); await page.locator('#sheetCategory').selectOption('コラボ'); await click('#applyFilterSheetButton'); } // 1.03.00 から、カテゴリは絞り込みのシートの中
    await snap(`コラボ ${m.id}`);
    await click('nav [data-page="stats"]'); await snap(`統計 ${m.id}`);
  }
  await home(); await openMemberByName(page, a.name); await click('#eventList .card-flip-head'); await snap('カードの裏');
  await home(); await openMemberByName(page, a.name); await click('.year-divider'); await snap('年の移動');
  await home(); await openMemberByName(page, a.name); await click('#openCollectionFilterButton'); await snap('絞り込み');
  await page.locator('#sheetYear').selectOption({ index: 1 }); await page.locator('#sheetNew').check(); await click('#applyFilterSheetButton'); await snap('絞り込み後');
  await home(); await openMemberByName(page, a.name); await click(await page.locator('#openCollectionSortButton').count() ? '#openCollectionSortButton' : '#openCollectionFilterButton'); await snap('並び順');
  await home(); await click('#allMembersDashboardButton'); await click('.expand-btn'); await snap('全メンバー'); await click('.card-bulk-button'); await snap('一括操作');
  await home(); await click('#quickInputDashboardButton'); await page.locator('#memberGrid > *', { hasText: a.name }).first().click(); await snap('クイック'); await click('#quickMissingToggle'); await snap('クイック未所持');
  await home(); await click('#eventMatrixDashboardButton'); await snap('表');
  await home(); await click('[data-home-page="missing"]'); await page.waitForTimeout(2500); await snap('未所持'); await click('[data-open-filter="missing"]'); await snap('未所持の絞り込み');
  await page.locator('#sheetPosition').selectOption({ index: 1 }); await page.locator('#sheetMissingMember').selectOption(a.id); await page.locator('#sheetMissingCategory').selectOption('イベント'); await click('#applyFilterSheetButton'); await snap('未所持の絞り込み後');
  await home(); await click('[data-home-page="stats"]'); await snap('統計');
  await home(); await click('[data-home-page="enclosed"]'); await snap('封入'); await click('#enclosedAddButton'); await snap('封入の追加');
  for (const name of ['oshi', 'memberImages', 'backup', 'help', 'legal', 'about']) {
    await home(); await click('#openSettingsButton'); await click(`[data-settings-page="${name}"]`); await snap(`設定 ${name}`);
    if (name !== 'backup') continue;
    const file = { ...backup, sourceVersion: '1.0<b>', data: { ...backup.data, counts: { ...counts, [`unknown-event-1__${a.id}__yori`]: 1 }, notes } };
    await page.locator('#importBackupInput').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) }); await snap('復元の確認');
    await page.locator('#importBackupInput').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from('{"app":"x"}') }); await snap('復元できないファイル');
  }

  // 同じ操作をした後の、保存データ・書き出したファイル・確認の文
  /** @param {string} name */
  const saved = async (name) => { out[`保存 ${name}`] = settle(JSON.stringify(await page.evaluate(readEverything), null, 1)); };
  await home(); await openMemberByName(page, a.name); await page.waitForTimeout(3500);
  const target = recent.filter((e) => !(e.excludeMemberIds || []).includes(a.id));
  const [first, second] = target;
  const cell = slot(page, first.id, 'yori');
  await cell.plus.click(); await page.waitForTimeout(400); await cell.plus.click(); await page.waitForTimeout(400); await cell.minus.click(); await page.waitForTimeout(400); await click('.undo-snack-button'); await page.waitForTimeout(600);
  await saved('枚数の変更と取り消し');
  await page.locator(`.set-card[data-event-id="${second.id}"] .card-flip-head`).click();
  const note = page.locator(`.set-card[data-event-id="${second.id}"] textarea`); await note.fill('  書いたメモ\n2行目 <b>  '); await note.blur(); await page.waitForTimeout(900);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator(`.set-card[data-event-id="${second.id}"] .set-photo-empty`).click()]);
  await chooser.setFiles({ name: 'p.png', mimeType: 'image/png', buffer: makePng(40, 30) }); await page.waitForTimeout(1500);
  await saved('メモと写真');
  await home(); await openBackupPage(page);
  const [download] = await Promise.all([page.waitForEvent('download'), click('#exportBackupButton')]);
  const exported = (await import('node:fs')).readFileSync(/** @type {string} */ (await download.path()), 'utf8');
  out['書き出したファイル'] = settle(exported); out['ファイル名'] = download.suggestedFilename().replace(/\d{8}-\d{4}/, 'DATE'); await snap('書き出した後');
  await click('#saveHistoryNowButton'); await page.waitForTimeout(600);
  await click('#deleteAllDataButton'); await page.waitForTimeout(1500); await waitReady(page); await saved('全削除');
  await openBackupPage(page); await page.locator('#importBackupInput').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(exported) }); await page.waitForTimeout(500);
  await click('#restoreBackupButton'); await page.waitForTimeout(1500); await waitReady(page); await saved('復元');
  await openBackupPage(page); await click('[data-restore-history]'); await page.waitForTimeout(1500); await waitReady(page); await saved('履歴から復元');
  out['確認の文'] = settle(dialogs.join('\n')).replace(/20\d\d\/\d\d\/\d\d \d\d:\d\d/g, 'TIME');

  const bad = await env.newSession(); env.server.override('/data/members.json', { status: 500, headers: {}, body: '' });
  const broken = await bad.context.newPage(); await broken.goto(`${env.server.origin}${HOME}`); await broken.waitForTimeout(2500);
  out['画面 起動できない時'] = await broken.evaluate(() => document.querySelector('main.fatal-error')?.outerHTML || 'なし');
  env.server.clearOverride('/data/members.json');
  assert.deepEqual(pageErrors, []);
  await env.close();
  return out;
}

/** 全部のデータベースと localStorage を読む（ページの中で動く）。 */
async function readEverything() {
  /** @type {Record<string, any>} */ const all = { localStorage: Object.fromEntries(Object.entries(localStorage).sort()) };
  for (const { name, version } of (await indexedDB.databases()).sort((x, y) => String(x.name).localeCompare(String(y.name)))) {
    /** @type {IDBDatabase} */ const db = await new Promise((resolve, reject) => { const r = indexedDB.open(String(name)); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    /** @type {Record<string, any>} */ const stores = {};
    for (const store of db.objectStoreNames) {
      const box = db.transaction(store).objectStore(store);
      const [keys, values] = await Promise.all([box.getAllKeys(), box.getAll()].map((r) => new Promise((resolve) => { r.onsuccess = () => resolve(r.result); })));
      stores[store] = keys.map((/** @type {any} */ key, /** @type {number} */ i) => [key, values[i]]);
    }
    db.close();
    all[String(name)] = { version, stores };
  }
  return all;
}

const [before, after] = [await tour(OLD), await tour(NEW)];
const save = process.env.PM_COMPARE_SAVE; // 違いを調べる時だけ、比べる前の文字を残す
if (save) (await import('node:fs')).writeFileSync(save, JSON.stringify([before, after]));
// 決めた変更（tests/compare/decided.mjs）を、新しい版の文字から取り除く。1回も当てはまらない決まりが残っていたら失敗にする
const unused = applyDecided(before, after);
let different = 0;
for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
  const [x, y] = [before[name] ?? '', after[name] ?? ''];
  if (x === y) continue;
  different++;
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  console.log(`違う: ${name}\n  前 ${JSON.stringify(x.slice(Math.max(0, i - 60), i + 120))}\n  後 ${JSON.stringify(y.slice(Math.max(0, i - 60), i + 120))}`);
}
const kinds = Object.keys(before);
console.log(`比べたもの ${kinds.length}（画面 ${kinds.filter((k) => k.startsWith('画面')).length}・保存データほか ${kinds.filter((k) => !k.startsWith('画面')).length}）・合計 ${Object.values(before).reduce((t, x) => t + x.length, 0)} 文字・違い ${different}`);
if (unused.length) console.log(`一度も当てはまらなかった「決めた変更」: ${unused.join('・')}`);
process.exitCode = different || unused.length ? 1 : 0;
