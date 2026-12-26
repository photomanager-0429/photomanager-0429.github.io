// @ts-check
/**
 * 更新のお知らせの状態管理（js/bootstrap.js）を、模擬の Service Worker 環境で確かめる（Phase 1 第5回 fix1。第三者監査 P1-R5-M01・M02・L01）。
 * 実際のブラウザでは起こしにくい順番（登録した時点でインストール中・版を尋ねている間の置き換え など）を、決まった順で再現する。
 * 実際のブラウザでの流れは tests/e2e/update.test.mjs・rollback.test.mjs・tests/webkit/service-worker.test.mjs。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { resolveRoot, readText } from '../../scripts/lib/paths.mjs';
import { currentVersion } from '../../scripts/version.mjs';

const root = resolveRoot([]);
const SOURCE = readText(root, 'js/bootstrap.js');
const cacheOf = (/** @type {string} */ v) => `equal-love-photo-manager-public-v${v.replace(/\./g, '')}`;
const SAME = cacheOf(currentVersion(root));
const NEWER = cacheOf('9.99.99');
const tick = (ms = 5) => new Promise((resolve) => { setTimeout(resolve, ms); });

class Worker extends EventTarget {
  /** @param {string} state @param {string|null} cacheName null なら版を答えない @param {number} [delay] 答えるまでの時間 */
  constructor(state, cacheName, delay = 0) { super(); this.state = state; this.cacheName = cacheName; this.delay = delay; /** @type {string[]} */ this.received = []; }
  /** @param {any} message @param {any[]} [ports] */
  postMessage(message, ports) {
    this.received.push(message.type);
    if (message.type === 'GET_VERSION' && this.cacheName !== null) setTimeout(() => ports?.[0].postMessage({ cacheName: this.cacheName }), this.delay);
  }
  /** @param {string} state */
  become(state) { this.state = state; this.dispatchEvent(new Event('statechange')); }
}

/** @param {{controller?: Worker|null, active?: Worker|null, waiting?: Worker|null, installing?: Worker|null}} initial */
async function boot({ controller = null, active = null, waiting = null, installing = null }) {
  let reloads = 0;
  const hidden = new Set(['hidden']);
  const banner = { classList: { add: (/** @type {string} */ c) => hidden.add(c), remove: (/** @type {string} */ c) => hidden.delete(c), toggle() {} } };
  /** @type {{onclick: null | (() => void)}} */ const button = { onclick: null };
  const registration = Object.assign(new EventTarget(), { active, waiting, installing, update: async () => {} });
  const container = Object.assign(new EventTarget(), { controller, register: async () => registration });
  const windowTarget = new EventTarget();
  /** @type {any} */ const elements = { updateBanner: banner, applyUpdateButton: button };
  vm.runInNewContext(SOURCE, {
    document: { getElementById: (/** @type {string} */ id) => elements[id] || null },
    navigator: { serviceWorker: container, onLine: true }, window: windowTarget, location: { reload: () => { reloads++; } },
    MessageChannel, console, clearTimeout, setTimeout: (/** @type {() => void} */ fn, /** @type {number} */ ms) => setTimeout(fn, ms / 50), // 3秒 → 60ミリ秒
  });
  windowTarget.dispatchEvent(new Event('load'));
  await tick();
  return {
    registration, button,
    shown: () => !hidden.has('hidden'),
    reloads: () => reloads,
    /** インストールが終わり、待機に入る（前に待機していたものは不要になる） @param {Worker} w */
    toWaiting(w) { const old = registration.waiting; if (registration.installing === w) registration.installing = null; registration.waiting = w; if (old) old.become('redundant'); w.become('installed'); },
    /** 新しいインストールが見つかる @param {Worker} w */
    found(w) { registration.installing = w; registration.dispatchEvent(new Event('updatefound')); },
    /** 動き始め、このページを制御する @param {Worker} w */
    activate(w) { if (registration.waiting === w) registration.waiting = null; registration.active = w; w.become('activating'); container.controller = w; container.dispatchEvent(new Event('controllerchange')); },
  };
}

test('更新（P1-R5-M01）: 初めて開いたタブは、制御が始まっただけでは再読み込みしない。開いたままでも、その後の本当の更新では1回だけ再読み込みする', async () => {
  const first = new Worker('installing', SAME);
  const p = await boot({ installing: first });
  p.toWaiting(first); await tick();
  p.activate(first); await tick(20);
  assert.equal(p.reloads(), 0, '初めて制御が始まっただけで再読み込みした');
  assert.equal(p.shown(), false, '初めてのインストールでお知らせが出た');
  const next = new Worker('installing', NEWER);
  p.found(next); p.toWaiting(next); await tick(20);
  assert.equal(p.shown(), true);
  p.button.onclick?.();
  assert.deepEqual(next.received.filter((t) => t === 'SKIP_WAITING'), ['SKIP_WAITING']);
  p.activate(next); await tick(20);
  assert.equal(p.reloads(), 1, '本当の更新の後に再読み込みしない');
});

test('更新（P1-R5-M01）: 制御の無いまま開いていたタブは、別のタブで更新した新しい版の制御が始まったら再読み込みし、同じ版・答えが無いなら再読み込みしない', async () => {
  for (const [name, expected] of /** @type {[string|null, number][]} */ ([[NEWER, 1], [SAME, 0], [null, 0]])) {
    const p = await boot({ active: new Worker('activated', SAME) });
    p.activate(new Worker('activated', name)); await tick(100);
    assert.equal(p.reloads(), expected, String(name));
  }
  // 制御の無いタブでも、自分で更新ボタンを押したなら、答えの無い版でも再読み込みする
  const silent = new Worker('installed', null);
  const p = await boot({ active: new Worker('activated', SAME), waiting: silent });
  await tick(100); assert.equal(p.shown(), true);
  p.button.onclick?.(); p.activate(silent); await tick(20);
  assert.equal(p.reloads(), 1);
});

test('更新（P1-R5-M01）: 初めて開いたままのタブで、別のタブが版を答えない版（ロールバックなど）へ更新しても、1回だけ再読み込みする', async () => {
  const first = new Worker('installing', SAME);
  const p = await boot({ installing: first });
  p.toWaiting(first); p.activate(first); await tick(20);
  assert.equal(p.reloads(), 0);
  p.activate(new Worker('activated', null)); await tick(20); // このタブではボタンを押していない
  assert.equal(p.reloads(), 1);
  p.activate(new Worker('activated', NEWER)); await tick(20); // 続けて切り替わっても、重ねて呼ばない
  assert.equal(p.reloads(), 1);
});

test('更新: 初めてのインストールは、版の答えが遅い・無いときでも、お知らせを出さず、再読み込みもしない', async () => {
  const first = new Worker('installing', null);
  const p = await boot({ installing: first });
  p.toWaiting(first); await tick(120);
  assert.equal(p.shown(), false);
  p.activate(first); await tick(120);
  assert.deepEqual([p.shown(), p.reloads()], [false, 0]);
});

test('更新（P1-R5-M02）: 登録した時点でもう始まっていたインストールも、終わったらお知らせを出す（updatefound が来なくても）', async () => {
  const active = new Worker('activated', SAME);
  const running = new Worker('installing', NEWER);
  const p = await boot({ controller: active, active, installing: running });
  assert.equal(p.shown(), false);
  p.toWaiting(running); await tick(20);
  assert.equal(p.shown(), true, '別のタブなどで始まっていた更新を見落とした');
  // 登録した時点で待機中のものも出す
  const waiting = await boot({ controller: active, active, waiting: new Worker('installed', NEWER) });
  await tick(20);
  assert.equal(waiting.shown(), true);
});

test('更新（P1-R5-L01）: 待機中のものが置き換わったら、古いお知らせとボタンを外す。同じ版に置き換わればお知らせは消え、新しい版なら新しい方を指す', async () => {
  const active = new Worker('activated', SAME);
  const old = new Worker('installed', NEWER);
  const p = await boot({ controller: active, active, waiting: old });
  await tick(20); assert.equal(p.shown(), true);
  const oldClick = p.button.onclick;
  const same = new Worker('installing', SAME);
  p.found(same); p.toWaiting(same); await tick(20);
  assert.equal(p.shown(), false, '同じ版に置き換わったのに、古いお知らせが残っている');
  assert.equal(p.button.onclick, null, '古いボタンの動作が残っている');
  oldClick?.(); // 取り外す直前に押された場合でも、もう待機していないものへは送らない
  assert.ok(!old.received.includes('SKIP_WAITING'));
  assert.ok(!same.received.includes('SKIP_WAITING'), '同じ版を強制的に有効にした');
  const newest = new Worker('installing', cacheOf('9.99.98'));
  p.found(newest); p.toWaiting(newest); await tick(20);
  assert.equal(p.shown(), true);
  p.button.onclick?.();
  assert.ok(newest.received.includes('SKIP_WAITING') && !old.received.includes('SKIP_WAITING'), '新しい方を指していない');
  // 動き始めたら（別のタブで更新した場合も）お知らせを外す
  p.activate(newest); await tick(20);
  assert.equal(p.shown(), false);
  assert.equal(p.reloads(), 1);
});

test('更新（P1-R5-L01）: 版を尋ねている間に置き換わったものは、後から答えが届いてもお知らせの対象にしない', async () => {
  const active = new Worker('activated', SAME);
  const slow = new Worker('installed', NEWER, 40);
  const p = await boot({ controller: active, active, waiting: slow });
  const same = new Worker('installing', SAME);
  p.found(same); p.toWaiting(same);
  await tick(120);
  assert.equal(p.shown(), false, '置き換わった後に、古いもののお知らせが出た');
  assert.equal(p.button.onclick, null);
});

test('更新（KI-007）: 同じ版ならお知らせを出さず、強制的に有効にもしない。答えが無ければお知らせを出す', async () => {
  const active = new Worker('activated', SAME);
  const same = new Worker('installed', SAME);
  const quiet = await boot({ controller: active, active, waiting: same });
  await tick(100);
  assert.equal(quiet.shown(), false);
  assert.deepEqual([...new Set(same.received)], ['GET_VERSION']);
  const silent = await boot({ controller: active, active, waiting: new Worker('installed', null) });
  await tick(20); assert.equal(silent.shown(), false, '答えを待たずに決めた');
  await tick(100); assert.equal(silent.shown(), true, '答えない版の更新を見落とした');
});
