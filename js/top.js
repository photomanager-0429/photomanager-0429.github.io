/* トップ：3グループから1つを選ぶ画面（Ver1.02.00）。
   記録は読むだけで、書き込みはしない。グループを選ぶと ./?group=… を開き直すので、前の画面の処理は次のグループに届かない。 */
(() => {
  "use strict";
  const THEME_KEY="photo-manager-top-theme"; // 背景の色（light / dark）。3グループ共通
  const $=id=>document.getElementById(id);
  /** @param {string} selector @returns {any[]} */
  const all=selector=>[...document.querySelectorAll(selector)];
  const link=(groupId,hash="")=>`./?group=${groupId}${hash}`;

  function savedTheme(){try{return localStorage.getItem(THEME_KEY)==="dark"?"dark":"light"}catch(error){return "light"}}
  function applyTheme(theme){
    $("groupTop").dataset.theme=theme;
    document.body.classList.toggle("top-dark",theme==="dark");
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content",theme==="dark"?"#1b1a1d":"#faf7f9");
    all("[data-top-theme]").forEach(button=>button.setAttribute("aria-pressed",String(button.dataset.topTheme===theme)));
  }
  function setupSettings(){
    const overlay=$("topSettingsOverlay");
    const toggle=open=>{overlay.classList.toggle("hidden",!open);overlay.setAttribute("aria-hidden",String(!open));(open?$("closeTopSettingsButton"):$("topSettingsButton")).focus();};
    $("topSettingsButton").onclick=()=>toggle(true);
    $("closeTopSettingsButton").onclick=()=>toggle(false);
    overlay.onclick=event=>{if(event.target===overlay)toggle(false)};
    document.addEventListener("keydown",event=>{if(event.key==="Escape"&&!overlay.classList.contains("hidden"))toggle(false)});
    all("[data-top-theme]").forEach(button=>button.onclick=()=>{
      const theme=button.dataset.topTheme==="dark"?"dark":"light";
      applyTheme(theme);
      try{localStorage.setItem(THEME_KEY,theme)}catch(error){/* 覚えられなくても、今の画面の色は変わる */}
    });
  }
  function card(group){
    const box=document.createElement("a");
    box.className="group-card";box.dataset.group=group.id;box.href=link(group.id);
    const line=(className,...children)=>{const row=document.createElement("span");row.className=`group-card-row ${className}`;row.append(...children);return row;};
    const text=(tag,value,className="")=>{const node=document.createElement(tag);node.textContent=value;if(className)node.className=className;return node;};
    const mark=text("span",group.mark,"group-card-mark");mark.setAttribute("aria-hidden","true");
    const arrow=text("span","›","group-card-arrow");arrow.setAttribute("aria-hidden","true");
    box.append(line("group-card-title",text("b",group.name),mark),line("group-card-kana",text("span",group.kana),arrow),line("group-card-stats",text("span","集計しています…")));
    return box;
  }
  function setStats(groupId,left,right=""){
    const row=document.querySelector(`.group-card[data-group="${groupId}"] .group-card-stats`);
    if(!row)return;
    row.textContent="";
    for(const value of [left,right])if(value){const node=document.createElement("span");node.textContent=value;row.appendChild(node);}
  }
  async function fillStats(){
    let found;
    try{found=await PhotoStorage.createStore({group:PhotoGroups.DEFAULT_ID}).readAll();}
    catch(error){console.warn("記録を読み込めませんでした",error);for(const id of PhotoGroups.published)setStats(id,"記録を読み込めませんでした");return;}
    await Promise.all(PhotoGroups.published.map(async id=>{
      if(found.broken.includes(id))return setStats(id,"記録を読み込めません（消していません）");
      if(found.missing.includes(id))return setStats(id,"保存した記録が見つかりません");
      if(found.pending.includes(id))return setStats(id,"開くと集計します"); // 以前の版の記録。開いた時に移すので、ここでは数えない
      try{
        const result=PhotoMaster.summary(await PhotoMaster.load(id),found.records[id]?.counts||{});
        setStats(id,`所持 ${result.total.toLocaleString("ja-JP")}枚`,`コンプ率 ${result.rate}%`);
      }catch(error){console.warn("一覧を読み込めませんでした",error);setStats(id,"一覧を読み込めませんでした");}
    }));
  }
  /** 選択の画面を出す。戻り値は、アプリの設定（版番号など） @returns {Promise<any>} */
  async function show(){
    applyTheme(savedTheme());
    $("groupTop").classList.remove("hidden");
    setupSettings();
    const cards=$("groupCards");
    cards.textContent="";
    for(const id of PhotoGroups.published)cards.appendChild(card(PhotoGroups.get(id)));
    $("topBackupLink").setAttribute("href",link(PhotoGroups.published[0],"#backup"));
    all("[data-top-page]").forEach(node=>{node.href=link(PhotoGroups.published[0],`#${node.dataset.topPage}`)});
    const response=await fetch("./data/config.json?v=1.02.00",{cache:"no-store"});
    if(!response.ok)throw new Error("データファイルの読み込みに失敗しました。");
    const config=await response.json();
    $("topVersionLabel").textContent=`Ver ${config.version}`;
    // 選ぶ操作を待たせないように、集計は画面を出した後に行う。「戻る」で戻ってきた時も、数え直す
    void fillStats();
    window.addEventListener("pageshow",event=>{if(event.persisted)void fillStats()});
    return config;
  }
  window.PhotoTop=Object.freeze({show});
})();
