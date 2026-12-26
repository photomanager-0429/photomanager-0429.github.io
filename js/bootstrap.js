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

  // Ver1.01.04：初めて開いた時はまだ切り替える旧版が無いので、再読み込みしない。
  // （以前は初回アクセスの直後に必ず1回、画面が勝手に読み込み直されていた）
  const hadController = !!navigator.serviceWorker.controller;
  let refreshing = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (refreshing || !hadController) return;
    refreshing = true;
    location.reload();
  });

  const WORKER_URL = "./service-worker.js?v=1.01.15";
  // Ver1.01.15：更新した直後は、登録するURLの ?v= が変わるため、同じ版の Service Worker がもう一度待機に入る。
  // 待機中のものに版を尋ね、今の画面と同じ版なら、更新のお知らせを出さない（次にアプリを開き直した時に静かに切り替わる）。
  // 答えが無い時は、今までどおりお知らせを出す（本当の更新を見落とさないため）。
  const isSameVersion = worker => new Promise(resolve => {
    const channel = new MessageChannel();
    const finish = same => {clearTimeout(timer); channel.port1.close(); resolve(same);};
    const timer = setTimeout(() => finish(false), 3000);
    const suffix = `-v${WORKER_URL.split("?v=")[1].replaceAll(".", "")}`;
    channel.port1.onmessage = event => finish(String(event.data?.cacheName || "").endsWith(suffix));
    try {worker.postMessage({type: "GET_VERSION"}, [channel.port2]);} catch (error) {finish(false);}
  });

  window.addEventListener("load", async () => {
    try {
      const registration = await navigator.serviceWorker.register(WORKER_URL, {scope: "./"});
      if (!registration) return;
      const showUpdate = async worker => {
        if (!worker || !updateBanner || !updateButton) return;
        if (await isSameVersion(worker)) return;
        if (worker.state !== "installed") return; // 尋ねている間に、もっと新しい版へ置き換わった
        updateBanner.classList.remove("hidden");
        updateButton.onclick = () => worker.postMessage({type: "SKIP_WAITING"});
      };
      if (registration.waiting) showUpdate(registration.waiting);
      registration.addEventListener("updatefound", () => {
        const worker = registration.installing;
        worker?.addEventListener("statechange", () => {
          if (worker.state === "installed" && navigator.serviceWorker.controller) showUpdate(worker);
        });
      });
      // Ver1.01.15：更新の確認は、再読み込みやオフラインで中断されることがある。次に開いた時にまた確認するので、失敗は無視する
      registration.update().catch(() => {});
    } catch (error) {
      console.error("Service Worker registration failed:", error);
    }
  });
})();
