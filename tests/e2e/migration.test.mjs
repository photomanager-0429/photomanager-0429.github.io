// @ts-check
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, openApp, readSnapshot, keyOf, seedLocalStorage, waitReady, pollPage } from '../helpers/app.mjs';
import { loadMasterData } from '../../scripts/lib/master-data.mjs';

/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
before(async () => { env = await launch(); });
after(async () => { await env.close(); });

const LEGACY = {
  counts: 'equal-love-photo-manager-counts-v03',
  signs: 'equal-love-photo-manager-signatures-v04',
  wants: 'equal-love-photo-manager-wants-v05',
  oshis: 'equal-love-photo-manager-oshi-v099',
  notes: 'equal-love-photo-manager-notes-v110',
  preferences: 'equal-love-photo-manager-preferences-v095',
  history: 'equal-love-photo-manager-auto-backups-v102',
};
const MARK = 'equal-love-photo-manager-collection-migrated-v1';

function ids() {
  const data = loadMasterData(env.root);
  const member = /** @type {NonNullable<typeof data.members[number]>} */ (data.members.find((m) => m.status === 'active'));
  const events = [...data.events].reverse().filter((e) => !(e.excludeMemberIds || []).includes(member.id)).slice(0, 2);
  return { member, events };
}

/**
 * 旧版（localStorage）形式のデータを、アプリ起動前に仕込む。
 * 注: 旧版の実データ形式は、js/storage.js の LEGACY キーと検証条件から再構築した「構築データ」であり、
 * 実際の旧版ビルドが出力したものではない（docs/phase0/UNVERIFIED.md に記載）。
 * @param {Record<string, unknown>} values
 */
async function openWithLegacy(values, wait = true) {
  const s = await env.newSession();
  const page = await s.context.newPage();
  await page.goto(`${s.origin}/manifest.webmanifest`); // 同一オリジンの非アプリページで localStorage を準備
  await seedLocalStorage(page, values);
  await page.close();
  return { s, ...(await openApp(s, { wait })) };
}

test('旧版データの移行: 所持・直筆・欲しい・メモ・推し・設定・履歴が新しい保存領域へ引き継がれる', async () => {
  const { member, events } = ids();
  const k0 = keyOf(events[0].id, member.id, 'yori');
  const k1 = keyOf(events[1].id, member.id, 'hiki');
  const { page, pageErrors } = await openWithLegacy({
    [LEGACY.counts]: { [k0]: 4, [k1]: 150 },
    [LEGACY.signs]: { [k0]: true },
    [LEGACY.wants]: { [k1]: true },
    [LEGACY.oshis]: { [member.id]: 'favorite' },
    [LEGACY.notes]: { [`${events[0].id}__${member.id}`]: '旧メモ' },
    [LEGACY.history]: [],
  });
  const snap = await readSnapshot(page);
  assert.ok(snap, '新しい保存領域が作られていない');
  assert.equal(snap.counts[k0], 4);
  assert.equal(snap.counts[k1], 150);
  assert.equal(snap.signs[k0], true);
  assert.equal(snap.wants[k1], true);
  assert.equal(snap.oshis[member.id], 'favorite');
  assert.match(snap.notes[`${events[0].id}__${member.id}`], /旧メモ/);
  assert.deepEqual(pageErrors, []);
});

test('旧版データの移行: 旧キーは削除されず、移行済みの印が付く（ロールバックできる）', async () => {
  const { member, events } = ids();
  const k0 = keyOf(events[0].id, member.id, 'yori');
  const { page } = await openWithLegacy({ [LEGACY.counts]: { [k0]: 2 } });
  await readSnapshot(page);
  const local = await page.evaluate((keys) => Object.fromEntries(keys.map((k) => [k, localStorage.getItem(k)])), [LEGACY.counts, MARK]);
  assert.equal(JSON.parse(/** @type {string} */ (local[LEGACY.counts]))[k0], 2, '旧データが消えた/書き換わった');
  assert.equal(local[MARK], '1');
});

test('旧版データの移行: 壊れた旧データは上書きせず、新しい保存領域を作らない', async () => {
  const { page, dialogs } = await openWithLegacy({ [LEGACY.counts]: '{broken json' }, false);
  await page.waitForTimeout(1500);
  const visible = await page.evaluate(() => document.body.innerText.slice(0, 400));
  console.log('  [観測] 壊れた旧データでの表示:', JSON.stringify(visible.replace(/\s+/g, ' ').slice(0, 160)), 'dialogs:', JSON.stringify(dialogs));
  const snap = await readSnapshot(page);
  assert.equal(snap, null, '壊れた旧データから保存領域が作られた');
  const raw = await page.evaluate((k) => localStorage.getItem(k), LEGACY.counts);
  assert.equal(raw, '{broken json');
  assert.match(visible, /旧データは上書きしていません/, '失敗の理由が利用者に表示されていない');
});

test('移行済みで新領域が消えた場合、旧版コピーからの自動復元を行わない（古い値で上書きしない）', async () => {
  const { member, events } = ids();
  const key = keyOf(events[0].id, member.id, 'yori');
  const { s, page } = await openWithLegacy({ [LEGACY.counts]: { [key]: 9 } });
  assert.ok(await readSnapshot(page), '移行が完了していない（テストの前提）');
  await page.close(); // 開いた接続が残ると削除が blocked になり、削除できたか確認できない
  const blank = await s.context.newPage();
  await blank.goto(`${s.origin}/manifest.webmanifest`);
  const outcome = await blank.evaluate(() => new Promise((resolve) => {
    const r = indexedDB.deleteDatabase('equal-love-photo-manager-collection');
    r.onsuccess = () => resolve('success'); r.onerror = () => resolve('error'); r.onblocked = () => resolve('blocked');
  }));
  assert.equal(outcome, 'success', `IndexedDB を削除できなかった: ${outcome}`);
  const gone = await blank.evaluate(async () => {
    const list = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : null;
    return list ? list.some((d) => d.name === 'equal-love-photo-manager-collection') : null;
  });
  if (gone !== null) assert.equal(gone, false, '削除後も DB が残っている');
  await blank.close();
  const reopened = await openApp(s, { wait: false });
  await reopened.page.waitForTimeout(1200);
  const snap = await readSnapshot(reopened.page);
  assert.equal(snap, null, '新領域が消えたのに旧コピーから自動復元された');
  void waitReady;
});

// ---- 実旧版（v1.01.13 相当）→ 現行版 の同一オリジン・アップグレード ----
// フィクスチャ tests/fixtures/legacy-v13.zip は ChatGPT 作成の Phase 0 一式に含まれていたもので、
// 旧版アプリ一式（localStorage 保存の版）が入っている。出所は当方で独立に確認できていない（docs/phase0/UNVERIFIED.md）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractZip } from '../helpers/zip.mjs';
import { fileURLToPath } from 'node:url';

// 旧版が読む形式で仕込む設定・履歴（実旧版が書いた実データではなく構築データ。UNVERIFIED に記載）
const LEGACY_PREFS = { sort: 'asc', oshiOnly: true };
const LEGACY_HISTORY = [{ createdAt: '2026-01-01T00:00:00.000Z', label: 'pm-test-history' }];
const LEGACY_ZIP_SHA256 = '759b240b36670c45fe11980688d3d6e78e15f111dda055cf074498cc0a0ed2a5';

test('実旧版アプリで操作したデータが、同一オリジンの現行版へ欠損なく引き継がれる', async () => {
  const zip = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/legacy-v13.zip');
  const { createHash } = await import('node:crypto');
  assert.equal(createHash('sha256').update(fs.readFileSync(zip)).digest('hex'), LEGACY_ZIP_SHA256, 'フィクスチャが想定と違う');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-legacy-'));
  try {
    extractZip(zip, tmp); // 外部コマンド非依存（Windows でも動く）
    const entries = fs.readdirSync(tmp);
    const legacyRoot = entries.length === 1 && fs.statSync(path.join(tmp, entries[0])).isDirectory() ? path.join(tmp, entries[0]) : tmp;
    assert.ok(fs.existsSync(path.join(legacyRoot, 'index.html')), '旧版の index.html が見つからない');
    const { member, events } = ids();
    const key = keyOf(events[0].id, member.id, 'yori');
    const key2 = keyOf(events[1].id, member.id, 'hiki');
    const s = await env.newSession({ serviceWorkers: 'block' });
    // 1) 旧版を配信して操作（旧版の localStorage 形式で保存される）
    env.server.setRoot(legacyRoot);
    const seed = await s.context.newPage();
    await seed.goto(`${s.origin}/manifest.webmanifest`);
    await seedLocalStorage(seed, { [LEGACY.counts]: { [key]: 100 }, [LEGACY.notes]: { [`${events[0].id}__${member.id}`]: '旧版メモ' }, [LEGACY.oshis]: { [member.id]: 'favorite' }, [LEGACY.signs]: { [key]: true }, [LEGACY.wants]: { [key2]: true }, [LEGACY.preferences]: LEGACY_PREFS, [LEGACY.history]: LEGACY_HISTORY });
    await seed.close();
    const old = await openApp(s);
    // 旧版アプリ自身のUIで +1 して、旧版が書いた値（101）を作る
    await old.page.locator('#eventMatrixDashboardButton').click();
    await old.page.locator('#matrixEventSelect').selectOption(events[0].id);
    await old.page.locator(`.matrix-plus[data-member="${member.id}"][data-position="yori"]`).click();
    const stored = await pollPage(old.page, () => {
      const v = JSON.parse(localStorage.getItem('equal-love-photo-manager-counts-v03') || '{}');
      return Object.values(v).includes(101) ? true : false;
    }, { message: '旧版UIの+1が保存されない' });
    assert.ok(stored);
    await old.page.close();
    // 2) 同じオリジンで現行版へ切り替え
    env.server.setRoot(env.root);
    const { page, pageErrors } = await openApp(s);
    const snap = await readSnapshot(page);
    assert.equal(snap.counts[key], 101); // 旧版UIで +1 した値
    assert.match(snap.notes[`${events[0].id}__${member.id}`], /旧版メモ/);
    assert.equal(snap.oshis[member.id], 'favorite');
    assert.equal(snap.signs[key], true, '直筆が引き継がれていない');
    assert.equal(snap.wants[key2], true, '欲しいが引き継がれていない');
    assert.equal(snap.preferences.sort, 'asc', '設定(sort)が引き継がれていない');
    assert.equal(snap.preferences.oshiOnly, true, '設定(oshiOnly)が引き継がれていない');
    assert.deepEqual(snap.history, LEGACY_HISTORY, '履歴が引き継がれていない');
    // 旧キーは削除されない（ロールバック可能）
    assert.equal(await page.evaluate((k) => JSON.parse(localStorage.getItem('equal-love-photo-manager-counts-v03') || '{}')[k], key), 101);
    assert.deepEqual(pageErrors, []);
  } finally {
    env.server.setRoot(env.root);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
