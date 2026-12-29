"use strict";
const CACHE_NAME = "equal-love-photo-manager-public-v10301";
const APP_SHELL = [
  "./",
  "./index.html",
  "./css/style.css?v=1.03.01",
  "./js/ui.js?v=1.03.01",
  "./js/rules.js?v=1.03.01",
  "./js/groups.js?v=1.03.01",
  "./js/storage.js?v=1.03.01",
  "./js/backup.js?v=1.03.01",
  "./js/image-safety.js?v=1.03.01",
  "./js/photo-store.js?v=1.03.01",
  "./js/master.js?v=1.03.01",
  "./js/top.js?v=1.03.01",
  "./js/app.js?v=1.03.01",
  "./js/bootstrap.js?v=1.03.01",
  "./data/events.json?v=1.03.01",
  "./data/members.json?v=1.03.01",
  "./data/not-equal-me/events.json?v=1.03.01",
  "./data/not-equal-me/members.json?v=1.03.01",
  "./data/nearly-equal-joy/events.json?v=1.03.01",
  "./data/nearly-equal-joy/members.json?v=1.03.01",
  "./data/positions.json?v=1.03.01",
  "./data/config.json?v=1.03.01",
  "./manifest.webmanifest?v=1.03.01",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png"
];
// Ver1.01.02：あとから追加した生写真セットのファイル。アプリのバージョンを上げずに反映させる。
// Ver1.03.00：前回の内容をすぐ返し、裏で新しいものを確かめる（開くたびに通信を待たせないため）。
// 変わっていたら保存し直して、開いている画面へ知らせる。前回の内容が無い時だけ、通信を待つ。
const FRESH_DATA = [
  "./data/events-add.json",
  "./data/not-equal-me/events-add.json",
  "./data/nearly-equal-joy/events-add.json"
];
// Ver1.03.00：文字のファイル。取れなくても、端末の文字で使えるので、更新は止めない
const FONT_FILES = [
  "./fonts/zen-maru-gothic-500.woff2",
  "./fonts/zen-maru-gothic-700.woff2"
];
const SCOPE_PATH = new URL("./", self.registration.scope).pathname;
const ALLOWED_ASSET_URLS = new Set(
  APP_SHELL.concat(FONT_FILES)
    .filter(item => item !== "./" && item !== "./index.html")
    .map(item => new URL(item, self.registration.scope).href)
);
const FRESH_DATA_URLS = new Set(FRESH_DATA.map(item => new URL(item, self.registration.scope).href));

function isAppShellDocument(request, url) {
  if (request.mode !== "navigate" || url.origin !== self.location.origin) return false;
  return url.pathname === SCOPE_PATH || url.pathname === `${SCOPE_PATH}index.html`;
}

function canCache(request, response) {
  if (!response || !response.ok || response.type !== "basic") return false;
  const url = new URL(request.url);
  const isAllowedAsset = ALLOWED_ASSET_URLS.has(url.href) || FRESH_DATA_URLS.has(url.href);
  if (!isAppShellDocument(request, url) && !isAllowedAsset) return false;
  const type = response.headers.get("content-type") || "";
  if (url.pathname.endsWith(".js")) return type.includes("javascript") || type.includes("text/plain");
  if (url.pathname.endsWith(".json") || url.pathname.endsWith(".webmanifest")) return type.includes("json") || type.includes("manifest") || type.includes("text/plain");
  if (url.pathname.endsWith(".css")) return type.includes("text/css") || type.includes("text/plain");
  if (/\.(png|jpg|jpeg|webp)$/.test(url.pathname)) return type.startsWith("image/");
  if (url.pathname.endsWith(".woff2")) return type.includes("font") || type.includes("octet-stream");
  return url.pathname.endsWith("/") || url.pathname.endsWith("index.html") || type.includes("text/html");
}

// 追加データの形か。一覧（events）があり、別のグループのものだけになっていないこと（ID の頭の文字は js/groups.js と同じ）
function isAdditions(request, text) {
  let list;
  try { const data = JSON.parse(text); list = Array.isArray(data) ? data : data?.events; } catch (error) { return false; }
  if (!Array.isArray(list)) return false;
  const others = {"/data/not-equal-me/": /^nme-/, "/data/nearly-equal-joy/": /^njy-/};
  const own = Object.entries(others).find(([folder]) => request.url.includes(folder))?.[1];
  const owns = id => typeof id === "string" && (own ? own.test(id) : !Object.values(others).some(prefix => prefix.test(id)));
  return !list.length || list.some(item => owns(item?.id));
}

// 追加データを通信で取り直す。正しい形で、前回と違う時だけ保存して知らせる（壊れた応答で、前回の内容を消さない）
async function refreshData(request, cachePromise, cachedPromise) {
  const response = await fetch(request, {cache:"no-store"});
  if (!canCache(request, response)) return response;
  const [cache, cached, text] = await Promise.all([cachePromise, cachedPromise, response.clone().text()]);
  const before = cached ? await cached.clone().text() : null;
  if (before === text) return response;
  if (!isAdditions(request, text)) return response;
  try { await cache.put(request, response.clone()); } catch (error) { console.warn("追加データのキャッシュに失敗", error); return response; }
  if (before !== null) for (const client of await self.clients.matchAll({type:"window"})) client.postMessage({type:"DATA_UPDATED", url:request.url});
  return response;
}

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      await cache.addAll(APP_SHELL);
      // 追加ファイルは未作成でも構わないため、失敗してもインストールを止めない
      await Promise.all(FONT_FILES.map(item => cache.add(item).catch(() => {})));
      await Promise.all(FRESH_DATA.map(async item => {
        const request = new Request(item);
        const response = await fetch(request, {cache:"no-store"});
        if (canCache(request, response) && isAdditions(request, await response.clone().text())) await cache.put(request, response);
      }).map(work => work.catch(() => {})));
    })
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => /^equal-love-photo-manager-public-v[0-9]+$/.test(key) && key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", event => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
  // Ver1.01.15：画面が、待機中の版が自分と同じかどうかを確かめるための問い合わせ
  if (event.data?.type === "GET_VERSION") event.ports[0]?.postMessage({cacheName: CACHE_NAME});
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  // Ver1.01.02：アプリ本体のページ以外（管理ツールなど）は、
  // オフライン用のindex.htmlとして保存しないよう対象を限定する
  if (isAppShellDocument(event.request, url)) {
    // Keep the installed shell coherent with its versioned scripts until the next worker activates.
    event.respondWith(caches.open(CACHE_NAME).then(async cache => {
      const cached = await cache.match("./index.html");
      if (cached) return cached;
      return fetch(event.request, {cache:"no-store"});
    }));
    return;
  }
  if (event.request.mode === "navigate") return;

  if (FRESH_DATA_URLS.has(url.href)) {
    const cachePromise = caches.open(CACHE_NAME);
    const cachedPromise = cachePromise.then(cache => cache.match(event.request));
    const freshPromise = refreshData(event.request, cachePromise, cachedPromise);
    event.waitUntil(freshPromise.catch(() => {}));
    event.respondWith((async () => {
      const cached = await cachedPromise;
      if (cached) return cached.clone();
      try { return await freshPromise; } catch (error) {
        return new Response('{"events":[]}', {headers:{"content-type":"application/json"}});
      }
    })());
    return;
  }

  if (!ALLOWED_ASSET_URLS.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(event.request);
    if (cached) return cached;
    return fetch(event.request);
  })());
});
