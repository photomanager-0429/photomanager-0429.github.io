// @ts-check
/**
 * E2E 共通ヘルパー。Playwright 本体（ライブラリ）だけを使い、@playwright/test は使わない。
 *
 * 方針（テストのためにセキュリティを緩めない）:
 *  - CSP を回避しない（bypassCSP を使わない）。ページ内評価は page.evaluate(関数) のみ。文字列評価はCSPで拒否される。
 *  - 外部ホストへの通信はコンテキスト単位でブロックし、試行を記録する（意図しない外部通信の検出）。
 *  - 対象ルートは環境変数 PM_ROOT（既定: リポジトリ直下）。CI では dist/ を対象にする。
 *  - ブラウザは環境変数 PM_BROWSER（chromium〔既定〕・webkit。Phase 1A-5）。WebKit は tests/webkit/ から最低限の操作だけを動かす。
 *    Linux の WebKit は iOS Safari と同じではないので、iPhone の実機確認の代わりにはしない。
 *  - WebKit のときだけ、テスト用サーバーが HTML の CSP から upgrade-insecure-requests の1語を外して返す
 *    （stripUpgradeInsecureRequests。理由はその関数の説明。ほかの指示は変えず、CSP の回避〔bypassCSP〕もしない）。
 *  - Service Worker は、どちらのブラウザでも有効にする（serviceWorkersFor）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, webkit } from 'playwright';
import { startStaticServer } from './static-server.mjs';
import { resolveRoot } from '../../scripts/lib/paths.mjs';

export const IDB_NAME = 'equal-love-photo-manager-collection';
/** ＝LOVE の画面。第2回（1.02.00）から、"/" は3グループを選ぶトップになった（1.01.17 以前でも、このアドレスで ＝LOVE が開く） */
export const HOME = '/?group=equal-love';

/** @typedef {import('playwright').Page} Page */
/** @typedef {import('playwright').BrowserContext} BrowserContext */

const UIR = 'upgrade-insecure-requests';

/**
 * CSP の meta から upgrade-insecure-requests だけを外す（WebKit で動かすときだけ使う）。
 * WebKit は 127.0.0.1・localhost にもこの指示を適用し、http のテスト用サーバーからの読み込みを https に書き換えて失敗させる
 * （Chromium・Firefox は書き換えない。WebKit Bug 250776）。本番は https で配信するので、この指示は本番では何も変えない。
 * 外すのは CSP の最後の「; upgrade-insecure-requests」だけで、それ以外の指示は1文字も変えない（tests/static/csp.test.mjs で確認）。
 * CSP の書き方が変わって最後以外に現れたら、黙って通さずに例外にする。
 * @param {string} html
 */
export function stripUpgradeInsecureRequests(html) {
  const out = html.replace(/;\s*upgrade-insecure-requests(?="\s*\/?>)/, '');
  if (out.includes(UIR)) throw new Error(`${UIR} を CSP の最後の指示として外せません（CSP の書き方が変わった。tests/helpers/app.mjs を見直す）`);
  return out;
}

/**
 * 新しいセッションの Service Worker の扱いの既定（呼び出し側が指定しなければこれを使う）。
 * 以前は、更新確認（registration.update()）の失敗をアプリが受け止めていなかったため（KI-008）、WebKit では登録を止めていた。
 * Ver1.01.15 で直したので、WebKit でも利用者と同じく有効にする。
 * @param {string} name
 * @returns {'allow'|'block'}
 */
export function serviceWorkersFor(name) {
  if (name !== 'webkit' && name !== 'chromium') throw new Error(`知らないブラウザです: ${name}`);
  return 'allow';
}

/** 公開を止めているグループを、公開に直す（js/groups.js の文字） @param {string} text */
export const publishAll = (text) => text.replace(/(prefix:"[a-z-]*",published:)false(,since:)/g, '$1true$2');
/**
 * 緊急でグループの公開を止めた版（published:false。docs/ROLLBACK.md）でも、3グループの試験をそのまま続けられるように、
 * 公開に直した複製で動かす。どのグループも止めていなければ、元のフォルダをそのまま使う。
 * @param {string} root @returns {{root: string, temp: string}}
 */
function withAllGroups(root) {
  const file = path.join(root, 'js', 'groups.js');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (publishAll(text) === text) return { root, temp: '' };
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-all-groups-'));
  fs.cpSync(root, temp, { recursive: true, filter: (src) => !/[\\/](node_modules|dist|build|\.git|\.scratch|test-results)([\\/]|$)/.test(src.slice(root.length)) });
  fs.writeFileSync(path.join(temp, 'js', 'groups.js'), publishAll(text));
  return { root: temp, temp };
}

/**
 * @param {{root?: string}} [options]
 */
export async function launch(options = {}) {
  const { root, temp } = withAllGroups(options.root || resolveRoot([]));
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const name = process.env.PM_BROWSER || 'chromium';
  if (name !== 'chromium' && name !== 'webkit') throw new Error(`PM_BROWSER は chromium か webkit にしてください（${name}）`);
  const server = await startStaticServer({ root, transformHtml: name === 'webkit' ? stripUpgradeInsecureRequests : undefined });
  /** @type {import('playwright').Browser} */ let browser;
  try {
    browser = name === 'webkit'
      ? await webkit.launch({ headless: true })
      : await chromium.launch({ headless: true, args: asRoot || process.env.PM_NO_SANDBOX ? ['--no-sandbox'] : [] });
  } catch (error) {
    await server.close(); // 起動に失敗しても、テスト用サーバーを残してテストを止めたままにしない
    throw error;
  }
  /** @type {BrowserContext[]} */ const contexts = [];
  return {
    root,
    server,
    browser,
    /**
     * @param {{serviceWorkers?: 'allow'|'block', storageState?: any, allowHosts?: string[]}} [opts]
     */
    async newSession(opts = {}) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        serviceWorkers: opts.serviceWorkers || serviceWorkersFor(name),
        acceptDownloads: true,
        storageState: opts.storageState,
      });
      contexts.push(context);
      return wrap(context, server.origin, opts.allowHosts || []);
    },
    async close() {
      await Promise.allSettled(contexts.map((c) => c.close()));
      await browser.close();
      await server.close();
      if (temp) fs.rmSync(temp, { recursive: true, force: true });
    },
  };
}

/**
 * @param {BrowserContext} context
 * @param {string} origin
 * @param {string[]} allowHosts
 */
function wrap(context, origin, allowHosts) {
  /** @type {string[]} */ const blocked = [];
  /** @type {string[]} */ const requests = [];
  void context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) {
      requests.push(new URL(url).pathname);
      return route.continue();
    }
    if (allowHosts.some((h) => new URL(url).hostname === h)) return route.continue();
    blocked.push(url);
    return route.abort();
  });
  return { context, blocked, requests, origin };
}

/**
 * ページを開き、コンソールエラー・CSP違反・ダイアログを収集する。
 * @param {ReturnType<typeof wrap>} session
 * @param {{path?: string, dialogs?: 'accept'|'dismiss', wait?: boolean}} [opts]
 */
export async function openApp(session, opts = {}) {
  const page = await session.context.newPage();
  /** @type {string[]} */ const pageErrors = [];
  /** @type {string[]} */ const consoleErrors = [];
  /** @type {string[]} */ const dialogs = [];
  /** @type {string[]} */ const failedRequests = [];
  page.on('requestfailed', (request) => failedRequests.push(`${request.url()} ${request.failure()?.errorText || ''}`.trim()));
  page.on('pageerror', (error) => pageErrors.push(String(error && error.message)));
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') consoleErrors.push(`${message.type()}: ${message.text()}`);
  });
  page.on('dialog', (dialog) => {
    dialogs.push(`${dialog.type()}:${dialog.message().slice(0, 120)}`);
    void (opts.dialogs === 'dismiss' ? dialog.dismiss() : dialog.accept());
  });
  await page.goto(`${session.origin}${opts.path || HOME}`);
  if (opts.wait !== false) {
    try {
      await waitReady(page);
    } catch (error) {
      // 失敗の原因を CI のログだけで追えるように、ページで起きたことを添える（作業環境で動かせないブラウザ向け）
      const notes = [...pageErrors.map((e) => `例外: ${e}`), ...consoleErrors, ...failedRequests.map((r) => `読み込み失敗: ${r}`)];
      throw new Error(`${error instanceof Error ? error.message : String(error)}${notes.length ? `（ページの記録: ${notes.slice(0, 8).join(' ／ ')}）` : '（ページの記録なし）'}`);
    }
  }
  return { page, pageErrors, consoleErrors, dialogs };
}

/** 3グループを選ぶトップが、集計まで出そろうのを待つ。 @param {Page} page */
export async function waitTop(page) {
  await page.locator('#groupTop:not(.hidden) .group-card').first().waitFor();
  await pollPage(page, () => ![...document.querySelectorAll('.group-card-stats')].some((n) => /集計しています/.test(n.textContent || '')) && !!document.getElementById('topVersionLabel')?.textContent);
}

/** 初期化完了（ボタンのハンドラ配線）まで待つ。文字列評価は CSP で拒否されるため関数で繰り返す。 @param {Page} page */
export async function waitReady(page, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ok = await page.evaluate(() => !!document.getElementById('eventMatrixDashboardButton')?.onclick).catch(() => false);
    if (ok) return;
    await page.waitForTimeout(50);
  }
  throw new Error('アプリの初期化が完了しませんでした');
}

/**
 * Service Worker の登録と、アプリが開いた時に始める更新の確認が終わるまで待つ。登録と確認は、頼んだ順に1つずつ進む。
 * アプリは読み込みの完了（load）で登録し、登録が終わってから確認を頼むので、完了を待ってから2回頼む
 * （1回目が終わる時にはアプリの確認も頼まれていて、2回目はその後に終わる）。
 * 通信の途中で画面を読み込み直すと、WebKit は「… service-worker.js … due to access control checks.」とコンソールに書き、
 * Playwright がそれをページの例外として数える（docs/phase0/RESIDUAL_RISKS.md R-43）。例外の確認は緩めず、読み込み直す前にこれで待つ。
 * わざと重ねる試験（KI-008）は tests/webkit/service-worker.test.mjs にあり、そこでは使わない。
 * @param {Page} page
 */
export async function workerSettled(page) {
  await pollPage(page, () => document.readyState === 'complete', { timeout: 15000, message: 'ページの読み込みが終わりませんでした' });
  const done = await page.evaluate(() => Promise.race([
    navigator.serviceWorker.ready.then(async (registration) => { for (let i = 0; i < 2; i++) await registration.update().catch(() => {}); return true; }),
    new Promise((resolve) => { setTimeout(() => resolve(false), 15000); }),
  ]));
  if (!done) throw new Error('Service Worker の登録と更新の確認が終わりませんでした');
}

/**
 * 条件が真になるまで page.evaluate で繰り返し確認する。
 * @template T
 * @param {Page} page
 * @param {() => T | Promise<T>} fn
 * @param {{timeout?: number, interval?: number, message?: string}} [opts]
 * @returns {Promise<T>}
 */
export async function pollPage(page, fn, opts = {}) {
  const timeout = opts.timeout ?? 8000;
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    last = await page.evaluate(fn).catch(() => undefined);
    if (last) return /** @type {T} */ (last);
    await page.waitForTimeout(opts.interval ?? 50);
  }
  throw new Error(opts.message || `条件が成立しませんでした（${timeout}ms）。最後の値: ${JSON.stringify(last)}`);
}

/**
 * 保存領域（IndexedDB）のスナップショットを、アプリのコードを経由せず生で読む。
 * @param {Page} page
 * @returns {Promise<any>}
 */
export function readSnapshot(page) {
  return page.evaluate(
    (name) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains('snapshots')) {
            db.close();
            resolve(null);
            return;
          }
          const get = db.transaction('snapshots', 'readonly').objectStore('snapshots').get('collection');
          get.onsuccess = () => {
            db.close();
            resolve(get.result === undefined ? null : JSON.parse(JSON.stringify(get.result)));
          };
          get.onerror = () => {
            db.close();
            reject(get.error);
          };
        };
      }),
    IDB_NAME,
  );
}

/**
 * 保存領域に直接スナップショットを書く（旧版・特定状態の再現用）。アプリ読み込み前でも後でも使える。
 * @param {Page} page
 * @param {any} snapshot
 */
export function writeSnapshot(page, snapshot) {
  return page.evaluate(
    ({ name, value }) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains('snapshots')) request.result.createObjectStore('snapshots');
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('snapshots', 'readwrite');
          tx.objectStore('snapshots').put(value, 'collection');
          tx.oncomplete = () => {
            db.close();
            resolve(true);
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    { name: IDB_NAME, value: snapshot },
  );
}

/** 旧版（localStorage）形式のデータを仕込む。移行テスト用。 @param {Page} page @param {Record<string, unknown>} legacyKeys */
export function seedLocalStorage(page, legacyKeys) {
  return page.evaluate((entries) => {
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
  }, legacyKeys);
}

/** 保存領域の削除（テスト前の初期化）。 @param {Page} page */
export function clearStorage(page) {
  return page.evaluate(async (name) => {
    localStorage.clear();
    await new Promise((resolve) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = request.onerror = request.onblocked = () => resolve(true);
    });
  }, IDB_NAME);
}

/** 保存キー（eventId__memberId__positionId）。 @param {string} eventId @param {string} memberId @param {string} positionId */
export const keyOf = (eventId, memberId, positionId) => `${eventId}__${memberId}__${positionId}`;

/** メンバー一覧からメンバーを開く（UI操作）。 @param {Page} page @param {string} name */
export async function openMemberByName(page, name) {
  // 1.03.00 から、ホームに画像つきのカードを出している。前の版（ロールバック・複数の版の試験）では、「メンバーを選ぶ」を開いてから選ぶ
  const old = page.locator('#openMemberSelectorButton');
  if (await old.count()) await old.click();
  await page.locator('#homeMemberList > *, #homeGraduatedList > *, #memberGrid > *, #graduatedMemberGrid > *', { hasText: name }).first().click();
  await page.locator('#managerScreen').waitFor({ state: 'visible' });
}

/**
 * 現在開いているメンバー画面で、指定セットのスロットを操作する。
 * @param {Page} page
 * @param {string} eventId
 * @param {string} positionId
 */
export function slot(page, eventId, positionId) {
  const row = page.locator(`#eventList .event-card[data-event-id="${eventId}"] .pos-row[data-pos="${positionId}"]`).first();
  return { row, plus: row.locator('.plus'), minus: row.locator('.slot-minus'), count: () => row.locator('.num').innerText().then((t) => Number(t.trim())) };
}

/** バックアップ画面を開く。 @param {Page} page */
export async function openBackupPage(page) {
  await page.locator('#openSettingsButton').click();
  await page.locator('[data-settings-page="backup"]').click();
  await page.locator('#backupPage').waitFor({ state: 'visible' });
}
