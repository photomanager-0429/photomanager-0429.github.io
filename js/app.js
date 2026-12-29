let EVENTS = [];
let MEMBERS = [];
let POSITIONS = [];
let APP_CONFIG = {};

const OFFICIAL_LINK_HOSTS = new Set(["equal-love.jp", "sp.equal-love.jp", "store.plusmember.jp", "not-equal-me.jp", "nearly-equal-joy.jp"]);
function safeOfficialUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "https:" || !OFFICIAL_LINK_HOSTS.has(url.hostname)) return "";
    url.username = "";
    url.password = "";
    return url.href;
  } catch (error) {
    return "";
  }
}


let EVENT_ADD_STATUS = {added: 0, skipped: 0, reasons: [], error: "", loaded: false};

const SLOW_START = "開くのに時間がかかっています。変わらない時は、アプリを閉じて開き直してください";
let noticeTimer = 0;
function announce(text, duration) {
  const toast = document.getElementById("actionToast");
  if (!toast) return;
  toast.textContent = text;
  toast.classList.remove("hidden");
  clearTimeout(noticeTimer); // 前の知らせの消す時刻で、次の知らせを早く消さない
  noticeTimer = setTimeout(() => toast.classList.add("hidden"), duration);
}
// Ver1.01.04：ここに来た時点で新しい版のプログラムが動いているため、
// もう一度再読み込みを求めるバナーは出さず、更新したことだけを知らせる
function announceVersion(version) {
  const VERSION_KEY="equal-love-photo-manager-last-version";
  let previousVersion="";
  try{
    previousVersion=localStorage.getItem(VERSION_KEY)||"";
    localStorage.setItem(VERSION_KEY,version);
  }catch(error){console.warn("バージョン情報を保存できませんでした",error)}
  if(previousVersion&&previousVersion!==version)announce(`Ver ${version}に更新しました`,2800);
}

// Ver1.02.00：アドレスの ?group= で、開くグループを1回だけ決める。指定が無ければ、3グループを選ぶトップを出す
async function start() {
  const requested = PhotoGroups.fromSearch(location.search);
  if (requested.id) return loadAppData(requested.id);
  if (requested.requested) history.replaceState(null, "", location.pathname);
  const config = await PhotoTop.show();
  announceVersion(String(config.version));
  if (requested.requested) announce("このリンクのグループは開けません。グループを選んでください", 6000);
}

async function loadAppData(groupId) {
  const group = PhotoGroups.get(groupId);
  document.documentElement.dataset.group = group.id;
  document.documentElement.classList.add("booting"); // 中身がそろったら、start() の後で外す
  // 端末の保存領域などが返事をしない時は、失敗にもならない。隠したままにせず、案内を出す
  setTimeout(() => {
    if (!document.documentElement.classList.contains("booting")) return;
    document.documentElement.classList.remove("booting");
    announce(SLOW_START, 20000);
  }, 10000);
  document.title = `【非公式】${group.name}｜イコノイジョイ PhotoManager`;
  document.getElementById("homeGroupName").textContent = group.name;
  document.getElementById("managerGroupName").textContent = group.name;
  document.getElementById("homeScreen").classList.remove("hidden");
  document.getElementById("bottomNav").classList.remove("hidden");
  const master = await PhotoMaster.load(group.id);
  const {config, additions} = master;
  EVENTS = master.events;
  MEMBERS = master.members;
  POSITIONS = master.positions;
  APP_CONFIG = config;
  EVENT_ADD_STATUS = additions.status;

  const versionLabel = document.getElementById("versionLabel");
  if (versionLabel) {
    versionLabel.textContent = `Ver ${config.version}`;
  }
  showDataDate(config, additions.events);

  await initializeApp(group.id);
  announceVersion(String(config.version));
}

function showDataDate(config, added) {
  const dataUpdateLabel=document.getElementById("dataUpdateLabel");
  if(dataUpdateLabel){
    // 追加データの方が新しい場合は、config.jsonを編集しなくても更新日が進むようにする
    const baseDate=config.dataUpdatedAt||config.releaseDate||"不明";
    const latestAdded=added.reduce((latest,event)=>event.addedDate&&event.addedDate>latest?event.addedDate:latest,"");
    const date=latestAdded&&latestAdded>baseDate?latestAdded:baseDate;
    dataUpdateLabel.textContent=`データ更新日：${date.replaceAll("-","/")}`;
  }
}

// GROUP は、この画面が扱うグループ。画面を開いた時に1回だけ決まり、閉じるまで変わらない
async function initializeApp(GROUP) {
  const RECENT_KEY="equal-love-photo-manager-recent-edits-v102";
  const SCROLL_KEY=PhotoGroups.storageName("equal-love-photo-manager-scroll-memory-v102",GROUP);
  const store=PhotoStorage.createStore({group:GROUP});
  // 写真の保存庫。どれも、この画面のグループのものだけを開く
  const imageDbRequest=PhotoStore.memberImages(GROUP);
  const enclosedTransaction=PhotoStore.enclosed(GROUP);
  const setPhotoTransaction=PhotoStore.setPhotos(GROUP);
  const {validObject,validDateString,cleanNoteText}=PhotoBackup;
  const OWNERSHIP_FILTERS=[["","すべて"],["unowned","未所持あり"],["almost","あと1種"],["none","全部未所持"],["owned","所持あり"],["complete","コンプ"]];
  const OWNERSHIP_VALUES=OWNERSHIP_FILTERS.map(item=>item[0]);
  let persisted=(await store.read()).data;
  const savedPrefs=usablePreferences(persisted.preferences);
  const state={
    mode:"all",
    memberId:savedPrefs.memberId||null,
    page:"collection",
    category:savedPrefs.category||"",
    yearFilter:savedPrefs.yearFilter||"",
    sort:savedPrefs.sort||"desc",
    search:savedPrefs.search||"",
    ownership:savedPrefs.ownership||"",
    newFilter:savedPrefs.newFilter||"",
    oshiOnly:savedPrefs.oshiOnly||false,
    pageMemberId:savedPrefs.pageMemberId||"",
    missingMemberId:savedPrefs.missingMemberId||"",
    missingPositionId:savedPrefs.missingPositionId||"",
    missingYear:savedPrefs.missingYear||"",
    missingCategory:savedPrefs.missingCategory||"",
    missingEventOrder:savedPrefs.missingEventOrder||"desc",
    missingSearch:savedPrefs.missingSearch||"",
    quickEventId:savedPrefs.quickOrder?savedPrefs.quickEventId||"":"",
    quickSearch:savedPrefs.quickSearch||"",
    quickYear:savedPrefs.quickYear||"",
    quickOrder:savedPrefs.quickOrder||"asc",
    matrixEventId:savedPrefs.matrixOrder?savedPrefs.matrixEventId||"":"",
    matrixSearch:savedPrefs.matrixSearch||"",
    matrixYear:savedPrefs.matrixYear||"",
    matrixOrder:savedPrefs.matrixOrder||"asc",
    quickMissingOnly:false, // クイック入力の「未所持ありだけ」。その場かぎりの切り替えで、保存はしない
    counts:persisted.counts,
    signs:persisted.signs,
    wants:persisted.wants,
    oshis:persisted.oshis,
    notes:persisted.notes,
    expanded:{}
  };
  // 保存されている表示設定のうち、今の一覧に無いもの（別の端末から復元した時など）は、使わずに初期値で始める
  function usablePreferences(saved){
    const usable={...saved};
    const allow=(keys,valid)=>keys.forEach(key=>{if(usable[key]&&!valid(usable[key]))delete usable[key]});
    allow(["memberId","pageMemberId","missingMemberId"],value=>MEMBERS.some(member=>member.id===value));
    allow(["quickEventId","matrixEventId"],value=>EVENTS.some(event=>event.id===value));
    allow(["missingPositionId"],value=>POSITIONS.some(position=>position.id===value));
    allow(["category","missingCategory"],value=>EVENTS.some(event=>event.category===value));
    allow(["yearFilter","missingYear","quickYear","matrixYear"],value=>/^20\d{2}$/.test(String(value)));
    allow(["sort","missingEventOrder","quickOrder","matrixOrder"],value=>value==="asc"||value==="desc");
    allow(["search","missingSearch","quickSearch","matrixSearch"],value=>typeof value==="string");
    allow(["ownership"],value=>OWNERSHIP_VALUES.includes(value));
    allow(["newFilter"],value=>value==="new");
    allow(["oshiOnly"],value=>value===true);
    return usable;
  }
  function savePreferences(){
    const preferences=currentPreferences();
    void commitCollection(data=>{data.preferences=mergePreferences(data.preferences,preferences);},{silent:true,notify:false});
  }
  // この版が知らない設定と、今の一覧に無いために使えなかった値は、利用者がその設定を変えるまで残す
  const initialPreferences=currentPreferences();
  function mergePreferences(stored,current){
    const usable=usablePreferences(stored),merged={...stored};
    for(const [key,value] of Object.entries(current)){
      if(stored[key]&&!Object.hasOwn(usable,key)&&value===initialPreferences[key])continue;
      merged[key]=value;
    }
    return merged;
  }
  const $=id=>document.getElementById(id);

  // ===== Ver1.01.10：カードのメモ・カードの裏の写真・操作の取り消し（ここでは入れ物だけを用意し、処理は後ろの方にまとめてある） =====
  const SLOT_HINT_KEY="equal-love-photo-manager-slot-hint-v113"; // − と長押しの案内を1回だけ出したかどうか（Ver1.01.13で案内の中身が変わったので出し直す）
  const SET_PHOTO_ALL="all"; // セットごとの写真（全員分で1枚）は、メンバーの代わりに "all" で保存する
  const NOTE_MAX=200; // js/backup.js の NOTE_MAX と同じ（tests/static で確かめる）
  const UNDO_SNACK_MS=6000;
  const SET_PHOTO_FULL_SIDE=1600;
  const SET_PHOTO_THUMB_SIDE=320;
  const SET_PHOTO_MAX=5000;
  const setPhotoThumbs=new Map();
  let setPhotoBusy=false;
  let undoSnackBox=null,undoSnackTimer=0,undoSnackAction=null,slotHintWaiting=false;
  let setPhotoViewer=null;
  let fxLayer=null;
  let setCardSeq=0;

  // Commit first, publish UI state only after IDB transaction completion.
  let collectionQueue=Promise.resolve();
  let pendingCollectionWrites=0;
  const noteDrafts=new Map();
  window.addEventListener("beforeunload",event=>{if(pendingCollectionWrites||noteDrafts.size){event.preventDefault();event.returnValue="";}});
  let storageChannel=null;
  try{storageChannel=new BroadcastChannel("equal-love-photo-manager-collection-v1")}catch(error){}
  function acceptSnapshot(data){
    if(data.revision<persisted.revision)return false;
    persisted=data;
    for(const field of ["counts","signs","wants","oshis","notes"])state[field]=data[field];
    return true;
  }
  function storageFailure(error,silent=false){
    console.error("端末内の保存・読み込みに失敗しました",error);
    if(!silent)showActionToast("⚠️ 保存できませんでした。変更は反映していません。端末の空き容量を確認してください");
  }
  /** @param {() => any} work @returns {Promise<any>} */
  function enqueueCollection(work){
    const next=collectionQueue.then(work);
    collectionQueue=next.catch(()=>{});
    return next;
  }
  function commitCollection(mutator,{silent=false,notify=true}={}){
    pendingCollectionWrites++;
    return enqueueCollection(async()=>{
      try{
        const result=await store.update(mutator);
        if(result.data.revision>persisted.revision+1){remoteRefreshPending=true;setTimeout(syncCollection,0);}
        acceptSnapshot(result.data);
        if(notify)try{refreshSidebarCounts()}catch(error){console.warn("左の列の枚数を書き換えられませんでした",error)} // 保存は済んでいるので、失敗にしない
        if(notify)try{storageChannel?.postMessage({group:GROUP,revision:result.data.revision})}catch(error){}
        return {ok:true,value:result.value};
      }catch(error){storageFailure(error,silent);return {ok:false,error};}
      finally{pendingCollectionWrites--;}
    });
  }
  function refreshCollectionViews(){
    renderHomeMembers();
    if($("managerScreen").classList.contains("hidden"))return;
    refreshSidebarCounts();
    // A note being typed must not disappear when another tab saves.
    if(document.activeElement?.matches("textarea,input,select"))return;
    const render={collection:renderCollection,quick:renderQuick,matrix:renderMatrix,stats:renderStats,missing:renderMissing,oshi:renderOshi,backup:()=>{if(!pendingBackup)renderBackup()}}[state.page];
    if(render)render();
  }
  // ===== Ver1.03.00：裏で確かめた追加データが新しくなっていた時 =====
  // 見ている画面には割り込ませない（一覧がずれて、押そうとしたのと違うセットに入るのを防ぐ）。受け取っておき、次に画面を移る時に入れ替える。
  // ホームには枚数を押す所が無いので、その場で入れ替える
  let freshMaster=null,freshRuns=0;
  async function applyFreshEvents(){
    if(++freshRuns>3)return; // 配信の切り替え中などに応答が交互に変わっても、読み込みを繰り返さない
    let master;
    try{master=await PhotoMaster.load(GROUP);}catch(error){console.warn("新しい追加データを読み込めませんでした",error);return;}
    freshMaster=master;
    const more=master.events.length-EVENTS.length;
    if($("managerScreen").classList.contains("hidden")){
      takeFreshEvents();
      renderHomeSummary();renderHomeMembers();
      if(more>0)announce(`新しい生写真セットを${more}件読み込みました`,2400);
    }else if(more>0)announce(`新しい生写真セットが${more}件あります。下のメニューの「一覧」を押すと出ます`,6000);
  }
  function takeFreshEvents(){
    if(!freshMaster)return;
    EVENTS=freshMaster.events;
    EVENT_ADD_STATUS=freshMaster.additions.status;
    newestSortThresholdCache=yearListCache=eventByIdCache=null;
    showDataDate(APP_CONFIG,freshMaster.additions.events);
    freshMaster=null;
    resetScrollMemory(); // 覚えている位置は前の並びのもの。一番上（新しいセットのある所）から出す
    if([state.quickEventId,state.matrixEventId].some(id=>id&&!EVENTS.some(e=>e.id===id)))announce("開いていたセットは、一覧から外れました。セットを選び直してください",6000);
  }
  // 背景の色（白・黒）を変えた時：計算した色を入れ直して、今の画面を描き直す
  window.addEventListener("photo-theme",()=>{
    // ホームへ戻った後も、最後に見たメンバーは覚えている。ホームでは、グループの色にする
    const home=$("managerScreen").classList.contains("hidden");
    theme(!home&&state.mode==="member"?MEMBERS.find(m=>m.id===state.memberId)||null:null);
    updateHeader();
    refreshCollectionViews();
    if(state.page==="memberImages"&&!$("managerScreen").classList.contains("hidden"))renderMemberImages();
  });
  let remoteRefreshPending=false;
  function syncCollection(){
    return enqueueCollection(async()=>{
      try{
        const {data}=await store.read();
        if(data.revision>persisted.revision){acceptSnapshot(data);remoteRefreshPending=true;}
        if(remoteRefreshPending&&!document.activeElement?.matches("textarea,input,select")){
          remoteRefreshPending=false;refreshCollectionViews();
        }
      }catch(error){storageFailure(error,true);}
    });
  }
  // 別のグループの知らせは無視する。group が無い知らせは、1.01.16 以前のタブ（＝LOVE だけを扱う）から
  if(storageChannel)storageChannel.onmessage=event=>{if((event.data?.group??PhotoGroups.DEFAULT_ID)===GROUP)void syncCollection();};
  window.addEventListener("focus",()=>{void syncCollection();});
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)void syncCollection();});
  window.addEventListener("pageshow",event=>{if(event.persisted)void syncCollection();}); // 「戻る」で前の画面がそのまま出た時も、最新の記録に合わせる
  document.addEventListener("focusout",()=>{if(remoteRefreshPending)setTimeout(syncCollection,0);});
  window.addEventListener("storage",event=>{
    if(Object.values(PhotoStorage.LEGACY).includes(event.key))showActionToast("⚠️ 旧版のタブで保存されました。旧版を閉じ、必要なら旧版のバックアップから復元してください");
  });

  // ===== Ver1.01.04：何度も同じ計算をしないための控え（追加データを入れ替えた時は、applyFreshEvents で消す） =====
  const eventDerivedCache=new WeakMap();
  function eventDerived(e){
    let derived=eventDerivedCache.get(e);
    if(!derived){derived={};eventDerivedCache.set(e,derived)}
    return derived;
  }
  function eventOfficialUrl(event){
    const derived=eventDerived(event);
    if(derived.officialUrl===undefined)derived.officialUrl=safeOfficialUrl(event.officialUrl);
    return derived.officialUrl;
  }
  // Ver1.01.08：一覧の上の行に出す名前。ツアー・イベントのセットは、時期（2022-tour など）の代わりに正式なツアー名・イベント名を出す
  function eventLabel(e){return e.eventName||e.period||e.officialName||e.id}
  let newestSortThresholdCache=null;
  let yearListCache=null;
  let eventByIdCache=null;
  function eventById(id){
    if(!eventByIdCache)eventByIdCache=new Map(EVENTS.map(e=>[e.id,e]));
    return eventByIdCache.get(id)||null;
  }

  // ===== Ver1.01.04：セットごとの種類。指定が無いセットは共通のヨリ・チュウ・ヒキ =====
  let defaultPositions=null;
  function eventPositions(e){
    const derived=eventDerived(e);
    if(!derived.positions){
      if(!defaultPositions)defaultPositions=POSITIONS.map(p=>({id:p.id,name:p.name,group:p.id}));
      derived.positions=PhotoMaster.cleanPositionList(e.positions)||defaultPositions;
    }
    return derived.positions;
  }
  function officialLinkHtml(e){
    const url=eventOfficialUrl(e);
    return url?`<a class="item-official-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">公式サイト ↗</a>`:"";
  }

  const memberImageRecords=new Map();
  const memberImageUrls=new Map();
  let memberImagesReady=false;
  let memberImageLoadError="";
  let imageEditDraft=null;
  let imageEditPreviewUrl="";

  function normalizeMemberImageRecord(record){
    return {
      memberId:String(record.memberId||""),
      blob:record.blob instanceof Blob ? record.blob : null,
      dataUrl:typeof record.dataUrl==="string"&&record.dataUrl?record.dataUrl:"",
      positionX:imageNumber(record.positionX,50,0,100),
      positionY:imageNumber(record.positionY,50,0,100),
      zoom:imageNumber(record.zoom,1,1,2.4),
      updatedAt:String(record.updatedAt||new Date().toISOString())
    };
  }

  function blobToDataUrl(blob){
    return new Promise((resolve,reject)=>{
      if(!(blob instanceof Blob)){resolve("");return}
      const reader=new FileReader();
      reader.onload=()=>resolve(typeof reader.result==="string"?reader.result:"");
      reader.onerror=()=>reject(reader.error||new Error("画像データを変換できませんでした"));
      reader.readAsDataURL(blob);
    });
  }

  function recordToDisplayUrl(record){
    if(record?.blob instanceof Blob){
      try{return URL.createObjectURL(record.blob)}catch(error){console.warn("Blob URLの作成に失敗しました",error)}
    }
    return record?.dataUrl||"";
  }

  function cacheMemberImageRecord(record){
    const normalized=normalizeMemberImageRecord(record);
    const nextUrl=recordToDisplayUrl(normalized);
    if(!nextUrl)throw new Error("表示用の画像URLを作成できませんでした");
    const oldUrl=memberImageUrls.get(normalized.memberId);
    memberImageRecords.set(normalized.memberId,normalized);
    memberImageUrls.set(normalized.memberId,nextUrl);
    if(oldUrl&&oldUrl!==nextUrl&&oldUrl.startsWith("blob:"))URL.revokeObjectURL(oldUrl);
  }

  function removeMemberImageCache(memberId){
    const oldUrl=memberImageUrls.get(memberId);
    if(oldUrl&&oldUrl.startsWith("blob:"))URL.revokeObjectURL(oldUrl);
    memberImageUrls.delete(memberId);
    memberImageRecords.delete(memberId);
  }

  async function loadMemberImages(){
    try{
      const records=await imageDbRequest("readonly",store=>store.getAll());
      memberImageRecords.clear();
      memberImageUrls.forEach(url=>{if(url?.startsWith("blob:"))URL.revokeObjectURL(url)});
      memberImageUrls.clear();
      records.forEach(record=>{
        if(record?.memberId&&(record?.blob instanceof Blob||record?.dataUrl))cacheMemberImageRecord(record);
      });
      memberImagesReady=true;
      memberImageLoadError="";
    }catch(error){
      memberImagesReady=true;
      memberImageLoadError=error.message||"画像保存領域を読み込めませんでした";
      console.warn("メンバー画像の読み込みに失敗しました",error);
    }
    renderHomeMembers();
    if(state.page==="memberImages")renderMemberImages();
    if(state.page==="oshi")renderOshi();
  }

  function memberImageRecord(memberId){return memberImageRecords.get(memberId)||null}
  function memberImageUrl(memberId){return memberImageUrls.get(memberId)||""}

  function imageNumber(value,fallback,min,max){
    const number=Number(value);
    return Number.isFinite(number)?Math.min(max,Math.max(min,number)):fallback;
  }

  // Ver1.03.00：淡い色（背景）は、黒い背景の時だけ暗くする（PhotoUi.tone）。濃い色（accent）は、そのまま使う
  // グループの色：[淡い色, 白い背景での塗りの色, 黒い背景での塗りの色]（css/style.css の --brand-fill と同じ。＝LOVE は --brand）
  const GROUP_COLORS=({"equal-love":["#f8b9d3","#b02a62","#f79dc0"],"not-equal-me":["#a9ebd6","#2cc7a0","#6fdcbd"],"nearly-equal-joy":["#ffe867","#f2c500","#ffdf4a"]})[GROUP]||["#f8b9d3","#b02a62","#f79dc0"];
  function brandAccent(){return GROUP_COLORS[PhotoUi.theme()==="dark"?2:1]}
  function memberAccent(member){return member?.accent||brandAccent()}
  function memberAccent2(member){return member?.accent2||memberAccent(member)}
  function memberAccent3(member){return member?.accent3||memberAccent2(member)}
  function memberSoft(member){return PhotoUi.tone(member?.soft||GROUP_COLORS[0])}
  function memberSoft2(member){return member?.soft2?PhotoUi.tone(member.soft2):memberSoft(member)}
  function memberSoft3(member){return member?.soft3?PhotoUi.tone(member.soft3):memberSoft2(member)}

  function memberBackground(member){
    const soft=memberSoft(member),soft2=memberSoft2(member),soft3=memberSoft3(member);
    if(member?.soft3)return `linear-gradient(135deg,${soft} 0%,${soft} 31%,${soft2} 35%,${soft2} 64%,${soft3} 69%,${soft3} 100%)`;
    if(member?.soft2)return `linear-gradient(135deg,${soft} 0%,${soft} 46%,${soft2} 54%,${soft2} 100%)`;
    return `linear-gradient(135deg,${soft},${soft})`;
  }

  function memberStrongBackground(member){
    if(member?.accent3)return `linear-gradient(90deg,${member.accent} 0%,${member.accent2} 50%,${member.accent3} 100%)`;
    if(member?.accent2)return `linear-gradient(90deg,${member.accent},${member.accent2})`;
    return memberFill(member);
  }
  // Ver1.03.00：ボタンの色。濃い色（accent）のままだとメンバーカラーより濃く見えるので、淡い色（soft）を混ぜて近づける
  function memberFill(member){
    const accent=memberAccent(member);
    return PhotoUi.fill(member?.soft?PhotoUi.mix(accent,member.soft,.6):accent);
  }

  function memberVars(member){
    const accent=memberAccent(member);
    return {
      "--member-accent":accent,
      "--member-accent-ink":PhotoUi.ink(accent),
      "--member-accent-2":memberAccent2(member),
      "--member-accent-3":memberAccent3(member),
      "--member-soft":memberSoft(member),
      "--member-soft-2":memberSoft2(member),
      "--member-soft-3":memberSoft3(member),
      "--member-bg":memberBackground(member),
      "--member-strong-bg":memberStrongBackground(member)
    };
  }
  function memberCssVars(member){return Object.entries(memberVars(member)).map(([key,value])=>`${key}:${value}`).join(";")}

  function applyMemberVars(element,member){
    if(!element)return;
    Object.entries(memberVars(member)).forEach(([key,value])=>element.style.setProperty(key,value));
  }

  // 一覧のマスやボタンの色。塗りの上の文字と、文字だけで使う時の色も、読みやすさを計算して決める
  function applyAccentVars(style,member){
    const accent=memberFill(member);
    style.setProperty("--accent",accent);
    style.setProperty("--accent-ink",PhotoUi.ink(memberAccent(member)));
    style.setProperty("--on-accent",PhotoUi.on(accent));
    style.setProperty("--soft",memberSoft(member));
  }

  // 絵文字が2つ以上あるか。👌🏻（肌の色つき）や 🐈‍⬛（つなげた絵文字）は1つと数える。2つある時は、丸い枠に収まる大きさにする（css の .emoji-pair）
  const emojiSplitter=typeof Intl.Segmenter==="function"?new Intl.Segmenter("ja",{granularity:"grapheme"}):null;
  function emojiPair(text){
    const value=String(text||"");
    return (emojiSplitter?[...emojiSplitter.segment(value)].length:(value.match(/\p{Extended_Pictographic}(?!\u200d)/gu)||[]).length)>1;
  }
  function setEmoji(element,text){
    element.textContent=text;
    element.classList.toggle("emoji-pair",emojiPair(text));
  }

  function memberImageStyle(record){
    if(!record)return "";
    const x=imageNumber(record.positionX,50,0,100);
    const y=imageNumber(record.positionY,50,0,100);
    const zoom=imageNumber(record.zoom,1,1,2.4);
    return `object-position:${x}% ${y}%;transform-origin:${x}% ${y}%;transform:scale(${zoom})`;
  }

  function memberCardPhotoMarkup(member){
    const record=memberImageRecord(member.id),url=memberImageUrl(member.id);
    if(!record||!url)return "";
    return `<img class="member-card-photo" src="${esc(url)}" alt="" style="${memberImageStyle(record)}">`;
  }

  function memberAvatarMarkup(member,className="member-local-avatar"){
    const record=memberImageRecord(member.id),url=memberImageUrl(member.id);
    if(!record||!url)return `<span class="${className} emoji-fallback${emojiPair(member.emoji)?" emoji-pair":""}">${esc(member.emoji)}</span>`;
    return `<span class="${className} has-photo"><img src="${esc(url)}" alt="" style="${memberImageStyle(record)}"></span>`;
  }

  function imageBytesTotal(){
    return [...memberImageRecords.values()].reduce((sum,record)=>sum+(record.blob?.size||0),0);
  }

  function formatImageBytes(bytes){
    if(bytes<1024)return `${bytes} B`;
    if(bytes<1024*1024)return `${(bytes/1024).toFixed(1)} KB`;
    return `${(bytes/(1024*1024)).toFixed(1)} MB`;
  }

  function loadImageElement(file){
    return new Promise((resolve,reject)=>{
      const url=URL.createObjectURL(file);
      const image=new Image();
      image.onload=()=>{URL.revokeObjectURL(url);resolve(image)};
      image.onerror=()=>{URL.revokeObjectURL(url);reject(new Error("画像を読み込めませんでした"))};
      image.src=url;
    });
  }

  function canvasToBlob(canvas,type,quality){
    return new Promise(resolve=>canvas.toBlob(resolve,type,quality));
  }

  const SAFE_IMAGE_TYPES=new Set(["image/jpeg","image/png","image/webp"]);
  // 選ばれたファイルが安全な画像か（種類・大きさ・中身）を確かめてから読み込む。メンバー画像と封入生写真で共通
  async function loadCheckedImage(file){
    if(!file||!SAFE_IMAGE_TYPES.has(String(file.type||"").toLowerCase()))throw new Error("JPEG・PNG・WebP画像を選択してください");
    if(file.size<=0||file.size>15*1024*1024)throw new Error("画像は15MB以下にしてください");
    const bytes=new Uint8Array(await file.arrayBuffer());
    const type=String(file.type||"").toLowerCase();
    if(!PhotoImageSafety.headerMatches(bytes,type))throw new Error("画像の形式を確認できませんでした。SVGなどは使用できません");
    PhotoImageSafety.checkDimensions(bytes,type);
    const image=await loadImageElement(file);
    const naturalWidth=image.naturalWidth||image.width;
    const naturalHeight=image.naturalHeight||image.height;
    if(!Number.isFinite(naturalWidth)||!Number.isFinite(naturalHeight)||naturalWidth<1||naturalHeight<1)throw new Error("画像サイズを確認できませんでした");
    if(naturalWidth>12000||naturalHeight>12000||naturalWidth*naturalHeight>40000000)throw new Error("画像の解像度が大きすぎます");
    return image;
  }
  async function compressMemberImage(file){
    const image=await loadCheckedImage(file);
    const naturalWidth=image.naturalWidth||image.width;
    const naturalHeight=image.naturalHeight||image.height;
    const maxSide=1400;
    const scale=Math.min(1,maxSide/Math.max(naturalWidth,naturalHeight));
    const width=Math.max(1,Math.round(naturalWidth*scale));
    const height=Math.max(1,Math.round(naturalHeight*scale));
    const canvas=document.createElement("canvas");
    canvas.width=width;canvas.height=height;
    const context=canvas.getContext("2d",{alpha:false});
    if(!context)throw new Error("画像の処理に対応していません");
    context.fillStyle="#ffffff";
    context.fillRect(0,0,width,height);
    context.drawImage(image,0,0,width,height);
    let blob=await canvasToBlob(canvas,"image/webp",0.84);
    // Ver1.01.05：WebPで書き出せない端末（iPhoneなど）では、指定を無視して容量の大きいPNGになるため、JPEGで作り直す
    if(!blob||blob.type!=="image/webp")blob=await canvasToBlob(canvas,"image/jpeg",0.86);
    canvas.width=1;canvas.height=1;
    if(!blob)throw new Error("画像を保存用に変換できませんでした");
    return blob;
  }

  function chooseMemberImage(memberId){
    const member=MEMBERS.find(item=>item.id===memberId);
    if(!member)return;
    const input=document.createElement("input");
    input.type="file";
    input.accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp";
    input.onchange=async()=>{
      const file=input.files?.[0];
      if(!file)return;
      showActionToast("画像を端末内用に処理しています…");
      try{
        const blob=await compressMemberImage(file);
        openImageAdjustSheet(memberId,{
          memberId,
          blob,
          positionX:50,
          positionY:50,
          zoom:1,
          updatedAt:new Date().toISOString()
        });
      }catch(error){
        alert(`画像を設定できませんでした：${error.message}`);
      }
    };
    input.click();
  }

  function updateImageAdjustPreview(){
    if(!imageEditDraft)return;
    const x=imageNumber($("imagePositionX").value,50,0,100);
    const y=imageNumber($("imagePositionY").value,50,0,100);
    const zoom=imageNumber(Number($("imageZoom").value)/100,1,1,2.4);
    imageEditDraft.positionX=x;
    imageEditDraft.positionY=y;
    imageEditDraft.zoom=zoom;
    [$("imageAdjustPreview"),$("imageAdjustAvatarPreview")].forEach(preview=>{
      if(!preview)return;
      preview.style.objectPosition=`${x}% ${y}%`;
      preview.style.transformOrigin=`${x}% ${y}%`;
      preview.style.transform=`scale(${zoom})`;
    });
    const xValue=$("imagePositionXValue"),yValue=$("imagePositionYValue"),zValue=$("imageZoomValue");
    if(xValue)xValue.textContent=String(Math.round(x));
    if(yValue)yValue.textContent=String(Math.round(y));
    if(zValue)zValue.textContent=`${Math.round(zoom*100)}%`;
  }

  function openImageAdjustSheet(memberId,record=null){
    const member=MEMBERS.find(item=>item.id===memberId);
    const source=record||memberImageRecord(memberId);
    if(!member||!source?.blob)return;
    if(imageEditPreviewUrl)URL.revokeObjectURL(imageEditPreviewUrl);
    imageEditDraft=normalizeMemberImageRecord(source);
    imageEditPreviewUrl=URL.createObjectURL(imageEditDraft.blob);
    $("imageAdjustMemberName").textContent=`${member.emoji} ${member.name}`;
    $("imageAdjustPreviewName").textContent=member.name;
    applyMemberVars($("imageAdjustSheetOverlay"),member);
    $("imageAdjustPreview").src=imageEditPreviewUrl;
    $("imageAdjustAvatarPreview").src=imageEditPreviewUrl;
    $("imagePositionX").value=String(imageEditDraft.positionX);
    $("imagePositionY").value=String(imageEditDraft.positionY);
    $("imageZoom").value=String(Math.round(imageEditDraft.zoom*100));
    updateImageAdjustPreview();
    openUtilitySheet("imageAdjustSheetOverlay");
  }

  function closeImageAdjustSheet(){
    closeUtilitySheet("imageAdjustSheetOverlay");
    if(imageEditPreviewUrl)URL.revokeObjectURL(imageEditPreviewUrl);
    imageEditPreviewUrl="";
    if($("imageAdjustPreview"))$("imageAdjustPreview").src="";
    if($("imageAdjustAvatarPreview"))$("imageAdjustAvatarPreview").src="";
    imageEditDraft=null;
  }

  function resetImageAdjust(){
    if(!imageEditDraft)return;
    $("imagePositionX").value="50";
    $("imagePositionY").value="50";
    $("imageZoom").value="100";
    updateImageAdjustPreview();
  }

  function setupImageAdjustDrag(){
    const frame=$("imageAdjustPreviewFrame");
    if(!frame||frame.dataset.dragReady==="1")return;
    frame.dataset.dragReady="1";
    let dragging=false,startX=0,startY=0,baseX=50,baseY=50;
    const begin=(clientX,clientY)=>{
      dragging=true;startX=clientX;startY=clientY;
      baseX=Number($("imagePositionX").value||50);
      baseY=Number($("imagePositionY").value||50);
      frame.classList.add("dragging");
    };
    const move=(clientX,clientY)=>{
      if(!dragging)return;
      const rect=frame.getBoundingClientRect();
      const dx=((clientX-startX)/Math.max(rect.width,1))*100;
      const dy=((clientY-startY)/Math.max(rect.height,1))*100;
      $("imagePositionX").value=String(Math.min(100,Math.max(0,baseX-dx)));
      $("imagePositionY").value=String(Math.min(100,Math.max(0,baseY-dy)));
      updateImageAdjustPreview();
    };
    const end=()=>{dragging=false;frame.classList.remove("dragging")};
    frame.addEventListener("pointerdown",event=>{begin(event.clientX,event.clientY);frame.setPointerCapture?.(event.pointerId)});
    frame.addEventListener("pointermove",event=>{move(event.clientX,event.clientY)});
    frame.addEventListener("pointerup",end);
    frame.addEventListener("pointercancel",end);
    frame.addEventListener("pointerleave",()=>{});
  }

  async function saveImageAdjust(){
    if(!imageEditDraft)return;
    updateImageAdjustPreview();
    const saveButton=$("saveImageAdjustButton");
    const originalLabel=saveButton?.textContent||"この表示で保存";
    const record=normalizeMemberImageRecord({
      ...imageEditDraft,
      positionX:imageEditDraft.positionX,
      positionY:imageEditDraft.positionY,
      zoom:imageEditDraft.zoom,
      updatedAt:new Date().toISOString()
    });
    try{
      if(saveButton){saveButton.disabled=true;saveButton.textContent="保存中…"}
      if(record.blob instanceof Blob && !record.dataUrl){
        try{record.dataUrl=await blobToDataUrl(record.blob)}catch(error){console.warn("DataURL生成に失敗しました",error)}
      }
      PhotoGroups.assertOwns(GROUP,record.memberId);
      await imageDbRequest("readwrite",store=>store.put(record));
      const saved=await imageDbRequest("readonly",store=>store.get(record.memberId));
      if(!(saved?.blob instanceof Blob)&&!saved?.dataUrl)throw new Error("保存後の画像データを確認できませんでした");
      const verified=normalizeMemberImageRecord(saved);
      const samePosition=Math.abs(verified.positionX-record.positionX)<0.01&&Math.abs(verified.positionY-record.positionY)<0.01&&Math.abs(verified.zoom-record.zoom)<0.001;
      if(!samePosition)throw new Error("位置設定の保存確認に失敗しました");
      await loadMemberImages();
      closeImageAdjustSheet();
      showActionToast(`画像設定を保存しました（左右 ${Math.round(verified.positionX)}・上下 ${Math.round(verified.positionY)}・${Math.round(verified.zoom*100)}%）`);
    }catch(error){
      alert(`画像設定を保存できませんでした：${error.message}`);
    }finally{
      if(saveButton){saveButton.disabled=false;saveButton.textContent=originalLabel}
    }
  }

  async function deleteMemberImage(memberId){
    const member=MEMBERS.find(item=>item.id===memberId);
    if(!member||!memberImageRecord(memberId))return;
    if(!confirm(`${member.name}の設定画像をこの端末から削除しますか？`))return;
    try{
      await imageDbRequest("readwrite",store=>store.delete(memberId));
      removeMemberImageCache(memberId);
      renderMemberImages();
      renderHomeMembers();
      if(state.page==="oshi")renderOshi();
      showActionToast("設定画像を削除しました");
    }catch(error){
      alert(`画像を削除できませんでした：${error.message}`);
    }
  }

  async function deleteAllMemberImages(){
    if(!memberImageRecords.size)return;
    if(!confirm(`設定済みのメンバー画像 ${memberImageRecords.size}件を、この端末からすべて削除しますか？\n所持データや推し設定は削除されません。`))return;
    try{
      await imageDbRequest("readwrite",store=>store.clear());
      memberImageUrls.forEach(url=>{if(url?.startsWith("blob:"))URL.revokeObjectURL(url)});
      memberImageUrls.clear();
      memberImageRecords.clear();
      renderMemberImages();
      renderHomeMembers();
      if(state.page==="oshi")renderOshi();
      showActionToast("メンバー画像をすべて削除しました");
    }catch(error){
      alert(`画像を削除できませんでした：${error.message}`);
    }
  }

  function renderMemberImages(){
    const page=$("memberImagesPage");
    if(!page)return;
    if(!memberImagesReady){
      page.innerHTML=`<div class="page-head"><h2>🖼️ メンバー画像設定</h2><p>端末内の画像保存領域を読み込んでいます</p></div><div class="panel image-loading-panel">読み込み中…</div>`;
      return;
    }
    if(memberImageLoadError){
      page.innerHTML=`<div class="page-head"><h2>🖼️ メンバー画像設定</h2><p>端末内だけで好きな画像を表示します</p></div><div class="panel image-storage-error"><b>画像保存機能を利用できません</b><p>${esc(memberImageLoadError)}</p></div>`;
      return;
    }
    const cards=rankedMembers(MEMBERS).map(member=>{
      const record=memberImageRecord(member.id),url=memberImageUrl(member.id);
      const preview=record&&url
        ?`<div class="member-image-setting-preview has-photo"><img src="${esc(url)}" alt="" style="${memberImageStyle(record)}"></div>`
        :`<div class="member-image-setting-preview" style="background:${esc(memberBackground(member))}"><span${emojiPair(member.emoji)?' class="emoji-pair"':""}>${esc(member.emoji)}</span></div>`;
      return `<article class="member-image-setting-card" style="${esc(memberCssVars(member))}">
        ${preview}
        <div class="member-image-setting-info name-only">
          <b>${esc(member.emoji)} ${esc(member.name)}</b>
        </div>
        <div class="member-image-setting-actions">
          <button data-image-select="${esc(member.id)}">${record?"画像を変更":"画像を選択"}</button>
          ${record?`<button data-image-adjust="${esc(member.id)}">位置調整</button><button class="danger" data-image-delete="${esc(member.id)}">削除</button>`:""}
        </div>
      </article>`;
    }).join("");
    page.innerHTML=`
      <div class="page-head"><h2>🖼️ メンバー画像設定</h2><p>メンバーごとに好きな画像を設定できます</p></div>
      <div class="panel local-image-policy">
        <h3>🔒 この端末内だけに保存</h3>
        <p>選択した画像はIndexedDBを使用して、この端末のブラウザ内だけに保存します。GitHubや外部サーバーへの送信、運営者による収集・閲覧、ほかの利用者への配布は行いません。</p>
        <p>画像は通常のバックアップJSONには含まれません。画像の権利と入手元をご確認のうえ、個人利用の範囲で使用してください。画像を含む画面のSNS投稿や第三者への共有は、利用者自身の責任で判断してください。</p>
      </div>
      <div class="member-image-summary">
        <div><b>${memberImageRecords.size}</b><span>画像設定済み</span></div>
        <div><b>${esc(formatImageBytes(imageBytesTotal()))}</b><span>端末内使用量</span></div>
      </div>
      <div class="member-image-settings-list">${cards}</div>
      ${memberImageRecords.size?`<div class="panel member-image-danger-panel"><h3>画像設定をリセット</h3><p>所持データ・直筆・欲しい・推し設定は残したまま、端末内のメンバー画像だけを削除します。</p><button id="deleteAllMemberImagesButton">すべての画像を削除</button></div>`:""}
      <div class="settings-page-bottom-space" aria-hidden="true"></div>`;
    document.querySelectorAll("[data-image-select]").forEach(button=>button.onclick=()=>chooseMemberImage(button.dataset.imageSelect));
    document.querySelectorAll("[data-image-adjust]").forEach(button=>button.onclick=()=>openImageAdjustSheet(button.dataset.imageAdjust));
    document.querySelectorAll("[data-image-delete]").forEach(button=>button.onclick=()=>deleteMemberImage(button.dataset.imageDelete));
    const deleteAllButton=$("deleteAllMemberImagesButton");
    if(deleteAllButton)deleteAllButton.onclick=deleteAllMemberImages;
  }

  let pendingScrollTarget="";
  // Ver1.01.04：TOPの「最近編集した生写真」はVer1.00.94で無くなったため、残っていた毎タップの保存処理を撤去
  try{localStorage.removeItem(RECENT_KEY)}catch(error){}
  function resetCollectionView(options={}){
    state.category="";
    state.yearFilter="";
    state.sort="desc";
    state.search="";
    state.ownership="";
    state.newFilter="";
    state.oshiOnly=false;
    state.expanded={};
    savePreferences();
    const searchInput=$("searchInput");
    if(searchInput)searchInput.value="";
    searchOpen=false;
    if(options.scrollTop)window.scrollTo({top:0,behavior:options.smooth?"smooth":"auto"});
    if(options.render&&state.page==="collection")renderCollection();
  }

  function scrollContextKey(){
    return `${state.mode}:${state.memberId||"all"}:${state.page}`;
  }
  function getScrollMemory(){
    try{const value=JSON.parse(sessionStorage.getItem(SCROLL_KEY)||"{}");return value&&typeof value==="object"?value:{}}
    catch(error){return {}}
  }
  function resetScrollMemory(){try{sessionStorage.removeItem(SCROLL_KEY)}catch(error){}}
  // Ver1.03.00：画面を移ってから、覚えている位置へ動かすまでの短い間は、位置を覚えない。
  // （前の画面のスクロールから遅れて届く保存が、動かす前の 0 を、移った先の位置として上書きしないように）
  let scrollRestoring=0,scrollRestoringCount=0;
  function saveScrollPosition(){
    if(scrollRestoring)return;
    if($("managerScreen")?.classList.contains("hidden"))return;
    const memory=getScrollMemory();memory[scrollContextKey()]=Math.max(0,Math.round(window.scrollY));
    sessionStorage.setItem(SCROLL_KEY,JSON.stringify(memory));
  }
  function restoreScrollPosition(){
    const token=++scrollRestoringCount;
    scrollRestoring=token;
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
      if(token!==scrollRestoring)return; // もう次の画面へ移っている
      scrollRestoring=0;
      if(pendingScrollTarget){
        const target=[...document.querySelectorAll("[data-event-id]")].find(node=>node.dataset.eventId===pendingScrollTarget);
        pendingScrollTarget="";
        if(target){scrollToCollectionNode(target);flashCollectionCard(target);return}
      }
      const top=Number(getScrollMemory()[scrollContextKey()]||0);
      window.scrollTo(0,top);
    }));
  }
  function k(e,m,p){return `${e}__${m}__${p}`} function getCount(e,m,p){return Number(state.counts[k(e,m,p)]||0)}
  function adjustCount(e,m,p,delta,expected=null){
    const key=k(e,m,p);
    return commitCollection(data=>{
      const before=Number(data.counts[key]||0);
      if(!PhotoRules.count(before))throw new Error("保存済みの枚数が不正です");
      const previousToken=data.countVersions[key]??data.countEpoch;
      if(expected!==null&&(before!==expected.count||previousToken!==expected.token))return {before,after:before,conflict:true};
      // Ver1.01.17：上限は、新しく増やす時だけ見る（上限を超えている記録は消さず、減らす・取り消すこともできる）
      if(expected===null&&delta>0&&before+delta>PhotoRules.MAX_INPUT_COUNT)return {before,after:before,conflict:false,limited:true};
      const after=Math.max(0,before+delta);
      if(!PhotoRules.count(after))throw new Error("登録枚数の上限です");
      if(after) data.counts[key]=after;else delete data.counts[key];
      if(after!==before)data.countVersions[key]=data.revision+1;
      return {before,after,token:data.countVersions[key]??data.countEpoch,conflict:false};
    });
  }
  // クイック入力・イベント別チェック表の ＋（取り消しの帯が無い画面）
  async function addOne(e,m,p){
    const result=await adjustCount(e,m,p,1);
    if(result.ok&&result.value.limited)showActionToast(`登録できるのは1種につき${PhotoRules.MAX_INPUT_COUNT.toLocaleString("ja-JP")}枚までです`);
  }
  const OSHI_RANKS={favorite:{label:"最推し",icon:"👑",weight:3},oshi:{label:"推し",icon:"⭐",weight:2},interest:{label:"気になる",icon:"♡",weight:1}};
  function oshiRank(id){return state.oshis[id]||""}
  function isOshi(id){return !!oshiRank(id)}
  function rankedMembers(list=MEMBERS){return [...list].sort((a,b)=>(a.kana||a.name).localeCompare(b.kana||b.name,"ja"))}
  function setOshiRank(id,rank){
    return commitCollection(data=>{
      if(rank&&!Object.hasOwn(OSHI_RANKS,rank))throw new Error("推し設定が不正です");
      if(rank==="favorite")Object.keys(data.oshis).forEach(key=>{if(data.oshis[key]==="favorite")delete data.oshis[key]});
      if(rank)data.oshis[id]=rank;else delete data.oshis[id];
    });
  }
  function oshiBadge(m){const rank=OSHI_RANKS[oshiRank(m.id)];return rank?`<span class="oshi-badge rank-${esc(oshiRank(m.id))}">${esc(rank.icon)} ${esc(rank.label)}</span>`:""}

  // Ver1.01.16：HTML に差し込む値は、文字なら esc()、数なら num() を必ず通す（scripts/security-scan.mjs が全部の箇所を確かめる）
  function esc(v){return String(v||"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;")}
  function num(v){const n=Number(v);return Number.isFinite(n)?String(n):"0"}
  function yearOf(e){const derived=eventDerived(e);if(derived.year===undefined){const s=(e.period||e.id||"").match(/20\d{2}/);derived.year=s?s[0]:"不明"}return derived.year}
  function yearOptions(selected="",allLabel="すべての年代"){
    if(!yearListCache)yearListCache=[...new Set(EVENTS.map(yearOf).filter(y=>y!=="不明"))].sort((a,b)=>Number(b)-Number(a));
    const years=yearListCache;
    return `<option value="">${allLabel}</option>`+years.map(y=>`<option value="${esc(y)}" ${String(selected)===String(y)?"selected":""}>${esc(y)}年</option>`).join("");
  }
  // Ver1.01.09：検索では、全角・半角（ＡＢＣ／ABC、Ⅱ／II）とカタカナ・ひらがな（とくべチュ／とくべちゅ）を区別しない。
  // 「、」「／」「！」「〜」などの記号も、入れても入れなくても見つかるように取り除く（「2025/10」は「202510」として探す）。
  function normalizeText(value){
    let text=String(value||"");
    if(typeof text.normalize==="function")text=text.normalize("NFKC");
    return text.toLowerCase()
      .replace(/[\u30a1-\u30f6]/g,ch=>String.fromCharCode(ch.charCodeAt(0)-0x60))
      .replace(/[\s\u3000・･「」『』（）()【】\-_./、。,!?~〜♡♪"']/g,"");
  }
  function eventSearchText(e){
    const derived=eventDerived(e);
    if(derived.searchText===undefined){
      const parts=String(e.id||"").match(/(20\d{2})-(\d{2})/);
      const aliases=parts?[`${parts[1]}/${Number(parts[2])}`,`${parts[1]}年${Number(parts[2])}月`,`${parts[1]}${parts[2]}`]:[];
      derived.searchText=normalizeText([e.period,e.eventName,e.work,e.officialName,e.id,e.category,...aliases].join(" "));
    }
    return derived.searchText;
  }
  function newestSortThreshold(){
    // 以前はセット1件ごとに全件を並べ替えていたため、結果を1回だけ計算して使い回す
    if(newestSortThresholdCache===null){
      const count=Number(APP_CONFIG.newItemCount||12);
      newestSortThresholdCache=[...EVENTS].sort((a,b)=>b.sort-a.sort)[Math.max(0,count-1)]?.sort||Infinity;
    }
    return newestSortThresholdCache;
  }
  function isNewEvent(e){return Number(e.sort)>=newestSortThreshold()}
  function isGraduated(m){return m?.status==="graduated"}
  function eventAvailableForMember(e,m){
    return !m||PhotoMaster.available(e,m); // 判定は js/master.js（トップの集計と同じもの）
  }
  function eligibleEventsForMember(m,events=EVENTS){return events.filter(e=>eventAvailableForMember(e,m))}
  function eligibleMembersForEvent(e){const base=state.oshiOnly?MEMBERS.filter(m=>isOshi(m.id)):MEMBERS;return base.filter(m=>eventAvailableForMember(e,m))}
  function scopeMembers(){
    if(state.page!=="collection"&&state.pageMemberId)return MEMBERS.filter(m=>m.id===state.pageMemberId);
    const base=state.mode==="all"?MEMBERS:MEMBERS.filter(m=>m.id===state.memberId);
    return state.oshiOnly?base.filter(m=>isOshi(m.id)):base;
  }
  function pageMemberOptions(){
    const active=MEMBERS.filter(m=>!isGraduated(m)).map(m=>`<option value="${esc(m.id)}" ${state.pageMemberId===m.id?"selected":""}>${esc(m.emoji)} ${esc(m.name)}</option>`).join("");
    const graduated=MEMBERS.filter(isGraduated).map(m=>`<option value="${esc(m.id)}" ${state.pageMemberId===m.id?"selected":""}>${esc(m.emoji)} ${esc(m.name)}</option>`).join("");
    return `<option value="">全メンバー</option><optgroup label="現役メンバー">${active}</optgroup><optgroup label="卒業メンバー">${graduated}</optgroup>`;
  }
  function bindPageMemberFilter(){
    const el=document.getElementById("pageMemberFilter");
    if(el)el.onchange=e=>{state.pageMemberId=e.target.value;if(state.page==="stats")renderStats()};
  }
  // ===== Ver1.01.07：所持状況の絞り込み =====
  // 「未所持あり」は、ヨリ・チュウ・ヒキなどのうち1種でも持っていないセット（以前は全部持っていないセットだけだった）
  function ownershipState(e,memberId){
    const positions=eventPositions(e);
    let owned=0;
    for(let i=0;i<positions.length;i++)if(getCount(e.id,memberId,positions[i].id)>0)owned++;
    return {owned,missing:positions.length-owned,total:positions.length};
  }
  function ownershipMatches(kind,s){
    if(kind==="unowned")return s.missing>0;
    if(kind==="almost")return s.missing===1&&s.owned>0;
    if(kind==="none")return s.owned===0;
    if(kind==="owned")return s.owned>0;
    if(kind==="complete")return s.missing===0;
    return true;
  }
  function eventOwnershipMatches(e){
    if(!state.ownership||state.mode==="all")return true;
    return ownershipMatches(state.ownership,ownershipState(e,state.memberId));
  }
  function ownershipCounts(list){
    const counts={"":list.length,unowned:0,almost:0,none:0,owned:0,complete:0};
    list.forEach(e=>{
      const s=ownershipState(e,state.memberId);
      if(s.missing>0)counts.unowned++;else counts.complete++;
      if(s.owned>0)counts.owned++;else counts.none++;
      if(s.missing===1&&s.owned>0)counts.almost++;
    });
    return counts;
  }
  function renderOwnershipChips(base){
    const box=$("collectionOwnershipChips");
    if(!box)return;
    // 所持状況のボタンは、メンバーごとの一覧の時だけ。カテゴリ・年代・並び順は、右の「絞り込み・並び順」にまとめた（Ver1.03.00）
    const show=state.mode==="member"&&!!state.memberId;
    box.classList.toggle("hidden",!show);
    if(!show){box.innerHTML="";return}
    const counts=ownershipCounts(base||collectionBaseList());
    box.innerHTML=OWNERSHIP_FILTERS.map(([value,label])=>{
      const selected=state.ownership===value;
      return `<button type="button" class="ownership-chip${selected?" selected":""}" aria-pressed="${selected}" data-ownership="${esc(value)}"><b>${esc(label)}</b><small>${num(counts[value])}</small></button>`;
    }).join("");
    box.querySelectorAll("[data-ownership]").forEach(button=>button.onclick=()=>{
      // 選択中のボタンをもう一度押したら「すべて」に戻す
      const next=state.ownership===button.dataset.ownership?"":button.dataset.ownership;
      if(state.ownership===next)return;
      state.ownership=next;
      savePreferences();
      resetCollectionScroll();
      renderCollection();
    });
    // 横に並びきらない時、選択中のボタンが見える位置まで横に送る。
    // 位置を測ると画面全体の配置計算が走るので、一覧を描き終えた後（次の描画の直前）に回す
    requestAnimationFrame(()=>{
      const selected=box.querySelector(".ownership-chip.selected[data-ownership]");
      if(!selected)return;
      const left=selected.offsetLeft-box.offsetLeft,right=left+selected.offsetWidth;
      if(left<box.scrollLeft||right>box.scrollLeft+box.clientWidth)box.scrollLeft=Math.max(0,left-12);
    });
  }
  function updateOwnershipChipCounts(){
    const box=$("collectionOwnershipChips");
    if(!box||box.classList.contains("hidden"))return;
    const counts=ownershipCounts(collectionBaseList());
    box.querySelectorAll("[data-ownership]").forEach(button=>{
      const small=button.querySelector("small");
      if(small)small.textContent=counts[button.dataset.ownership];
    });
  }
  function resetCollectionScroll(){
    scrollRestoring=0;
    window.scrollTo(0,0);
    saveScrollPosition(); // 前の位置を覚えたままにすると、切り替え直後に余分なカードまで描いてしまう
  }
  function memberTotal(id){let t=0;const m=MEMBERS.find(x=>x.id===id);eligibleEventsForMember(m).forEach(e=>eventPositions(e).forEach(p=>t+=getCount(e.id,id,p.id)));return t}
  function collectionFilterEntries(){
    const entries=[];
    if(state.category)entries.push({key:"category",label:state.category});
    if(state.yearFilter)entries.push({key:"year",label:`${state.yearFilter}年`});
    if(state.newFilter==="new")entries.push({key:"new",label:"NEWのみ"});
    if(state.mode==="all"&&state.oshiOnly)entries.push({key:"oshi",label:"推しだけ"});
    if(state.sort!=="desc")entries.push({key:"sort",label:sortLabel("collection")});
    return entries;
  }
  function listFilterEntries(page){
    if(page==="missing"){
      const entries=[];
      if(state.missingMemberId){const m=MEMBERS.find(x=>x.id===state.missingMemberId);if(m)entries.push({key:"member",label:`${m.emoji} ${m.name}`})}
      if(state.missingPositionId){const p=POSITIONS.find(x=>x.id===state.missingPositionId);if(p)entries.push({key:"position",label:p.name})}
      if(state.missingYear)entries.push({key:"year",label:`${state.missingYear}年`});
      if(state.missingCategory)entries.push({key:"category",label:state.missingCategory});
      if(state.oshiOnly)entries.push({key:"oshi",label:"推しだけ"});
      return entries;
    }
    return [];
  }
  function sortLabel(page){
    const order=page==="collection"?state.sort:
      page==="quick"?state.quickOrder:
      page==="matrix"?state.matrixOrder:
      state.missingEventOrder;
    if(order==="asc")return "古い順";
    if(order==="new")return "NEW優先";
    return "新しい順";
  }
  function filterChipsHtml(entries,page){
    return entries.map(item=>`<button class="active-filter-chip" data-filter-page="${page}" data-filter-key="${esc(item.key)}">${esc(item.label)} <span>×</span></button>`).join("");
  }
  function listToolbarHtml(page){
    const entries=listFilterEntries(page);
    return `<div class="unified-list-tools">
      <div class="unified-filter-toolbar">
        <button class="filter-action-button" data-open-filter="${page}"><span>⚙️</span><b>絞り込み</b>${entries.length?`<i class="filter-count">${entries.length}</i>`:""}</button>
        <button class="filter-action-button" data-open-sort="${page}"><span>↕</span><b>${sortLabel(page)}</b></button>
      </div>
      <div class="active-filter-chips">${filterChipsHtml(entries,page)}</div>
    </div>`;
  }
  // ===== Ver1.01.05：一覧の上のカテゴリ切り替えタブ（すべて／通常／イベント／コラボ） =====
  const CATEGORY_TABS=[["","すべて"],["通常","通常"],["イベント","イベント"],["コラボ","コラボ"]];
  function categoryOptions(selected,base=null){
    return CATEGORY_TABS.map(([value,label])=>`<option value="${esc(value)}" ${selected===value?"selected":""}>${esc(value?label:"すべてのカテゴリ")}${base?`（${num(value?base.filter(e=>e.category===value).length:base.length)}セット）`:""}</option>`).join("");
  }
  function renderCollectionFilterUi(base){
    renderOwnershipChips(base);
    const clear=$("clearSearchButton"),searchInput=$("searchInput");
    if(clear&&searchInput)clear.classList.toggle("hidden",!searchInput.value);
    syncSearchRow();
    const entries=collectionFilterEntries();
    // 選んだ条件が無い時は、この行ごと出さない（所持状況は、上のボタンで「すべて」に戻せる）
    const reset=$("resetCollectionViewButton"),changed=entries.length>0||!!state.search;
    if(reset){reset.classList.toggle("is-idle",!changed);reset.toggleAttribute("disabled",!changed);}
    const count=$("collectionFilterCount");
    if(count){count.textContent=entries.length;count.classList.toggle("hidden",!entries.length)}
    const chips=$("collectionFilterChips");if(chips)chips.innerHTML=filterChipsHtml(entries,"collection");
    bindFilterChipButtons();
  }
  // Ver1.03.00：検索欄は、上の虫めがねを押した時だけ出す。検索語が入っている間は、出したままにする
  /** @param {string} id @returns {HTMLInputElement} */
  const field=id=>/** @type {HTMLInputElement} */(document.getElementById(id));
  let searchOpen=false;
  function syncSearchRow(){
    const button=$("openCollectionSearchButton"),row=$("collectionSearchRow");
    const open=searchOpen||!!field("searchInput").value;
    button.classList.toggle("hidden",state.page!=="collection");
    button.setAttribute("aria-expanded",String(open));
    row.classList.toggle("hidden",!open);
  }
  function toggleCollectionSearch(){
    const input=field("searchInput");
    searchOpen=$("collectionSearchRow").classList.contains("hidden");
    if(searchOpen){syncSearchRow();input.focus();return}
    input.value="";input.blur();
    if(state.search){state.search="";savePreferences();renderCollection()}else syncSearchRow();
  }
  function bindListToolbar(page){
    document.querySelectorAll(`[data-open-filter="${page}"]`).forEach(button=>button.onclick=()=>openFilterSheet(page));
    document.querySelectorAll(`[data-open-sort="${page}"]`).forEach(button=>button.onclick=()=>openSortSheet(page));
    bindFilterChipButtons();
  }
  function bindFilterChipButtons(){
    document.querySelectorAll("[data-filter-page][data-filter-key]").forEach(button=>{
      button.onclick=()=>removeFilterChip(button.dataset.filterPage,button.dataset.filterKey);
    });
  }
  function removeFilterChip(page,key){
    if(page==="collection"){
      if(key==="year")state.yearFilter="";
      if(key==="category")state.category="";
      if(key==="ownership")state.ownership="";
      if(key==="new")state.newFilter="";
      if(key==="oshi")state.oshiOnly=false;
      if(key==="sort")state.sort="desc";
      savePreferences();renderCollection();return;
    }
    if(page==="missing"){
      if(key==="member")state.missingMemberId="";
      if(key==="position")state.missingPositionId="";
      if(key==="year")state.missingYear="";
      if(key==="category")state.missingCategory="";
      if(key==="oshi")state.oshiOnly=false;
      savePreferences();renderMissing();
    }
  }
  // ===== Ver1.01.04：検索は入力が落ち着いてから反映し、日本語の変換中（未確定）は検索しない =====
  function bindDeferredSearch(input,apply,delay=200){
    if(!input)return;
    let timer=0,composing=false;
    const schedule=()=>{clearTimeout(timer);timer=setTimeout(()=>{timer=0;apply(input.value)},delay)};
    input.addEventListener("compositionstart",()=>{composing=true;clearTimeout(timer)});
    input.addEventListener("compositionend",()=>{composing=false;schedule()});
    input.addEventListener("input",event=>{if(composing||event.isComposing)return;schedule()});
    // Ver1.01.07：キーボードの「検索／確定」を押したら、キーボードを閉じて結果を見やすくする（変換の確定中は何もしない）
    input.addEventListener("keydown",event=>{
      if(event.key!=="Enter"||composing||event.isComposing||event.keyCode===229)return;
      clearTimeout(timer);timer=0;apply(input.value);input.blur();
    });
  }
  let activeFilterPage="collection";
  function filterSheetField(label,content){return `<label class="sheet-field"><span>${label}</span>${content}</label>`}
  function filterSheetToggle(id,label,checked){return `<label class="sheet-toggle"><input id="${id}" type="checkbox" ${checked?"checked":""}><span>${label}</span></label>`}
  function openFilterSheet(page="collection"){
    activeFilterPage=page;
    const body=$("filterSheetBody");
    $("filterSheetTitle").textContent=page==="collection"?"絞り込み・並び順":"未所持一覧の絞り込み";
    if(page==="collection"){
      body.innerHTML=`
        ${filterSheetField("並び順",`<select id="sheetSort">${[["desc","新しい順"],["asc","古い順"],["new","NEW優先"]].map(([value,label])=>`<option value="${esc(value)}" ${state.sort===value?"selected":""}>${esc(label)}</option>`).join("")}</select>`)}
        ${filterSheetField("カテゴリ",`<select id="sheetCategory">${categoryOptions(state.category,state.mode==="member"?eligibleEventsForMember(MEMBERS.find(m=>m.id===state.memberId)):EVENTS)}</select>`)}
        ${filterSheetField("年代",`<select id="sheetYear">${yearOptions(state.yearFilter)}</select>`)}
        <div class="sheet-toggle-group">${filterSheetToggle("sheetNew","NEWのみ",state.newFilter==="new")}${state.mode==="all"?filterSheetToggle("sheetOshi","推しだけ表示",state.oshiOnly):""}</div>
        ${state.mode!=="all"?'<p class="sheet-note">所持状況（未所持あり・あと1種・コンプ など）は、一覧の上に並んでいるボタンで切り替えられます。</p>':""}`;
    }else{
      body.innerHTML=`
        ${filterSheetField("メンバー",`<select id="sheetMissingMember">${missingMemberOptions()}</select>`)}
        ${filterSheetField("ポジション",`<select id="sheetPosition">${missingPositionOptions()}</select>`)}
        ${filterSheetField("年代",`<select id="sheetYear">${yearOptions(state.missingYear)}</select>`)}
        ${filterSheetField("カテゴリ",`<select id="sheetMissingCategory">${categoryOptions(state.missingCategory)}</select>`)}
        <div class="sheet-toggle-group">${filterSheetToggle("sheetOshi","推しだけ表示",state.oshiOnly)}</div>`;
    }
    openUtilitySheet("filterSheetOverlay");
  }
  function clearFilterSheet(){
    if(activeFilterPage==="collection"){
      ["sheetYear","sheetCategory"].forEach(id=>{const el=$(id);if(el)el.value=""});
      field("sheetSort").value="desc";
      ["sheetNew","sheetOshi"].forEach(id=>{const el=$(id);if(el)el.checked=false});
    }else{
      const member=$("sheetMissingMember"),position=$("sheetPosition"),year=$("sheetYear"),oshi=$("sheetOshi"),category=$("sheetMissingCategory");
      if(member)member.value="";if(position)position.value="";if(year)year.value="";if(oshi)oshi.checked=false;if(category)category.value="";
    }
  }
  function applyFilterSheet(){
    if(activeFilterPage==="collection"){
      state.yearFilter=$("sheetYear")?.value||"";
      state.category=field("sheetCategory").value;
      state.sort=field("sheetSort").value;
      state.newFilter=$("sheetNew")?.checked?"new":"";
      if($("sheetOshi"))state.oshiOnly=$("sheetOshi").checked;
      savePreferences();closeUtilitySheet("filterSheetOverlay");resetCollectionScroll();renderCollection();
    }else{
      state.missingMemberId=$("sheetMissingMember")?.value||"";
      state.missingPositionId=$("sheetPosition")?.value||"";
      state.missingYear=$("sheetYear")?.value||"";
      state.missingCategory=$("sheetMissingCategory")?.value||"";
      state.oshiOnly=$("sheetOshi")?.checked||false;
      savePreferences();closeUtilitySheet("filterSheetOverlay");renderMissing();
    }
  }
  let activeSortPage="missing";
  function openSortSheet(page){
    activeSortPage=page;
    const current=page==="quick"?state.quickOrder:
      page==="matrix"?state.matrixOrder:
      state.missingEventOrder;
    const choices=[["desc","新しい順"],["asc","古い順"]];
    setSortSheetHeading("並び順","一覧の表示順を選択してください");
    $("sortSheetBody").innerHTML=`<div class="sort-choice-list">${choices.map(([value,label])=>`<button class="sort-choice ${current===value?"selected":""}" data-sort-value="${esc(value)}"><span>${esc(label)}</span><i>${current===value?"✓":""}</i></button>`).join("")}</div>`;
    document.querySelectorAll("[data-sort-value]").forEach(button=>button.onclick=()=>applySortChoice(button.dataset.sortValue));
    openUtilitySheet("sortSheetOverlay");
  }
  function applySortChoice(value){
    if(activeSortPage==="quick"){state.quickOrder=value;savePreferences();renderQuick()}
    if(activeSortPage==="matrix"){state.matrixOrder=value;savePreferences();renderMatrix()}
    if(activeSortPage==="missing"){state.missingEventOrder=value;savePreferences();renderMissing()}
    closeUtilitySheet("sortSheetOverlay");
  }
  // 下から出る画面を開いた時・閉じた時の、共通の後始末（Ver1.03.00）。
  // 開いたら、キーボードと読み上げの場所をその中へ移し、閉じたら元のボタンへ戻す
  let sheetOpener=null;
  function sheetOpened(overlay){
    const sheet=overlay.querySelector('[role="dialog"]');
    if(!overlay.contains(document.activeElement)&&document.activeElement!==document.body)sheetOpener=document.activeElement;
    if(sheet){sheet.tabIndex=-1;sheet.focus({preventScroll:true})}
    guardHomeSheet();
  }
  function sheetClosed(overlay){
    if(overlay.contains(document.activeElement)&&sheetOpener?.isConnected)sheetOpener.focus({preventScroll:true});
    sheetOpener=null;
    setTimeout(dropHomeSheetGuard,0); // 続けて画面を開く時は、そちらで置き換わる
  }
  function openUtilitySheet(id){
    const overlay=$(id);PhotoUi.resetSheet(overlay);overlay.classList.remove("hidden");overlay.setAttribute("aria-hidden","false");document.body.classList.add("utility-sheet-open");
    sheetOpened(overlay);
  }
  function closeUtilitySheet(id){
    const overlay=$(id);if(!overlay)return;
    if(!overlay.classList.contains("hidden"))sheetClosed(overlay);
    PhotoUi.resetSheet(overlay);
    overlay.classList.add("hidden");overlay.setAttribute("aria-hidden","true");document.body.classList.remove("utility-sheet-open");
  }
  function setupUtilitySheetSwipe(id){
    const overlay=$(id),sheet=overlay?.querySelector(".utility-sheet"),body=overlay?.querySelector(".utility-sheet-body");
    if(overlay&&sheet&&body)PhotoUi.setupSheetDrag(overlay,sheet,body,()=>id==="imageAdjustSheetOverlay"?closeImageAdjustSheet():id==="enclosedViewSheetOverlay"?closeEnclosedViewer():closeUtilitySheet(id));
  }
  // Ver1.01.07：所持状況以外の条件（カテゴリ・年代・NEW・検索）に合うセット。所持状況ボタンの件数にも使う
  function collectionBaseList(){
    const q=normalizeText(state.search);
    const base=state.mode==="member"?eligibleEventsForMember(MEMBERS.find(m=>m.id===state.memberId)):EVENTS;
    return base.filter(e=>(!state.category||e.category===state.category)
      &&(!state.yearFilter||yearOf(e)===state.yearFilter)
      &&(state.newFilter!=="new"||isNewEvent(e))
      &&(!q||eventSearchText(e).includes(q)));
  }
  function sortCollectionList(list){
    return list.sort((a,b)=>{
      if(state.sort==="asc")return a.sort-b.sort;
      if(state.sort==="new"){
        const newDiff=Number(isNewEvent(b))-Number(isNewEvent(a));
        return newDiff||b.sort-a.sort;
      }
      return b.sort-a.sort;
    });
  }
  function filtered(base=collectionBaseList()){
    return sortCollectionList(base.filter(eventOwnershipMatches));
  }
  function theme(m){
    const style=document.documentElement.style;
    applyAccentVars(style,m);
    style.setProperty("--accent-2",memberAccent2(m));
    style.setProperty("--soft-2",memberSoft2(m));
    style.setProperty("--member-bg",memberBackground(m));
    style.setProperty("--member-strong-bg",memberStrongBackground(m));
    // メンバーの画面は、グループの色ではなく、そのメンバーの色を薄く敷く
    const surface=m?PhotoUi.surface(m.soft):null;
    for(const name of ["page","card","tint","line"])if(surface)style.setProperty(`--${name}`,surface[name]);else style.removeProperty(`--${name}`);
    PhotoUi.barColor(m?PhotoUi.mix(memberSoft(m),"#ffffff",PhotoUi.theme()==="dark"?.95:.76):memberSoft(m)); // iPhone の画面の一番上も、見出しと同じ色にする
  }
    let pendingMemberDestination="collection";
  function openMemberSelector(destination="collection"){
    renderSelectorMembers(); // Ver1.01.04：登録して戻った時に「所持◯枚・コンプ率」が古いままにならないようにする
    pendingMemberDestination=destination||"collection";
    const quick=pendingMemberDestination==="quick";
    $("memberSelectorTitle").textContent=quick?"クイック入力するメンバー":"メンバーを選ぶ";
    const description=$("memberSelectorTitle").parentElement.querySelector("p");
    if(description)description.textContent=quick?"購入した生写真を登録するメンバーを選択してください":"所持状況を管理するメンバーを選択してください";
    const overlay=$("memberSelectorOverlay");
    PhotoUi.resetSheet(overlay);
    overlay.classList.remove("hidden");
    overlay.setAttribute("aria-hidden","false");
    document.body.classList.add("selector-open");
    sheetOpened(overlay);
  }
  function closeMemberSelector(){
    const overlay=$("memberSelectorOverlay");
    if(!overlay)return;
    if(!overlay.classList.contains("hidden"))sheetClosed(overlay);
    PhotoUi.resetSheet(overlay);
    overlay.classList.add("hidden");
    overlay.setAttribute("aria-hidden","true");
    document.body.classList.remove("selector-open");
  }
function openMember(id,preset=null){
    rememberView();
    const destination=pendingMemberDestination||"collection";
    pendingMemberDestination="collection";
    closeMemberSelector();
    state.mode="member";
    state.memberId=id;
    state.pageMemberId=id;
    resetCollectionView();
    // Ver1.01.07：TOPの近道や統計から、所持状況を指定して開く
    if(preset&&OWNERSHIP_VALUES.includes(preset.ownership))state.ownership=preset.ownership;
    savePreferences();
    theme(MEMBERS.find(m=>m.id===id));
    openManager(destination);
  }
  function openAll(){
    rememberView();
    state.mode="all";
    state.memberId=null;
    state.pageMemberId="";
    resetCollectionView();
    savePreferences();
    theme(null);
    openManager();
  }
  const PAGES=["collection","quick","matrix","stats","missing","oshi","memberImages","backup","help","legal","about","enclosed"];
  function openManager(page="collection"){showManager();showPage(page,true)}
  let homeTop=0; // ホームを離れた時の位置。「戻る」で戻った時は、同じメンバーのカードが見える所に出す
  function showManager(){if(!$("homeScreen").classList.contains("hidden"))homeTop=window.scrollY;$("homeScreen").classList.add("hidden");$("managerScreen").classList.remove("hidden")}
  function markNav(page){document.querySelectorAll(".bottom-nav button").forEach(b=>{const on=b.dataset.page===page;b.classList.toggle("active",on);if(on)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current")})}
  function updateHeader(){
    const m=MEMBERS.find(x=>x.id===state.memberId);
    const labels={collection:"生写真コレクション",quick:"クイック入力",matrix:"イベント別チェック表",stats:"統計・年代別コンプ率",missing:"未所持一覧",oshi:"推しカスタマイズ",memberImages:"メンバー画像設定",help:"使い方",about:"バージョン情報",legal:"利用上の注意",backup:"バックアップ・復元",enclosed:"封入生写真"};
    const pageLabel=labels[state.page]||"生写真管理";
    // Ver1.03.00：メンバーの画面（一覧・クイック入力・統計）は名前を、ほかの画面は画面の名前を、上に1回だけ出す
    const memberPage=["collection","quick","stats"].includes(state.page);
    $("memberTitle").textContent=!memberPage?pageLabel:state.mode==="all"?"🌈 全メンバー":m?`${m.emoji} ${m.name}`:"生写真管理";
    $("quickMemberSwitchButton").classList.toggle("hidden",!memberPage);
    updateSidebar();
    $("memberSub").textContent=!memberPage?"":state.mode==="member"&&m&&isGraduated(m)?`${m.graduation}｜${pageLabel}`:pageLabel;
    const heading=$("memberTitle")?.parentElement;
    if(heading){
      const themed=memberPage&&state.mode==="member"&&!!m;
      heading.classList.toggle("member-color-heading",themed);
      // Ver1.03.00：一覧では、名前の下に枚数を出す（グループ名と「生写真コレクション」は、読み上げの時だけ）
      heading.classList.toggle("is-list",state.page==="collection");
      const graduation=$("memberGraduation"),graduated=themed&&isGraduated(m);
      graduation.textContent=graduated?m.graduation:"";graduation.classList.toggle("hidden",!graduated);
      applyMemberVars(heading,themed?m:null);
    }
  }
  function showPage(page,skipScrollSave=false,fromHistory=false){
    hideUndoSnack();closeSetPhotoViewer();
    if(!skipScrollSave)saveScrollPosition();
    takeFreshEvents();
    if(!fromHistory)rememberView();
    if($("homeScreen").classList.contains("hidden")===false){state.mode="all";state.memberId=null;theme(null);showManager()}
    state.page=page;
    if(!fromHistory)pushView();
    PAGES.forEach(p=>$(p+"Page").classList.toggle("hidden",p!==page));
    $("managerTools").classList.toggle("hidden",page!=="collection");
    const stickyTools=$("collectionStickyTools"); // 古いindex.htmlと組み合わさった時（アップロードの途中など）でも止まらないようにする
    if(stickyTools)stickyTools.classList.toggle("hidden",page!=="collection");
    markNav(page);
    updateHeader();
    syncSearchRow();
    if(page==="collection"){collectionEntering=true;renderCollection()}
    if(page==="quick")renderQuick();
    if(page==="matrix")renderMatrix();
    if(page==="stats")renderStats();
    if(page==="missing")renderMissing();
    if(page==="oshi")renderOshi();
    if(page==="memberImages")renderMemberImages();
    if(page==="backup")renderBackup();
    if(page==="help")renderHelp();
    if(page==="legal")renderLegal();
    if(page==="about")renderAbout();
    if(page==="enclosed")renderEnclosed();
    restoreScrollPosition();
  }
  function modeEventList(kind){
    const member=kind==="quick"?MEMBERS.find(m=>m.id===state.memberId):null;
    const source=kind==="quick"?eligibleEventsForMember(member):EVENTS;
    const search=normalizeText(kind==="quick"?state.quickSearch:state.matrixSearch);
    const year=kind==="quick"?state.quickYear:state.matrixYear;
    const order=kind==="quick"?state.quickOrder:state.matrixOrder;
    // Ver1.01.07：「未所持ありだけ」の時も、いま開いているセットは残す（登録してコンプになった瞬間に、行き先が分からなくならないように）
    const missingOnly=kind==="quick"&&state.quickMissingOnly&&!!member;
    return source
      .filter(e=>!year||yearOf(e)===year)
      .filter(e=>!search||eventSearchText(e).includes(search))
      .filter(e=>!missingOnly||e.id===state.quickEventId||ownershipState(e,member.id).missing>0)
      .sort((a,b)=>order==="desc"?b.sort-a.sort:a.sort-b.sort);
  }
  function ensureSelectedEvent(kind,list){
    const key=kind==="quick"?"quickEventId":"matrixEventId";
    if(!list.length){state[key]="";return null}
    if(!list.some(e=>e.id===state[key]))state[key]=list[0].id;
    return list.find(e=>e.id===state[key])||list[0];
  }
  function eventSelectOptions(list,selected){return list.map(e=>`<option value="${esc(e.id)}" ${e.id===selected?"selected":""}>${esc(eventLabel(e))}｜${esc(e.work||e.officialName)}</option>`).join("")}
  function openQuickInput(){
    if(state.mode!=="member"||!state.memberId){openMemberSelector("quick");return}
    showPage("quick");
  }
  // 下のメニューの「入力」：メンバーの画面からはそのメンバーで、ホームなどからはメンバーを選んでから始める
  function openQuickFromNav(){
    if($("homeScreen").classList.contains("hidden"))openQuickInput();else openMemberSelector("quick");
  }
  function openEventMatrix(){
    state.mode="all";state.memberId=null;state.pageMemberId="";theme(null);savePreferences();openManager("matrix");
  }
  function moveModeEvent(kind,direction){
    const list=modeEventList(kind),key=kind==="quick"?"quickEventId":"matrixEventId";
    const index=Math.max(0,list.findIndex(e=>e.id===state[key]));
    const next=Math.min(list.length-1,Math.max(0,index+direction));
    if(list[next]){state[key]=list[next].id;savePreferences();kind==="quick"?renderQuickBody():renderMatrixBody()}
  }
  function renderQuick(){
    const member=MEMBERS.find(m=>m.id===state.memberId);
    if(!member){openMemberSelector("quick");return}
    $("quickPage").innerHTML=`<div class="page-head mode-page-head"><div><h2>⚡ クイック入力</h2><p>${esc(member.emoji)} ${esc(member.name)}の生写真を登録</p></div><button id="quickBackToList" class="mode-back-button">一覧へ</button></div>
      <div class="mode-filter-grid mode-filter-grid-with-sort"><div class="searchbox"><span>🔍</span><input id="quickSearchInput" type="search" value="${esc(state.quickSearch)}" placeholder="イベント名を検索"></div><select id="quickYearFilter">${yearOptions(state.quickYear)}</select><button id="quickSortButton" class="mode-sort-button"><span>↕</span>${sortLabel("quick")}</button><button type="button" id="quickMissingToggle" class="mode-sort-button mode-toggle-button${state.quickMissingOnly?" on":""}" aria-pressed="${state.quickMissingOnly?"true":"false"}"><span>${state.quickMissingOnly?"✓":"○"}</span>未所持ありだけ</button></div>
      <div id="quickBody"></div>`;
    $("quickBackToList").onclick=()=>showPage("collection");
    bindDeferredSearch($("quickSearchInput"),value=>{state.quickSearch=value;savePreferences();renderQuickBody()});
    $("quickYearFilter").onchange=e=>{state.quickYear=e.target.value;savePreferences();renderQuickBody()};
    $("quickSortButton").onclick=()=>openSortSheet("quick");
    $("quickMissingToggle").onclick=()=>{
      state.quickMissingOnly=!state.quickMissingOnly;
      // いま開いているセットがコンプ済みなら、未所持のあるセットへ移る
      const current=eventById(state.quickEventId);
      if(state.quickMissingOnly&&current&&ownershipState(current,member.id).missing===0)state.quickEventId="";
      renderQuick();
    };
    renderQuickBody();
  }
  // Ver1.01.04：検索欄は作り直さず、選択中のセットの部分だけを更新する（日本語入力が途切れない）
  function renderQuickBody(){
    const body=$("quickBody"),member=MEMBERS.find(m=>m.id===state.memberId);
    if(!body||!member)return;
    const list=modeEventList("quick"),event=ensureSelectedEvent("quick",list),index=event?list.findIndex(e=>e.id===event.id):-1;
    body.innerHTML=list.length?`<select id="quickEventSelect" class="mode-event-select">${eventSelectOptions(list,event.id)}</select>
      <article id="quickSwipeCard" class="quick-input-card">
        <div class="quick-event-head"><div><span>${esc(eventLabel(event))}</span><h3>${esc(event.work||event.officialName)}</h3><small>${esc(event.category)}｜${num(index+1)}/${list.length}</small></div><button id="quickBulkButton" class="card-bulk-button">⋯ 一括操作</button></div>
        <div id="quickPositionList" class="quick-position-list"></div>
        <div class="quick-nav-row"><button id="quickPreviousButton" ${index<=0?"disabled":""}>← 前へ</button><button id="quickNextButton" ${index>=list.length-1?"disabled":""}>次へ →</button></div>
      </article>`:state.quickMissingOnly&&!state.quickSearch&&!state.quickYear
        ?'<div class="empty-state"><span>🎉</span><h3>未所持のセットはありません</h3><p>すべてのセットがコンプ済みです。</p></div>'
        :'<div class="empty-state"><span>🔍</span><h3>該当するイベントがありません</h3><p>検索語・年代・「未所持ありだけ」を変更してください。</p></div>';
    if(!event)return;
    $("quickEventSelect").onchange=e=>{state.quickEventId=e.target.value;savePreferences();renderQuickBody()};
    fillQuickPositions(event,member);
    $("quickPreviousButton").onclick=()=>moveModeEvent("quick",-1);$("quickNextButton").onclick=()=>moveModeEvent("quick",1);
    $("quickBulkButton").onclick=()=>openBulkSheet(event.id,member.id);
    const card=$("quickSwipeCard");let startX=0,startY=0;
    card.addEventListener("touchstart",e=>{if(e.touches.length===1){startX=e.touches[0].clientX;startY=e.touches[0].clientY}},{passive:true});
    card.addEventListener("touchend",e=>{const t=e.changedTouches?.[0];if(!t)return;const dx=t.clientX-startX,dy=Math.abs(t.clientY-startY);if(Math.abs(dx)>75&&Math.abs(dx)>dy*1.3)moveModeEvent("quick",dx<0?1:-1)},{passive:true});
  }
  function fillQuickPositions(event,member){
    const positionList=$("quickPositionList");
    if(!positionList)return;
    positionList.innerHTML="";
    eventPositions(event).forEach(p=>{
      const row=document.createElement("div");row.className=`quick-position-row${getCount(event.id,member.id,p.id)>0?" owned":""}`;
      row.innerHTML=`<div class="quick-position-title"><b>${esc(p.name)}</b><small>${getCount(event.id,member.id,p.id)>0?"所持済み":"未所持"}</small></div><div class="quick-stepper"><button class="minus" aria-label="${esc(p.name)}を1枚減らす">−</button><strong>${getCount(event.id,member.id,p.id)}</strong><button class="plus" aria-label="${esc(p.name)}を1枚増やす">＋</button></div>`;
      row.querySelector(".minus").onclick=async()=>{await adjustCount(event.id,member.id,p.id,-1);if(state.page==="quick"&&state.memberId===member.id&&state.quickEventId===event.id)fillQuickPositions(event,member)};
      row.querySelector(".plus").onclick=async()=>{await addOne(event.id,member.id,p.id);if(state.page==="quick"&&state.memberId===member.id&&state.quickEventId===event.id)fillQuickPositions(event,member)};
      positionList.appendChild(row);
    });
  }
  function matrixMembersForEvent(event){return rankedMembers(MEMBERS.filter(m=>eventAvailableForMember(event,m)))}
  function renderMatrix(){
    $("matrixPage").innerHTML=`<div class="page-head mode-page-head"><div><h2>▦ イベント別チェック表</h2><p>全メンバーのヨリ・チュウ・ヒキを1画面で登録</p></div><button id="matrixBackToList" class="mode-back-button">一覧へ</button></div>
      <div class="mode-filter-grid mode-filter-grid-with-sort"><div class="searchbox"><span>🔍</span><input id="matrixSearchInput" type="search" value="${esc(state.matrixSearch)}" placeholder="イベント名を検索"></div><select id="matrixYearFilter">${yearOptions(state.matrixYear)}</select><button id="matrixSortButton" class="mode-sort-button"><span>↕</span>${sortLabel("matrix")}</button></div>
      <div id="matrixBody"></div>`;
    $("matrixBackToList").onclick=()=>showPage("collection");
    bindDeferredSearch($("matrixSearchInput"),value=>{state.matrixSearch=value;savePreferences();renderMatrixBody()});
    $("matrixYearFilter").onchange=e=>{state.matrixYear=e.target.value;savePreferences();renderMatrixBody()};
    $("matrixSortButton").onclick=()=>openSortSheet("matrix");
    renderMatrixBody();
  }
  // Ver1.01.04：検索欄は作り直さず、表の部分だけを更新する
  function renderMatrixBody(){
    const body=$("matrixBody");
    if(!body)return;
    const list=modeEventList("matrix"),event=ensureSelectedEvent("matrix",list),members=event?matrixMembersForEvent(event):[];
    const positions=event?eventPositions(event):[];
    body.innerHTML=list.length?`<select id="matrixEventSelect" class="mode-event-select">${eventSelectOptions(list,event.id)}</select>
      <div class="matrix-event-summary"><div><b>${esc(eventLabel(event))}</b><span>${esc(event.work||event.officialName)}</span></div><button id="matrixBulkButton" class="card-bulk-button">⋯ イベント一括操作</button></div>
      <div class="set-photo-area set-photo-area-event matrix-set-photo"></div>
      <div class="matrix-help">＋／−で枚数を変更。「${positions.length}種」はそのメンバーの未所持だけを1枚にします。</div>
      <div class="matrix-table-wrap"><table class="matrix-table"${positions.length>3?` style="min-width:${104+positions.length*86}px"`:""}><thead><tr><th>メンバー</th>${positions.map(p=>`<th>${esc(p.name)}</th>`).join("")}</tr></thead><tbody>${members.map(m=>`<tr><th><span>${esc(m.emoji)} ${esc(m.name)}</span>${isGraduated(m)?'<small>卒業</small>':''}<button data-matrix-complete="${esc(m.id)}">${positions.length}種</button></th>${positions.map(p=>`<td><div class="matrix-stepper count-${Math.min(2,getCount(event.id,m.id,p.id))}"><button class="matrix-minus" data-member="${esc(m.id)}" data-position="${esc(p.id)}">−</button><b>${getCount(event.id,m.id,p.id)}</b><button class="matrix-plus" data-member="${esc(m.id)}" data-position="${esc(p.id)}">＋</button></div></td>`).join("")}</tr>`).join("")}</tbody></table></div>`:'<div class="empty-state"><span>🔍</span><h3>該当するイベントがありません</h3><p>検索語または年代を変更してください。</p></div>';
    if(!event)return;
    $("matrixEventSelect").onchange=e=>{state.matrixEventId=e.target.value;savePreferences();renderMatrixBody()};
    $("matrixBulkButton").onclick=()=>openBulkSheet(event.id,"");
    renderPhotoArea(body.querySelector(".matrix-set-photo"),event,null);
    body.querySelectorAll(".matrix-minus").forEach(button=>button.onclick=async()=>{await adjustCount(event.id,button.dataset.member,button.dataset.position,-1);if(state.page==="matrix"&&state.matrixEventId===event.id)renderMatrixBody()});
    body.querySelectorAll(".matrix-plus").forEach(button=>button.onclick=async()=>{await addOne(event.id,button.dataset.member,button.dataset.position);if(state.page==="matrix"&&state.matrixEventId===event.id)renderMatrixBody()});
    body.querySelectorAll("[data-matrix-complete]").forEach(button=>button.onclick=()=>applyBulkAction("complete",event.id,button.dataset.matrixComplete,true));
  }
  let bulkTarget={eventId:"",memberId:""};
  function openBulkSheet(eventId,memberId=""){
    const event=EVENTS.find(e=>e.id===eventId),member=MEMBERS.find(m=>m.id===memberId);
    if(!event)return;
    bulkTarget={eventId,memberId};
    $("bulkSheetTitle").textContent=member?`${member.emoji} ${member.name}の一括操作`:"イベント一括操作";
    $("bulkSheetDescription").textContent=`${eventLabel(event)}｜${event.work||event.officialName}`;
    const scope=member?"このメンバー":"対象メンバー全員";
    $("bulkSheetBody").innerHTML=`<div class="bulk-action-list">
      <button data-bulk-action="complete"><span>✅</span><div><b>${eventPositions(event).length}種を所持済みにする</b><small>${scope}の未所持だけを1枚にします</small></div><i>›</i></button>
      <button data-bulk-action="resetCounts" class="danger"><span>🗑️</span><div><b>所持数をすべて0にする</b><small>${scope}の枚数をリセットします</small></div><i>›</i></button>
    </div>`;
    document.querySelectorAll("[data-bulk-action]").forEach(button=>button.onclick=()=>applyBulkAction(button.dataset.bulkAction,eventId,memberId));
    openUtilitySheet("bulkSheetOverlay");
  }
  async function applyBulkAction(action,eventId=bulkTarget.eventId,memberId=bulkTarget.memberId,skipSheet=false){
    const event=EVENTS.find(e=>e.id===eventId);if(!event)return;
    const members=memberId?MEMBERS.filter(m=>m.id===memberId):matrixMembersForEvent(event);
    const destructive=action==="resetCounts";
    const broad=!memberId;
    if((destructive||broad)&&!confirm(`${broad?"対象メンバー全員":"このメンバー"}へ一括操作を実行しますか？`))return;
    if(!["complete","resetCounts"].includes(action))return;
    const result=await commitCollection(data=>{
      PhotoBackup.addHistory(data,APP_CONFIG,`一括操作の直前：${event.period}`);
      let changed=0;
      members.forEach(member=>eventPositions(event).forEach(position=>{
        const key=k(event.id,member.id,position.id),count=Number(data.counts[key]||0);
        if(action==="complete"&&count===0){data.counts[key]=1;data.countVersions[key]=data.revision+1;changed++;}
        if(action==="resetCounts"&&count>0){delete data.counts[key];data.countVersions[key]=data.revision+1;changed++;}
      }));
      return changed;
    });
    if(!result.ok)return;
    const changed=result.value;
    if(!skipSheet)closeUtilitySheet("bulkSheetOverlay");
    showActionToast(changed?`${changed}件を更新しました`:`変更対象はありませんでした`);
    if(state.page==="quick")renderQuick();else if(state.page==="matrix")renderMatrix();else renderCollection();
  }
  function showActionToast(message){announce(message,2400)}
  function statsFor(ms,evs=EVENTS){
    let total=0,types=0,possible=0,completeSets=0;
    ms.forEach(m=>evs.forEach(e=>{
      if(!eventAvailableForMember(e,m))return;
      let all=true;
      eventPositions(e).forEach(p=>{
        possible++;
        const n=Number(state.counts[k(e.id,m.id,p.id)]||0);
        total+=n;
        if(n>0)types++;else all=false;
      });
      if(all)completeSets++; // Ver1.01.13：直筆の数の代わりに、全種類そろったセットの数を数える
    }));
    return{total,types,possible,completeSets,rate:possible?Math.round(types/possible*100):0};
  }
  function updateSummary(list){
    const s=statsFor(scopeMembers());
    $("ownedTotal").textContent=s.total;$("ownedTypes").textContent=s.types;$("completeSets").textContent=s.completeSets;
    // Ver1.01.07：コンプ率を一覧の上にも出す
    const rate=$("compRateText"),detail=$("compRateDetail"),bar=$("compRateBar");
    if(rate)rate.textContent=`${s.rate}%`;
    if(detail)detail.textContent=`${s.types} / ${s.possible}種`;
    if(bar)bar.style.width=`${s.rate}%`;
  }
  function complete(e,m){return eventPositions(e).every(p=>getCount(e.id,m.id,p.id)>0)}
  // ===== Ver1.01.04：1枚の変更で一覧全体を作り直さず、変わった所だけを書き換える =====
  function allCardSummaryText(e,eligible=eligibleMembersForEvent(e)){
    const positions=eventPositions(e);
    let owned=0,comp=0;
    eligible.forEach(m=>{
      let all=true;
      positions.forEach(p=>{
        const n=getCount(e.id,m.id,p.id);
        owned+=n;
        if(n===0)all=false;
      });
      if(all)comp++;
    });
    return `所持 ${owned}枚 ／ コンプ ${comp}/${eligible.length}人`;
  }
  function setStatusText(e,m){
    const s=ownershipState(e,m.id);
    return !s.owned?"未所持":s.missing?`あと${s.missing}種`:"";
  }
  function syncCompleteBadge(card,e,m){
    const badges=card.querySelector(".card-front .badges")||card.querySelector(".badges");
    if(!badges)return;
    const status=badges.querySelector(".set-status");
    if(status)status.textContent=setStatusText(e,m);
    const done=complete(e,m);
    let badge=badges.querySelector(".badge.complete");
    if(done&&!badge){
      badge=document.createElement("span");
      badge.className="badge complete complete-stamp";
      badge.textContent=`${m.emoji||""} COMPLETE`.trim();
      badges.appendChild(badge);
    }else if(!done&&badge){
      badge.remove();
    }
  }
  const prefersReducedMotion=window.matchMedia?window.matchMedia("(prefers-reduced-motion: reduce)"):null;
  function refreshCollectionCell(row,e,m,p,countChanged=false,delta=0){
    const num=row.querySelector(".num"),count=getCount(e.id,m.id,p.id);
    if(num)num.textContent=count;
    // Ver1.01.07：持っている種類は色を付けて、ひと目で分かるようにする
    row.classList.toggle("owned",count>0);
    if(countChanged&&num&&num.animate&&!(prefersReducedMotion&&prefersReducedMotion.matches)){
      // Ver1.01.10：増えた時は下から、減った時は上から、数字がくるっと入れ替わる
      if(delta)num.animate([{transform:`translateY(${delta>0?75:-75}%)`,opacity:0},{transform:"translateY(0)",opacity:1}],{duration:320,easing:"cubic-bezier(.2,1.4,.4,1)"});
      else num.animate([{transform:"scale(1.4)"},{transform:"scale(1)"}],{duration:170,easing:"ease-out"});
    }
    if(countChanged)updateOwnershipChipCounts();
    const card=row.closest(".event-card");
    if(card){
      if(state.mode==="all"){
        const summary=card.querySelector(".all-summary");
        if(summary)summary.textContent=allCardSummaryText(e);
        syncAllRowComplete(row.closest(".all-row"),e,m);
      }else{
        syncCompleteBadge(card,e,m);
      }
    }
    updateSummary();
  }
  // Ver1.01.13：マス＝名前と − ／ 枚数 ／ ＋。− か長押しで1枚減らす（すぐ下の「↶ 取り消す」で戻せる）。
  // メンバーの一覧と、全メンバー表示の開いた中で、同じマスを使う
  function renderPositionRow(e,m,p){
    const row=document.createElement("div");
    const count=getCount(e.id,m.id,p.id),name=esc(p.name);
    row.className="pos-row slot-cell"+(count>0?" owned":"");
    row.dataset.pos=p.id;
    row.dataset.member=m.id;
    // Ver1.01.07：読み上げ（VoiceOver）で、どのボタンか分かるように名前を付ける
    row.innerHTML=`<div class="slot-top"><span class="slot-label">${name}</span><button type="button" class="slot-minus" aria-label="${name}を1枚減らす">−</button></div><div class="slot-count"><b class="num">${count}</b></div><button class="plus" aria-label="${name}を1枚増やす">＋</button>`;
    row.querySelector(".slot-minus").onclick=()=>changeSlotCount(row,e,m,p,-1);
    row.querySelector(".plus").onclick=event=>changeSlotCount(row,e,m,p,1,event.currentTarget);
    return row;
  }
  function periodLineHtml(e){return `<div class="period${e.eventName?" is-event-name":""}">${esc(eventLabel(e))}</div>`}
  // Ver1.01.10：表＝写真の小さい画像・セット名・マス。上の部分をタップすると裏（写真・メモ・一括操作・公式サイト）へ
  const FLIP_MARK='<svg class="icon flip-mark" aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h.01M12 12h.01M19 12h.01"/></svg>';
  function renderMemberCard(e,m){
    const card=document.createElement("article");
    card.className="event-card set-card";
    card.dataset.eventId=e.id;
    card.innerHTML=`<div class="card-face card-front"><div class="event-head card-flip-head" role="button" tabindex="0" aria-label="${esc(e.work)}：タップで裏返す（写真・メモ・一括操作・公式サイト）"><div class="event-topline">${frontThumbHtml(setKey(e.id,m.id))}<div>${periodLineHtml(e)}<div class="work">${esc(e.work)}</div><span class="flip-hint">${esc(frontHintText(e,m))}</span></div><div class="badges">${isNewEvent(e)?'<span class="badge new-badge">NEW</span>':''}<span class="set-status">${esc(setStatusText(e,m))}</span>${complete(e,m)?`<span class="badge complete complete-stamp">${esc(`${m.emoji||""} COMPLETE`.trim())}</span>`:''}</div>${FLIP_MARK}</div></div><div class="positions"></div></div>`;
    const positions=card.querySelector(".positions");
    eventPositions(e).forEach(p=>positions.appendChild(renderPositionRow(e,m,p)));
    bindFlipHead(card.querySelector(".card-flip-head"),card,e,m,true);
    return card;
  }
  // Ver1.01.13：全メンバー表示のカード。上の部分にセットごとの写真（あれば小さく）。
  // 開いた中は、いちばん上にセットの写真の場所、その下にメンバーごとのマス（メンバーの一覧と同じマス。行ごとにメンバーの色）
  function renderAllCard(e){
    const card=document.createElement("article");
    card.className="event-card all-card";
    card.dataset.eventId=e.id;
    const eligible=eligibleMembersForEvent(e);
    const photoKey=setKey(e.id,SET_PHOTO_ALL),hasPhoto=setPhotoThumbs.has(photoKey);
    card.innerHTML=`<div class="event-head"><div class="event-topline">${hasPhoto?'<button type="button" class="set-thumb all-set-thumb" aria-label="セットの写真を大きく表示"><img alt=""></button>':""}<div>${periodLineHtml(e)}<div class="work">${esc(e.work)}</div><div class="all-summary">${allCardSummaryText(e,eligible)}</div></div><div class="badges">${isNewEvent(e)?'<span class="badge new-badge">NEW</span>':''}<span class="badge">${esc(e.category)}</span></div></div></div><div class="event-footer"><button class="expand-btn">${state.expanded[e.id]?"閉じる":`${eligible.length}人分を開く`}</button><button class="card-bulk-button">⋯ 一括操作</button>${eventOfficialUrl(e)?`<a href="${esc(eventOfficialUrl(e))}" target="_blank" rel="noopener noreferrer">公式サイト ↗</a>`:""}</div>`;
    if(hasPhoto){
      const thumb=card.querySelector(".all-set-thumb");
      thumb.querySelector("img").src=setPhotoThumbs.get(photoKey);
      thumb.onclick=()=>openEventPhotoViewer(e);
    }
    card.querySelector(".expand-btn").onclick=()=>{state.expanded[e.id]=!state.expanded[e.id];card.replaceWith(renderAllCard(e))};
    card.querySelector(".card-bulk-button").onclick=()=>openBulkSheet(e.id,"");
    if(state.expanded[e.id]){
      const box=document.createElement("div");
      box.className="all-members";
      const photoArea=document.createElement("div");
      photoArea.className="set-photo-area set-photo-area-event all-set-photo";
      box.appendChild(photoArea);
      renderPhotoArea(photoArea,e,null);
      eligible.forEach(m=>{
        const r=document.createElement("div");
        r.className="all-row";
        r.dataset.member=m.id;
        // 行ごとに、そのメンバーの色でマスを塗る
        applyAccentVars(r.style,m);
        r.innerHTML=`<div class="all-name"><span>${esc(m.emoji)} ${esc(m.name)}</span>${isGraduated(m)?'<span class="mini-graduated">卒業</span>':''}<span class="all-row-complete"${complete(e,m)?"":" hidden"}>${esc(`${m.emoji||""} COMPLETE`.trim())}</span></div><div class="all-pos-grid"></div>`;
        const grid=r.querySelector(".all-pos-grid");
        eventPositions(e).forEach(p=>grid.appendChild(renderPositionRow(e,m,p)));
        box.appendChild(r);
      });
      card.insertBefore(box,card.querySelector(".event-footer"));
    }
    return card;
  }
  // 全メンバー表示：メンバーの行の COMPLETE（3種そろった時だけ出す）
  function syncAllRowComplete(row,e,m){
    const mark=row?row.querySelector(".all-row-complete"):null;
    if(mark)mark.hidden=!complete(e,m);
  }
  function playRowComplete(row,m){
    const mark=row?row.querySelector(".all-row-complete"):null;
    if(!mark||motionReduced()||!mark.animate)return;
    mark.animate([{transform:"rotate(-8deg) scale(2.2)",opacity:0},{transform:"rotate(-8deg) scale(.95)",opacity:1,offset:.6},{transform:"rotate(-8deg) scale(1)",opacity:1}],{duration:520,easing:"cubic-bezier(.3,.7,.3,1)"});
    setTimeout(()=>{
      if(!mark.isConnected)return;
      const r=mark.getBoundingClientRect();
      confettiBurst(r.left+r.width/2,r.top+r.height/2,m);
    },300);
  }
  // Ver1.01.04：画面に見える分（戻す予定のスクロール位置まで）を先に描き、残りは少しずつ足す
  let collectionRenderToken=0;
  let collectionEntering=false; // ほかの画面から一覧へ入った直後かどうか（showPageが立てる）
  // ===== Ver1.01.07：年の見出し・年への移動・目的のセットへの移動 =====
  let collectionRun=null; // いま描いている一覧の途中経過（続きを先に描きたい時に使う）
  function collectionEmptyHtml(base){
    // ほかの条件には合うセットがあるのに、所持状況で0件になった時は、理由が分かる文にする
    if(state.mode==="member"&&state.ownership&&base.length){
      const messages={
        unowned:["🎉","未所持のセットはありません","この条件のセットは、すべてコンプしています。"],
        almost:["🔍","あと1種でコンプのセットはありません","上のボタンで、ほかの所持状況に切り替えてみてください。"],
        none:["🔍","全部未所持のセットはありません","この条件のセットは、どれも1種以上持っています。"],
        owned:["🔍","所持しているセットはまだありません","＋を押して枚数を登録すると、ここに並びます。"],
        complete:["🔍","コンプしたセットはまだありません","全種類そろったセットが、ここに並びます。"]
      };
      const message=messages[state.ownership];
      if(message)return `<div class="empty-state"><span>${esc(message[0])}</span><h3>${esc(message[1])}</h3><p>${esc(message[2])}</p><button id="resetFiltersButton">条件をリセット</button></div>`;
    }
    return `<div class="empty-state"><span>🔍</span><h3>該当するデータがありません</h3><p>検索条件やフィルターを変更してください。</p><button id="resetFiltersButton">条件をリセット</button></div>`;
  }
  function yearLabel(year){return year==="不明"?"年不明":`${year}年`}
  function yearDividerNode(year,count){
    const node=document.createElement("button");
    node.type="button";
    node.className="year-divider";
    node.dataset.year=year;
    node.setAttribute("aria-label",`${yearLabel(year)}、${count}セット。押すと年を選んで移動できます`);
    const label=document.createElement("b");
    label.textContent=yearLabel(year);
    const size=document.createElement("small");
    size.textContent=`${count}セット`;
    const hint=document.createElement("i");
    hint.textContent="年を選ぶ ▾";
    node.appendChild(label);node.appendChild(size);node.appendChild(hint);
    node.onclick=openYearJumpSheet;
    return node;
  }
  function setSortSheetHeading(title,lead){
    const heading=$("sortSheetTitle");
    if(!heading)return;
    heading.textContent=title;
    const text=heading.parentElement?heading.parentElement.querySelector("p"):null;
    if(text)text.textContent=lead;
  }
  // 画面の上に残る帯（名前の行＋カテゴリ・所持状況の1行）の高さ。この下に目的の場所が来るように移動する
  function collectionStickyOffset(){
    const bar=document.querySelector(".topbar"),tools=$("collectionStickyTools");
    return (bar?bar.offsetHeight:0)+(tools&&!tools.classList.contains("hidden")?tools.offsetHeight:0)+10;
  }
  function scrollToCollectionNode(node){
    const top=node.getBoundingClientRect().top+window.scrollY-collectionStickyOffset();
    window.scrollTo(0,Math.max(0,Math.round(top)));
  }
  function flashCollectionCard(card){
    card.classList.add("jump-highlight");
    setTimeout(()=>card.classList.remove("jump-highlight"),1900);
  }
  // 一覧は少しずつ描いているので、移動先がまだ描かれていなければ、そこまで先に描く
  function renderCollectionThrough(eventId){
    const run=collectionRun;
    if(!run||run.token!==collectionRenderToken)return false;
    const target=run.list.findIndex(e=>e.id===eventId);
    if(target<0)return false;
    while(run.position()<=target)run.appendChunk(24);
    return true;
  }
  function openYearJumpSheet(){
    const run=collectionRun;
    if(!run||run.token!==collectionRenderToken)return;
    const years=[];
    run.list.forEach(e=>{
      const year=yearOf(e),last=years[years.length-1];
      if(last&&last.year===year)last.count++;
      else years.push({year,count:1,eventId:e.id});
    });
    setSortSheetHeading("年を選んで移動","選んだ年の先頭へ移動します");
    const body=$("sortSheetBody");
    body.innerHTML=`<div class="sort-choice-list">${years.map((item,index)=>`<button type="button" class="sort-choice" data-year-jump="${num(index)}"><span>${esc(yearLabel(item.year))}</span><small class="year-jump-count">${num(item.count)}セット</small></button>`).join("")}</div>`;
    body.querySelectorAll("[data-year-jump]").forEach(button=>button.onclick=()=>{
      const item=years[Number(button.dataset.yearJump)];
      closeUtilitySheet("sortSheetOverlay");
      if(!item||!renderCollectionThrough(item.eventId))return;
      const divider=[...$("eventList").querySelectorAll(".year-divider")].find(node=>node.dataset.year===item.year);
      if(divider)scrollToCollectionNode(divider);
    });
    openUtilitySheet("sortSheetOverlay");
  }
  function renderCollection(){
    const base=collectionBaseList();
    renderCollectionFilterUi(base);
    const list=filtered(base);
    updateSummary(list);
    const container=$("eventList");
    const token=++collectionRenderToken;
    collectionRun=null;
    // その場で描き直す時だけ、今の高さを仮に確保する。ほかの画面から入った時は、
    // 残っている前の内容の高さを測ると無駄な配置計算が走るので測らない
    const previousHeight=collectionEntering?0:container.offsetHeight;
    collectionEntering=false;
    container.style.alignContent="start"; // 高さを仮に確保している間、カードが縦に引き伸ばされないようにする
    container.style.minHeight=previousHeight?`${previousHeight}px`:""; // 描いている途中でページが縮み、スクロール位置が飛ぶのを防ぐ
    container.innerHTML="";
    if(!list.length){
      container.style.minHeight="";
      container.innerHTML=collectionEmptyHtml(base);
      document.getElementById("resetFiltersButton").onclick=()=>resetCollectionView({render:true,scrollTop:true});
      return;
    }
    const member=state.mode==="all"?null:MEMBERS.find(x=>x.id===state.memberId);
    const buildCard=e=>member?renderMemberCard(e,member):renderAllCard(e);
    // Ver1.01.07：年が変わる所に見出しを入れる（NEW優先の時は年が前後するので入れない）
    const showYears=state.sort!=="new";
    const yearCounts=new Map();
    if(showYears)list.forEach(e=>yearCounts.set(yearOf(e),(yearCounts.get(yearOf(e))||0)+1));
    let index=0,lastYear=null;
    const appendChunk=size=>{
      const frag=document.createDocumentFragment();
      const end=Math.min(list.length,index+size);
      for(;index<end;index++){
        const e=list[index];
        if(showYears&&yearOf(e)!==lastYear){
          lastYear=yearOf(e);
          frag.appendChild(yearDividerNode(lastYear,yearCounts.get(lastYear)));
        }
        frag.appendChild(buildCard(e));
      }
      container.appendChild(frag);
    };
    collectionRun={token,list,appendChunk,position:()=>index};
    if(member)setTimeout(maybeShowSlotHint,700);
    // 欲しい一覧などから「一覧で開く」で来た時は、目的のセットまで先に描く
    const targetIndex=pendingScrollTarget?list.findIndex(e=>e.id===pendingScrollTarget):-1;
    const contentBottom=()=>{const last=container.lastElementChild;return last?last.getBoundingClientRect().bottom+window.scrollY:0};
    const savedTop=Number(getScrollMemory()[scrollContextKey()]||0);
    const needBottom=Math.max(window.scrollY,savedTop)+window.innerHeight*1.5;
    do{appendChunk(12)}while(index<list.length&&(contentBottom()<needBottom||index<=targetIndex));
    if(index>=list.length){container.style.minHeight="";return}
    const step=()=>{
      if(token!==collectionRenderToken)return;
      appendChunk(24);
      if(index<list.length)setTimeout(step,16);
      else container.style.minHeight="";
    };
    setTimeout(step,16);
  }
  function renderStats(){
    const ms=scopeMembers(),all=statsFor(ms);
    const singleMember=ms.length===1?ms[0]:null;
    const statsVars=esc(memberCssVars(singleMember));
    let years=[...new Set(EVENTS.filter(e=>ms.some(m=>eventAvailableForMember(e,m))).map(yearOf))].sort();
    let yearHtml=years.map(y=>{const ev=EVENTS.filter(e=>yearOf(e)===y),s=statsFor(ms,ev);return `<div class="year-row"><div class="year-line"><span>${esc(y)}年</span><span>${num(s.types)}/${num(s.possible)}種・${num(s.rate)}%</span></div><div class="bar"><span style="width:${num(s.rate)}%"></span></div></div>`}).join("");
    const categoryHtml=CATEGORY_TABS.filter(([value])=>value).map(([value,label])=>{
      const s=statsFor(ms,EVENTS.filter(e=>e.category===value));
      return s.possible?`<div class="year-row"><div class="year-line"><span>${esc(label)}</span><span>${num(s.types)}/${num(s.possible)}種・${num(s.rate)}%</span></div><div class="bar"><span style="width:${num(s.rate)}%"></span></div></div>`:"";
    }).join("");
    const title=singleMember
      ?`${memberAvatarMarkup(singleMember,"stats-member-avatar")}<div><small>メンバー別統計</small><h2>${esc(singleMember.name)}</h2></div>`
      :`<span class="stats-all-icon">🌈</span><div><small>全体統計</small><h2>全メンバー</h2><p>メンバーごとの収集状況を確認できます</p></div>`;
    // Ver1.01.07：メンバー1人を見ている時は、セット単位の状況（コンプ・あと1種など）も出し、押すとその一覧を開く
    let setStatusHtml="";
    if(singleMember){
      const tally={complete:0,almost:0,unowned:0,none:0};
      eligibleEventsForMember(singleMember).forEach(e=>{
        const s=ownershipState(e,singleMember.id);
        if(s.missing===0)tally.complete++;else tally.unowned++;
        if(s.missing===1&&s.owned>0)tally.almost++;
        if(s.owned===0)tally.none++;
      });
      const rows=[["complete","✅ コンプ済み"],["almost","🔸 あと1種でコンプ"],["unowned","🔎 未所持あり"],["none","⬜ 全部未所持"]];
      setStatusHtml=`<div class="panel stats-year-panel set-status-panel" style="${statsVars}"><h3>セットごとの状況</h3><p class="set-status-lead">押すと、そのセットだけの一覧を開きます。</p>${rows.map(([key,label])=>`<button type="button" class="set-status-row" data-set-status="${esc(key)}"><span>${esc(label)}</span><b>${num(tally[key])}セット</b><i>›</i></button>`).join("")}</div>`;
    }
    $("statsPage").innerHTML=`<div class="page-head stats-themed-head" style="${statsVars}"><div class="stats-title-row">${title}</div></div><div class="page-filter dual-filter"><select id="pageMemberFilter">${pageMemberOptions()}</select><button id="statsOshiToggle" class="oshi-toggle ${state.oshiOnly?"on":""}">👑 推しだけ</button></div><div class="stat-grid stats-color-grid" style="${statsVars}"><div class="big-stat"><b>${num(all.total)}</b><span>総所持枚数</span></div><div class="big-stat"><b>${num(all.types)}</b><span>所持種類数</span></div><div class="big-stat"><b>${num(all.completeSets)}</b><span>コンプセット</span></div><div class="big-stat"><b>${num(all.rate)}%</b><span>全体コンプ率</span></div></div>${setStatusHtml}<div class="panel stats-year-panel" style="${statsVars}"><h3>カテゴリ別コンプ率</h3>${categoryHtml}</div><div class="panel stats-year-panel" style="${statsVars}"><h3>年代別コンプ率</h3>${yearHtml}</div>`;
    bindPageMemberFilter();
    document.getElementById("statsOshiToggle").onclick=()=>{state.oshiOnly=!state.oshiOnly;savePreferences();renderStats()};
    if(singleMember)$("statsPage").querySelectorAll("[data-set-status]").forEach(button=>button.onclick=()=>{
      saveScrollPosition();
      pendingMemberDestination="collection";
      openMember(singleMember.id,{ownership:button.dataset.setStatus});
    });
  }
  // ===== Ver1.01.07：未所持一覧から、一覧のそのセットへ移動する =====
  function jumpButtonHtml(m,e){
    return `<button type="button" class="item-jump-button" data-jump-member="${esc(m.id)}" data-jump-event="${esc(e.id)}">一覧で開く ›</button>`;
  }
  function openEventInCollection(memberId,eventId){
    const member=MEMBERS.find(m=>m.id===memberId),event=eventById(eventId);
    if(!member||!event||!eventAvailableForMember(event,member))return;
    saveScrollPosition(); // 元の一覧の位置を覚えておく（戻った時に同じ場所へ戻る）
    rememberView();
    state.mode="member";
    state.memberId=memberId;
    state.pageMemberId=memberId;
    resetCollectionView(); // 絞り込みが残っていると、目的のセットが一覧に出ないことがあるため
    savePreferences();
    theme(member);
    pendingScrollTarget=eventId;
    showPage("collection",true);
  }
  // Ver1.01.12：カードの裏に写真を付けたセットは、未所持一覧の右側に小窓で出す。
  // Ver1.01.13：メンバーの写真が無い時は、セットごとの写真（全員分）を代わりに出す。
  // 画像そのものは、一覧を描いた後に1枚ずつ入れる（大きな文字列をHTMLに混ぜると、描くのが遅くなるため）
  function itemPhotoKey(m,e){
    const own=setKey(e.id,m.id);
    if(setPhotoThumbs.has(own))return own;
    const all=setKey(e.id,SET_PHOTO_ALL);
    return setPhotoThumbs.has(all)?all:"";
  }
  function itemPhotoHtml(m,e){
    if(!itemPhotoKey(m,e))return "";
    return `<button type="button" class="item-photo" data-photo-member="${esc(m.id)}" data-photo-event="${esc(e.id)}" aria-label="${esc(e.work)}の写真を大きく表示"><img alt=""><i aria-hidden="true">🔍</i></button>`;
  }
  function bindItemPhotos(root){
    if(!root)return;
    // 未所持一覧は少しずつ描き足すので、まだ画像を入れていない小窓だけを扱う
    root.querySelectorAll(".item-photo:not([data-ready])").forEach(button=>{
      const m=MEMBERS.find(x=>x.id===button.dataset.photoMember),e=eventById(button.dataset.photoEvent);
      const key=m&&e?itemPhotoKey(m,e):"",thumb=key?setPhotoThumbs.get(key):"";
      if(!thumb){
        const item=button.closest(".item");
        if(item)item.classList.remove("has-set-photo");
        button.remove();
        return;
      }
      button.dataset.ready="1";
      button.querySelector("img").src=thumb;
      button.onclick=()=>key===setKey(e.id,m.id)?openSetPhotoViewer(e,m):openEventPhotoViewer(e);
    });
  }


  function missingMemberOptions(){
    const active=MEMBERS.filter(m=>!isGraduated(m)).map(m=>`<option value="${esc(m.id)}" ${state.missingMemberId===m.id?"selected":""}>${esc(m.emoji)} ${esc(m.name)}</option>`).join("");
    const graduated=MEMBERS.filter(isGraduated).map(m=>`<option value="${esc(m.id)}" ${state.missingMemberId===m.id?"selected":""}>${esc(m.emoji)} ${esc(m.name)}</option>`).join("");
    return `<option value="">全メンバー横断</option><optgroup label="現役メンバー">${active}</optgroup><optgroup label="卒業メンバー">${graduated}</optgroup>`;
  }
  function missingPositionOptions(){
    return `<option value="">全ポジション</option>`+POSITIONS.map(p=>`<option value="${esc(p.id)}" ${state.missingPositionId===p.id?"selected":""}>${esc(p.name)}</option>`).join("");
  }
  function groupedMissingItems(){
    const q=normalizeText(state.missingSearch);
    const members=(state.missingMemberId?MEMBERS.filter(m=>m.id===state.missingMemberId):[...MEMBERS]).filter(m=>!state.oshiOnly||isOshi(m.id))
      .sort((a,b)=>(a.kana||a.name).localeCompare(b.kana||b.name,"ja"));
    return members.map(m=>{
      const items=eligibleEventsForMember(m)
        .filter(e=>!state.missingYear||yearOf(e)===state.missingYear)
        .filter(e=>!state.missingCategory||e.category===state.missingCategory)
        .filter(e=>!q||eventSearchText(e).includes(q))
        .map(e=>({e,positions:eventPositions(e).filter(p=>(!state.missingPositionId||p.group===state.missingPositionId)&&getCount(e.id,m.id,p.id)===0)}))
        .filter(x=>x.positions.length)
        .sort((a,b)=>state.missingEventOrder==="asc"?a.e.sort-b.e.sort:b.e.sort-a.e.sort);
      return {m,items};
    }).filter(group=>group.items.length);
  }
  // ===== Ver1.03.00：未所持一覧は、メンバーごとに開け閉めする（全員分を一度に描くと、2万個以上の部品になって重いため） =====
  // はじめは1人目だけ開く。検索や絞り込みで件数が少ない時は、合わせて MISSING_OPEN_ITEMS 件まで開いておく
  const MISSING_OPEN_ITEMS=60,MISSING_FIRST_ITEMS=40;
  /** @type {Map<string, boolean>} */ const missingToggled=new Map(); // 自分で開け閉めしたもの。アプリを閉じるまで覚えておく
  let missingGroups=[];
  function missingGroupHtml(group,open){
    const count=group.items.reduce((s,x)=>s+x.positions.length,0);
    return `<section class="missing-member-section" data-missing-member="${esc(group.m.id)}">
        <button type="button" class="missing-member-head" aria-expanded="${open?"true":"false"}" style="${esc(memberCssVars(group.m))}">
          <b>${esc(group.m.emoji)} ${esc(group.m.name)}</b>${isGraduated(group.m)?'<span class="mini-graduated">卒業</span>':''}
          <span>${num(count)}種類</span><i aria-hidden="true">▾</i>
        </button>
        <div class="missing-event-list"${open?"":" hidden"}></div>
      </section>`;
  }
  function missingItemsHtml(group,items){
    return items.map(x=>{const photo=itemPhotoHtml(group.m,x.e);return `
          <div class="item missing-event-item${photo?" has-set-photo":""}">
            <div class="item-title">${jumpButtonHtml(group.m,x.e)}${isNewEvent(x.e)?'<span class="inline-new">NEW</span>':''}${esc(x.e.work)}</div>
            <div class="item-meta">${esc(eventLabel(x.e))}｜${esc(x.e.category)}</div>
            <div class="item-tags">${x.positions.map(p=>`<span class="pill missing-pill">${esc(p.name)}</span>`).join("")}${officialLinkHtml(x.e)}</div>${photo}
          </div>`}).join("");
  }
  // 開いたメンバーの中身を描く。最初の分だけ先に描き、残りは少しずつ足す
  function fillMissingGroup(section,all=false){
    const group=missingGroups.find(g=>g.m.id===section.dataset.missingMember),box=section.querySelector(".missing-event-list");
    if(!group||!box)return;
    const token=missingRenderToken;
    let index=0;
    const add=size=>{
      box.insertAdjacentHTML("beforeend",missingItemsHtml(group,group.items.slice(index,index+size)));
      bindItemPhotos(box);
      index+=size;
    };
    box.textContent="";
    add(all?group.items.length:MISSING_FIRST_ITEMS);
    const step=()=>{
      if(token!==missingRenderToken||box.hidden||!box.isConnected||index>=group.items.length)return;
      add(MISSING_FIRST_ITEMS);
      setTimeout(step,16);
    };
    if(index<group.items.length)setTimeout(step,16);
  }
  function toggleMissingGroup(head){
    const section=head.closest(".missing-member-section"),box=section.querySelector(".missing-event-list"),open=box.hidden;
    missingToggled.set(section.dataset.missingMember,open);
    head.setAttribute("aria-expanded",String(open));
    box.hidden=!open;
    if(open)fillMissingGroup(section);
    else{
      box.textContent="";
      // 長い一覧の途中で閉じた時は、見出しが見える所へ戻す
      if(head.getBoundingClientRect().top<0||section.getBoundingClientRect().top<collectionStickyOffset())scrollToCollectionNode(section);
    }
  }
  function updateMissingResults(){
    missingGroups=groupedMissingItems();
    missingRenderToken++;
    const eventCount=missingGroups.reduce((sum,g)=>sum+g.items.length,0);
    const typeCount=missingGroups.reduce((sum,g)=>sum+g.items.reduce((s,x)=>s+x.positions.length,0),0);
    const summary=$("missingSummary");
    const list=$("missingMemberList");
    if(summary)summary.textContent=`${missingGroups.length}人・${eventCount}イベント・${typeCount}種類が未所持です`;
    if(!list)return;
    if(!missingGroups.length){list.innerHTML='<div class="empty">条件に該当する未所持データはありません。</div>';return;}
    let shown=0;
    const open=missingGroups.map((group,index)=>{
      const auto=index===0||shown+group.items.length<=MISSING_OPEN_ITEMS;
      if(auto)shown+=group.items.length;
      return missingGroups.length===1||(missingToggled.get(group.m.id)??auto);
    });
    list.innerHTML=missingGroups.map((group,index)=>missingGroupHtml(group,open[index])).join("");
    // 戻す予定のスクロール位置がある時や、スクロール中に絞り込み直す時は、位置がずれないよう一度に描く
    const all=Number(getScrollMemory()[scrollContextKey()]||0)>0||window.scrollY>window.innerHeight;
    list.querySelectorAll(".missing-member-section").forEach((section,index)=>{if(open[index])fillMissingGroup(section,all)});
  }
  let missingRenderToken=0;
  function renderMissing(){
    $("missingPage").innerHTML=`
      <div class="page-head"><h2>🔎 未所持一覧</h2><p id="missingSummary"></p></div>
      <div class="searchbox missing-search"><span>🔍</span><input id="missingSearchInput" type="search" value="${esc(state.missingSearch)}" placeholder="年月・楽曲名・ツアー名など"></div>
      ${listToolbarHtml("missing")}
      <div id="missingMemberList" class="missing-member-list"></div>`;
    bindListToolbar("missing");
    updateMissingResults();
    bindDeferredSearch($("missingSearchInput"),value=>{
      state.missingSearch=value;
      savePreferences();
      updateMissingResults();
    });
  }



  function memberOshiStats(m){
    const s=statsFor([m]);
    return {...s,missing:Math.max(0,s.possible-s.types)};
  }
  function openOshiMissing(id){
    state.missingMemberId=id;
    state.oshiOnly=false;
    savePreferences();
    showPage("missing");
  }
  function renderOshi(){
    const ordered=rankedMembers(MEMBERS);
    const selected=ordered.filter(m=>isOshi(m.id));
    const cards=ordered.map(m=>{
      const s=memberOshiStats(m),rank=oshiRank(m.id);
      return `<div class="oshi-setting-card ${rank?`selected rank-${esc(rank)}`:""}" style="${esc(memberCssVars(m))}">
        <div class="oshi-setting-main">
          <div class="oshi-setting-name">${memberAvatarMarkup(m,"oshi-setting-avatar")}<span class="oshi-setting-name-text"><b>${esc(m.name)}</b>${isGraduated(m)?'<span class="mini-graduated">卒業</span>':''}${oshiBadge(m)}</span></div>
          <select class="oshi-rank-select" data-member="${esc(m.id)}">
            <option value="" ${!rank?"selected":""}>設定なし</option>
            <option value="favorite" ${rank==="favorite"?"selected":""}>👑 最推し</option>
            <option value="oshi" ${rank==="oshi"?"selected":""}>⭐ 推し</option>
            <option value="interest" ${rank==="interest"?"selected":""}>♡ 気になる</option>
          </select>
        </div>
        <div class="oshi-mini-stats"><span><b>${num(s.rate)}%</b>コンプ率</span><span><b>${num(s.missing)}</b>未所持</span><span><b>${num(s.completeSets)}</b>コンプセット</span></div>
        <div class="member-rate-bar"><i style="width:${num(s.rate)}%"></i></div>
      </div>`;
    }).join("");
    const focus=selected.map(m=>{
      const s=memberOshiStats(m),rank=OSHI_RANKS[oshiRank(m.id)];
      return `<article class="oshi-focus-card ${s.rate===100?"complete-oshi":""}" style="${esc(memberCssVars(m))}">
        ${s.rate===100?'<div class="oshi-celebrate">🎉 推しメンコンプリート！</div>':""}
        <div class="oshi-focus-head">${memberAvatarMarkup(m,"oshi-focus-avatar")}<div><span>${esc(rank.icon)} ${esc(rank.label)}</span><h3>${esc(m.name)}</h3></div><b>${num(s.rate)}%</b></div>
        <div class="oshi-focus-stats"><span>所持 <b>${num(s.total)}枚</b></span><span>未所持 <b>${num(s.missing)}種</b></span><span>コンプ <b>${num(s.completeSets)}セット</b></span></div>
        <div class="oshi-actions"><button data-missing="${esc(m.id)}">未所持を見る</button></div>
      </article>`;
    }).join("");
    $("oshiPage").innerHTML=`
      <div class="page-head"><h2>👑 推しカスタマイズ</h2><p>最推しは1人、推し・気になるは複数設定できます</p></div>
      ${selected.length?`<div class="oshi-focus-list">${focus}</div>`:'<div class="oshi-empty">メンバーを選んで推し設定してみよう！</div>'}
      <div class="panel oshi-settings-panel"><h3>推しランク設定</h3><p>メンバーは常に五十音順で表示し、推しはカードのバッジと枠で分かりやすく表示します。設定はバックアップにも保存されます。</p><div class="oshi-settings-list">${cards}</div></div>
      <div class="settings-page-bottom-space" aria-hidden="true"></div>`;
    document.querySelectorAll(".oshi-rank-select").forEach(select=>select.onchange=async e=>{await setOshiRank(e.target.dataset.member,e.target.value);if(state.page==="oshi")renderOshi();renderHomeMembers()});
    document.querySelectorAll("[data-missing]").forEach(b=>b.onclick=()=>openOshiMissing(b.dataset.missing));
  }


  function renderHelp(){
    $("helpPage").innerHTML=`
      <div class="page-head"><h2>📖 使い方</h2><p>基本操作とデータを安全に使うための案内です</p></div>
      <div class="guide-list">
        <section class="panel guide-card"><span>1</span><div><h3>グループとメンバーを選ぶ</h3><p>最初の画面で＝LOVE・≠ME・≒JOYを選ぶと、そのグループのTOPが開きます。記録はグループごとに分かれています。別のグループへ移る時は、ホームの上に並んでいるグループの名前を押します。続けて、ホームのメンバーの一覧から選びます。メンバーの上の「全メンバー」ではイベント単位でまとめて確認できます。</p></div></section>
        <section class="panel guide-card"><span>2</span><div><h3>生写真を登録する</h3><p>マスの「＋」で1枚増やし、「−」か長押しで1枚減らします。まとめて登録する時は、下のメニューの「入力」が便利です。押したあと画面の下に出る「↶ 取り消す」で、すぐ元に戻せます。全メンバー表示の「○人分を開く」の中も同じマスです。メンバーの一覧では、カードの上の部分をタップすると裏返り、写真1枚・メモ・一括操作（コンプ登録など）・公式サイトがあります。直筆など、枚数以外のことはメモに書いておけます。裏に付けた写真は、未所持一覧にも小窓で出ます（押すと大きく見られます）。クイック入力とイベント別チェック表も使えます。</p></div></section>
        <section class="panel guide-card"><span>3</span><div><h3>一覧を絞り込む</h3><p>検索は、右上の虫めがねを押します。カテゴリ（通常・イベント・コラボ）・年代・並び順は、一覧の上の右はしのボタンで選びます。選択中の条件はチップで表示され、個別に解除できます。メンバーごとの一覧では、上に並ぶ「未所持あり・あと1種・全部未所持・所持あり・コンプ」のボタンで所持状況を切り替えられます。「未所持あり」は、ヨリ・チュウ・ヒキのうち1種でも持っていないセットです。年の見出しを押すと、別の年へ移動できます。</p></div></section>
        <section class="panel guide-card"><span>4</span><div><h3>未所持を確認する</h3><p>下のメニューの「未所持」で開きます。メンバーの五十音順に並び、名前の行を押すと開け閉めできます。各メンバー内はイベント順です。「一覧で開く」を押すと、そのセットの登録画面へ移動します。</p></div></section>
        <section class="panel guide-card"><span>＋</span><div><h3>前の画面へ戻る・背景の色を変える</h3><p>画面の左端から右へ払うか、左上の「←」を押すと、1つ前の画面へ戻ります。下から出た画面は、下へ払うと閉じます。背景の色は、ホームの右上の設定から白・黒を選べます（3グループ共通）。</p></div></section>
        <section class="panel guide-card"><span>5</span><div><h3>推しを設定する</h3><p>最推し・推し・気になるの3段階です。メンバーカードの推しバッジや、推しだけの統計・未所持確認に使えます。設定したメンバーはTOPに近道が出て、1タップで一覧や「未所持あり」を開けます。</p></div></section>
        <section class="panel guide-card"><span>6</span><div><h3>メンバー画像を設定する</h3><p>TOP右上の設定から、端末内の好きな画像をメンバーごとに登録できます。画像は編集画面で表示範囲を確認しながら位置調整でき、外部送信もされません。</p></div></section>
        <section class="panel guide-card important"><span>7</span><div><h3>定期的にバックアップする</h3><p>端末変更、Safariのデータ削除、ブラウザ変更に備えてJSONを保存してください。1つのファイルに3グループの記録がまとめて入ります。復元前には日時と件数を確認できます。</p></div></section>
        <section class="panel guide-card"><span>8</span><div><h3>iPhoneでアプリ化する</h3><p>Safariの共有ボタンから「ホーム画面に追加」を選択します。一度読み込めばオフラインでも閲覧できます。</p></div></section>
        <section class="panel guide-card"><span>＋</span><div><h3>セットごとの写真を付ける</h3><p>全メンバー表示で「○人分を開く」を押した中や、イベント別チェック表から、そのセットの写真（商品ページのスクショなど）を全員分で1枚付けられます。メンバーのカードに写真が無い時は、未所持一覧の小窓にこの写真が出ます。写真は端末内だけに保存されます。</p></div></section>
        <section class="panel guide-card"><span>＋</span><div><h3>封入生写真を写真で記録する</h3><p>TOPの「封入生写真」から、メンバーと何の生写真かを入れて記録を作り、枠の分け方（ヨリ・チュウ・ヒキ／A・B・C…／1・2・3…）を選んでから、枠をタップして写真を入れます。写真は端末内だけに保存されるので、「写真つきバックアップ」を定期的に保存してください。</p></div></section>
        <section class="panel guide-card important"><span>9</span><div><h3>利用上の注意を確認する</h3><p>本サイトは非公式です。画像の利用、端末内保存、免責事項について、設定内の「本サイトについて・利用上の注意」を確認してください。</p></div></section>
      </div>`;
  }

  function renderLegal(){
    $("legalPage").innerHTML=`
      <div class="page-head"><h2>🛡️ 本サイトについて・利用上の注意</h2><p>安心して利用するため、以下をご確認ください</p></div>
      <div class="legal-stack">
        <section class="panel legal-card legal-primary">
          <h3>非公式の個人制作ツールです</h3>
          <p>本サイトは、＝LOVE・≠ME・≒JOYのファンが個人で制作・運営する非公式の生写真管理ツールです。各グループ、所属事務所、レコード会社、運営会社およびその他の関係各社とは一切関係ありません。</p>
        </section>
        <section class="panel legal-card">
          <h3>名称・画像などの権利について</h3>
          <p>＝LOVE・≠ME・≒JOYに関する名称、作品、画像、商標その他の権利は、それぞれの権利者に帰属します。本サイトには公式写真やメンバー画像を収録・配布していません。文字は Zen Maru Gothic（SIL Open Font License 1.1）を使っています。</p>
        </section>
        <section class="panel legal-card">
          <h3>メンバー画像設定について</h3>
          <p>利用者が選択した画像は、その端末のブラウザ内だけに保存されます。外部サーバーへの送信、運営者による収集・閲覧、ほかの利用者への共有は行いません。</p>
          <p>画像の権利と入手元をご確認のうえ、個人利用の範囲で使用してください。設定画像を含む画面のSNS投稿や第三者への配布については、利用者自身の責任で判断してください。</p>
          <p>「封入生写真」で保存した写真も同じ扱いです。その端末のブラウザ内だけに保存し、外部への送信や運営者による収集・閲覧は行いません。写真つきバックアップのファイルには写真そのものが入るため、公開の場所へ置かないでください。</p>
        </section>
        <section class="panel legal-card">
          <h3>保存データとプライバシー</h3>
          <p>所持枚数、直筆、欲しい、推し設定などは利用者のブラウザ内だけに保存され、外部へ送信されません。本公開版にはログイン・広告・アクセス解析はありません（Google AnalyticsはVer1.01.15で取り外しました）。</p>
          <p>本サイトはGitHub Pagesを利用して配信しています。GitHubはサービスの運用・セキュリティ目的で、アクセス時のIPアドレスなどの技術情報を記録・保存する場合があります。本サイト運営者は、利用者の所持情報・推し設定・設定画像を収集または閲覧しません。</p>
          <p>ブラウザのサイトデータ削除、端末変更、URL変更などでデータが消失する場合があります。定期的にバックアップJSONを保存してください。メンバー画像は通常バックアップに含まれません。</p>
          <p>共有端末での利用は避け、端末ロックをご利用ください。端末内データについて、暗号化保管を保証するものではありません。</p>
        </section>
        <section class="panel legal-card">
          <h3>データと動作の保証</h3>
          <p>掲載する生写真データの正確性・完全性・継続的な提供を保証するものではありません。本サイトの利用、データ消失、表示不具合などによって生じた損害について、運営者は責任を負いかねます。</p>
          <p>本サイトは、必要に応じて内容の変更、公開の一時停止または終了を行う場合があります。</p>
        </section>
        <section class="panel legal-card">
          <h3>不具合・データ修正の連絡</h3>
          <p>一般的な不具合、掲載データの誤り、権利上の修正・削除要望はGitHub Issuesからご連絡ください。Issuesは公開されるため、バックアップJSON、設定画像、個人情報を含むスクリーンショットは投稿しないでください。</p>
          <a class="legal-contact-link" href="https://github.com/photomanager-0429/photomanager-0429.github.io/issues" target="_blank" rel="noopener noreferrer">GitHub Issuesを開く</a>
        </section>
        <section class="panel legal-card legal-security">
          <h3>セキュリティ上の問題</h3>
          <p>脆弱性の詳細を公開Issueへ投稿すると、修正前に第三者へ知られるおそれがあります。GitHubの「Security → Advisories → Report a vulnerability」から非公開で報告してください。</p>
          <p>本サイトと同じドメイン配下に別のGitHub Pagesサイトを公開しない運用とし、保存データへアクセスできる同一オリジンの範囲を増やさない方針です。</p>
          <a class="legal-contact-link" href="https://github.com/photomanager-0429/photomanager-0429.github.io/security" target="_blank" rel="noopener noreferrer">セキュリティ報告ページを開く</a>
        </section>
      </div>`;
  }

  function addStatusHtml(){
    const status=EVENT_ADD_STATUS||{};
    const rows=[];
    if(status.error)rows.push(`<p class="add-status-error">⚠️ 追加データを読み込めませんでした：${esc(status.error)}</p>`);
    else if(status.added||status.skipped)rows.push(`<p>追加データ：${num(status.added)}件を反映${status.skipped?`／${num(status.skipped)}件は形式が正しくないため未反映`:""}</p>`);
    else rows.push(`<p>追加データ：なし（events-add.json は空です）</p>`);
    (status.reasons||[]).forEach(reason=>rows.push(`<p class="add-status-error">・${esc(reason)}</p>`));
    return rows.join("");
  }
  function renderAbout(){
    const active=MEMBERS.filter(m=>!isGraduated(m)).length;
    const graduated=MEMBERS.filter(isGraduated).length;
    $("aboutPage").innerHTML=`
      <div class="page-head"><h2>ℹ️ バージョン情報</h2><p>${esc(APP_CONFIG.appName||"イコノイジョイ PhotoManager")}</p></div>
      <div class="panel about-hero">
        <div class="about-version">Ver ${esc(APP_CONFIG.version)}</div>
        <div class="about-status">${APP_CONFIG.releaseCandidate?"改修・検証版":"一般公開版"}</div>
        <p>データ更新日：${esc((APP_CONFIG.dataUpdatedAt||"不明").replaceAll("-","/"))}</p>
      </div>
      <div class="about-grid">
        <div class="panel"><b>${EVENTS.length}</b><span>${esc(groupName(GROUP))}の登録イベント</span></div>
        <div class="panel"><b>${active}</b><span>現役メンバー</span></div>
        <div class="panel"><b>${graduated}</b><span>卒業メンバー</span></div>
      </div>
      <div class="panel about-notes">
        <h3>Ver1.03.01（≠MEのメンバーの色）</h3>
        <p>≠MEのメンバーの色を、似た色どうしが見分けやすいように整えました。菅波美玲さんの絵文字を🦄🌊にしました。記録・写真・メモ・設定は、そのまま引き継ぎます。</p>
        <h3>Ver1.03.00（見た目・操作性・速さの見直し）</h3>
        <p>画面の見た目を全部作り直し、文字を丸い書体にしました。一覧の上は、検索を虫めがねに、カテゴリ・年代・並び順を右はしのボタンにまとめました。「クイック入力」は、下のメニューの「入力」から開きます。背景の色は、設定から白・黒を選べます（3グループ共通）。ホームからメンバーを直接選べ、上の名前でグループを切り替えられます。画面の左端から右へ払うか左上の「←」を押すと、1つ前の画面へ戻ります。画面は縦にだけ動き、2本指の拡大は今までどおりです。下から出る画面は、下へ払うとなめらかに閉じます。追加データの通信を待たずに開き、新しい分は裏で読み込みます。未所持一覧は、メンバーごとに開け閉めできます。「イベント表」は、ホームから開きます。バックアップの復元で表示設定だけが初めの状態に戻る時も、先に確かめるようにしました。記録・写真・メモ・設定は、そのまま引き継ぎます。</p>
        <h3>Ver1.02.00（≠ME・≒JOYに対応）</h3>
        <p>≠ME（173セット）と≒JOY（86セット）の生写真も管理できるようになり、アプリの名前を「イコノイジョイ PhotoManager」に変えました。開くと、最初にグループを選ぶ画面が出ます（背景は白・黒から選べます）。記録・写真・メモ・推しはグループごとに分かれ、混ざりません。バックアップは、3グループの記録を1つのファイルにまとめて保存します。以前のバックアップも、今までどおり＝LOVEの画面で復元できます。＝LOVEの登録済みのデータは変わりません。</p>
        <h3>Ver1.01.17（内部の作りの整理）</h3>
        <p>これから≠ME・≒JOYにも対応するための、内部の準備をしました。バックアップは、保存する前に「復元できる中身か」まで確かめるようにしました。一覧を初めて開いた時の使い方の案内が、「↶ 取り消す」に重ならないようにしました。1種に登録できる枚数は9,999枚までです（登録済みの枚数は変わりません）。画面・使い方・登録済みのデータは変わりません。</p>
        <h3>Ver1.01.16（安全性の強化）</h3>
        <p>画面に文字や数を出すすべての箇所で、決まった安全な出し方だけを使うようにしました。TOPの版番号が、起動の直後だけ古い番号で出ることがあったのを直しました。画面・使い方・登録済みのデータは変わりません。</p>
        <h3>Ver1.01.15（安全性の強化・不具合の修正）</h3>
        <p>Google Analytics（アクセス解析）を取り外し、外部との通信を無くしました。統計の「直筆あり」に「undefined」と出ていた欄を、「コンプセット」（全種類そろったセットの数）に直しました。更新ボタンを押した直後に、同じお知らせがもう一度出る不具合を直しました。登録済みのデータは変わりません。</p>
        <h3>Ver1.01.14（安全性・保存処理改善版）</h3>
        <p>所持記録を安全な端末内保存領域へ移行し、複数タブの更新、復元時の一括保存、画像とIDの検証を強化しました。旧版タブは閉じてからご利用ください。</p>
        <h3>公開版Ver1.01.13</h3>
        <p>使っていなかった「欲しい」「直筆」「提供可能」を画面から外し、下のメニューを「一覧・ホーム・統計」の3つにしました。マスは「＋」と「−」（長押しでも1枚減らす）だけになり、全メンバー表示の中も同じマスにそろえました。今まで付けていた直筆は、そのセットのメモに「✍️直筆：ヨリ」のように書き写しています。全メンバー表示とイベント別チェック表から、セットごとの写真（全員分で1枚）を付けられるようにしました。</p>
        <h3>Ver1.01.12</h3>
        <p>欲しい生写真一覧と未所持一覧で、カードの裏に写真を付けたセットは、右側に写真を小窓で表示するようにしました。押すと大きく見られます。「ツアー生写真セット(8thCW「しゅきぴ」衣装①)」に公式通販のURLを登録しました。</p>
        <h3>Ver1.01.11</h3>
        <p>TOPの推しの近道を、横いっぱいの1行にしました。一覧の上で2行に分かれていたカテゴリと所持状況のボタンを1行にまとめ、カテゴリは左端の「全カテゴリ ▾」から選ぶようにしました。あわせて、使われなくなった見た目の指定などを整理しました（見た目は変わりません）。</p>
        <h3>Ver1.01.10</h3>
        <p>メンバーの一覧のカードを新しくしました。＋を押すと数字がくるっと回って推しのファンマークが飛び、3種そろうとCOMPLETEのハンコが押されます。押したあとは画面の下の「↶ 取り消す」で元に戻せます。「1枚減らす・直筆・欲しい」はマスの長押し（または「⋯」）から選びます。カードの上の部分をタップすると裏返り、写真を1枚（商品ページのスクショなど）とメモを付けられます。写真とメモはこの端末の中だけに保存されます。</p>
        <h3>Ver1.01.09</h3>
        <p>公式サイトのお知らせ・公式通販の商品名と照らし合わせて、セットの名前・並び順・種類の構成を直しました（例：「とくべちゅ」→「とくべチュ」、ARENA TOUR 2025 の衣装名、2025年10月の歌唱衣装とMV衣装の順番、はなまるうどんコラボの種類）。登録済みのデータは、今までと同じ衣装名のセットに残ります。検索で、ひらがな・カタカナ、全角・半角の違いを区別しないようにしました。</p>
        <h3>Ver1.01.08</h3>
        <p>ツアー・コンサート・フェスのセットは、一覧の上の行に正式なツアー名・イベント名を出すようにしました（例：「2022-tour」→「全国ツアー2022「どう考えても、君ってイコラブのこと好きじゃん」」）。ツアー名・イベント名でも検索できます。</p>
        <h3>Ver1.01.07</h3>
        <p>「未所持」の絞り込みを、1種でも持っていないセットが出る「未所持あり」に変更しました。一覧の上のボタンから1タップで「未所持あり／あと1種／全部未所持／所持あり／コンプ」を切り替えられます（件数つき）。スクロール中に上へ残る部分を小さくして、一度に見えるカードを増やしました。持っている種類に色が付き、長いセット名は省略せず表示します。年の見出しと年への移動、TOPの推しメンバーへの近道、欲しい一覧などからそのセットを開く「一覧で開く」、クイック入力の「未所持ありだけ」を追加しました。端末の「戻る」操作で、アプリを閉じずにTOPへ戻ります。</p>
        <h3>Ver1.01.06</h3>
        <p>封入生写真の一覧の作り方を、より安全な方式に変更しました。見た目と使い方は変わりません。</p>
        <h3>Ver1.01.05</h3>
        <p>一覧の上に「すべて／通常／イベント／コラボ」の切り替えを追加しました。統計にカテゴリ別コンプ率、未所持一覧にカテゴリの絞り込みが増えています。CDの封入など一覧に無い生写真を写真で記録できる「封入生写真」を追加しました。枠はヨリ・チュウ・ヒキ、A・B・C…、1・2・3…から選べます。</p>
        <h3>Ver1.01.04</h3>
        <p>下のメニュー中央にホームボタンを追加しました。欲しい一覧・未所持一覧から公式サイトを開けます。キラリナコラボ・はなまるうどんコラボ・2018.June-II（台湾1）はヨリ1・ヨリ2・ヨリ3・チュウ・ヒキの5種で登録できます。欲しい一覧・提供可能一覧をテキストでコピーできます。30日以上バックアップを保存していない時は、TOPでお知らせします。所持数などを登録した時の反応と、検索欄の入力を軽くしました。</p>
        <h3>Ver1.01.03</h3>
        <p>生写真データを更新しました。生誕記念セット11件と2026 Septemberを追加し、2026年2〜4月の名称・公式URLなどを修正しました。生誕記念セットは本人のみの一覧・未所持・コンプ率に含まれます。</p>
        <h3>Ver1.01.02</h3>
        <p>新しく発売された生写真セットを、管理ツールから入力して追加できるようにしました。追加はdata/events-add.jsonだけを更新し、アプリのバージョン更新は不要です。</p>
        <h3>生写真データの追加状況</h3>
        ${addStatusHtml()}
        <h3>保存について</h3>
        <p>登録内容はこのブラウザ内に保存されます。別端末へ移す場合は、バックアップ画面からJSONファイルを保存してください。画像は再設定が必要です。</p>
        <h3>非公式サイト</h3>
        <p>本サイトはファンが個人で制作・運営しており、＝LOVE・≠ME・≒JOYおよび関係各社とは関係ありません。</p>
      </div>`;
  }

  function backupStats(){
    return {
      counts:Object.keys(state.counts).length,
      notes:Object.keys(state.notes).length,
      oshis:Object.keys(state.oshis).length
    };
  }
  function backupTimestamp(){
    const d=new Date(),pad=n=>String(n).padStart(2,"0");
    return `${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  }
  function currentPreferences(){
    return {
      memberId:state.memberId,category:state.category,yearFilter:state.yearFilter,sort:state.sort,search:state.search.slice(0,200),
      ownership:state.ownership,newFilter:state.newFilter,oshiOnly:state.oshiOnly,pageMemberId:state.pageMemberId,
      missingMemberId:state.missingMemberId,missingPositionId:state.missingPositionId,missingYear:state.missingYear,missingCategory:state.missingCategory,
      missingEventOrder:state.missingEventOrder,missingSearch:state.missingSearch.slice(0,200),
      quickEventId:state.quickEventId,quickSearch:state.quickSearch.slice(0,200),quickYear:state.quickYear,quickOrder:state.quickOrder,
      matrixEventId:state.matrixEventId,matrixSearch:state.matrixSearch.slice(0,200),matrixYear:state.matrixYear,matrixOrder:state.matrixOrder
    };
  }
  // ===== Ver1.01.04：しばらくバックアップを保存していない時に、TOPで知らせる =====
  // Ver1.01.17：最後に保存した日時は、グループごとに持つ（＝LOVE は今までと同じ名前）
  const lastExportKey=groupId=>PhotoGroups.storageName("equal-love-photo-manager-last-export",groupId);
  const snoozeKey=groupId=>PhotoGroups.storageName("equal-love-photo-manager-backup-snooze",groupId);
  const LAST_EXPORT_KEY=lastExportKey(GROUP);
  const REMINDER_SNOOZE_KEY=snoozeKey(GROUP);
  const DAY_MS=24*60*60*1000;
  // 復元できるファイルに入れたグループだけを、保存済みにする
  function markBackupSaved(groupIds){
    const now=new Date().toISOString();
    for(const id of groupIds)try{localStorage.setItem(lastExportKey(id),now);localStorage.removeItem(snoozeKey(id))}catch(error){}
    updateBackupReminder();
  }
  const groupName=id=>PhotoGroups.get(id).name;
  // 形式1・2は ＝LOVE だけのファイルで、中身を確かめるのに ＝LOVE の一覧が要る。ほかのグループの画面では読まない
  function readBackup(payload){
    if(GROUP!==PhotoGroups.DEFAULT_ID&&validObject(payload)&&payload.app===PhotoBackup.APP&&payload.backupVersion!==PhotoBackup.FORMAT)throw new Error("これは＝LOVEだけの、以前の形のバックアップです。＝LOVEの画面で読み込んでください");
    return PhotoBackup.read(payload,backupMaster());
  }
  function backupMaster(){return {config:APP_CONFIG,events:EVENTS,members:MEMBERS,positions:POSITIONS,ownershipValues:OWNERSHIP_VALUES,eventById,eventPositions};}
  function showBackupMessage(text,isError=false){
    const msg=document.getElementById("backupMessage");
    if(msg){msg.textContent=text;msg.className=`backup-message ${isError?"error":"success"}`}
  }
  function downloadText(text,name){
    const url=URL.createObjectURL(new Blob([text],{type:"application/json"}));
    const a=document.createElement("a");
    a.href=url;
    a.download=name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  // 復元できると確かめられたものだけを「バックアップ」として保存する。確かめられなければ、名前も中身も別の「救出専用ファイル」にする
  function saveBackupFile(built,records,name){
    if(!built.restorable){
      alert(`復元できるバックアップを作れませんでした：${built.problem}\n\n代わりに「救出専用ファイル」を保存します。このファイルはアプリで復元できませんが、記録が全部入っています。捨てずに保管してください。`);
      downloadText(built.text,`rescue-only-${name}`);
      showBackupMessage(`救出専用ファイルを保存しました。このファイルはアプリで復元できません（理由：${built.problem}）。`,true);
      return;
    }
    downloadText(built.text,name);
    showBackupMessage(`バックアップファイルを保存しました（${Object.keys(records).map(groupName).join("・")}の記録）。${built.bytes>WARN_BACKUP_BYTES?`大きさが${formatImageBytes(built.bytes)}あります。5MBを超えると、復元できるファイルを作れなくなります。`:""}`);
    // 復元できると確かめられたファイルに入れたグループだけを、保存済みにする
    markBackupSaved(Object.keys(records));
  }
  const WARN_BACKUP_BYTES=4*1024*1024;
  function updateBackupReminder(){
    const box=$("backupReminder"),label=$("backupReminderText");
    if(!box||!label)return;
    let last=0,snoozeUntil=0;
    try{
      last=Date.parse(localStorage.getItem(LAST_EXPORT_KEY)||"")||0;
      snoozeUntil=Number(localStorage.getItem(REMINDER_SNOOZE_KEY)||0)||0;
    }catch(error){}
    const now=Date.now();
    const registered=Object.keys(state.counts).length+Object.keys(state.signs).length+Object.keys(state.wants).length;
    const due=registered>=10&&(!last||now-last>30*DAY_MS)&&now>snoozeUntil;
    box.classList.toggle("hidden",!due);
    if(due)label.textContent=last
      ?`${groupName(GROUP)}の記録は、最後にバックアップを保存してから${Math.floor((now-last)/DAY_MS)}日たっています。`
      :`${groupName(GROUP)}の記録は、この端末でまだバックアップを保存していません。`;
  }
  // 開いているグループの記録だけを読む（ほかのグループの記録が壊れていても、書き出せるように）
  async function readOwnRecord(){
    const {data}=await enqueueCollection(()=>store.read());
    acceptSnapshot(data);
    return {[GROUP]:data};
  }
  const completeFileName=name=>`photo-manager-backup-${name}-${backupTimestamp()}.json`;
  // ---------- Ver1.02.00：3グループの記録を、1つのファイル（形式3）にまとめて保存する ----------
  function groupSummary(data){
    const size=map=>Object.keys(map||{}).length;
    return `所持 ${size(data.counts)}件・直筆 ${size(data.signs)}件・欲しい ${size(data.wants)}件・推し ${size(data.oshis)}人・メモ ${size(data.notes)}件${!hasRecords(data)&&hasContent(data)?"・表示設定あり":""}`;
  }
  // 今はあるのに、ファイルでは空になっている記録の名前（枚数・メモなど）
  const lostParts=(now,file)=>now?[["counts","枚数"],["signs","直筆"],["wants","欲しい"],["oshis","推し"],["notes","メモ"]].filter(([field])=>Object.keys(now[field]||{}).length&&!Object.keys(file[field]||{}).length).map(([,label])=>label).join("・"):"";
  const hasRecords=data=>["counts","signs","wants","oshis","notes"].some(field=>Object.keys(data[field]||{}).length>0);
  // 利用者が決めた表示設定があるか。一覧を開くだけで、初期値と「最後に見た場所」も保存されるので、それだけの時は無いとみなす。
  // 知らない設定は、値が空でも「ある」とみなす（新しい版の設定を、無いことにしない）。空を「決めていない」と読むのは、この版が知っている設定だけ
  const VIEW_PLACES=["memberId","pageMemberId","quickEventId","matrixEventId"];
  const VIEW_DEFAULTS={sort:"desc",missingEventOrder:"desc",quickOrder:"asc",matrixOrder:"asc"};
  const hasSettings=data=>Object.entries(data.preferences||{}).some(([key,value])=>{
    if(!Object.hasOwn(initialPreferences,key))return true;
    return !VIEW_PLACES.includes(key)&&value!==VIEW_DEFAULTS[key]&&value!==""&&value!==false&&value!==null;
  });
  // ファイルに残す中身があるか。記録が無くても、表示設定を決めたグループは「中身がある」。開いただけのグループは無い
  const hasContent=data=>hasRecords(data)||hasSettings(data);
  const pendingText=ids=>`${ids.map(groupName).join("・")}に、以前の版の記録が残っています。先に${ids.map(groupName).join("・")}の画面を一度開いて、記録を移してください`;
  const isPublished=id=>PhotoGroups.published.includes(id);
  // 保存される記録の一覧。見つからない・読み込めないグループは、無いことにせずに知らせる
  async function renderBackupScope(){
    const list=$("backupScope");
    let all;
    try{all=await enqueueCollection(()=>store.readAll());}
    catch(error){console.warn("記録を読み込めませんでした",error);if(list)list.textContent="記録を読み込めませんでした。記録は消していません。";return;}
    if(!list||!list.isConnected)return;
    list.textContent="";
    for(const id of PhotoGroups.ids){
      let text="";
      if(all.broken.includes(id))text="記録を読み込めませんでした。記録は消していません。サイトデータを削除せずに、そのままお待ちください。";
      else if(all.missing.includes(id))text="この端末に保存したことがありますが、記録が見つかりません。その記録が入ったバックアップがあれば、下の「復元」で戻せます。";
      else if(all.pending.includes(id))text=`以前の版の記録が残っています。${groupName(id)}の画面を一度開くと、バックアップに入るようになります。`;
      else if(all.records[id]&&hasContent(all.records[id]))text=`${groupSummary(all.records[id])}${isPublished(id)?"":"（今は画面で使えませんが、ファイルには入ります）"}`;
      else if(isPublished(id))text="まだ記録がありません";
      else continue;
      const item=document.createElement("li"),name=document.createElement("b"),detail=document.createElement("span");
      item.dataset.scopeGroup=id;name.textContent=groupName(id);detail.textContent=text;
      item.append(name,detail);list.appendChild(item);
    }
    // 1つでも読めない時は全部をまとめられないので、読めるグループを1つずつ保存できるようにする
    if(all.broken.length||all.pending.length)showSplitButtons(Object.keys(all.records).filter(id=>hasContent(all.records[id])));
  }
  // グループごとに1つずつ保存するボタンを出す（1つのファイルに入りきらない時・読めないグループがある時）
  function showSplitButtons(groupIds){
    const box=$("splitBackupButtons");
    if(!box)return;
    box.textContent="";
    for(const id of groupIds){
      const button=document.createElement("button");
      button.type="button";button.className="secondary-action";button.dataset.backupGroup=id;
      button.textContent=`${groupName(id)}だけを保存`;
      button.onclick=()=>exportBackup(id);
      box.appendChild(button);
    }
  }
  async function exportBackup(only=""){
    if(noteDrafts.size&&!confirm("未保存のメモはバックアップに含まれません。保存済みデータだけを書き出しますか？"))return;
    let records,missing=[],broken=[],pending=[];
    try{
      if(only===GROUP)records=await readOwnRecord();
      else ({records,missing,broken,pending}=await enqueueCollection(()=>store.readAll()));
    }catch(error){storageFailure(error);return;}
    // 記録がまだ1件も無く、表示設定も保存していないグループは入れない（空の記録で、復元先の記録を消さないため）
    records=Object.fromEntries(Object.entries(records).filter(([id,data])=>(!only||only===id)&&hasContent(data)));
    const ids=Object.keys(records);
    if(!only&&pending.length){
      showSplitButtons(ids);
      showBackupMessage(`まとめて保存できません。${pendingText(pending)}。${ids.length?"ほかのグループは、「〜だけを保存」で1つずつ保存できます。":""}`,true);
      return;
    }
    if(!only&&broken.length){
      showSplitButtons(ids);
      showBackupMessage(`${broken.map(groupName).join("・")}の記録を読み込めないため、まとめて保存できません。記録は消していません。ほかのグループは、「〜だけを保存」で1つずつ保存できます。`,true);
      return;
    }
    if(!only&&missing.length&&!confirm(`${missing.map(groupName).join("・")}の記録が見つからないため、このファイルには入りません。見つかった記録だけを保存しますか？`))return;
    if(!ids.length){showBackupMessage("保存する記録がまだありません。ファイルは作っていません。",true);return;}
    // 一覧の版（config.json）は3グループ共通なので、どのグループにも同じ版を書く
    const pack=list=>PhotoBackup.payloadV3(Object.fromEntries(list.map(id=>[id,records[id]])),APP_CONFIG,"manual",Object.fromEntries(list.map(id=>[id,APP_CONFIG.dataVersion||""])));
    const payload=pack(ids);
    if(ids.length>1&&new Blob([JSON.stringify(payload)]).size>PhotoBackup.MAX_BYTES){
      showSplitButtons(ids);
      showBackupMessage("1つのファイルに入りきらない大きさです。グループごとに、1つずつ保存してください。",true);
      return;
    }
    const built=PhotoBackup.build(payload,records,backupMaster());
    saveBackupFile(built,records,completeFileName(only||"all"));
    if(built.restorable||ids.length<2)return;
    // まとめると復元できない時も、正常なグループは1つずつなら復元できる形で保存できる
    const good=ids.filter(id=>PhotoBackup.build(pack([id]),{[id]:records[id]},backupMaster()).restorable);
    if(!good.length)return;
    showSplitButtons(good);
    showBackupMessage(`救出専用ファイルを保存しました。このファイルはアプリで復元できません（理由：${built.problem}）。${good.map(groupName).join("・")}は、「〜だけを保存」で、復元できるファイルとして保存できます。`,true);
  }
  function getAutoBackups(){return persisted.history.filter(item=>item&&item.app===PhotoBackup.APP);}
  async function saveAutoBackup(reason){
    return commitCollection(data=>PhotoBackup.addHistory(data,APP_CONFIG,reason));
  }
  async function clearAutoBackups(){
    if(!confirm("端末内の自動バックアップ履歴をすべて削除しますか？"))return;
    const result=await commitCollection(data=>{data.history=[];});
    if(result.ok)renderBackup();
  }
  function applyBackupData(backup,reason){
    return commitCollection(data=>{
      PhotoBackup.addHistory(data,APP_CONFIG,reason);
      return PhotoBackup.restore(data,backup,APP_CONFIG);
    });
  }
  // 復元（形式3）。ファイルに入っているグループを、1回のまとまった書き込みで変える。途中で失敗したら、全部のグループが元のまま
  // current は、確認の画面に出した時の記録。その後に別のタブなどで変わっていたら、書き込まずに changed を返す
  function applyGroups(groups,reason,current){
    const ids=Object.keys(groups);
    let changed=false;
    pendingCollectionWrites++;
    return enqueueCollection(async()=>{
      try{
        const {data}=await store.restoreGroups(ids,all=>{
          changed=ids.some(id=>all[id].revision!==(current[id]?.revision??0));
          if(changed)throw new Error("確認の後に、記録が変わりました");
          for(const id of ids)PhotoBackup.restoreGroup(all[id],groups[id],APP_CONFIG,reason);
        });
        if(data[GROUP])acceptSnapshot(data[GROUP]);
        for(const id of ids)try{storageChannel?.postMessage({group:id,revision:data[id].revision})}catch(error){}
        return {ok:true};
      }catch(error){if(!changed)storageFailure(error);return {ok:false,error,changed};}
      finally{pendingCollectionWrites--;}
    });
  }
  async function restoreAutoBackup(index){
    if(noteDrafts.size){alert("保存されていないメモがあります。先に入力内容を保存するか、コピーしてください。");return;}
    const item=getAutoBackups()[Number(index)];
    if(!item)return;
    try{
      const backup=readBackup(item);
      // ＝LOVE の履歴は形式2、ほかのグループの履歴は、そのグループだけの形式3
      if(backup.format===PhotoBackup.FORMAT&&Object.keys(backup.groups).join()!==GROUP)throw new Error("別のグループの履歴です");
      if(!confirm(`${groupName(GROUP)}の自動バックアップ（${formatBackupDate(backup.exportedAt)}）を復元しますか？`))return;
      const result=backup.format===PhotoBackup.FORMAT
        ?await commitCollection(data=>{PhotoBackup.restoreGroup(data,backup.groups[GROUP],APP_CONFIG,"自動履歴から復元する直前");return 0;})
        :await applyBackupData(backup,"自動履歴から復元する直前");
      if(!result.ok){alert("復元できませんでした。変更は反映していません。");return;}
      const migrated=result.value;
      alert(`復元しました。${migrated?`旧event_idを${migrated}件移行しました。`:""}画面を再読み込みします。`);
      location.reload();
    }catch(error){alert(`復元できませんでした：${error.message}`)}
  }
  function formatBackupDate(date){
    return new Intl.DateTimeFormat("ja-JP",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"}).format(date);
  }
  let pendingBackup=null;
  let backupImportRequest=0;
  function importBackupFile(file){
    if(!file)return;
    pendingBackup=null;backupImportRequest++;
    const msg=document.getElementById("backupMessage");
    const preview=document.getElementById("backupPreview");
    preview.textContent="";preview.className="backup-preview";
    const lowerName=String(file.name||"").toLowerCase();
    if(file.size<=0||file.size>PhotoBackup.MAX_BYTES){
      msg.textContent="読み込みを中止しました：バックアップは5MB以下にしてください。";
      msg.className="backup-message error";
      return;
    }
    if(!lowerName.endsWith(".json")){
      msg.textContent="読み込みを中止しました：JSONファイルを選択してください。";
      msg.className="backup-message error";
      return;
    }
    const reader=new FileReader();
    const requestId=++backupImportRequest;
    const refuse=error=>{
      console.error(error);
      pendingBackup=null;
      preview.innerHTML="";
      preview.className="backup-preview invalid";
      msg.textContent=`読み込みを中止しました：${error.message}`;
      msg.className="backup-message error";
    };
    reader.onload=()=>{
      if(requestId!==backupImportRequest||!preview.isConnected)return;
      try{
        const backup=readBackup(JSON.parse(String(reader.result)));
        if(backup.format===PhotoBackup.FORMAT){
          readForRestore(backup).then(ready=>{
            if(requestId!==backupImportRequest||!preview.isConnected)return;
            pendingBackup=ready;
            previewGroups(preview,pendingBackup);
            msg.textContent="内容に問題はありません。作成日時と件数を確認してから復元してください。";
            msg.className="backup-message success";
          }).catch(error=>{if(requestId===backupImportRequest&&preview.isConnected)refuse(error)});
          return;
        }
        pendingBackup=backup;
        preview.innerHTML=`
          <div class="backup-preview-title">✅ バックアップを確認しました</div>
          <div class="backup-preview-date">作成日時：${esc(formatBackupDate(pendingBackup.exportedAt))}\n作成元：Ver ${esc(pendingBackup.sourceVersion)}\nデータ形式：Schema ${num(pendingBackup.schemaVersion)}\nマスターデータ：${esc(pendingBackup.dataVersion)}</div>
          <div class="backup-preview-counts">
            <span>所持 ${Object.keys(pendingBackup.counts).length}件</span>
            <span>直筆 ${Object.keys(pendingBackup.signs).length}件</span>
            <span>欲しい ${Object.keys(pendingBackup.wants).length}件</span><span>推し ${Object.keys(pendingBackup.oshis||{}).length}人</span>${pendingBackup.notes?`<span>メモ ${Object.keys(pendingBackup.notes).length}件</span>`:""}
          </div>
          ${pendingBackup.unknownCount?`<div class="backup-preview-note">今のデータに無いセットの項目が${num(pendingBackup.unknownCount)}件あります。消さずにそのまま保持します。</div>`:""}
          <button id="restoreBackupButton" class="primary-action">このバックアップを復元</button>`;
        preview.className="backup-preview valid";
        msg.textContent="内容に問題はありません。作成日時と件数を確認してから復元してください。";
        msg.className="backup-message success";
        document.getElementById("restoreBackupButton").onclick=restorePendingBackup;
      }catch(error){refuse(error)}
    };
    reader.onerror=()=>{
      if(requestId!==backupImportRequest||!preview.isConnected)return;
      pendingBackup=null;
      msg.textContent="ファイルの読み込みに失敗しました。";
      msg.className="backup-message error";
    };
    reader.readAsText(file,"utf-8");
  }
  // 形式3の確認。グループごとに「今の件数 → 復元した後の件数」を並べ、変わらないグループも知らせる
  function groupLines(backup){
    const lines=Object.entries(backup.groups).map(([id,data])=>`${groupName(id)}${isPublished(id)?"":"（今は画面で使えません。端末に保存され、使えるようになった時に見られます）"}\n今：${backup.current[id]?groupSummary(backup.current[id]):backup.missing.includes(id)?"保存した記録が見つかりません（このファイルの記録で作り直します）":"記録なし"}\n復元後：${groupSummary(data)}`);
    const untouched=Object.keys(backup.current).filter(id=>!backup.groups[id]);
    if(backup.pending.length)lines.push(`以前の版の記録が残っているグループ：${backup.pending.map(groupName).join("・")}（このファイルに入っていないので、変わりません）`);
    if(backup.broken.length)lines.push(`今の記録を読み込めないグループ：${backup.broken.map(groupName).join("・")}（このファイルに入っていないので、変わりません）`);
    if(untouched.length)lines.push(`変わらないグループ：${untouched.map(groupName).join("・")}（このファイルに入っていません）`);
    return lines;
  }
  function previewGroups(preview,backup){
    preview.textContent="";
    const title=document.createElement("div");title.className="backup-preview-title";title.textContent="✅ バックアップを確認しました";
    const date=document.createElement("div");date.className="backup-preview-date";
    date.textContent=`作成日時：${formatBackupDate(backup.exportedAt)}\n作成元：Ver ${backup.sourceVersion}\nデータ形式：3（グループ別）`;
    preview.append(title,date);
    for(const line of groupLines(backup)){const row=document.createElement("div");row.className="backup-preview-date";row.textContent=line;preview.appendChild(row);}
    const button=document.createElement("button");
    button.type="button";button.id="restoreBackupButton";button.className="primary-action";button.textContent="このバックアップを復元";
    button.onclick=restorePendingGroups;
    preview.appendChild(button);
    preview.className="backup-preview valid";
  }
  async function restorePendingGroups(){
    const backup=pendingBackup;
    if(!backup||backup.format!==PhotoBackup.FORMAT)return;
    if(noteDrafts.size){alert("保存されていないメモがあります。先に入力内容を保存するか、コピーしてください。");return;}
    const ids=Object.keys(backup.groups);
    if(!confirm(`現在のデータを上書きします。\n\n作成日時：${formatBackupDate(backup.exportedAt)}\n作成元：Ver ${backup.sourceVersion}\n\n${groupLines(backup).join("\n\n")}\n\n復元しますか？`))return;
    // 今あるのに、ファイルでは空のもの。記録が消える時と、表示設定だけが消える時を分けて知らせる
    const losing=has=>ids.filter(id=>backup.current[id]&&has(backup.current[id])&&!has(backup.groups[id]));
    const emptied=losing(hasRecords),unset=losing(hasSettings).filter(id=>!emptied.includes(id));
    const warnings=[];
    for(const id of ids)if(!emptied.includes(id)){const lost=lostParts(backup.current[id],backup.groups[id]);if(lost)warnings.push(`${groupName(id)}は、ファイルの中の${lost}が空です。復元すると、今ある${lost}が消えます。`)}
    if(emptied.length)warnings.push(`${emptied.map(groupName).join("・")}は、ファイルの中の記録が空です。復元すると、今ある記録や表示設定が空になります。`);
    if(unset.length)warnings.push(`${unset.map(groupName).join("・")}は、ファイルの中の表示設定が空です。復元すると、今ある表示設定（並び順・絞り込みなど）が初めの状態に戻ります。`);
    if(warnings.length&&!confirm(`${warnings.join("\n\n")}\n\n本当に続けますか？`))return;
    const button=/** @type {HTMLButtonElement|null} */($("restoreBackupButton"));if(button?.disabled)return;if(button)button.disabled=true;
    const result=await applyGroups(backup.groups,"ファイル復元の直前",backup.current);
    if(button)button.disabled=false;
    if(result.changed){await refreshPendingGroups(backup);return;}
    if(!result.ok){alert("復元できませんでした。元のデータは保持されています。");return;}
    markBackupSaved(ids); // 復元に使ったファイルが手元にあるため、保存済みとして扱う
    alert("復元が完了しました。画面を再読み込みします。");
    location.reload();
  }
  // 確認の画面に出す、今の記録を読む。戻す先の記録が壊れている時は、上書きせずに断る（関係ないグループが壊れていても、復元はできる）
  async function readForRestore(backup){
    const {records,missing,broken,pending}=await enqueueCollection(()=>store.readAll());
    const unmoved=pending.filter(id=>backup.groups[id]);
    if(unmoved.length)throw new Error(`${pendingText(unmoved)}。上書きしないように中止しました`);
    const blocked=broken.filter(id=>backup.groups[id]);
    if(blocked.length)throw new Error(`端末にある${blocked.map(groupName).join("・")}の記録を読み込めません。上書きしないように中止しました`);
    return {...backup,current:records,missing,broken,pending};
  }
  // 確認の後に記録が変わっていた時: 復元せずに、今の件数で確認の画面を出し直す
  async function refreshPendingGroups(backup){
    const preview=$("backupPreview");
    try{
      const ready=await readForRestore(backup);
      if(pendingBackup!==backup||!preview?.isConnected)return;
      pendingBackup=ready;
      previewGroups(preview,pendingBackup);
      showBackupMessage("確認の後に、別のタブなどで記録が変わったため、復元していません。今の件数を表示し直しました。もう一度確かめてから復元してください。",true);
    }catch(error){storageFailure(error);}
  }
  async function restorePendingBackup(){
    if(!pendingBackup||pendingBackup.format!==2)return;
    if(noteDrafts.size){alert("保存されていないメモがあります。先に入力内容を保存するか、コピーしてください。");return;}
    const summary=`作成日時：${formatBackupDate(pendingBackup.exportedAt)}\n作成元：Ver ${pendingBackup.sourceVersion}\n所持 ${Object.keys(pendingBackup.counts).length}件\n直筆 ${Object.keys(pendingBackup.signs).length}件\n欲しい ${Object.keys(pendingBackup.wants).length}件\n推し設定 ${Object.keys(pendingBackup.oshis||{}).length}人${pendingBackup.notes?`\nメモ ${Object.keys(pendingBackup.notes).length}件`:""}`;
    if(!confirm(`現在のデータを上書きします。\n\n${summary}\n\n復元しますか？`))return;
    if(hasRecords(state)&&!hasRecords(pendingBackup)){if(!confirm(`${groupName(GROUP)}は、ファイルの中の記録が空です。復元すると、今ある記録が空になります。\n\n本当に続けますか？`))return;}
    else{
      const lost=lostParts(state,{...pendingBackup,notes:pendingBackup.notes||state.notes}); // メモの無い古い形式は、今のメモを残す
      if(lost&&!confirm(`${groupName(GROUP)}は、ファイルの中の${lost}が空です。復元すると、今ある${lost}が消えます。\n\n本当に続けますか？`))return;
    }
    const button=$("restoreBackupButton");if(button?.disabled)return;if(button)button.disabled=true;
    const result=await applyBackupData(pendingBackup,"ファイル復元の直前");
    if(button)button.disabled=false;
    if(!result.ok){alert("復元できませんでした。元のデータは保持されています。");return;}
    const migrated=result.value;
    markBackupSaved([GROUP]); // 復元に使ったファイルが手元にあるため、保存済みとして扱う
    alert(`復元が完了しました。${migrated?`旧event_idを${migrated}件移行しました。`:""}画面を再読み込みします。`);
    location.reload();
  }
  async function deleteAllUserData(){
    if(noteDrafts.size){alert("保存されていないメモがあります。先に入力内容を保存するか、コピーしてください。");return;}
    const others=PhotoGroups.ids.filter(id=>id!==GROUP).map(groupName);
    if(!confirm(`${groupName(GROUP)}の所持枚数・直筆・欲しい情報・カードのメモ・フィルター設定をすべて削除します。\nこの操作は元に戻せません。\n\n消えるのは${groupName(GROUP)}の記録だけです。${others.join("・")}の記録は、この端末に残ります。\n\n続けますか？`))return;
    const answer=prompt(`最終確認です。${groupName(GROUP)}の記録を削除します。\n削除する場合は「全削除」と入力してください。`);
    if(answer!=="全削除"){
      const msg=document.getElementById("backupMessage");
      if(msg){msg.textContent="入力が一致しなかったため、削除を中止しました。";msg.className="backup-message error"}
      return;
    }
    const result=await commitCollection(data=>{
      PhotoBackup.addHistory(data,APP_CONFIG,"全削除の直前");
      for(const field of ["counts","signs","wants","oshis","notes","preferences"])data[field]={};
      data.signNotesDone=true;data.countVersions={};data.countEpoch=data.revision+1;
    });
    if(!result.ok)return;
    // 旧版の保存コピーがあるのは ＝LOVE だけ
    const legacyCopies=GROUP===PhotoGroups.DEFAULT_ID?[...Object.values(PhotoStorage.LEGACY),RECENT_KEY,"equal-love-photo-manager-sign-notes-v113"]:[];
    try{[...legacyCopies,LAST_EXPORT_KEY,REMINDER_SNOOZE_KEY].forEach(key=>localStorage.removeItem(key));sessionStorage.removeItem(SCROLL_KEY);}catch(error){alert("現在のデータは削除しましたが、旧版の保存コピーの削除に失敗しました。ブラウザのサイトデータ設定を確認してください。");}
    alert(`${groupName(GROUP)}の保存データを削除しました。画面を再読み込みします。`);
    location.reload();
  }
  function renderBackup(){
    pendingBackup=null;backupImportRequest++;
    const s=backupStats();
    $("backupPage").innerHTML=`
      <div class="page-head"><h2>💾 バックアップ・復元</h2><p>端末変更やブラウザデータ消去に備えて、定期的に保存してください</p></div>
      <div class="backup-summary">
        <div><b>${num(s.counts)}</b><span>所持データ</span></div>
        <div><b>${num(s.notes)}</b><span>カードのメモ</span></div>
        <div><b>${num(s.oshis)}</b><span>推し設定</span></div>
      </div>
      <div class="panel backup-panel">
        <div class="backup-icon">📤</div>
        <h3>バックアップを保存（3グループ共通）</h3>
        <p>＝LOVE・≠ME・≒JOYの所持枚数・カードのメモ・推し・フィルター設定（前の版で付けた直筆・欲しいの記録も含む）を、1つのJSONファイルにまとめて保存します。端末内のメンバー画像・封入生写真・カードの裏の写真は含まれません（封入生写真はそのページの「写真つきバックアップ」、カードの裏の写真はこのページの下の「カードの裏の写真」で保存します）。</p>
        <ul id="backupScope" class="backup-scope"><li>記録を確かめています…</li></ul>
        <button id="exportBackupButton" class="primary-action">バックアップファイルを保存</button>
        <div id="splitBackupButtons"></div>
      </div>
      <div class="panel backup-panel">
        <div class="backup-icon">📥</div>
        <h3>バックアップから復元（3グループ共通）</h3>
        <p>選択したファイルを自動検査し、作成日時と件数を表示してから復元します。変わるのは、ファイルに入っているグループの記録だけです。</p>
        <input id="importBackupInput" class="file-input" type="file" accept=".json,application/json">
        <label for="importBackupInput" class="secondary-action">バックアップファイルを選択</label>
        <div id="backupPreview" class="backup-preview"></div>
        <div class="backup-warning">⚠️ 壊れたJSON・別形式のJSON・不正な値を含むファイルは復元できません。</div>
      </div>
      <h3 class="backup-section-title">ここから下は、${esc(groupName(GROUP))}だけのデータです</h3>
      <div class="panel backup-panel set-photo-backup-panel">
        <div class="backup-icon">📷</div>
        <h3>カードの裏・セットごとの写真（${esc(groupName(GROUP))}）</h3>
        <p>カードの裏とセットごとに登録した写真は、ファイルが大きくなるため、上のバックアップとは別のファイルに保存します（メモは上のバックアップに入ります）。</p>
        <p id="setPhotoBackupStatus" class="enclosed-backup-status">写真の枚数を確認しています…</p>
        <button type="button" id="setPhotoExportButton" class="primary-action">写真のバックアップを保存</button>
        <input id="setPhotoImportInput" class="file-input" type="file" accept=".json,application/json">
        <label for="setPhotoImportInput" class="secondary-action">写真のバックアップから読み込む</label>
        <div class="backup-warning">読み込みは「追加」です。同じセット・メンバーの写真は上書きします。ファイルには写真が入るので、SNSや公開の場所へ置かないでください。</div>
        <button type="button" id="setPhotoDeleteAllButton" class="text-danger-button">カードの裏・セットごとの写真をすべて削除</button>
      </div>
      <div class="panel backup-panel">
        <div class="backup-icon">🕘</div>
        <h3>自動バックアップ履歴（${esc(groupName(GROUP))}）</h3>
        <p>復元・全削除の直前に、現在の状態を端末内へ最大${num(APP_CONFIG.maxAutoBackups||3)}件保存します。</p>
        <div class="auto-backup-list">${getAutoBackups().length?getAutoBackups().map((item,index)=>`<div class="auto-backup-row"><div><b>${esc(formatBackupDate(new Date(item.exportedAt)))}</b><span>${esc(item.reason||"自動保存")}｜所持 ${Object.keys((item.data||item.groups?.[GROUP]?.data)?.counts||{}).length}件</span></div><button data-restore-history="${num(index)}">復元</button></div>`).join(""):'<div class="empty compact-empty">自動バックアップはまだありません。</div>'}</div>
        <div class="history-actions"><button id="saveHistoryNowButton" class="secondary-action">現在の状態を履歴へ保存</button>${getAutoBackups().length?'<button id="clearHistoryButton" class="text-danger-button">履歴を削除</button>':""}</div>
      </div>
      <div class="panel danger-panel">
        <div class="backup-icon">🗑️</div>
        <h3>${esc(groupName(GROUP))}の保存データを全削除</h3>
        <p>${esc(groupName(GROUP))}の所持枚数・直筆・欲しい情報・カードのメモ・保存済みフィルター設定を削除します。メンバー画像は画像設定から、カードの裏の写真は上の「カードの裏の写真」から、別途削除できます。確認は2段階です。</p>
        <button id="deleteAllDataButton" class="danger-action">${esc(groupName(GROUP))}の保存データを削除</button>
      </div>
      <div id="backupMessage" class="backup-message"></div>`;
    document.getElementById("exportBackupButton").onclick=()=>exportBackup();
    document.getElementById("importBackupInput").onchange=e=>importBackupFile(e.target.files?.[0]);
    document.getElementById("deleteAllDataButton").onclick=deleteAllUserData;
    document.querySelectorAll("[data-restore-history]").forEach(button=>button.onclick=()=>restoreAutoBackup(button.dataset.restoreHistory));
    const saveHistoryButton=document.getElementById("saveHistoryNowButton");
    if(saveHistoryButton)saveHistoryButton.onclick=async()=>{const saved=await saveAutoBackup("手動履歴保存");renderBackup();showActionToast(saved.ok?"現在の状態を履歴へ保存しました":"⚠️ 容量が足りず、履歴へ保存できませんでした")};
    const clearHistoryButton=document.getElementById("clearHistoryButton");
    if(clearHistoryButton)clearHistoryButton.onclick=clearAutoBackups;
    setupSetPhotoBackupPanel();
    void renderBackupScope();
  }

  // =====================================================================
  // Ver1.01.05：封入生写真（CD封入など、一覧表が無い生写真を写真で記録する）
  //   ・1件＝メンバー＋「何の生写真か」＋ヨリ／チュウ／ヒキの写真
  //   ・写真はこの端末の中（IndexedDB）だけに保存し、外部へは送らない
  //   ・一覧には小さい画像、拡大表示には大きい画像を使う（一覧を軽くするため別々に保存）
  // =====================================================================
  const ENCLOSED_ID_PATTERN=/^enc-[a-z0-9]{6,32}$/;
  const ENCLOSED_IMAGE_PATTERN=/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;
  const ENCLOSED_FULL_MAX_CHARS=2400000;   // 拡大用の画像1枚の上限（約1.8MB）
  const ENCLOSED_THUMB_MAX_CHARS=400000;   // 一覧用の画像1枚の上限（約300KB）
  const ENCLOSED_MAX_ITEMS=3000;
  const ENCLOSED_BACKUP_MAX_BYTES=400*1024*1024;
  const ENCLOSED_EXPORT_KEY=PhotoGroups.storageName("equal-love-photo-manager-enclosed-last-export",GROUP);
  const ENCLOSED_CHANGE_KEY=PhotoGroups.storageName("equal-love-photo-manager-enclosed-last-change",GROUP);
  let enclosedItems=[];
  let enclosedReady=false;
  let enclosedLoadError="";
  let enclosedEditingId="";
  let enclosedViewing=null;
  let enclosedBusy=false;
  const enclosedFilter={memberId:"",search:""};

  function enclosedPhotoKey(id,positionId){return `${id}__${positionId}`}
  // 1件ごとに選べる「種類の分け方」。ycf＝ヨリ・チュウ・ヒキ、alpha＝A・B・C…、number＝1・2・3…
  const ENCLOSED_MAX_SLOTS=12;
  const ENCLOSED_LAYOUT_TYPES=["ycf","alpha","number"];
  const ENCLOSED_LAYOUT_KEY=PhotoGroups.storageName("equal-love-photo-manager-enclosed-last-layout",GROUP);
  function normalizeEnclosedLayout(layout){
    const type=layout&&ENCLOSED_LAYOUT_TYPES.includes(layout.type)?layout.type:"ycf";
    if(type==="ycf")return {type,count:POSITIONS.length};
    const count=Math.min(ENCLOSED_MAX_SLOTS,Math.max(1,Math.round(Number(layout.count))||5));
    return {type,count};
  }
  // 枠の目印（id）は、分け方ごとに重ならないようにしてある：yori/chuu/hiki、a〜l、n1〜n12
  function enclosedSlotsFor(layout){
    const {type,count}=normalizeEnclosedLayout(layout);
    if(type==="ycf")return POSITIONS.map(p=>({id:p.id,name:p.name}));
    return Array.from({length:count},(_,index)=>type==="alpha"
      ?{id:String.fromCharCode(97+index),name:String.fromCharCode(65+index)}
      :{id:`n${index+1}`,name:String(index+1)});
  }
  function enclosedSlots(item){return enclosedSlotsFor(item.layout)}
  function allEnclosedSlotIds(){
    return [...new Set([{type:"ycf"},{type:"alpha",count:ENCLOSED_MAX_SLOTS},{type:"number",count:ENCLOSED_MAX_SLOTS}].flatMap(layout=>enclosedSlotsFor(layout).map(slot=>slot.id)))];
  }
  function enclosedLayoutLabel(layout){
    const normalized=normalizeEnclosedLayout(layout);
    return normalized.type==="ycf"?"ヨリ・チュウ・ヒキ":`${enclosedSlotsFor(normalized).map(slot=>slot.name).join("・")}`;
  }
  function validEnclosedImage(value,maxChars){
    if(typeof value!=="string"||value.length<40||value.length>maxChars||!ENCLOSED_IMAGE_PATTERN.test(value))return false;
    // 先頭の数バイトを取り出して、本当にJPEG・PNG・WebPの中身かを確かめる
    try{
      const head=atob(value.slice(value.indexOf(",")+1,value.indexOf(",")+25));
      const b=i=>head.charCodeAt(i);
      const jpeg=b(0)===0xff&&b(1)===0xd8&&b(2)===0xff;
      const png=b(0)===0x89&&b(1)===0x50&&b(2)===0x4e&&b(3)===0x47;
      const webp=head.slice(0,4)==="RIFF"&&head.slice(8,12)==="WEBP";
      return jpeg||png||webp;
    }catch(error){return false}
  }
  async function verifyBackupImage(value,maxChars){
    if(!validEnclosedImage(value,maxChars))throw new Error("画像形式が不正です");
    const comma=value.indexOf(","),type=value.slice(5,comma).split(";")[0];
    const binary=atob(value.slice(comma+1));
    const bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
    if(!PhotoImageSafety.headerMatches(bytes,type))throw new Error("画像の種類が一致しません");
    PhotoImageSafety.checkDimensions(bytes,type);
    await loadCheckedImage(new Blob([bytes],{type}));
  }
  function enclosedText(value,max){
    return String(value??"").replace(/[\u0000-\u001f\u007f]/g,"").trim().slice(0,max);
  }
  function enclosedDate(value){
    return typeof value==="string"&&value.length<=40&&!Number.isNaN(Date.parse(value))?value:new Date().toISOString();
  }
  // 保存されている1件を、決まった形に整える。形がおかしいものは null を返して使わない
  function normalizeEnclosedItem(record){
    if(!record||typeof record!=="object")return null;
    const id=String(record.id||"");
    if(!ENCLOSED_ID_PATTERN.test(id))return null;
    const memberId=String(record.memberId||"");
    if(!MEMBERS.some(member=>member.id===memberId))return null;
    const title=enclosedText(record.title,80);
    if(!title)return null;
    const layout=normalizeEnclosedLayout(record.layout);
    const thumbs={},sizes={};
    enclosedSlotsFor(layout).forEach(position=>{
      const thumb=record.thumbs&&record.thumbs[position.id];
      if(validEnclosedImage(thumb,ENCLOSED_THUMB_MAX_CHARS)){
        thumbs[position.id]=thumb;
        sizes[position.id]=Math.max(0,Number(record.sizes&&record.sizes[position.id])||0);
      }
    });
    return {id,memberId,title,note:enclosedText(record.note,200),createdAt:enclosedDate(record.createdAt),updatedAt:enclosedDate(record.updatedAt),layout,thumbs,sizes};
  }
  function sortEnclosedItems(){
    enclosedItems.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id));
  }
  async function loadEnclosedItems(){
    try{
      const records=await enclosedTransaction("readonly",items=>items.getAll());
      enclosedItems=(records||[]).map(normalizeEnclosedItem).filter(Boolean);
      sortEnclosedItems();
      enclosedLoadError="";
    }catch(error){
      enclosedItems=[];
      enclosedLoadError=error.message||"写真の保存領域を読み込めませんでした";
      console.warn("封入生写真の読み込みに失敗しました",error);
    }
    enclosedReady=true;
  }
  function markEnclosedChanged(){
    try{localStorage.setItem(ENCLOSED_CHANGE_KEY,new Date().toISOString())}catch(error){}
  }
  function newEnclosedId(){
    const random=Math.random().toString(36).slice(2,8).padEnd(6,"0");
    return `enc-${Date.now().toString(36)}${random}`;
  }

  // ---------- 写真の取り込み ----------
  function scaledImageDataUrl(image,maxSide,quality){
    const naturalWidth=image.naturalWidth||image.width,naturalHeight=image.naturalHeight||image.height;
    const scale=Math.min(1,maxSide/Math.max(naturalWidth,naturalHeight));
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(naturalWidth*scale));
    canvas.height=Math.max(1,Math.round(naturalHeight*scale));
    const context=canvas.getContext("2d",{alpha:false});
    if(!context)throw new Error("画像の処理に対応していません");
    context.fillStyle="#ffffff";
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,0,0,canvas.width,canvas.height);
    // WebPで書き出せない端末（iPhoneなど）は、容量の大きいPNGになってしまうためJPEGにする
    let url=canvas.toDataURL("image/webp",quality);
    if(!url.startsWith("data:image/webp"))url=canvas.toDataURL("image/jpeg",quality);
    canvas.width=1;canvas.height=1;
    return url;
  }
  async function prepareEnclosedImages(file){
    const image=await loadCheckedImage(file);
    const full=scaledImageDataUrl(image,1200,0.82);
    const thumb=scaledImageDataUrl(image,360,0.72);
    if(!validEnclosedImage(full,ENCLOSED_FULL_MAX_CHARS)||!validEnclosedImage(thumb,ENCLOSED_THUMB_MAX_CHARS))throw new Error("画像を保存用に変換できませんでした");
    return {full,thumb};
  }
  function chooseEnclosedPhoto(itemId,positionId){
    const item=enclosedItems.find(entry=>entry.id===itemId);
    if(!item||enclosedBusy)return;
    const input=document.createElement("input");
    input.type="file";
    input.accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp";
    input.onchange=async()=>{
      const file=input.files?.[0];
      if(!file)return;
      enclosedBusy=true;
      showActionToast("写真を保存しています…");
      try{
        const images=await prepareEnclosedImages(file);
        const next={...item,thumbs:{...item.thumbs,[positionId]:images.thumb},sizes:{...item.sizes,[positionId]:images.full.length},updatedAt:new Date().toISOString()};
        await enclosedTransaction("readwrite",(items,photos)=>{
          photos.put({key:enclosedPhotoKey(item.id,positionId),itemId:item.id,positionId,dataUrl:images.full,updatedAt:next.updatedAt});
          items.put(next);
        });
        Object.assign(item,next);
        markEnclosedChanged();
        refreshEnclosedCard(item.id);
        updateEnclosedSummary();
        const viewerOpen=!$("enclosedViewSheetOverlay").classList.contains("hidden");
        if(viewerOpen&&enclosedViewing&&enclosedViewing.id===item.id&&enclosedViewing.positionId===positionId)openEnclosedViewer(item.id,positionId);
        showActionToast("写真を保存しました");
      }catch(error){
        $("actionToast").classList.add("hidden");
        alert(`写真を保存できませんでした：${error.message}`);
      }finally{
        enclosedBusy=false;
      }
    };
    input.click();
  }

  // ---------- 一覧 ----------
  function enclosedMemberOptions(selected,allLabel){
    const option=m=>`<option value="${esc(m.id)}" ${selected===m.id?"selected":""}>${esc(m.emoji)} ${esc(m.name)}</option>`;
    const active=rankedMembers(MEMBERS.filter(m=>!isGraduated(m))).map(option).join("");
    const graduated=rankedMembers(MEMBERS.filter(isGraduated)).map(option).join("");
    return `${allLabel?`<option value="">${allLabel}</option>`:""}<optgroup label="現役メンバー">${active}</optgroup><optgroup label="卒業メンバー">${graduated}</optgroup>`;
  }
  function enclosedVisibleItems(){
    const query=normalizeText(enclosedFilter.search);
    return enclosedItems.filter(item=>{
      if(enclosedFilter.memberId&&item.memberId!==enclosedFilter.memberId)return false;
      if(!query)return true;
      const member=MEMBERS.find(m=>m.id===item.memberId);
      return normalizeText(`${item.title} ${item.note} ${member?member.name:""}`).includes(query);
    });
  }
  function enclosedPhotoCount(items=enclosedItems){
    return items.reduce((sum,item)=>sum+Object.keys(item.thumbs).length,0);
  }
  function enclosedBytes(){
    // 文字として保存しているため、実際の画像の大きさはおよそ4分の3
    return enclosedItems.reduce((sum,item)=>sum+Object.values(item.sizes).reduce((a,b)=>a+b,0)+Object.values(item.thumbs).reduce((a,b)=>a+b.length,0),0)*0.75;
  }
  // Ver1.01.06：入力された文字（作品名・メモ）は、HTMLとして解釈されない textContent で入れる。
  // 以前もタグは無害化していたが、文字列をHTMLへ流し込む書き方自体をやめて、仕組みとして安全にした
  function createEnclosedCard(item){
    const member=MEMBERS.find(m=>m.id===item.memberId)||null;
    const card=document.createElement("article");
    card.className="enclosed-card";
    card.dataset.enclosedId=item.id;
    applyMemberVars(card,member);

    const head=document.createElement("div");
    head.className="enclosed-card-head";
    const text=document.createElement("div");
    const title=document.createElement("b");
    title.textContent=item.title;
    const sub=document.createElement("span");
    sub.textContent=`${member?`${member.emoji} ${member.name}`:""}${item.note?`｜${item.note}`:""}`;
    text.append(title,sub);
    const edit=document.createElement("button");
    edit.type="button";
    edit.className="enclosed-edit-button";
    edit.dataset.enclosedEdit="1";
    edit.textContent="編集";
    head.append(text,edit);

    const slots=document.createElement("div");
    slots.className="enclosed-slots";
    enclosedSlots(item).forEach(position=>{
      const thumb=item.thumbs[position.id];
      const slot=document.createElement("button");
      slot.type="button";
      slot.className=thumb?"enclosed-slot filled":"enclosed-slot";
      slot.dataset.enclosedSlot=position.id;
      slot.setAttribute("aria-label",`${position.name}の写真を${thumb?"表示":"追加"}`);
      if(thumb){
        const image=document.createElement("img");
        image.alt="";
        image.loading="lazy";
        image.decoding="async";
        image.src=thumb;
        slot.appendChild(image);
      }else{
        const empty=document.createElement("span");
        empty.className="enclosed-slot-empty";
        const plus=document.createElement("b");
        plus.textContent="＋";
        const hint=document.createElement("small");
        hint.textContent="写真を追加";
        empty.append(plus,hint);
        slot.appendChild(empty);
      }
      const label=document.createElement("i");
      label.textContent=position.name;
      slot.appendChild(label);
      slots.appendChild(slot);
    });
    card.append(head,slots);
    return card;
  }
  function refreshEnclosedCard(id){
    const card=[...document.querySelectorAll("#enclosedList [data-enclosed-id]")].find(node=>node.dataset.enclosedId===id);
    const item=enclosedItems.find(entry=>entry.id===id);
    if(!card||!item)return;
    card.replaceWith(createEnclosedCard(item));
  }
  function updateEnclosedSummary(){
    const count=$("enclosedItemCount"),photos=$("enclosedPhotoCount"),size=$("enclosedSizeLabel"),status=$("enclosedBackupStatus");
    if(count)count.textContent=enclosedItems.length;
    if(photos)photos.textContent=enclosedPhotoCount();
    if(size)size.textContent=formatImageBytes(Math.round(enclosedBytes()));
    if(status){
      let exported="",changed="";
      try{exported=localStorage.getItem(ENCLOSED_EXPORT_KEY)||"";changed=localStorage.getItem(ENCLOSED_CHANGE_KEY)||""}catch(error){}
      if(!enclosedItems.length)status.textContent="記録を追加したら、写真つきバックアップを保存しておくと安心です。";
      else if(!exported)status.textContent="⚠️ 写真つきバックアップをまだ保存していません。機種変更やブラウザのデータ削除で写真が消えることがあります。";
      else if(changed&&changed>exported)status.textContent=`⚠️ 前回の保存（${formatBackupDate(new Date(exported))}）のあとに変更があります。`;
      else status.textContent=`前回の保存：${formatBackupDate(new Date(exported))}`;
    }
  }
  function renderEnclosedList(){
    const list=$("enclosedList");
    if(!list)return;
    const items=enclosedVisibleItems();
    if(!enclosedItems.length){
      list.innerHTML=`<div class="empty-state"><span>📷</span><h3>まだ記録がありません</h3><p>「＋ 記録を追加」から、メンバーと何の生写真か、枠の分け方を入れてください。写真はそのあと、枠をタップして入れられます。</p></div>`;
    }else if(!items.length){
      list.innerHTML=`<div class="empty-state"><span>🔍</span><h3>該当する記録がありません</h3><p>検索語またはメンバーを変更してください。</p></div>`;
    }else{
      const fragment=document.createDocumentFragment();
      items.forEach(item=>fragment.appendChild(createEnclosedCard(item)));
      list.textContent="";
      list.appendChild(fragment);
    }
    const label=$("enclosedListCount");
    if(label)label.textContent=enclosedItems.length&&items.length!==enclosedItems.length?`${items.length}件を表示中（全${enclosedItems.length}件）`:"";
  }
  function renderEnclosed(){
    const page=$("enclosedPage");
    if(!page)return;
    if(!enclosedReady){
      page.innerHTML=`<div class="page-head"><h2>📷 封入生写真</h2><p>端末内の保存領域を読み込んでいます</p></div><div class="panel image-loading-panel">読み込み中…</div>`;
      loadEnclosedItems().then(()=>{if(state.page==="enclosed")renderEnclosed()});
      return;
    }
    if(enclosedLoadError){
      page.innerHTML=`<div class="page-head"><h2>📷 封入生写真</h2><p>CDの封入などを写真で記録できます</p></div><div class="panel image-storage-error"><b>写真の保存機能を利用できません</b><p>${esc(enclosedLoadError)}</p></div>`;
      return;
    }
    page.innerHTML=`
      <div class="page-head"><h2>📷 封入生写真</h2><p>CDの封入など、一覧に無い生写真を写真で記録できます。枠は「ヨリ・チュウ・ヒキ」「A・B・C…」「1・2・3…」から選べます</p></div>
      <div class="backup-summary enclosed-summary">
        <div><b id="enclosedItemCount">0</b><span>記録</span></div>
        <div><b id="enclosedPhotoCount">0</b><span>写真</span></div>
        <div><b id="enclosedSizeLabel">0 B</b><span>端末内使用量</span></div>
      </div>
      <button type="button" id="enclosedAddButton" class="primary-action enclosed-add-button">＋ 記録を追加</button>
      <div class="mode-filter-grid enclosed-filter-grid">
        <div class="searchbox"><span>🔍</span><input id="enclosedSearchInput" type="search" placeholder="作品名・メモ・メンバーで検索"></div>
        <select id="enclosedMemberFilter" aria-label="メンバーで絞り込み">${enclosedMemberOptions(enclosedFilter.memberId,"全メンバー")}</select>
      </div>
      <p id="enclosedListCount" class="enclosed-list-count"></p>
      <div id="enclosedList" class="enclosed-list"></div>
      <div class="panel backup-panel enclosed-backup-panel">
        <div class="backup-icon">💾</div>
        <h3>写真つきバックアップ</h3>
        <p>封入生写真の記録と写真を、1つのファイルに保存します。所持枚数などの通常のバックアップとは別のファイルです。</p>
        <p id="enclosedBackupStatus" class="enclosed-backup-status"></p>
        <button type="button" id="enclosedExportButton" class="primary-action">写真つきバックアップを保存</button>
        <input id="enclosedImportInput" class="file-input" type="file" accept=".json,application/json">
        <label for="enclosedImportInput" class="secondary-action">バックアップから読み込む</label>
        <div class="backup-warning">読み込みは「追加」です。同じ記録は上書きし、それ以外は今の記録に足します。ファイルには写真が入るので、SNSや公開の場所へ置かないでください。</div>
        <button type="button" id="enclosedDeleteAllButton" class="text-danger-button">封入生写真の記録をすべて削除</button>
      </div>
      <p class="local-image-note">写真はこの端末のブラウザ内だけに保存され、外部へ送信されません。生写真の画像の権利は各権利者にあります。個人で楽しむ範囲で利用してください。</p>
      <div class="settings-page-bottom-space" aria-hidden="true"></div>`;
    $("enclosedSearchInput").value=enclosedFilter.search;
    renderEnclosedList();
    updateEnclosedSummary();
    $("enclosedAddButton").onclick=()=>openEnclosedEdit("");
    bindDeferredSearch($("enclosedSearchInput"),value=>{enclosedFilter.search=value;renderEnclosedList()});
    $("enclosedMemberFilter").onchange=event=>{enclosedFilter.memberId=event.target.value;renderEnclosedList()};
    // 一覧は作り直すことがあるので、ボタンごとではなく一覧全体でタップを受ける
    $("enclosedList").onclick=event=>{
      const card=event.target.closest("[data-enclosed-id]");
      if(!card)return;
      const id=card.dataset.enclosedId;
      if(event.target.closest("[data-enclosed-edit]")){openEnclosedEdit(id);return}
      const slot=event.target.closest("[data-enclosed-slot]");
      if(!slot)return;
      const item=enclosedItems.find(entry=>entry.id===id);
      if(!item)return;
      if(item.thumbs[slot.dataset.enclosedSlot])openEnclosedViewer(id,slot.dataset.enclosedSlot);
      else chooseEnclosedPhoto(id,slot.dataset.enclosedSlot);
    };
    $("enclosedExportButton").onclick=exportEnclosedBackup;
    $("enclosedImportInput").onchange=event=>{const file=event.target.files?.[0];event.target.value="";importEnclosedBackup(file)};
    $("enclosedDeleteAllButton").onclick=deleteAllEnclosed;
  }

  // ---------- 追加・編集 ----------
  function openEnclosedEdit(id){
    const item=id?enclosedItems.find(entry=>entry.id===id):null;
    enclosedEditingId=item?item.id:"";
    const favorite=Object.keys(state.oshis).find(memberId=>state.oshis[memberId]==="favorite");
    const memberId=item?item.memberId:(enclosedFilter.memberId||favorite||rankedMembers(MEMBERS.filter(m=>!isGraduated(m)))[0]?.id||MEMBERS[0].id);
    $("enclosedEditTitle").textContent=item?"記録を編集":"封入生写真を追加";
    $("enclosedMemberInput").innerHTML=enclosedMemberOptions(memberId,"");
    $("enclosedTitleInput").value=item?item.title:"";
    $("enclosedNoteInput").value=item?item.note:"";
    let layout=item?item.layout:null;
    if(!layout){
      // 新しく作る時は、前回選んだ分け方を最初から選んでおく
      try{layout=JSON.parse(localStorage.getItem(ENCLOSED_LAYOUT_KEY)||"null")}catch(error){layout=null}
    }
    layout=normalizeEnclosedLayout(layout);
    $("enclosedLayoutType").value=layout.type;
    $("enclosedLayoutCount").innerHTML=Array.from({length:ENCLOSED_MAX_SLOTS},(_,index)=>`<option value="${num(index+1)}">${num(index+1)}種</option>`).join("");
    $("enclosedLayoutCount").value=String(layout.type==="ycf"?5:layout.count);
    syncEnclosedLayoutInputs();
    const titleList=$("enclosedTitleList");
    titleList.textContent="";
    [...new Set(enclosedItems.map(entry=>entry.title))].slice(0,60).forEach(title=>{
      const option=document.createElement("option");
      option.value=title;
      titleList.appendChild(option);
    });
    $("deleteEnclosedButton").classList.toggle("hidden",!item);
    openUtilitySheet("enclosedEditSheetOverlay");
  }
  function syncEnclosedLayoutInputs(){
    const type=$("enclosedLayoutType").value;
    const layout=normalizeEnclosedLayout({type,count:$("enclosedLayoutCount").value});
    $("enclosedLayoutCountField").classList.toggle("hidden",type==="ycf"); // ヨリ・チュウ・ヒキは3種で決まっているので、数は選ばない
    $("enclosedLayoutPreview").textContent=`枠：${enclosedLayoutLabel(layout)}`;
  }
  async function saveEnclosedEdit(){
    const title=enclosedText($("enclosedTitleInput").value,80);
    const memberId=$("enclosedMemberInput").value;
    if(!title){alert("何の生写真か（イベント・作品名）を入力してください。");$("enclosedTitleInput").focus();return}
    if(!MEMBERS.some(member=>member.id===memberId)){alert("メンバーを選択してください。");return}
    const now=new Date().toISOString();
    const existing=enclosedEditingId?enclosedItems.find(entry=>entry.id===enclosedEditingId):null;
    if(!existing&&enclosedItems.length>=ENCLOSED_MAX_ITEMS){alert(`記録は${ENCLOSED_MAX_ITEMS}件までです。`);return}
    const layout=normalizeEnclosedLayout({type:$("enclosedLayoutType").value,count:$("enclosedLayoutCount").value});
    const note=enclosedText($("enclosedNoteInput").value,200);
    // 分け方や数を変えた時、入れてある写真は「同じ順番の枠」へ引き継ぐ。枠が足りなくなる分だけ削除になる
    const thumbs={},sizes={},moves=[],removed=[];
    if(existing){
      const sameType=existing.layout.type===layout.type;
      const newSlots=enclosedSlotsFor(layout);
      enclosedSlots(existing).forEach((slot,index)=>{
        if(!existing.thumbs[slot.id])return;
        const target=sameType?newSlots.find(entry=>entry.id===slot.id):newSlots[index];
        if(!target){removed.push(slot);return}
        thumbs[target.id]=existing.thumbs[slot.id];
        sizes[target.id]=existing.sizes[slot.id]||0;
        if(target.id!==slot.id)moves.push([slot.id,target.id]);
      });
      if(removed.length&&!confirm(`種類の数が減るため、${removed.map(slot=>slot.name).join("・")}の写真${removed.length}枚が削除されます。\n続けますか？`))return;
    }
    const next=existing
      ?{...existing,memberId,title,note,layout,thumbs,sizes,updatedAt:now}
      :{id:newEnclosedId(),memberId,title,note,createdAt:now,updatedAt:now,layout,thumbs:{},sizes:{}};
    try{
      PhotoGroups.assertOwns(GROUP,next.memberId);
      await enclosedTransaction("readwrite",(items,photos)=>{
        moves.forEach(([from,to])=>{
          const request=photos.get(enclosedPhotoKey(next.id,from));
          request.onsuccess=()=>{
            if(request.result)photos.put({...request.result,key:enclosedPhotoKey(next.id,to),positionId:to});
            photos.delete(enclosedPhotoKey(next.id,from));
          };
        });
        removed.forEach(slot=>photos.delete(enclosedPhotoKey(next.id,slot.id)));
        items.put(next);
      });
      if(!existing){try{localStorage.setItem(ENCLOSED_LAYOUT_KEY,JSON.stringify(layout))}catch(error){}} // 次に追加する時の初期値として覚えておく
      if(existing)Object.assign(existing,next);else enclosedItems.unshift(next);
      sortEnclosedItems();
      markEnclosedChanged();
      closeUtilitySheet("enclosedEditSheetOverlay");
      renderEnclosedList();
      updateEnclosedSummary();
      showActionToast(existing?"記録を更新しました":"記録を追加しました。枠をタップして写真を入れてください");
    }catch(error){
      alert(`保存できませんでした：${error.message}`);
    }
  }
  async function deleteEnclosedItem(id){
    const item=enclosedItems.find(entry=>entry.id===id);
    if(!item)return;
    const photoCount=Object.keys(item.thumbs).length;
    if(!confirm(`「${item.title}」の記録${photoCount?`と写真${photoCount}枚`:""}を、この端末から削除しますか？`))return;
    try{
      await enclosedTransaction("readwrite",(items,photos)=>{
        items.delete(item.id);
        allEnclosedSlotIds().forEach(slotId=>photos.delete(enclosedPhotoKey(item.id,slotId)));
      });
      enclosedItems=enclosedItems.filter(entry=>entry.id!==item.id);
      markEnclosedChanged();
      closeUtilitySheet("enclosedEditSheetOverlay");
      renderEnclosedList();
      updateEnclosedSummary();
      showActionToast("記録を削除しました");
    }catch(error){
      alert(`削除できませんでした：${error.message}`);
    }
  }

  // ---------- 拡大表示 ----------
  async function openEnclosedViewer(id,positionId){
    const item=enclosedItems.find(entry=>entry.id===id);
    const position=item?enclosedSlots(item).find(entry=>entry.id===positionId):null;
    if(!item||!position||!item.thumbs[positionId])return;
    const member=MEMBERS.find(m=>m.id===item.memberId);
    enclosedViewing={id,positionId};
    $("enclosedViewTitle").textContent=`${position.name}｜${item.title}`;
    $("enclosedViewSub").textContent=`${member?`${member.emoji} ${member.name}`:""}${item.note?`｜${item.note}`:""}`;
    const image=$("enclosedViewImage");
    image.src=item.thumbs[positionId]; // 大きい画像を読み込むまで、小さい画像を出しておく
    openUtilitySheet("enclosedViewSheetOverlay");
    try{
      const record=await enclosedTransaction("readonly",(items,photos)=>photos.get(enclosedPhotoKey(id,positionId)));
      const stillOpen=enclosedViewing&&enclosedViewing.id===id&&enclosedViewing.positionId===positionId;
      if(stillOpen&&record&&validEnclosedImage(record.dataUrl,ENCLOSED_FULL_MAX_CHARS))image.src=record.dataUrl;
    }catch(error){
      console.warn("拡大用の写真を読み込めませんでした",error);
    }
  }
  function closeEnclosedViewer(){
    closeUtilitySheet("enclosedViewSheetOverlay");
    enclosedViewing=null;
    const image=$("enclosedViewImage");
    if(image)image.removeAttribute("src");
  }
  async function removeEnclosedPhoto(){
    if(!enclosedViewing)return;
    const {id,positionId}=enclosedViewing;
    const item=enclosedItems.find(entry=>entry.id===id);
    const position=item?enclosedSlots(item).find(entry=>entry.id===positionId):null;
    if(!item||!position)return;
    if(!confirm(`${position.name}の写真をこの端末から削除しますか？`))return;
    const next={...item,thumbs:{...item.thumbs},sizes:{...item.sizes},updatedAt:new Date().toISOString()};
    delete next.thumbs[positionId];delete next.sizes[positionId];
    try{
      await enclosedTransaction("readwrite",(items,photos)=>{
        photos.delete(enclosedPhotoKey(id,positionId));
        items.put(next);
      });
      item.thumbs=next.thumbs;item.sizes=next.sizes;item.updatedAt=next.updatedAt;
      markEnclosedChanged();
      closeEnclosedViewer();
      refreshEnclosedCard(id);
      updateEnclosedSummary();
      showActionToast("写真を削除しました");
    }catch(error){
      alert(`削除できませんでした：${error.message}`);
    }
  }

  // ---------- 写真つきバックアップ ----------
  // Ver1.02.00：＝LOVE のファイルは今までと同じ形式1。ほかのグループは形式2にしてグループを書く（1.01.17 以前は読み込みを断る）
  function photoFileHead(app){
    const head={app,backupVersion:1,exportedAt:new Date().toISOString(),sourceVersion:APP_CONFIG.version};
    return GROUP===PhotoGroups.DEFAULT_ID?head:{...head,backupVersion:2,group:GROUP};
  }
  function photoFilePrefix(kind){return GROUP===PhotoGroups.DEFAULT_ID?`equal-love-${kind}`:`photo-manager-${kind}-${GROUP}`}
  // 開いているグループのファイルだけを読む。違う時は、どのグループの画面で読めばよいかを伝える
  function checkPhotoFileGroup(payload){
    const version=Number(payload.backupVersion);
    const owner=version===1&&payload.group===undefined?PhotoGroups.DEFAULT_ID:version===2&&PhotoGroups.has(payload.group)&&payload.group!==PhotoGroups.DEFAULT_ID?payload.group:"";
    if(!owner)throw new Error("対応していないバックアップの形式です");
    if(owner!==GROUP)throw new Error(`これは${groupName(owner)}のファイルです。${groupName(owner)}の画面で読み込んでください`);
  }
  async function exportEnclosedBackup(){
    if(!enclosedItems.length){showActionToast("保存する記録がありません");return}
    if(enclosedBusy)return;
    enclosedBusy=true;
    const button=$("enclosedExportButton");
    const label=button?button.textContent:"";
    if(button){button.disabled=true;button.textContent="写真をまとめています…"}
    try{
      const head=photoFileHead("equal-love-photo-manager-enclosed");
      // 1件ずつ文字にして順番に足していく（全部を一度に大きな文字列にしないため、メモリを使いすぎない）
      const parts=[JSON.stringify(head).slice(0,-1)+',"items":['];
      for(let index=0;index<enclosedItems.length;index++){
        const item=enclosedItems[index];
        const photos={};
        for(const position of enclosedSlots(item)){
          if(!item.thumbs[position.id])continue;
          const record=await enclosedTransaction("readonly",(items,store)=>store.get(enclosedPhotoKey(item.id,position.id)));
          if(record&&validEnclosedImage(record.dataUrl,ENCLOSED_FULL_MAX_CHARS))photos[position.id]={thumb:item.thumbs[position.id],full:record.dataUrl};
        }
        parts.push((index?",":"")+JSON.stringify({id:item.id,memberId:item.memberId,title:item.title,note:item.note,createdAt:item.createdAt,updatedAt:item.updatedAt,layout:item.layout,photos}));
      }
      parts.push("]}");
      const blob=new Blob(parts,{type:"application/json"});
      const url=URL.createObjectURL(blob);
      const link=document.createElement("a");
      const d=new Date(),pad=n=>String(n).padStart(2,"0");
      link.href=url;
      link.download=`${photoFilePrefix("enclosed-backup")}-${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),4000);
      try{localStorage.setItem(ENCLOSED_EXPORT_KEY,new Date().toISOString())}catch(error){}
      updateEnclosedSummary();
      showActionToast(`記録${enclosedItems.length}件・写真${enclosedPhotoCount()}枚を保存しました`);
    }catch(error){
      alert(`バックアップを保存できませんでした：${error.message}`);
    }finally{
      enclosedBusy=false;
      if(button){button.disabled=false;button.textContent=label}
    }
  }
  // 読み込むファイルを確かめて、使える形に直す。おかしな所があれば理由を付けて中止する
  function validateEnclosedBackup(payload){
    if(!validObject(payload)||payload.app!=="equal-love-photo-manager-enclosed")throw new Error("封入生写真のバックアップではありません");
    checkPhotoFileGroup(payload);
    if(!Array.isArray(payload.items))throw new Error("記録が見つかりません");
    if(payload.items.length>ENCLOSED_MAX_ITEMS)throw new Error("記録の件数が多すぎます");
    const seen=new Set();
    const items=[];
    let skipped=0,photoCount=0;
    payload.items.forEach(raw=>{
      if(!validObject(raw)){skipped++;return}
      const item=normalizeEnclosedItem({...raw,thumbs:{},sizes:{}});
      if(!item||seen.has(item.id)){skipped++;return}
      seen.add(item.id);
      const fulls={};
      if(validObject(raw.photos)){
        enclosedSlots(item).map(position=>position.id).forEach(positionId=>{
          const photo=raw.photos[positionId];
          if(photo===undefined)return;
          if(!validObject(photo)||!validEnclosedImage(photo.thumb,ENCLOSED_THUMB_MAX_CHARS)||!validEnclosedImage(photo.full,ENCLOSED_FULL_MAX_CHARS)){
            throw new Error(`「${item.title}」の写真データが正しくありません`);
          }
          item.thumbs[positionId]=photo.thumb;
          item.sizes[positionId]=photo.full.length;
          fulls[positionId]=photo.full;
          photoCount++;
        });
      }
      items.push({item,fulls});
    });
    return {items,skipped,photoCount,exportedAt:validDateString(payload.exportedAt)?new Date(payload.exportedAt):null};
  }
  async function importEnclosedBackup(file){
    if(!file||enclosedBusy)return;
    if(file.size<=0||file.size>ENCLOSED_BACKUP_MAX_BYTES){alert("読み込みを中止しました：ファイルが空か、大きすぎます。");return}
    if(!String(file.name||"").toLowerCase().endsWith(".json")){alert("読み込みを中止しました：JSONファイルを選択してください。");return}
    enclosedBusy=true;
    showActionToast("バックアップを確認しています…");
    try{
      if(file.size>50*1024*1024&&!confirm("大きなバックアップです。端末によっては読み込みに失敗する可能性があります。続けますか？"))return;
      const backup=validateEnclosedBackup(JSON.parse(await file.text()));
      if(!backup.items.length)throw new Error("読み込める記録がありません");
      for(const {item,fulls} of backup.items)for(const slot of Object.keys(fulls)){await verifyBackupImage(item.thumbs[slot],ENCLOSED_THUMB_MAX_CHARS);await verifyBackupImage(fulls[slot],ENCLOSED_FULL_MAX_CHARS);}
      const existingIds=new Set(enclosedItems.map(item=>item.id));
      const overwrite=backup.items.filter(entry=>existingIds.has(entry.item.id)).length;
      const added=backup.items.length-overwrite;
      if(enclosedItems.length+added>ENCLOSED_MAX_ITEMS)throw new Error(`記録は${ENCLOSED_MAX_ITEMS}件までです`);
      const summary=`${backup.exportedAt?`作成日時：${formatBackupDate(backup.exportedAt)}\n`:""}記録 ${backup.items.length}件・写真 ${backup.photoCount}枚\n（新しく追加 ${added}件／上書き ${overwrite}件）${backup.skipped?`\n形式が合わない${backup.skipped}件は読み込みません`:""}`;
      if(!confirm(`封入生写真のバックアップを読み込みます。\n\n${summary}\n\n読み込みますか？`))return;
      PhotoGroups.assertOwns(GROUP,...backup.items.map(({item})=>item.memberId));
      // 途中失敗で一部だけ復元されないよう、全件を同じトランザクションにまとめる。
      await enclosedTransaction("readwrite",(items,photos)=>{
          backup.items.forEach(({item,fulls})=>{
            items.put(item);
            allEnclosedSlotIds().forEach(slotId=>{
              const key=enclosedPhotoKey(item.id,slotId);
              if(fulls[slotId])photos.put({key,itemId:item.id,positionId:slotId,dataUrl:fulls[slotId],updatedAt:item.updatedAt});
              else photos.delete(key);
            });
          });
      });
      await loadEnclosedItems();
      try{localStorage.setItem(ENCLOSED_EXPORT_KEY,new Date().toISOString());localStorage.setItem(ENCLOSED_CHANGE_KEY,"")}catch(error){}
      renderEnclosedList();
      updateEnclosedSummary();
      showActionToast(`記録${backup.items.length}件・写真${backup.photoCount}枚を読み込みました`);
    }catch(error){
      alert(`読み込みを中止しました：${error instanceof SyntaxError?"ファイルの中身を読めませんでした（壊れている可能性があります）":error.message}`);
    }finally{
      enclosedBusy=false;
    }
  }
  async function deleteAllEnclosed(){
    if(!enclosedItems.length){showActionToast("削除する記録がありません");return}
    if(!confirm(`${groupName(GROUP)}の封入生写真の記録${enclosedItems.length}件と写真${enclosedPhotoCount()}枚を、この端末からすべて削除します。\n所持枚数などのデータは削除されません。\n\n続けますか？`))return;
    if(prompt("最終確認です。\n削除する場合は「全削除」と入力してください。")!=="全削除"){showActionToast("入力が一致しなかったため、削除を中止しました");return}
    try{
      await enclosedTransaction("readwrite",(items,photos)=>{items.clear();photos.clear()});
      enclosedItems=[];
      try{localStorage.removeItem(ENCLOSED_EXPORT_KEY);localStorage.removeItem(ENCLOSED_CHANGE_KEY)}catch(error){}
      renderEnclosedList();
      updateEnclosedSummary();
      showActionToast("封入生写真の記録をすべて削除しました");
    }catch(error){
      alert(`削除できませんでした：${error.message}`);
    }
  }
  function setupEnclosedSheets(){
    if(!$("enclosedEditSheetOverlay")||!$("enclosedViewSheetOverlay"))return;
    $("closeEnclosedEditButton").onclick=()=>closeUtilitySheet("enclosedEditSheetOverlay");
    $("cancelEnclosedEditButton").onclick=()=>closeUtilitySheet("enclosedEditSheetOverlay");
    $("saveEnclosedEditButton").onclick=saveEnclosedEdit;
    $("enclosedLayoutType").onchange=syncEnclosedLayoutInputs;
    $("enclosedLayoutCount").onchange=syncEnclosedLayoutInputs;
    $("deleteEnclosedButton").onclick=()=>deleteEnclosedItem(enclosedEditingId);
    $("enclosedEditSheetOverlay").onclick=event=>{if(event.target===$("enclosedEditSheetOverlay"))closeUtilitySheet("enclosedEditSheetOverlay")};
    $("closeEnclosedViewButton").onclick=closeEnclosedViewer;
    $("removeEnclosedPhotoButton").onclick=removeEnclosedPhoto;
    $("replaceEnclosedPhotoButton").onclick=()=>{if(enclosedViewing)chooseEnclosedPhoto(enclosedViewing.id,enclosedViewing.positionId)};
    $("enclosedViewSheetOverlay").onclick=event=>{if(event.target===$("enclosedViewSheetOverlay"))closeEnclosedViewer()};
    setupUtilitySheetSwipe("enclosedEditSheetOverlay");
    setupUtilitySheetSwipe("enclosedViewSheetOverlay");
  }

  function createMemberButton(m){
    const b=document.createElement("button");
    const rank=oshiRank(m.id),hasImage=!!memberImageRecord(m.id);
    b.className=`member-card pattern-a${isGraduated(m)?" graduated":""}${rank?` oshi-card rank-${rank}`:""}${hasImage?" has-custom-image":""}${m.soft3?" triple-member-color":m.soft2?" dual-member-color":" single-member-color"}`;
    b.style.background=memberBackground(m);
    b.style.setProperty("--card-accent",m.accent);
    b.style.setProperty("--card-accent-2",memberAccent2(m));
    b.style.setProperty("--card-accent-3",memberAccent3(m));
    b.style.setProperty("--card-soft",memberSoft(m));
    b.style.setProperty("--card-soft-2",memberSoft2(m));
    b.style.setProperty("--card-soft-3",memberSoft3(m));
    applyMemberVars(b,m);
    b.style.borderColor=`color-mix(in srgb,${m.accent} 48%,var(--card))`;
    const memberStats=statsFor([m]);
    b.innerHTML=`${memberCardPhotoMarkup(m)}<div class="member-card-info-panel"><span class="name"><span class="name-emoji" aria-hidden="true">${esc(m.emoji)}</span><span>${esc(m.name)}</span></span><span class="member-card-meta"><span>所持 ${memberTotal(m.id)}枚</span><i></i><span>コンプ率 ${num(memberStats.rate)}%</span></span></div>`;
    b.onclick=()=>openMember(m.id);
    return b;
  }
  // メンバーの画像つきのカード。グループのホームと、「メンバーを選ぶ」の画面で同じものを使う
  function fillMemberCards(active,graduated){
    active.replaceChildren(...rankedMembers(MEMBERS.filter(m=>!isGraduated(m))).map(createMemberButton));
    graduated.replaceChildren(...rankedMembers(MEMBERS.filter(isGraduated)).map(createMemberButton));
  }
  function renderSelectorMembers(){fillMemberCards($("memberGrid"),$("graduatedMemberGrid"))}
  function renderHomeMembers(){
    renderHomeSummary();
    if(!$("memberSelectorOverlay").classList.contains("hidden"))renderSelectorMembers(); // 閉じている間は、描かずに済ませる
  }
  // ===== Ver1.03.00：PCの左の列に、メンバーを名前と数字だけで並べる（押すと一覧へ） =====
  function memberPill(m){
    const stats=statsFor([m]);
    const button=document.createElement("button");
    button.type="button";
    button.className="member-pill";
    button.dataset.member=m.id;
    const mark=document.createElement("span");
    mark.className="member-pill-mark";
    mark.style.background=memberBackground(m);
    setEmoji(mark,m.emoji);
    const text=document.createElement("span");
    text.className="member-pill-text";
    text.append(shortcutTextNode("b",m.name),document.createElement("small"));
    button.append(mark,text);
    fillPillCount(button,m,stats);
    return button;
  }
  function fillPillCount(button,m,stats){
    button.querySelector("small").textContent=`${isGraduated(m)?"卒業・":""}${stats.rate}%・${stats.total}枚`;
    button.setAttribute("aria-label",`${m.name}の一覧を開く（コンプ率${stats.rate}%、所持${stats.total}枚）`);
  }
  // PC の左の列の数字だけを、今の記録に合わせる（列は作り直さない）
  function refreshSidebarCounts(){
    if(!wideScreen.matches)return;
    for(const button of /** @type {NodeListOf<HTMLElement>} */($("memberSidebar").querySelectorAll("[data-member]"))){
      const m=MEMBERS.find(member=>member.id===button.dataset.member);
      if(m)fillPillCount(button,m,statsFor([m]));
    }
  }
  function orderedMembers(){return [...rankedMembers(MEMBERS.filter(m=>!isGraduated(m))),...rankedMembers(MEMBERS.filter(isGraduated))]}
  function renderHomeSummary(){
    renderHomeShortcuts();
    fillMemberCards($("homeMemberList"),$("homeGraduatedList"));
    document.querySelectorAll("#homeMemberList>button,#homeGraduatedList>button").forEach(button=>button.addEventListener("click",()=>{pendingMemberDestination="collection"},true));
    $("homeGraduatedSection").hidden=!$("homeGraduatedList").childElementCount;
  }
  const wideScreen=window.matchMedia("(min-width: 1000px)");
  function updateSidebar(){
    const side=$("memberSidebar");
    if(!wideScreen.matches){if(side.childElementCount)side.replaceChildren();return}
    const focused=side.contains(document.activeElement)?document.activeElement.getAttribute("data-member"):"";
    side.replaceChildren(shortcutTextNode("b",PhotoGroups.get(GROUP).name),...orderedMembers().map(m=>{
      const b=memberPill(m);
      if(state.mode==="member"&&state.memberId===m.id)b.setAttribute("aria-current","true");
      b.onclick=()=>{pendingMemberDestination=state.page==="quick"?"quick":"collection";openMember(m.id)};
      return b;
    }));
    if(focused)[.../** @type {NodeListOf<HTMLElement>} */(side.querySelectorAll("[data-member]"))].find(b=>b.dataset.member===focused)?.focus(); // キーボードで選んだ時に、場所を失わない
  }
  wideScreen.addEventListener("change",()=>{if(!$("managerScreen").classList.contains("hidden"))updateSidebar()});
  // ===== Ver1.01.07：TOPから推しメンバーの一覧・未所持へ1タップで行ける近道 =====
  function shortcutMembers(){
    const weight=m=>(OSHI_RANKS[oshiRank(m.id)]||{}).weight||0;
    return MEMBERS.filter(m=>isOshi(m.id))
      .sort((a,b)=>weight(b)-weight(a)||(a.kana||a.name).localeCompare(b.kana||b.name,"ja"))
      .slice(0,3);
  }
  function shortcutTextNode(tag,text){
    const node=document.createElement(tag);
    node.textContent=text;
    return node;
  }
  function renderHomeShortcuts(){
    const box=$("homeShortcuts");
    if(!box)return;
    box.textContent="";
    box.classList.remove("hidden");
    const members=shortcutMembers();
    if(!members.length){
      const hint=document.createElement("button");
      hint.type="button";
      hint.className="home-shortcut-hint";
      hint.textContent="👑 推しを設定すると、ここから1タップで一覧を開けます ›";
      hint.onclick=()=>showPage("oshi");
      box.appendChild(hint);
      return;
    }
    members.forEach(m=>{
      const rank=OSHI_RANKS[oshiRank(m.id)],stats=statsFor([m]);
      const card=document.createElement("div");
      card.className="home-shortcut";
      applyMemberVars(card,m);

      const open=document.createElement("button");
      open.type="button";
      open.className="home-shortcut-main";
      const avatar=document.createElement("span");
      const record=memberImageRecord(m.id),url=memberImageUrl(m.id);
      if(record&&url){
        avatar.className="home-shortcut-avatar has-photo";
        const image=document.createElement("img");
        image.src=url;
        image.alt="";
        image.style.cssText=memberImageStyle(record);
        avatar.appendChild(image);
      }else{
        avatar.className="home-shortcut-avatar";
        setEmoji(avatar,m.emoji);
      }
      const text=document.createElement("span");
      text.className="home-shortcut-text";
      text.appendChild(shortcutTextNode("small",`${rank.icon} ${rank.label}`));
      text.appendChild(shortcutTextNode("b",m.name));
      text.appendChild(shortcutTextNode("i",`所持 ${stats.total}枚・コンプ率 ${stats.rate}%`));
      open.appendChild(avatar);
      open.appendChild(text);
      open.appendChild(shortcutTextNode("em","›"));
      open.setAttribute("aria-label",`${m.name}の一覧を開く`);
      open.onclick=()=>{pendingMemberDestination="collection";openMember(m.id)};
      card.appendChild(open);
      box.appendChild(card);
    });
  }
  theme(null); // グループの色にする
  markNav("home");
  renderHomeMembers();
  loadMemberImages();
  $("openSettingsButton").onclick=()=>openUtilitySheet("settingsSheetOverlay");
  $("closeSettingsSheetButton").onclick=()=>closeUtilitySheet("settingsSheetOverlay");
  $("closeImageAdjustSheetButton").onclick=closeImageAdjustSheet;
  $("cancelImageAdjustButton").onclick=closeImageAdjustSheet;
  $("resetImageAdjustButton").onclick=resetImageAdjust;
  $("saveImageAdjustButton").onclick=saveImageAdjust;
  ["imagePositionX","imagePositionY","imageZoom"].forEach(id=>$(id).oninput=updateImageAdjustPreview);
  $("imageAdjustSheetOverlay").onclick=e=>{if(e.target===$("imageAdjustSheetOverlay"))closeImageAdjustSheet()};
  setupImageAdjustDrag();
  $("settingsSheetOverlay").onclick=e=>{if(e.target===$("settingsSheetOverlay"))closeUtilitySheet("settingsSheetOverlay")};
  document.querySelectorAll("[data-settings-page]").forEach(button=>button.onclick=()=>{
    const page=button.dataset.settingsPage;
    closeUtilitySheet("settingsSheetOverlay");
    showPage(page);
  });
  $("closeMemberSelectorButton").onclick=closeMemberSelector;
  $("allMembersDashboardButton").onclick=openAll;
  $("eventMatrixDashboardButton").onclick=openEventMatrix;
  $("quickMemberSwitchButton").onclick=()=>openMemberSelector(state.page==="quick"?"quick":"collection");
  $("memberSelectorOverlay").onclick=e=>{if(e.target===$("memberSelectorOverlay"))closeMemberSelector()};

  PhotoUi.setupSheetDrag($("memberSelectorOverlay"),$("memberSelectorOverlay").querySelector(".member-selector-sheet"),$("memberSelectorOverlay").querySelector(".member-selector-body"),closeMemberSelector);
  // =====================================================================
  // Ver1.01.10：生写真カードの新しい操作
  //   ・＋：数字がくるっと回り、そのメンバーのファンマークが飛ぶ
  //   ・3種そろった瞬間に COMPLETE のハンコ（ファンマーク入り）と紙吹雪
  //   ・操作のあと、画面の下に「取り消す」の帯を出す
  //   ・マスの − か長押しで1枚減らす（Ver1.01.13：直筆・欲しいは画面から外した）
  //   ・カードの上の部分をタップで裏返す（写真1枚・メモ・一括操作・公式サイト）。裏も同じ場所で表に戻る
  //   ・写真はこの端末の中（IndexedDB）だけに保存し、外部へは送らない
  // =====================================================================
  function motionReduced(){return !!(prefersReducedMotion&&prefersReducedMotion.matches)}
  function setKey(eventId,memberId){return `${eventId}__${memberId}`}
  function currentCollectionMember(){return state.mode==="member"?MEMBERS.find(x=>x.id===state.memberId)||null:null}
  function slotInfo(row){
    const card=row.closest(".event-card");
    if(!card)return null;
    // 全メンバー表示の中のマスは、行ごとにメンバーが違う
    const e=eventById(card.dataset.eventId),m=currentCollectionMember()||MEMBERS.find(x=>x.id===row.dataset.member)||null;
    if(!e||!m)return null;
    const p=eventPositions(e).find(item=>item.id===row.dataset.pos);
    return p?{e,m,p}:null;
  }
  // 取り消す時に、操作したマスがまだ画面にあればそこを、描き直されていれば同じマスを探して書き換える
  function findLiveRow(row,e,m,p){
    if(row&&row.isConnected)return row;
    const list=$("eventList");
    if(!list)return null;
    for(const card of list.querySelectorAll(".event-card")){
      if(card.dataset.eventId!==e.id)continue;
      const found=[...card.querySelectorAll("[data-pos]")].find(r=>r.dataset.pos===p.id&&r.dataset.member===m.id);
      if(found)return found;
    }
    return null;
  }
  function syncAfterUndo(row,e,m,p,delta,countChanged){
    const live=findLiveRow(row,e,m,p);
    if(live){refreshCollectionCell(live,e,m,p,countChanged,delta);return}
    updateSummary();
    if(countChanged)updateOwnershipChipCounts();
  }

  // ---------- 枚数の変更（取り消しの帯つき） ----------
  async function changeSlotCount(row,e,m,p,delta,button){
    const wasComplete=complete(e,m);
    const result=await adjustCount(e.id,m.id,p.id,delta);
    if(!result.ok)return;
    const {before,after,token,limited}=result.value;
    if(limited){showUndoSnack({main:`${p.name}は、これ以上増やせません`,sub:`登録できるのは1種につき${PhotoRules.MAX_INPUT_COUNT.toLocaleString("ja-JP")}枚までです`,mark:m.emoji});return;}
    if(after===before){if(delta<0)showUndoSnack({main:`${p.name}は0枚です`,sub:e.work,mark:m.emoji});return;}
    syncAfterUndo(row,e,m,p,delta,true);
    if(delta>0&&button?.isConnected){pressBounce(button);fanBurst(m,button)}
    if(row.isConnected&&!wasComplete&&complete(e,m)){
      if(state.mode==="all")playRowComplete(row.closest(".all-row"),m);
      else playCompleteStamp(row.closest(".event-card"),m);
    }
    showUndoSnack({main:delta>0?`${p.name}を1枚追加しました`:`${p.name}を1枚減らしました`,sub:`${state.mode==="all"?`${m.name}｜`:""}${e.work}｜いま${after}枚`,mark:m.emoji,
      undo:async()=>{
        const undo=await adjustCount(e.id,m.id,p.id,before-after,{count:after,token});
        if(!undo.ok)return null;
        if(undo.value.conflict){showActionToast("別の操作で枚数が変わったため、取り消しませんでした");return null;}
        syncAfterUndo(row,e,m,p,-delta,true);
        return `${e.work}｜${p.name}は${before}枚に戻りました`;
      }
    });
  }

  // ---------- 演出（動きを減らす設定の端末では出さない） ----------
  function effectLayer(){
    if(fxLayer&&fxLayer.isConnected)return fxLayer;
    fxLayer=document.createElement("div");
    fxLayer.className="fx-layer";
    fxLayer.setAttribute("aria-hidden","true");
    document.body.appendChild(fxLayer);
    return fxLayer;
  }
  function pressBounce(button){
    if(motionReduced()||!button.animate)return;
    button.animate([{transform:"scale(1)"},{transform:"scale(.8)"},{transform:"scale(1.08)"},{transform:"scale(1)"}],{duration:340,easing:"ease-out"});
  }
  function fanBurst(m,anchor){
    if(motionReduced()||!anchor.animate||!m.emoji)return;
    const r=anchor.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2-8,layer=effectLayer();
    for(let i=0;i<5;i++){
      const s=document.createElement("span");
      s.className="fx-fan";
      s.textContent=m.emoji;
      s.style.left=`${Math.round(x-10)}px`;s.style.top=`${Math.round(y-10)}px`;
      layer.appendChild(s);
      const dx=(Math.random()-.5)*110,dy=-(50+Math.random()*70),rot=(Math.random()-.5)*70;
      s.animate([
        {transform:"translate(0,0) scale(.3)",opacity:1},
        {transform:`translate(${Math.round(dx*.6)}px,${Math.round(dy*.8)}px) scale(1.15) rotate(${Math.round(rot*.6)}deg)`,opacity:1,offset:.6},
        {transform:`translate(${Math.round(dx)}px,${Math.round(dy)}px) scale(1) rotate(${Math.round(rot)}deg)`,opacity:0}
      ],{duration:750+Math.random()*350,easing:"cubic-bezier(.2,.7,.3,1)"}).onfinish=()=>s.remove();
    }
  }
  function confettiBurst(x,y,m){
    if(motionReduced())return;
    const layer=effectLayer(),colors=[m.accent,memberAccent2(m),"#ffd34d","#ef7fad","#8fd3ff"];
    for(let i=0;i<28;i++){
      const fan=i%4===0&&m.emoji;
      const c=document.createElement("span");
      if(fan){c.className="fx-fan";c.textContent=m.emoji}else{c.className="fx-confetti";c.style.background=colors[i%colors.length]}
      c.style.left=`${Math.round(x)}px`;c.style.top=`${Math.round(y)}px`;
      layer.appendChild(c);
      const angle=Math.random()*Math.PI*2,speed=60+Math.random()*120,dx=Math.cos(angle)*speed,up=-(40+Math.random()*110);
      c.animate([
        {transform:"translate(0,0) rotate(0deg)",opacity:1},
        {transform:`translate(${Math.round(dx*.7)}px,${Math.round(up)}px) rotate(${Math.round(Math.random()*(fan?60:360))}deg)`,opacity:1,offset:.45},
        {transform:`translate(${Math.round(dx)}px,${Math.round(up+160+Math.random()*80)}px) rotate(${Math.round(Math.random()*(fan?120:720))}deg)`,opacity:0}
      ],{duration:1200+Math.random()*600,easing:"cubic-bezier(.2,.6,.4,1)"}).onfinish=()=>c.remove();
    }
  }
  function playCompleteStamp(card,m){
    if(!card)return;
    const stamp=card.querySelector(".complete-stamp");
    if(!stamp||motionReduced()||!stamp.animate)return;
    stamp.animate([
      {transform:"rotate(-10deg) scale(2.6)",opacity:0},
      {transform:"rotate(-10deg) scale(.92)",opacity:1,offset:.55},
      {transform:"rotate(-10deg) scale(1.05)",offset:.78},
      {transform:"rotate(-10deg) scale(1)",opacity:1}
    ],{duration:620,easing:"cubic-bezier(.3,.7,.3,1)"});
    card.animate([{transform:"translateY(0)"},{transform:"translateY(4px)"},{transform:"translateY(-2px)"},{transform:"translateY(0)"}],{duration:280,delay:320,easing:"ease-out"});
    setTimeout(()=>{
      if(!stamp.isConnected)return;
      const r=stamp.getBoundingClientRect();
      confettiBurst(r.left+r.width/2,r.top+r.height/2,m);
    },340);
  }

  // ---------- 画面の下の「取り消す」の帯 ----------
  function undoSnackElement(){
    if(undoSnackBox&&undoSnackBox.isConnected)return undoSnackBox;
    const box=document.createElement("div");
    box.className="undo-snack";
    box.setAttribute("role","status");
    box.setAttribute("aria-live","polite");
    const mark=document.createElement("span");
    mark.className="undo-snack-mark";
    mark.setAttribute("aria-hidden","true");
    const text=document.createElement("span");
    text.className="undo-snack-text";
    text.append(document.createElement("b"),document.createElement("small"));
    const button=document.createElement("button");
    button.type="button";
    button.className="undo-snack-button";
    button.textContent="↶ 取り消す";
    button.onclick=async()=>{
      const action=undoSnackAction;
      undoSnackAction=null;
      if(!action)return;
      let message="";
      try{message=await action();if(message===null)return;}catch(error){console.warn("取り消せませんでした",error);showActionToast("取り消せませんでした");return;}
      if(!motionReduced()&&button.animate)button.animate([{transform:"rotate(0)"},{transform:"rotate(-16deg)"},{transform:"rotate(0)"}],{duration:280});
      showUndoSnack({main:"取り消しました",sub:message,mark:"↶"});
    };
    const timer=document.createElement("span");
    timer.className="undo-snack-timer";
    timer.setAttribute("aria-hidden","true");
    box.append(mark,text,button,timer);
    document.body.appendChild(box);
    undoSnackBox=box;
    return box;
  }
  function showUndoSnack({main,sub="",mark="",undo=null,duration=0}){
    const box=undoSnackElement();
    box.querySelector(".undo-snack-text b").textContent=main;
    box.querySelector(".undo-snack-text small").textContent=sub;
    setEmoji(box.querySelector(".undo-snack-mark"),mark||"✓");
    undoSnackAction=typeof undo==="function"?undo:null;
    box.querySelector(".undo-snack-button").hidden=!undoSnackAction;
    box.classList.toggle("has-undo",!!undoSnackAction);
    // 残り時間の線を最初から動かし直す（配置の計算をその場でさせないよう、次の描画で戻す）
    const timer=box.querySelector(".undo-snack-timer");
    timer.style.animation="none";
    requestAnimationFrame(()=>{timer.style.animation=""});
    box.classList.add("open");
    document.body.classList.add("undo-open");
    clearTimeout(undoSnackTimer);
    undoSnackTimer=setTimeout(hideUndoSnack,duration||(undoSnackAction?UNDO_SNACK_MS:2600));
  }
  function hideUndoSnack(){
    clearTimeout(undoSnackTimer);
    undoSnackAction=null;
    if(undoSnackBox)undoSnackBox.classList.remove("open");
    document.body.classList.remove("undo-open");
    if(slotHintWaiting){slotHintWaiting=false;setTimeout(maybeShowSlotHint,700);}
  }

  // ---------- 長押しで1枚減らす ----------
  // 長押しは一覧全体で1回だけ受け付ける（マスごとに登録すると、何百個もの登録になって重くなるため）
  function setupSlotLongPress(){
    const list=$("eventList");
    if(!list||list.dataset.longPressReady)return;
    list.dataset.longPressReady="1";
    let timer=0,start=null,target=null;
    const cancel=()=>{clearTimeout(timer);timer=0;if(target)target.classList.remove("pressing");target=null;start=null};
    list.addEventListener("pointerdown",event=>{
      if(event.button>0)return;
      const row=event.target.closest(".slot-cell");
      if(!row||event.target.closest("button"))return;
      cancel();
      target=row;start=[event.clientX,event.clientY];
      row.classList.add("pressing");
      timer=setTimeout(()=>{
        const r=target,point=start;
        cancel();
        if(!r||!r.isConnected||!point)return;
        const info=slotInfo(r);
        if(!info)return;
        if(!motionReduced()&&r.animate)r.animate([{transform:"scale(1)"},{transform:"scale(.94)"},{transform:"scale(1)"}],{duration:220,easing:"ease-out"});
        changeSlotCount(r,info.e,info.m,info.p,-1);
      },450);
    },{passive:true});
    list.addEventListener("pointermove",event=>{if(start&&Math.hypot(event.clientX-start[0],event.clientY-start[1])>10)cancel()},{passive:true});
    ["pointerup","pointercancel","pointerleave"].forEach(type=>list.addEventListener(type,cancel,{passive:true}));
    window.addEventListener("scroll",()=>{if(target)cancel()},{passive:true});
    list.addEventListener("contextmenu",event=>{if(event.target.closest(".slot-cell"))event.preventDefault()});
  }
  // 1回だけ、− と長押しと裏返しの使い方を知らせる
  function maybeShowSlotHint(){
    if(state.mode!=="member"||state.page!=="collection")return;
    // Ver1.01.17：操作の帯（取り消す）が出ている間は、案内で上書きしない。帯が消えてから出す（KI-010）
    if(undoSnackBox?.classList.contains("open")){slotHintWaiting=true;return;}
    try{
      if(localStorage.getItem(SLOT_HINT_KEY))return;
      localStorage.setItem(SLOT_HINT_KEY,new Date().toISOString());
    }catch(error){return}
    const m=currentCollectionMember();
    showUndoSnack({main:"マスの − か長押しで、1枚減らせます",sub:"カードの上をタップすると裏返って、写真やメモ（直筆など）を付けられます",mark:m?m.emoji:"💡",duration:7000});
  }

  // ---------- Ver1.01.13：直筆の印を、そのセットのメモへ書き写す ----------
  // 直筆の印は画面から外したので、記録が見えなくならないよう「✍️直筆：ヨリ・チュウ」の1行をメモの先頭に入れる。
  // 印のデータそのものは消さずに残す（バックアップにも入る）。メモに「✍️直筆」がもうあるセットには書き足さない。
  function migrateSignsToNotes(data){
    const groups=new Map();
    Object.keys(data.signs).forEach(key=>{
      if(!data.signs[key])return;
      const parts=PhotoRules.splitKey(key,3);
      if(parts.length!==3)return;
      const e=eventById(parts[0]);
      if(!e||!MEMBERS.some(m=>m.id===parts[1]))return;
      const positions=eventPositions(e),index=positions.findIndex(p=>p.id===parts[2]);
      if(index<0)return;
      const noteKey=setKey(parts[0],parts[1]);
      if(!groups.has(noteKey))groups.set(noteKey,[]);
      groups.get(noteKey).push({index,name:positions[index].name});
    });
    let changed=0;
    groups.forEach((items,noteKey)=>{
      const note=String(data.notes[noteKey]||"");
      if(note.includes("✍️直筆"))return;
      const line=`✍️直筆：${items.sort((a,b)=>a.index-b.index).map(item=>item.name).join("・")}`;
      const next=note?`${line}\n${note}`:line;
      if(next.length>NOTE_MAX)return; // メモがいっぱいの時は書き足さない（印のデータは残っている）
      data.notes[noteKey]=next;
      changed++;
    });
    return changed;
  }
  async function migrateSignsToNotesOnce(){
    if(persisted.signNotesDone)return;
    const result=await commitCollection(data=>{
      if(data.signNotesDone)return 0;
      const changed=migrateSignsToNotes(data);
      data.signNotesDone=true;
      return changed;
    });
    if(result.ok&&result.value)refreshCollectionViews();
  }

  // ---------- カードの裏返し ----------
  function frontHintText(e,m){
    const key=setKey(e.id,m.id);
    const extra=[setPhotoThumbs.has(key)?"写真":"",state.notes[key]?"メモ":""].filter(Boolean);
    return extra.length?`${extra.join("・")}あり`:""; // 何も無い時は、右上の印だけにする（Ver1.03.00）
  }
  function frontThumbHtml(key){
    const thumb=setPhotoThumbs.get(key);
    return thumb?`<span class="set-thumb"><img alt="" src="${esc(thumb)}"></span>`:"";
  }
  function findSetCard(eventId){
    const list=$("eventList");
    return list?[...list.querySelectorAll(".set-card")].find(card=>card.dataset.eventId===eventId)||null:null;
  }
  function updateFrontHint(card,e,m){
    const hint=card.querySelector(".card-front .flip-hint");
    if(hint)hint.textContent=frontHintText(e,m);
  }
  function updateFrontThumb(card,e,m){
    const line=card.querySelector(".card-front .event-topline");
    if(!line)return;
    const old=line.querySelector(".set-thumb");
    if(old)old.remove();
    const thumb=setPhotoThumbs.get(setKey(e.id,m.id));
    if(thumb){
      const span=document.createElement("span");
      span.className="set-thumb";
      const img=document.createElement("img");
      img.alt="";
      img.src=thumb;
      span.appendChild(img);
      line.insertBefore(span,line.firstChild);
    }
    updateFrontHint(card,e,m);
  }
  function refreshSetCardPhoto(e,m){
    if(currentCollectionMember()?.id!==m.id)return;
    const card=findSetCard(e.id);
    if(!card)return;
    updateFrontThumb(card,e,m);
    if(card.querySelector(".card-back"))renderSetPhotoArea(card,e,m);
  }
  function bindFlipHead(head,card,e,m,toBack){
    head.onclick=()=>flipSetCard(card,e,m,toBack);
    head.onkeydown=event=>{if(event.target===head&&(event.key==="Enter"||event.key===" ")){event.preventDefault();flipSetCard(card,e,m,toBack)}};
  }
  function flipSetCard(card,e,m,toBack){
    if(card.classList.contains("flipped")===toBack)return;
    const swap=()=>{
      if(toBack&&!card.querySelector(".card-back")){
        card.appendChild(renderCardBack(card,e,m));
      }
      card.classList.toggle("flipped",toBack);
      if(toBack)renderSetPhotoArea(card,e,m);
      else updateFrontHint(card,e,m);
      const head=card.querySelector(toBack?".card-back .card-flip-head":".card-front .card-flip-head");
      if(head)head.focus({preventScroll:true});
    };
    if(motionReduced()||!card.animate){swap();return}
    card.animate([{transform:"perspective(1200px) rotateY(0deg)"},{transform:"perspective(1200px) rotateY(90deg)"}],{duration:160,easing:"ease-in"}).onfinish=()=>{
      swap();
      card.animate([{transform:"perspective(1200px) rotateY(-90deg)"},{transform:"perspective(1200px) rotateY(0deg)"}],{duration:260,easing:"cubic-bezier(.2,.9,.3,1.15)"});
    };
  }
  function renderCardBack(card,e,m){
    const back=document.createElement("div");
    back.className="card-face card-back";
    const noteId=`setNote${++setCardSeq}`;
    const official=eventOfficialUrl(e);
    back.innerHTML=`<div class="event-head card-flip-head" role="button" tabindex="0" aria-label="カードを表に戻す"><div class="event-topline"><div>${periodLineHtml(e)}<div class="work">${esc(e.work)}</div><span class="flip-hint">${esc(e.category)}・↻ タップで表に戻す</span></div></div></div><div class="card-back-body"><div class="set-photo-area"></div><label class="set-note-label" for="${noteId}">メモ</label><textarea id="${noteId}" class="set-note" rows="2" maxlength="${NOTE_MAX}" placeholder="例）会場で交換した・表情がお気に入り"></textarea><div class="card-back-actions"><button type="button" class="card-bulk-button">⋯ 一括操作</button>${official?`<a href="${esc(official)}" target="_blank" rel="noopener noreferrer">公式サイト ↗</a>`:""}</div></div>`;
    bindFlipHead(back.querySelector(".card-flip-head"),card,e,m,false);
    const note=back.querySelector(".set-note");
    const draftKey=setKey(e.id,m.id);
    const draft=noteDrafts.get(draftKey)||{expected:state.notes[draftKey]||"",value:state.notes[draftKey]||"",queue:Promise.resolve(),timer:0};
    note.value=draft.value;
    const save=()=>{
      clearTimeout(draft.timer);
      if(!noteDrafts.has(draftKey))return;
      const value=draft.value;
      draft.queue=draft.queue.then(async()=>{
        if(cleanNoteText(value)===draft.expected){if(draft.value===value)noteDrafts.delete(draftKey);return;}
        const result=await saveSetNote(e,m,value,draft.expected);
        if(result.ok&&!result.value.conflict){
          draft.expected=cleanNoteText(value);
          if(draft.value===value)noteDrafts.delete(draftKey);
        }else if(result.ok&&result.value.conflict){
          if(confirm("別のタブでこのメモが変更されました。現在入力中の内容で上書きしますか？（キャンセルすると入力中の下書きはこのタブに残ります）")){
            const retry=await saveSetNote(e,m,value,result.value.current);
            if(retry.ok&&!retry.value.conflict){draft.expected=cleanNoteText(value);if(draft.value===value)noteDrafts.delete(draftKey);}
          }
        }
      });
    };
    note.addEventListener("input",()=>{draft.value=note.value;noteDrafts.set(draftKey,draft);clearTimeout(draft.timer);draft.timer=setTimeout(save,500)});
    note.addEventListener("blur",save);
    back.querySelector(".card-bulk-button").onclick=()=>openBulkSheet(e.id,m.id);
    return back;
  }
  async function saveSetNote(e,m,value,expected){
    const key=setKey(e.id,m.id),text=cleanNoteText(value);
    const result=await commitCollection(data=>{
      const current=data.notes[key]||"";
      if(current!==expected&&current!==text)return {conflict:true,current};
      if(text)data.notes[key]=text;else delete data.notes[key];
      return {conflict:false};
    });
    if(result.ok&&result.value.conflict)return result;
    if(result.ok){const card=findSetCard(e.id);if(card&&currentCollectionMember()?.id===m.id)updateFrontHint(card,e,m);}
    return result;
  }

  // ---------- カードの裏の写真（1枚） ----------
  function renderSetPhotoArea(card,e,m){
    renderPhotoArea(card.querySelector(".set-photo-area"),e,m);
  }
  // m が null の時は、セットごとの写真（全員分で1枚。全メンバー表示・イベント表）
  function renderPhotoArea(area,e,m){
    if(!area)return;
    const key=setKey(e.id,m?m.id:SET_PHOTO_ALL),thumb=setPhotoThumbs.get(key);
    area.textContent="";
    if(!thumb){
      const button=document.createElement("button");
      button.type="button";
      button.className=m?"set-photo-empty":"set-photo-empty set-photo-empty-event";
      const plus=document.createElement("b");plus.textContent=m?"＋":"📷";
      const title=document.createElement("span");title.textContent=m?"写真を1枚登録":"セットの写真を付ける";
      const note=document.createElement("small");note.textContent=m?"商品ページのスクショなど。横長でも全体が表示されます":"商品ページのスクショなど、全員分で1枚。未所持一覧の小窓にも出ます";
      button.append(plus,title,note);
      button.onclick=()=>chooseSetPhoto(e,m);
      area.appendChild(button);
      return;
    }
    const photo=document.createElement("button");
    photo.type="button";
    photo.className="set-photo";
    photo.setAttribute("aria-label","写真を大きく見る");
    const img=document.createElement("img");
    img.alt=`${e.work}の写真`;
    img.src=thumb;
    photo.appendChild(img);
    photo.onclick=()=>m?openSetPhotoViewer(e,m):openEventPhotoViewer(e);
    const actions=document.createElement("div");
    actions.className="set-photo-actions";
    const change=document.createElement("button");change.type="button";change.textContent="写真を変える";change.onclick=()=>chooseSetPhoto(e,m);
    const remove=document.createElement("button");remove.type="button";remove.textContent="外す";remove.onclick=()=>removeSetPhoto(e,m);
    actions.append(change,remove);
    area.append(photo,actions);
    // 先に小さい画像を出しておき、大きい画像が読めたら差し替える
    readSetPhotoFull(key).then(full=>{if(full&&img.isConnected)img.src=full}).catch(()=>{});
  }
  function writeSetPhotos(records){
    records.forEach(record=>PhotoGroups.assertOwns(GROUP,record.eventId,...(record.memberId===SET_PHOTO_ALL?[]:[record.memberId])));
    return setPhotoTransaction("readwrite",(thumbs,fulls)=>{
      records.forEach(record=>{
        thumbs.put({key:record.key,eventId:record.eventId,memberId:record.memberId,thumb:record.thumb,size:record.full.length,updatedAt:record.updatedAt});
        fulls.put({key:record.key,full:record.full});
      });
    });
  }
  function deleteSetPhoto(key){return setPhotoTransaction("readwrite",(thumbs,fulls)=>{thumbs.delete(key);fulls.delete(key)})}
  function readSetPhotoFull(key){
    return setPhotoTransaction("readonly",(thumbs,fulls)=>fulls.get(key)).then(record=>record&&validEnclosedImage(record.full,ENCLOSED_FULL_MAX_CHARS)?record.full:"");
  }
  function readSetPhotoRecord(key){
    return setPhotoTransaction("readonly",(thumbs,fulls)=>{
      const a=thumbs.get(key),b=fulls.get(key);
      return ()=>a.result&&b.result?{...a.result,full:b.result.full}:null;
    });
  }
  function validSetPhotoKeyPart(value){return PhotoRules.keyPart(value)}
  async function loadSetPhotoThumbs(){
    try{
      const records=await setPhotoTransaction("readonly",thumbs=>thumbs.getAll());
      setPhotoThumbs.clear();
      (records||[]).forEach(record=>{
        if(record&&typeof record.key==="string"&&validSetPhotoKeyPart(record.eventId)&&validSetPhotoKeyPart(record.memberId)&&record.key===setKey(record.eventId,record.memberId)&&validEnclosedImage(record.thumb,ENCLOSED_THUMB_MAX_CHARS))setPhotoThumbs.set(record.key,record.thumb);
      });
    }catch(error){console.warn("カードの裏の写真を読み込めませんでした",error)}
    if(setPhotoThumbs.size)refreshPhotoViews();
  }
  // 写真が増えた・減った時に、いま見えている画面の写真を合わせる
  function refreshPhotoViews(){
    refreshAllSetCardThumbs();
    if($("managerScreen").classList.contains("hidden"))return;
    if(state.page==="collection"&&state.mode==="all"){
      const list=$("eventList");
      // 写真のあり・なしが変わったカードと、開いているカードだけを描き直す
      if(list)list.querySelectorAll(".all-card").forEach(card=>{
        const e=eventById(card.dataset.eventId);
        if(!e)return;
        const has=setPhotoThumbs.has(setKey(e.id,SET_PHOTO_ALL)),shown=!!card.querySelector(".all-set-thumb");
        if(has!==shown||state.expanded[e.id])card.replaceWith(renderAllCard(e));
      });
    }
    if(state.page==="matrix"){
      const e=eventById(state.matrixEventId),area=document.querySelector("#matrixBody .matrix-set-photo");
      if(e&&area)renderPhotoArea(area,e,null);
    }
    if(state.page==="missing")updateMissingResults();
  }
  function refreshAllSetCardThumbs(){
    const m=currentCollectionMember(),list=$("eventList");
    if(!m||!list)return;
    list.querySelectorAll(".set-card").forEach(card=>{
      const has=setPhotoThumbs.has(setKey(card.dataset.eventId,m.id)),shown=!!card.querySelector(".card-front .set-thumb");
      if(has===shown)return;
      const e=eventById(card.dataset.eventId);
      if(e)updateFrontThumb(card,e,m);
    });
  }
  function chooseSetPhoto(e,m){
    if(setPhotoBusy)return;
    const memberId=m?m.id:SET_PHOTO_ALL,mark=m?m.emoji:"📷";
    const input=document.createElement("input");
    input.type="file";
    input.accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp";
    input.onchange=async()=>{
      const file=input.files?.[0];
      if(!file)return;
      setPhotoBusy=true;
      showUndoSnack({main:"写真を保存しています…",sub:e.work,mark});
      try{
        const image=await loadCheckedImage(file);
        const full=scaledImageDataUrl(image,SET_PHOTO_FULL_SIDE,0.82),thumb=scaledImageDataUrl(image,SET_PHOTO_THUMB_SIDE,0.72);
        if(!validEnclosedImage(full,ENCLOSED_FULL_MAX_CHARS)||!validEnclosedImage(thumb,ENCLOSED_THUMB_MAX_CHARS))throw new Error("画像を保存用に変換できませんでした");
        const key=setKey(e.id,memberId);
        await writeSetPhotos([{key,eventId:e.id,memberId,thumb,full,updatedAt:new Date().toISOString()}]);
        setPhotoThumbs.set(key,thumb);
        refreshPhotoAfterChange(e,m);
        showUndoSnack({main:m?"写真を登録しました":"セットの写真を登録しました",sub:e.work,mark});
      }catch(error){
        showUndoSnack({main:"写真を登録できませんでした",sub:error.message||"",mark:"⚠️",duration:5000});
      }finally{
        setPhotoBusy=false;
      }
    };
    input.click();
  }
  async function removeSetPhoto(e,m){
    if(setPhotoBusy)return;
    const key=setKey(e.id,m?m.id:SET_PHOTO_ALL),mark=m?m.emoji:"📷";
    try{
      const saved=await readSetPhotoRecord(key);
      await deleteSetPhoto(key);
      setPhotoThumbs.delete(key);
      refreshPhotoAfterChange(e,m);
      showUndoSnack({main:"写真を外しました",sub:e.work,mark,undo:saved?async()=>{
        await setPhotoTransaction("readwrite",(thumbs,fulls)=>{
          // add, not put: a newer photo makes the transaction abort rather than overwrite it.
          thumbs.add({key:saved.key,eventId:saved.eventId,memberId:saved.memberId,thumb:saved.thumb,size:saved.full.length,updatedAt:saved.updatedAt});
          fulls.add({key:saved.key,full:saved.full});
        });
        setPhotoThumbs.set(key,saved.thumb);refreshPhotoAfterChange(e,m);
        return `${e.work}の写真を元に戻しました`;
      }:null});
    }catch(error){
      showUndoSnack({main:"写真を外せませんでした",sub:error.message||"",mark:"⚠️",duration:5000});
    }
  }
  function refreshPhotoAfterChange(e,m){
    if(m){refreshSetCardPhoto(e,m);return}
    // セットごとの写真：全メンバー表示のそのカード・イベント表の写真の場所
    const list=$("eventList");
    if(list&&state.mode==="all"){
      const card=[...list.querySelectorAll(".all-card")].find(node=>node.dataset.eventId===e.id);
      if(card)card.replaceWith(renderAllCard(e));
    }
    const matrixArea=document.querySelector("#matrixBody .matrix-set-photo");
    if(matrixArea&&state.page==="matrix"&&state.matrixEventId===e.id)renderPhotoArea(matrixArea,e,null);
  }
  function openSetPhotoViewer(e,m){
    openPhotoViewer(setKey(e.id,m.id),`${e.work}の写真`,`${eventLabel(e)}｜${e.work}`);
  }
  function openEventPhotoViewer(e){
    openPhotoViewer(setKey(e.id,SET_PHOTO_ALL),`${e.work}のセットの写真`,`${eventLabel(e)}｜${e.work}（セットの写真）`);
  }
  function openPhotoViewer(key,alt,captionText){
    closeSetPhotoViewer();
    const overlay=document.createElement("div");
    overlay.className="set-photo-viewer";
    overlay.setAttribute("role","dialog");
    overlay.setAttribute("aria-label","写真を大きく表示");
    const figure=document.createElement("figure");
    const img=document.createElement("img");
    img.alt=alt;
    img.src=setPhotoThumbs.get(key)||"";
    const caption=document.createElement("figcaption");
    caption.textContent=captionText;
    const close=document.createElement("button");
    close.type="button";
    close.textContent="閉じる";
    figure.append(img,caption,close);
    overlay.appendChild(figure);
    overlay.onclick=()=>closeSetPhotoViewer();
    document.body.appendChild(overlay);
    setPhotoViewer=overlay;
    close.focus({preventScroll:true});
    readSetPhotoFull(key).then(full=>{if(full&&img.isConnected)img.src=full}).catch(()=>{});
  }
  function closeSetPhotoViewer(){
    if(!setPhotoViewer)return false;
    setPhotoViewer.remove();
    setPhotoViewer=null;
    return true;
  }

  // ---------- カードの裏の写真のバックアップ（バックアップのページ） ----------
  async function updateSetPhotoBackupStatus(){
    const status=$("setPhotoBackupStatus");
    if(!status)return;
    try{
      const records=await setPhotoTransaction("readonly",thumbs=>thumbs.getAll());
      const bytes=(records||[]).reduce((sum,record)=>sum+Math.round((Number(record.size)||0)*0.75)+Math.round(String(record.thumb||"").length*0.75),0);
      status.textContent=records.length?`写真 ${records.length}枚・端末内使用量 ${formatImageBytes(bytes)}`:"カードの裏・セットごとに登録した写真はまだありません。";
    }catch(error){
      status.textContent=`写真の保存領域を読み込めませんでした：${error.message||""}`;
    }
  }
  async function exportSetPhotoBackup(){
    if(setPhotoBusy)return;
    const button=$("setPhotoExportButton");
    const label=button?button.textContent:"";
    setPhotoBusy=true;
    if(button){button.disabled=true;button.textContent="写真をまとめています…"}
    try{
      const records=await setPhotoTransaction("readonly",thumbs=>thumbs.getAll());
      if(!records.length){showActionToast("保存する写真がありません");return}
      const head=photoFileHead("equal-love-photo-manager-set-photos");
      // 1枚ずつ文字にして順番に足していく（全部を一度に大きな文字列にしないため、メモリを使いすぎない）
      const parts=[JSON.stringify(head).slice(0,-1)+',"photos":['];
      let count=0;
      for(const record of records){
        const full=await readSetPhotoFull(record.key);
        if(!full||!validEnclosedImage(record.thumb,ENCLOSED_THUMB_MAX_CHARS))continue;
        parts.push((count?",":"")+JSON.stringify({eventId:record.eventId,memberId:record.memberId,updatedAt:record.updatedAt,thumb:record.thumb,full}));
        count++;
      }
      parts.push("]}");
      const blob=new Blob(parts,{type:"application/json"});
      const url=URL.createObjectURL(blob);
      const link=document.createElement("a");
      const d=new Date(),pad=n=>String(n).padStart(2,"0");
      link.href=url;
      link.download=`${photoFilePrefix("card-photos")}-${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),4000);
      showActionToast(`写真${count}枚を保存しました`);
    }catch(error){
      alert(`写真のバックアップを保存できませんでした：${error.message}`);
    }finally{
      setPhotoBusy=false;
      if(button){button.disabled=false;button.textContent=label}
    }
  }
  function validateSetPhotoBackup(payload){
    if(!validObject(payload)||payload.app!=="equal-love-photo-manager-set-photos")throw new Error("カードの裏の写真のバックアップではありません");
    checkPhotoFileGroup(payload);
    if(!Array.isArray(payload.photos))throw new Error("写真が見つかりません");
    if(payload.photos.length>SET_PHOTO_MAX)throw new Error("写真の枚数が多すぎます");
    const seen=new Set(),records=[];
    let unknown=0;
    payload.photos.forEach(raw=>{
      if(!validObject(raw))throw new Error("写真の形式が正しくありません");
      if(!validSetPhotoKeyPart(raw.eventId)||!validSetPhotoKeyPart(raw.memberId))throw new Error("写真のセット名・メンバー名が正しくありません");
      if(!validEnclosedImage(raw.thumb,ENCLOSED_THUMB_MAX_CHARS)||!validEnclosedImage(raw.full,ENCLOSED_FULL_MAX_CHARS))throw new Error("写真データが正しくありません");
      const key=setKey(raw.eventId,raw.memberId);
      if(seen.has(key))return;
      seen.add(key);
      if(!eventById(raw.eventId)||!(raw.memberId===SET_PHOTO_ALL||MEMBERS.some(member=>member.id===raw.memberId)))unknown++;
      records.push({key,eventId:raw.eventId,memberId:raw.memberId,thumb:raw.thumb,full:raw.full,updatedAt:validDateString(raw.updatedAt)?raw.updatedAt:new Date().toISOString()});
    });
    return {records,unknown,exportedAt:validDateString(payload.exportedAt)?new Date(payload.exportedAt):null};
  }
  async function importSetPhotoBackup(file){
    if(!file||setPhotoBusy)return;
    if(file.size<=0||file.size>ENCLOSED_BACKUP_MAX_BYTES){alert("読み込みを中止しました：ファイルが空か、大きすぎます。");return}
    if(!String(file.name||"").toLowerCase().endsWith(".json")){alert("読み込みを中止しました：JSONファイルを選択してください。");return}
    setPhotoBusy=true;
    showActionToast("バックアップを確認しています…");
    try{
      if(file.size>50*1024*1024&&!confirm("大きなバックアップです。端末によっては読み込みに失敗する可能性があります。続けますか？"))return;
      const backup=validateSetPhotoBackup(JSON.parse(await file.text()));
      if(!backup.records.length)throw new Error("読み込める写真がありません");
      for(const record of backup.records){await verifyBackupImage(record.thumb,ENCLOSED_THUMB_MAX_CHARS);await verifyBackupImage(record.full,ENCLOSED_FULL_MAX_CHARS);}
      const existing=new Set(await setPhotoTransaction("readonly",thumbs=>thumbs.getAllKeys()));
      const overwrite=backup.records.filter(record=>existing.has(record.key)).length;
      const summary=`${backup.exportedAt?`作成日時：${formatBackupDate(backup.exportedAt)}\n`:""}写真 ${backup.records.length}枚（新しく追加 ${backup.records.length-overwrite}枚／上書き ${overwrite}枚）${backup.unknown?`\n今のデータに無いセットの写真${backup.unknown}枚も、消さずに保持します`:""}`;
      if(!confirm(`${groupName(GROUP)}の写真のバックアップを読み込みます。\n\n${summary}\n\n読み込みますか？`))return;
      await writeSetPhotos(backup.records);
      await loadSetPhotoThumbs();
      updateSetPhotoBackupStatus();
      showActionToast(`写真${backup.records.length}枚を読み込みました`);
    }catch(error){
      alert(`読み込みを中止しました：${error instanceof SyntaxError?"ファイルの中身を読めませんでした（壊れている可能性があります）":error.message}`);
    }finally{
      setPhotoBusy=false;
    }
  }
  async function deleteAllSetPhotos(){
    if(setPhotoBusy)return;
    let count=0;
    try{count=(await setPhotoTransaction("readonly",thumbs=>thumbs.getAllKeys())).length}catch(error){}
    if(!count){showActionToast("削除する写真がありません");return}
    if(!confirm(`${groupName(GROUP)}のカードの裏・セットごとに登録した写真${count}枚を、この端末からすべて削除します。\n所持枚数やメモは削除されません。\n\n続けますか？`))return;
    if(prompt("最終確認です。\n削除する場合は「全削除」と入力してください。")!=="全削除"){showActionToast("入力が一致しなかったため、削除を中止しました");return}
    try{
      await setPhotoTransaction("readwrite",(thumbs,fulls)=>{thumbs.clear();fulls.clear()});
      setPhotoThumbs.clear();
      refreshPhotoViews();
      updateSetPhotoBackupStatus();
      showActionToast("写真をすべて削除しました");
    }catch(error){
      alert(`削除できませんでした：${error.message}`);
    }
  }
  function setupSetPhotoBackupPanel(){
    if(!$("setPhotoExportButton"))return;
    $("setPhotoExportButton").onclick=exportSetPhotoBackup;
    $("setPhotoImportInput").onchange=event=>{const file=event.target.files?.[0];event.target.value="";importSetPhotoBackup(file)};
    $("setPhotoDeleteAllButton").onclick=deleteAllSetPhotos;
    updateSetPhotoBackupStatus();
  }
  // Ver1.02.00：グループを選び直す。保存と写真の処理が終わるまで待ち、書きかけのメモがあれば確かめる
  let leaving=false;
  async function leaveGroup(event){
    event.preventDefault();
    const target=event.currentTarget.getAttribute("href"); // 「./」か「./?group=…」（下で作るリンクだけに付ける）
    if(leaving)return;
    if(noteDrafts.size&&!confirm("保存されていないメモがあります。このまま移ると、そのメモは残りません。移りますか？"))return;
    leaving=true;
    const going=event.currentTarget;going.classList.add("is-going"); // 押した所が、すぐに変わる
    const notice=setTimeout(()=>showActionToast("保存が終わるのを待っています…"),250); // すぐ終わる時は出さない
    const idle=async()=>{await collectionQueue;return !pendingCollectionWrites&&!enclosedBusy&&!setPhotoBusy;};
    while(!await idle())await new Promise(resolve=>setTimeout(resolve,100));
    clearTimeout(notice);
    noteDrafts.clear();
    location.href=target;
    setTimeout(()=>{leaving=false;going.classList.remove("is-going")},3000); // 移動が止められた時に、もう一度押せるようにする
  }
  // トップの「バックアップ・復元」などから来た時は、そのページを開く
  function openLinkedPage(){
    const page={"#backup":"backup","#help":"help","#legal":"legal","#about":"about"}[location.hash];
    if(!page)return;
    try{history.replaceState(history.state,"",location.pathname+location.search)}catch(error){}
    showPage(page);
  }
  // ===== Ver1.01.07：開いているシートをまとめて閉じる（Escキーと、端末の「戻る」操作で使う） =====
  function closeAllSheets(){
    const viewerOpen=closeSetPhotoViewer(); // Ver1.01.10：写真の拡大表示
    const wasOpen=viewerOpen||[...document.querySelectorAll(".utility-sheet-overlay,.member-selector-overlay")].some(node=>!node.classList.contains("hidden"));
    closeMemberSelector();closeUtilitySheet("filterSheetOverlay");closeUtilitySheet("sortSheetOverlay");closeUtilitySheet("bulkSheetOverlay");closeUtilitySheet("settingsSheetOverlay");closeImageAdjustSheet();closeUtilitySheet("enclosedEditSheetOverlay");closeEnclosedViewer();
    return wasOpen;
  }
  document.addEventListener("keydown",e=>{if(e.key==="Escape")closeAllSheets()});

  // ===== Ver1.03.00：「戻る」（画面左端からのスワイプ・端末の戻るボタン・左上の ←）で、1つ前の画面へ戻る =====
  // 画面を移るたびに、ブラウザの履歴へ1つ積む。depth はグループのホームからの深さ（ホームは 0 で、目印を付けない）。
  // view には、その画面を元どおりに出すのに要るもの（どのページ・メンバー・絞り込みか）だけを入れる。枚数などの記録は入れない。
  const HISTORY_MARK="photoManagerScreen";
  const MAX_DEPTH=30; // ブラウザが覚えるのは50ほど。超えると最初の方が消えて、ホームへまとめて戻せなくなる
  /** 上限を超えて上書きした画面。「戻る」で1つずつ出す @type {any[]} */
  const overflowViews=[];
  const VIEW_FIELDS=["page","mode","memberId","pageMemberId","category","yearFilter","sort","search","ownership","newFilter","oshiOnly","missingMemberId"];
  let historyIgnoreUntil=0,backWaitUntil=0,viewRemembered=false;
  // ホームでシートを開いている間だけ積む目印。「戻る」で、グループを選ぶ画面へ出ずに、シートを閉じるため
  const SHEET_MARK="photoManagerSheet";
  const sheetGuarded=()=>{try{return !!history.state?.[SHEET_MARK]}catch(error){return false}};
  const homeShown=()=>$("managerScreen").classList.contains("hidden");
  const sheetShown=()=>!!document.querySelector(".utility-sheet-overlay:not(.hidden),.member-selector-overlay:not(.hidden)");
  function guardHomeSheet(){
    if(homeShown()&&!historyMarked()&&!sheetGuarded())try{history.pushState({[SHEET_MARK]:true},"")}catch(error){}
  }
  function dropHomeSheetGuard(){
    if(!sheetGuarded()||!homeShown()||sheetShown())return;
    historyIgnoreUntil=Date.now()+1000;
    try{history.back()}catch(error){historyIgnoreUntil=0}
  }
  if(sheetGuarded())try{history.replaceState(null,"")}catch(error){} // 開いたまま読み込み直した時
  function historyMarked(){
    try{return !!(history.state&&history.state[HISTORY_MARK])}catch(error){return false}
  }
  function historyDepth(){return historyMarked()?Math.max(1,Number(history.state.depth)||1):0}
  function currentView(){return Object.fromEntries(VIEW_FIELDS.map(field=>[field,state[field]]))}
  // 今の画面を離れる前に、その時の絞り込みを履歴に書いておく。次の画面のために状態を変える前に呼ぶ（2回目からは何もしない）
  function rememberView(){
    if(viewRemembered)return;
    viewRemembered=true;
    if(!historyMarked()||$("managerScreen").classList.contains("hidden"))return;
    try{history.replaceState({...history.state,view:currentView()},"")}catch(error){}
  }
  // again: シートを「戻る」で閉じた後。同じ画面でも、戻った分を必ず積み直す（R-40）
  function pushView(again=false){
    viewRemembered=false;
    const key=scrollContextKey();
    try{
      if(!again&&historyMarked()&&history.state.key===key)return; // 同じ画面をもう一度開いただけ
      const depth=historyDepth(),next={[HISTORY_MARK]:true,depth:Math.min(depth+1,MAX_DEPTH),key,view:currentView()};
      if(sheetGuarded())history.replaceState(next,"");
      else if(depth>=MAX_DEPTH){overflowViews.push(history.state);history.replaceState(next,"")}else history.pushState(next,"");
    }catch(error){}
  }
  // ホームへ一度に戻る時に、積んだ分をまとめて戻す
  function leaveManagerHistory(){
    const depth=historyDepth();
    if(!depth)return;
    historyIgnoreUntil=Date.now()+1000; // 自分で戻した分の通知は、下の処理で読み飛ばす
    try{history.go(-depth)}catch(error){historyIgnoreUntil=0}
  }
  function goBack(){
    if(Date.now()<backWaitUntil)return; // 続けて押した時に、2つ戻ってグループの外へ出ないようにする
    if(!historyMarked()){goHome();return}
    backWaitUntil=Date.now()+600;
    try{history.back()}catch(error){goHome()}
  }
  // 履歴に書いた画面を出す。今の一覧に無いメンバーなど、開けない時は false
  function showView(view){
    if(!view||typeof view!=="object"||!PAGES.includes(view.page))return false;
    const member=view.mode==="member"?MEMBERS.find(m=>m.id===view.memberId):null;
    if(view.mode==="member"&&!member)return false;
    for(const field of VIEW_FIELDS)if(field in view)state[field]=view[field];
    if($("searchInput"))$("searchInput").value=state.search;
    savePreferences();
    theme(member);
    showManager();
    showPage(state.page,true,true);
    viewRemembered=false;
    return true;
  }
  window.addEventListener("popstate",()=>{
    backWaitUntil=0;
    const managerOpen=!$("managerScreen").classList.contains("hidden");
    if(Date.now()<historyIgnoreUntil){
      historyIgnoreUntil=0;
      // 戻し終わる前に、もう次の画面を開いていた場合は、その画面を積み直す
      if(managerOpen)pushView();else if(sheetShown())guardHomeSheet();
      return;
    }
    if(!managerOpen&&closeAllSheets())return;
    if(!managerOpen&&sheetGuarded()){dropHomeSheetGuard();return} // 「進む」で、目印だけの所へ来た時
    if(historyDepth()<MAX_DEPTH-1)overflowViews.length=0; // まとめて戻った時は、控えを使わない（R-40）
    // シートを開いている時は、シートを閉じるだけにして今の画面に残る
    if(managerOpen&&closeAllSheets()){pushView(true);return}
    if(managerOpen)saveScrollPosition();
    // 上限を超えて移っていた時は、上書きした画面のうち、いちばん新しいものを積み直して出す
    if(historyMarked()&&historyDepth()===MAX_DEPTH-1&&overflowViews.length){
      const previous=overflowViews.pop();
      try{history.pushState(previous,"")}catch(error){}
      if(showView(previous.view))return;
    }
    if(historyMarked()&&showView(history.state.view))return;
    if(managerOpen)goHome(true);
  });
  // 途中の画面で読み込み直した時は、ホームから始まる。前に積んだ分は戻しておく
  if(historyMarked())leaveManagerHistory();
  // 戻る・進むの時のスクロール位置は、アプリ側で覚えている位置を使う
  try{if("scrollRestoration" in history)history.scrollRestoration="manual"}catch(error){}

  // ===== Ver1.01.07：名前の行の高さを測り、そのすぐ下にカテゴリ・所持状況の行を固定する =====
  // 高さが変わった時だけブラウザから知らせてもらう（画面を切り替えるたびに自分で測ると、配置計算が余分に走って遅くなる）
  function syncTopbarHeight(){
    const bar=document.querySelector(".topbar");
    if(bar&&bar.offsetHeight)document.documentElement.style.setProperty("--topbar-h",`${bar.offsetHeight}px`);
  }
  if("ResizeObserver" in window){
    const bar=document.querySelector(".topbar");
    if(bar)new ResizeObserver(syncTopbarHeight).observe(bar);
  }else{
    window.addEventListener("resize",()=>requestAnimationFrame(syncTopbarHeight));
    window.addEventListener("scroll",function once(){window.removeEventListener("scroll",once);syncTopbarHeight()},{passive:true});
  }
  // iPhoneでは、画面に指を置いた合図を受け取る処理が1つ無いと、ボタンの「押している間の見た目」が出ないため、空の処理を登録しておく
  document.addEventListener("touchstart",()=>{},{passive:true});
  $("searchInput").value=state.search;
  // Ver1.01.04：「← 戻る」と下部ナビ中央のホームボタンで同じ処理を使う
  function goHome(fromHistory=false){
    hideUndoSnack();closeSetPhotoViewer();
    saveScrollPosition();
    rememberView();
    viewRemembered=false;
    scrollRestoring=0;
    $("managerScreen").classList.add("hidden");
    $("homeScreen").classList.remove("hidden");
    markNav("home");
    theme(null);
    updateBackupReminder();
    takeFreshEvents();
    renderHomeSummary(); // 登録して戻った時に、枚数やコンプ率が古いままにならないようにする
    window.scrollTo(0,fromHistory===true?homeTop:0);
    // Ver1.01.07：画面のボタンで戻った時は、端末の「戻る」用に積んだ履歴も1つ戻しておく
    if(fromHistory!==true)leaveManagerHistory();
    overflowViews.length=0;
  }
  $("backButton").onclick=goBack;
  if($("backupReminderOpen"))$("backupReminderOpen").onclick=()=>showPage("backup");
  if($("backupReminderLater"))$("backupReminderLater").onclick=()=>{
    try{localStorage.setItem(REMINDER_SNOOZE_KEY,String(Date.now()+7*DAY_MS))}catch(error){}
    updateBackupReminder();
  };
  updateBackupReminder();
  // ホーム画面に追加して使っている時は、端末にデータを消されにくくするよう頼んでおく（対応端末のみ・確認画面は出ない）
  if((window.matchMedia("(display-mode: standalone)").matches||navigator.standalone===true)&&navigator.storage&&navigator.storage.persist){
    navigator.storage.persist().catch(()=>{});
  }
  bindDeferredSearch($("searchInput"),value=>{state.search=value;savePreferences();renderCollection()});
  // Ver1.01.07：検索語をワンタップで消す
  if($("clearSearchButton")){
    $("searchInput").addEventListener("input",()=>$("clearSearchButton").classList.toggle("hidden",!$("searchInput").value));
    $("clearSearchButton").onclick=()=>{
      const input=$("searchInput");
      input.value="";
      state.search="";
      savePreferences();
      renderCollection();
      input.focus();
    };
  }
  $("openCollectionFilterButton").onclick=()=>openFilterSheet("collection");
  $("openCollectionSearchButton").onclick=toggleCollectionSearch;
  $("resetCollectionViewButton").onclick=()=>resetCollectionView({render:true,scrollTop:true,smooth:true});
  $("closeFilterSheetButton").onclick=()=>closeUtilitySheet("filterSheetOverlay");
  $("closeSortSheetButton").onclick=()=>closeUtilitySheet("sortSheetOverlay");
  $("clearFilterSheetButton").onclick=clearFilterSheet;
  $("applyFilterSheetButton").onclick=applyFilterSheet;
  $("filterSheetOverlay").onclick=e=>{if(e.target===$("filterSheetOverlay"))closeUtilitySheet("filterSheetOverlay")};
  $("sortSheetOverlay").onclick=e=>{if(e.target===$("sortSheetOverlay"))closeUtilitySheet("sortSheetOverlay")};
  $("closeBulkSheetButton").onclick=()=>closeUtilitySheet("bulkSheetOverlay");
  $("bulkSheetOverlay").onclick=e=>{if(e.target===$("bulkSheetOverlay"))closeUtilitySheet("bulkSheetOverlay")};
  setupUtilitySheetSwipe("filterSheetOverlay");
  setupUtilitySheetSwipe("sortSheetOverlay");
  setupUtilitySheetSwipe("bulkSheetOverlay");
  setupUtilitySheetSwipe("settingsSheetOverlay");
  setupUtilitySheetSwipe("imageAdjustSheetOverlay");
  setupEnclosedSheets();
  document.querySelectorAll("[data-home-page]").forEach(button=>button.onclick=()=>showPage(button.dataset.homePage));
  // Ver1.01.07：未所持一覧の「一覧で開く」
  ["missingPage"].forEach(id=>$(id).addEventListener("click",event=>{
    const button=event.target instanceof Element?event.target.closest("[data-jump-event]"):null;
    if(button)openEventInCollection(button.dataset.jumpMember,button.dataset.jumpEvent);
    const head=event.target instanceof Element?event.target.closest(".missing-member-head"):null;
    if(head)toggleMissingGroup(head);
  }));
  document.querySelectorAll(".bottom-nav button").forEach(b=>b.onclick=()=>b.dataset.page==="home"?goHome():b.dataset.page==="quick"?openQuickFromNav():showPage(b.dataset.page));
  const topButton=document.createElement("button");
  topButton.id="backToTop";
  topButton.className="back-to-top";
  topButton.setAttribute("aria-label","ページ上部へ戻る");
  topButton.textContent="↑";
  topButton.onclick=()=>window.scrollTo({top:0,behavior:"smooth"});
  document.body.appendChild(topButton);
  // Ver1.01.07：下へ読み進めている間は出さず、少し上へ戻した時だけ出す（＋ボタンや公式サイトのリンクに重なるため）
  let topButtonLastY=0,topButtonUp=false;
  const toggleTopButton=()=>{
    const y=Math.max(0,window.scrollY);
    if(y<topButtonLastY-6)topButtonUp=true;
    else if(y>topButtonLastY+6)topButtonUp=false;
    topButtonLastY=y;
    topButton.classList.toggle("visible",y>500&&topButtonUp);
  };
  let scrollSaveTimer=0;
  window.addEventListener("scroll",()=>{toggleTopButton();clearTimeout(scrollSaveTimer);scrollSaveTimer=setTimeout(saveScrollPosition,160)},{passive:true});
  window.addEventListener("pagehide",saveScrollPosition);

  const keepFocusedControlVisible=event=>{
    const target=event.target;
    if(!(target instanceof HTMLElement)||!target.matches("input,select,textarea,[contenteditable='true']"))return;
    window.setTimeout(()=>{
      if(!document.contains(target))return;
      const viewportHeight=window.visualViewport?.height||window.innerHeight;
      const rect=target.getBoundingClientRect();
      const topLimit=96;
      const bottomLimit=viewportHeight-92;
      if(rect.top<topLimit||rect.bottom>bottomLimit){
        target.scrollIntoView({block:"center",inline:"nearest",behavior:"smooth"});
      }
    },260);
  };
  document.addEventListener("focusin",keepFocusedControlVisible);
  window.visualViewport?.addEventListener("resize",()=>{
    const target=document.activeElement;
    if(target instanceof HTMLElement&&target.matches("input,select,textarea,[contenteditable='true']")){
      window.setTimeout(()=>target.scrollIntoView({block:"center",inline:"nearest",behavior:"smooth"}),100);
    }
  });

  toggleTopButton();
  // Ver1.01.10：マスの長押し・カードの裏の写真（写真の読み込みは、最初の画面を出した後に回す）
  setupSlotLongPress();
  await migrateSignsToNotesOnce(); // Ver1.01.13：直筆をメモへ書き写す（1回だけ）
  $("backToGroupsLink").onclick=leaveGroup;
  // グループの切り替え：選ぶ画面を通らずに、直接開き直す
  for(const id of PhotoGroups.published){
    const link=document.createElement("a");
    link.textContent=PhotoGroups.get(id).name;
    link.href=`./?group=${id}`;
    if(id===GROUP){link.setAttribute("aria-current","page");link.onclick=event=>event.preventDefault()}
    else link.onclick=leaveGroup;
    $("groupTabs").appendChild(link);
  }
  PhotoMaster.onFresh(urls=>{if(urls.has(PhotoMaster.additionsUrl(GROUP)))void applyFreshEvents()});
  openLinkedPage();
  setTimeout(loadSetPhotoThumbs,300);
}

start().finally(() => {
  document.documentElement.classList.remove("booting");
  const toast = document.getElementById("actionToast");
  if (toast?.textContent === SLOW_START) toast.classList.add("hidden"); // 遅れて開けた時に、案内を残さない
}).catch(error => {
  console.error(error);
  const offline=!navigator.onLine;
  document.body.innerHTML=`
    <main class="fatal-error">
      <div class="fatal-error-card">
        <div class="fatal-error-icon">${offline?"📴":"⚠️"}</div>
        <h1>${offline?"オフラインデータがありません":"データを読み込めませんでした"}</h1>
        <p>${offline?"最初の1回は通信できる状態でアプリを開いてください。":"通信状態とブラウザの端末内保存設定を確認し、もう一度読み込んでください。旧データは上書きしていません。"}</p>
        <details><summary>詳しい情報</summary><code></code></details>
        <button id="fatalReloadButton">もう一度読み込む</button>
        <a href="./">TOPへ戻る</a>
      </div>
    </main>`;
  document.querySelector(".fatal-error code").textContent=String(error.message||error);
  document.getElementById("fatalReloadButton")?.addEventListener("click",()=>location.reload());
  const lostGroup=error.code==="MIGRATED_DATA_MISSING"?PhotoGroups.DEFAULT_ID:error.code==="GROUP_DATA_MISSING"?PhotoGroups.fromSearch(location.search).id:"";
  if(lostGroup){
    document.querySelector(".fatal-error h1").textContent=`${PhotoGroups.get(lostGroup).name}の記録が見つかりません`;
    const button=document.createElement("button");button.type="button";button.textContent="バックアップから復元するための空の保存領域を作る";
    document.getElementById("fatalReloadButton")?.after(button);
    button.addEventListener("click",async()=>{
      if(!confirm(`${PhotoGroups.get(lostGroup).name}の保存領域が見つからないため、空の領域を作ります。${lostGroup===PhotoGroups.DEFAULT_ID?"旧版コピーと、":""}ほかのグループの記録には触れません。起動後にバックアップファイルから復元してください。続けますか？`))return;
      button.disabled=true;
      try{await PhotoStorage.createStore({group:lostGroup}).recoverEmpty();location.reload();}
      catch(failure){alert(failure.message);button.disabled=false;}
    });
  }
});
