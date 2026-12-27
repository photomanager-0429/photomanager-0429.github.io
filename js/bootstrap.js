(() => {
  "use strict";
  const updateBanner = document.getElementById("updateBanner");
  const updateButton = document.getElementById("applyUpdateButton");
  const offlineBanner = document.getElementById("offlineBanner");

  const updateOnlineStatus = () => {
    if (offlineBanner) offlineBanner.classList.toggle("hidden", navigator.onLine);
  };
  window.addEventListener("online", updateOnlineStatus);
  window.addEventListener("offline", updateOnlineStatus);
  updateOnlineStatus();

  window.addEventListener("securitypolicyviolation", event => {
    console.warn("CSP blocked a resource", event.violatedDirective, event.blockedURI);
  });

  if (!("serviceWorker" in navigator)) return;

  const WORKER_URL = "./service-worker.js?v=1.01.17";
  // Ver1.01.15：Service Worker に版（キャッシュ名）を尋ねる。3秒以内に答えが無い時は空文字
  const askCacheName = worker => new Promise(resolve => {
    const channel = new MessageChannel();
    const finish = name => {clearTimeout(timer); channel.port1.close(); resolve(name);};
    const timer = setTimeout(() => finish(""), 3000);
    channel.port1.onmessage = event => finish(String(event.data?.cacheName || ""));
    try {worker.postMessage({type: "GET_VERSION"}, [channel.port2]);} catch (error) {finish("");}
  });
  const isPageVersion = name => name.endsWith(`-v${WORKER_URL.split("?v=")[1].replaceAll(".", "")}`);

  // Ver1.01.04：初めて開いた時はまだ切り替える旧版が無いので、再読み込みしない。
  // （以前は初回アクセスの直後に必ず1回、画面が勝手に読み込み直されていた）
  // Ver1.01.15：省くのは「初めて制御が始まった時」だけにする。開いたままのタブでも、その後の本当の更新では再読み込みする
  let controlled = !!navigator.serviceWorker.controller;
  let updateRequested = false;
  let refreshing = false;
  const refresh = () => {
    if (refreshing) return;
    refreshing = true;
    location.reload();
  };
  navigator.serviceWorker.addEventListener("controllerchange", async () => {
    if (controlled || updateRequested) return refresh();
    controlled = true;
    // 制御の無いまま開いていたタブに、別のタブで更新した新しい版の制御が始まった時は、画面も新しくする
    const worker = navigator.serviceWorker.controller;
    const name = worker ? await askCacheName(worker) : "";
    if (name && !isPageVersion(name)) refresh();
  });

  window.addEventListener("load", async () => {
    try {
      const registration = await navigator.serviceWorker.register(WORKER_URL, {scope: "./"});
      if (!registration) return;
      // Ver1.01.15：お知らせは、いま待機中の Service Worker に合わせて出し直す（前のものへの参照を残さない）。
      // 更新した直後は、登録するURLの ?v= が変わるため、同じ版の Service Worker がもう一度待機に入る。
      // 今の画面と同じ版なら、お知らせを出さない（次にアプリを開き直した時に静かに切り替わる）。
      // 版の答えが無い時は、今までどおりお知らせを出す（本当の更新を見落とさないため）。
      let announced = null;
      const review = async () => {
        if (!updateBanner || !updateButton) return;
        const worker = registration.waiting;
        if (announced && announced !== worker) {
          announced = null;
          updateButton.onclick = null;
          updateBanner.classList.add("hidden");
        }
        // 初めてのインストール（動いている版がまだ無い）は、更新ではない
        if (!worker || worker === announced || !registration.active) return;
        if (isPageVersion(await askCacheName(worker))) return;
        if (registration.waiting !== worker) return; // 尋ねている間に置き換わった（置き換わった方は、その状態の変化で確かめる）
        announced = worker;
        updateButton.onclick = () => {
          if (registration.waiting !== worker) {void review(); return;}
          updateRequested = true;
          worker.postMessage({type: "SKIP_WAITING"});
        };
        updateBanner.classList.remove("hidden");
      };
      const watched = new WeakSet();
      const watch = worker => {
        if (!worker || watched.has(worker)) return;
        watched.add(worker);
        worker.addEventListener("statechange", () => {void review();});
      };
      registration.addEventListener("updatefound", () => watch(registration.installing));
      // 登録した時点で、もう始まっているインストール（別のタブなど）と、待機中のものも見る
      watch(registration.installing);
      watch(registration.waiting);
      void review();
      // Ver1.01.15：更新の確認は、再読み込みやオフラインで中断されることがある。次に開いた時にまた確認するので、失敗は無視する
      registration.update().catch(() => {});
    } catch (error) {
      console.error("Service Worker registration failed:", error);
    }
  });
})();
