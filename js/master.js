/* 衣装・追加分・メンバー・種類・設定（data/*.json）の読み込みと、追加分の形の確認。
   Ver1.01.17 で js/app.js から移した（中身は同じ）。読み込むのは、今は ＝LOVE だけ。 */
(() => {
  "use strict";
  // ===== Ver1.01.02：あとから発売された生写真セットを足すための追加データ =====
  // data/events.json（マスター248件）は編集せず、data/events-add.json へ追記する運用にする。
  // 追加ファイルは意図的にバージョン付きURLで取得しない（アプリのバージョンを上げずに反映させるため）。
  const EVENT_ADD_URL = "./data/events-add.json";
  const EVENT_ADD_MAX = 300;
  const EVENT_CATEGORIES = ["通常", "イベント", "コラボ"];

  function cleanEventText(value, max) {
    return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  }

  function validEventIdText(value) {
    return PhotoRules.eventId(value) && PhotoGroups.owns(PhotoGroups.DEFAULT_ID, value);
  }

  function validAddedDateText(value) {
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));
  }

  // ===== Ver1.01.04：セットごとの種類（ヨリ・チュウ・ヒキ以外の構成）=====
  // events.json の各セットに "positions": [{id, name, group}] を書くと、そのセットだけ種類を変えられる。
  // id は保存データの目印（ヨリ=yori は既存データをそのまま引き継ぐ）、group は未所持一覧の絞り込み用。
  const POSITION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/;
  function cleanPositionList(list) {
    if (!Array.isArray(list) || !list.length) return null;
    const seen = new Set();
    const out = [];
    list.slice(0, 12).forEach(item => {
      if (!item || typeof item !== "object") return;
      const id = String(item.id || "");
      if (!POSITION_ID_PATTERN.test(id) || seen.has(id)) return;
      const name = cleanEventText(item.name, 20).replace(/[<>&"']/g, "") || id;
      const group = POSITION_ID_PATTERN.test(String(item.group || "")) ? String(item.group) : id;
      seen.add(id);
      out.push({id, name, group});
    });
    return out.length ? out : null;
  }

  async function loadEventAdditions(EVENTS, MEMBERS) {
    /** @type {{added: number, skipped: number, reasons: string[], error: string, loaded: boolean}} */
    const status = {added: 0, skipped: 0, reasons: [], error: "", loaded: false};
    let payload = null;
    try {
      const response = await fetch(EVENT_ADD_URL, {cache: "no-store"});
      if (response.status === 404) return {events: [], status};
      if (!response.ok) throw new Error(`読み込みに失敗しました（${response.status}）`);
      payload = await response.json();
    } catch (error) {
      // 追加ファイルが無い・壊れている場合もアプリは必ず起動させる
      status.error = error.message || "追加データを読み込めませんでした";
      console.warn("追加データを読み込めませんでした", error);
      return {events: [], status};
    }

    const list = Array.isArray(payload) ? payload
      : Array.isArray(payload?.events) ? payload.events
      : null;
    if (!list) {
      status.error = "追加データの形式が正しくありません（events が配列ではありません）";
      return {events: [], status};
    }

    status.loaded = true;
    const usedIds = new Set(EVENTS.map(event => event.id));
    const memberIds = new Set(MEMBERS.map(member => member.id));
    let maxSort = EVENTS.reduce((max, event) => Math.max(max, Number(event.sort) || 0), 0);
    const events = [];

    list.slice(0, EVENT_ADD_MAX).forEach((item, index) => {
      const skip = reason => {
        status.skipped++;
        if (status.reasons.length < 5) status.reasons.push(`${index + 1}件目：${reason}`);
      };
      if (!item || typeof item !== "object" || Array.isArray(item)) return skip("形式が正しくありません");

      const id = cleanEventText(item.id, 40);
      if (!validEventIdText(id)) return skip("idが正しくありません（英数字で始まる3〜40文字、連続したアンダースコア不可）");
      if (usedIds.has(id)) return skip(`idが重複しています（${id}）`);

      const work = cleanEventText(item.work, 120);
      const officialName = cleanEventText(item.officialName, 160);
      if (!work && !officialName) return skip("衣装名・楽曲名（work）がありません");

      const period = cleanEventText(item.period, 60) || id;
      const category = EVENT_CATEGORIES.includes(item.category) ? item.category : "通常";
      const addedDate = validAddedDateText(cleanEventText(item.addedDate, 10)) ? cleanEventText(item.addedDate, 10) : "";
      const sortValue = Number(item.sort);
      const sort = Number.isFinite(sortValue) && sortValue > 0 ? Math.round(sortValue) : maxSort + 1;
      maxSort = Math.max(maxSort, sort);
      const excludeMemberIds = (Array.isArray(item.excludeMemberIds) ? item.excludeMemberIds : [])
        .map(value => cleanEventText(value, 40))
        .filter(value => memberIds.has(value));
      const positions = cleanPositionList(item.positions);
      const eventName = cleanEventText(item.eventName, 80); // Ver1.01.08：ツアー名・イベント名（任意）

      usedIds.add(id);
      events.push({
        officialName: officialName || `${period} 生写真セット(${work})`,
        id,
        sort,
        category,
        period,
        ...(eventName ? {eventName} : {}),
        work: work || officialName,
        officialUrl: cleanEventText(item.officialUrl, 300),
        addedDate: addedDate || "",
        excludeMemberIds,
        ...(positions ? {positions} : {})
      });
    });

    if (list.length > EVENT_ADD_MAX) skipOverflow(status, list.length);
    status.added = events.length;
    return {events, status};
  }

  function skipOverflow(status, total) {
    status.skipped += total - EVENT_ADD_MAX;
    status.reasons.push(`${EVENT_ADD_MAX}件を超える分は読み込みませんでした`);
  }

  /** @param {string} groupId @returns {Promise<{events: any[], members: any[], positions: any[], config: any, additions: {events: any[], status: any}}>} */
  async function load(groupId) {
    if (PhotoGroups.get(groupId).id !== PhotoGroups.DEFAULT_ID) throw new Error("このグループのデータはまだありません。");
    const [eventsResponse, membersResponse, positionsResponse, configResponse] = await Promise.all([
      fetch("./data/events.json?v=1.01.17",{cache:"no-store"}),
      fetch("./data/members.json?v=1.01.17",{cache:"no-store"}),
      fetch("./data/positions.json?v=1.01.17",{cache:"no-store"}),
      fetch("./data/config.json?v=1.01.17",{cache:"no-store"})
    ]);

    if (!eventsResponse.ok || !membersResponse.ok || !positionsResponse.ok || !configResponse.ok) {
      throw new Error("データファイルの読み込みに失敗しました。");
    }

    const EVENTS = await eventsResponse.json();
    const MEMBERS = await membersResponse.json();
    const POSITIONS = await positionsResponse.json();
    const config = await configResponse.json();

    if(!Array.isArray(EVENTS)||!Array.isArray(MEMBERS)||!Array.isArray(POSITIONS)){
      throw new Error("データ形式が正しくありません。");
    }
    if(!EVENTS.length||!MEMBERS.length||!POSITIONS.length){
      throw new Error("必要なデータが空です。");
    }

    const additions = await loadEventAdditions(EVENTS, MEMBERS);
    return {events: EVENTS.concat(additions.events), members: MEMBERS, positions: POSITIONS, config, additions};
  }

  window.PhotoMaster = Object.freeze({load, cleanPositionList});
})();
