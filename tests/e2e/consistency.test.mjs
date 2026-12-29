// @ts-check
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, openApp, openMemberByName, writeSnapshot, keyOf, waitReady, readSnapshot } from '../helpers/app.mjs';
import { loadMasterData, eventAvailableForMember, positionIdsOf, yearOf, computeExpectations } from '../../scripts/lib/master-data.mjs';

/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
/** @type {ReturnType<typeof loadMasterData>} */ let data;
before(async () => { env = await launch(); data = loadMasterData(env.root); });
after(async () => { await env.close(); });

const EMPTY = { format: 1, revision: 1, countVersions: {}, countEpoch: 0, history: [], signNotesDone: true, preferences: {}, oshis: {}, notes: {}, counts: {}, signs: {}, wants: {} };

/** 描画が落ち着く（件数が変わらなくなる）まで待って件数を返す。一覧は段階的に描画される。 @param {import('playwright').Page} page @param {string} selector */
async function settledCount(page, selector) {
  let last = -1;
  let stable = 0;
  const start = Date.now();
  while (Date.now() - start < 15000) {
    const now = await page.locator(selector).count();
    stable = now === last ? stable + 1 : 0;
    last = now;
    if (stable >= 4) return now;
    await page.waitForTimeout(150);
  }
  return last;
}

/** アプリの検索と同じ正規化（NFKC・小文字・カタカナ→ひらがな・空白記号の除去）を、テスト側で独立に実装したもの。 @param {unknown} value */
function normalizeSearch(value) {
  return String(value || '').normalize('NFKC').toLowerCase()
    .replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .replace(/[\s\u3000・･「」『』（）()【】\-_./、。,!?~〜♡♪"']/g, '');
}
/** 検索対象の全文（期間・イベント名・作品・正式名・ID・カテゴリ・IDから作る別名）。アプリの eventSearchText と同じ構成。 @param {any} e */
function searchTextOf(e) {
  const parts = String(e.id || '').match(/(20\d{2})-(\d{2})/);
  const aliases = parts ? [`${parts[1]}/${Number(parts[2])}`, `${parts[1]}年${Number(parts[2])}月`, `${parts[1]}${parts[2]}`] : [];
  return normalizeSearch([e.period, e.eventName, e.work, e.officialName, e.id, e.category, ...aliases].join(' '));
}

/** マスター全体から、あるメンバーの期待値（独立実装）を作る。 @param {NonNullable<typeof data.members[number]>} member */
function oracle(member) {
  const events = [...data.events, ...data.additions].filter((e) => eventAvailableForMember(member, e));
  /** @type {Record<string, number>} */ const category = {};
  /** @type {Record<string, number>} */ const year = {};
  let types = 0;
  for (const e of events) {
    const n = positionIdsOf(e, data.positions).length;
    types += n;
    category[e.category] = (category[e.category] || 0) + n;
    year[yearOf(e)] = (year[yearOf(e)] || 0) + n;
  }
  return { events, types, category, year };
}

/** 先頭から数セットに所持を仕込む。 @param {NonNullable<typeof data.members[number]>} member @param {ReturnType<typeof oracle>} o */
function seedFor(member, o) {
  /** @type {Record<string, number>} */ const counts = {};
  const picks = o.events.slice(0, 4);
  picks.forEach((e, i) => { counts[keyOf(e.id, member.id, 'yori')] = i + 1; });
  const withChuu = o.events[4];
  if (withChuu) counts[keyOf(withChuu.id, member.id, 'chuu')] = 120;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { counts, total, kinds: Object.keys(counts).length };
}

const summaryOf = (/** @type {import('playwright').Page} */ page) =>
  page.evaluate(() => Object.fromEntries(['ownedTotal', 'ownedTypes', 'completeSets', 'compRateText', 'compRateDetail'].map((id) => [id, (document.getElementById(id)?.textContent || '').trim().replace(/\s+/g, ' ')])));


test('分母: 全メンバーの「全種類数」が、マスターから独立計算した値と一致する（画面のコンプ率詳細）', async () => {
  const expectations = computeExpectations(data);
  const s = await env.newSession();
  const { page, pageErrors } = await openApp(s);
  for (const member of data.members) {
    const o = oracle(member);
    assert.equal(o.types, expectations.perMember[member.id].types, `${member.id}: 期待値の計算が内部で不一致`);
    const seed = seedFor(member, o);
    await writeSnapshot(page, { ...EMPTY, counts: seed.counts });
    await page.reload();
    await waitReady(page);
    await openMemberByName(page, member.name);
    const got = await summaryOf(page);
    assert.equal(got.ownedTotal, String(seed.total), `${member.id}: 総所持枚数`);
    assert.equal(got.ownedTypes, String(seed.kinds), `${member.id}: 所持種類数`);
    assert.match(got.compRateDetail, new RegExp(`^${seed.kinds} / ${o.types}種$`), `${member.id}: コンプ率の分母（期待 ${o.types}）: ${got.compRateDetail}`);
    const pct = Math.floor((seed.kinds / o.types) * 100);
    assert.match(got.compRateText, new RegExp(`^${pct}%$|^${Math.round((seed.kinds / o.types) * 100)}%$`), `${member.id}: コンプ率 ${got.compRateText}`);
    const cards = await settledCount(page, '#eventList .event-card');
    assert.equal(cards, o.events.length, `${member.id}: 表示セット数（卒業・対象外の判定）`);
  }
  assert.deepEqual(pageErrors, []);
});

test('統計: カテゴリ別・年代別の分母が、独立計算と一致する（先頭の現役メンバー・卒業メンバー）', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  const targets = [data.members.find((m) => m.status === 'active'), data.members.find((m) => m.status === 'graduated')].filter(Boolean);
  assert.ok(targets.length >= 1);
  for (const member of /** @type {NonNullable<typeof data.members[number]>[]} */ (targets)) {
    const o = oracle(member);
    const seed = seedFor(member, o);
    await writeSnapshot(page, { ...EMPTY, counts: seed.counts });
    await page.reload();
    await waitReady(page);
    await openMemberByName(page, member.name);
    await page.locator('[data-page="stats"]').first().click();
    await page.locator('#statsPage').waitFor({ state: 'visible' });
    const text = await page.locator('#statsPage').innerText();
    for (const [category, n] of Object.entries(o.category)) {
      assert.match(text, new RegExp(`${category}\\s+\\d+/${n}種`), `${member.id}: カテゴリ「${category}」の分母 ${n}`);
    }
    for (const [year, n] of Object.entries(o.year)) {
      if (year === '不明') continue;
      assert.match(text, new RegExp(`${year}年\\s+\\d+/${n}種`), `${member.id}: ${year}年の分母 ${n}`);
    }
  }
});

test('検索: 作品名での絞り込みが、該当セットだけに絞る（件数がマスターと一致）', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  await openMemberByName(page, member.name);
  const o = oracle(member);
  const all = await settledCount(page, '#eventList .event-card');
  assert.equal(all, o.events.length);
  const sample = o.events[Math.floor(o.events.length / 2)];
  const word = String(sample.work || sample.officialName).slice(0, 6);
  const needle = normalizeSearch(word);
  assert.ok(needle.length > 0, '検索語が正規化後に空になる（テストデータの選び方の問題）');
  const expected = o.events.filter((e) => searchTextOf(e).includes(needle)).length;
  assert.ok(expected >= 1, '期待件数が0（テストの前提が成り立たない）');
  await page.locator('#openCollectionSearchButton').click();
  await page.locator('#searchInput').fill(word);
  await page.waitForTimeout(600);
  const filtered = await settledCount(page, '#eventList .event-card');
  assert.equal(filtered, expected, `検索結果(${filtered})がマスターから独立計算した件数(${expected})と一致しない`);
  assert.ok(filtered < all || expected === all, '絞り込まれていない');
  // 表記ゆれ（カタカナ⇄ひらがな・全角半角）でも同じ件数になること
  const variant = word.replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
  if (variant !== word) {
    await page.locator('#searchInput').fill(variant);
    await page.waitForTimeout(600);
    assert.equal(await settledCount(page, '#eventList .event-card'), expected, 'ひらがな表記で件数が変わる');
  }
  await page.locator('#searchInput').fill('存在しない検索語ZZZZZZZZ');
  await page.waitForTimeout(600);
  assert.equal(await settledCount(page, '#eventList .event-card'), 0);
  await page.locator('#searchInput').fill('');
  await page.waitForTimeout(600);
  assert.equal(await settledCount(page, '#eventList .event-card'), all);
});

test('コンプ: あるセットの全ポジションを所持すると「コンプ済み」として数えられる', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const o = oracle(member);
  const event = o.events[0];
  /** @type {Record<string, number>} */ const counts = {};
  for (const p of positionIdsOf(event, data.positions)) counts[keyOf(event.id, member.id, p)] = 1;
  await writeSnapshot(page, { ...EMPTY, counts });
  await page.reload();
  await waitReady(page);
  await openMemberByName(page, member.name);
  const got = await summaryOf(page);
  assert.equal(got.completeSets, '1');
  assert.equal(got.ownedTypes, String(Object.keys(counts).length));
  assert.equal((await readSnapshot(page)).counts[keyOf(event.id, member.id, 'yori')], 1);
});

test('統計（KI-001）: 上の4つの欄が正しい値で、「コンプセット」は全種類そろったセットの数になる（undefined が出ない）', async () => {
  const s = await env.newSession();
  const { page } = await openApp(s);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const o = oracle(member);
  /** @type {Record<string, number>} */ const counts = {};
  const [a, b, c] = o.events;
  for (const e of [a, b]) for (const p of positionIdsOf(e, data.positions)) counts[keyOf(e.id, member.id, p)] = 2; // 全種類そろったセットを2つ
  counts[keyOf(c.id, member.id, positionIdsOf(c, data.positions)[0])] = 1; // そろっていないセット
  await writeSnapshot(page, { ...EMPTY, counts });
  await page.reload();
  await waitReady(page);
  await openMemberByName(page, member.name);
  await page.locator('[data-page="stats"]').first().click();
  await page.locator('#statsPage').waitFor({ state: 'visible' });
  assert.doesNotMatch(await page.locator('#statsPage').innerText(), /undefined|NaN|直筆/);
  const cells = await page.locator('#statsPage .big-stat').evaluateAll((els) => els.map((el) => [el.querySelector('span')?.textContent, el.querySelector('b')?.textContent]));
  const types = Object.keys(counts).length;
  assert.deepEqual(cells, [
    ['総所持枚数', String(Object.values(counts).reduce((x, y) => x + y, 0))],
    ['所持種類数', String(types)],
    ['コンプセット', '2'],
    ['全体コンプ率', `${Math.round((types / o.types) * 100)}%`],
  ]);
});
