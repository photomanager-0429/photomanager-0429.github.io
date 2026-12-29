/* PhotoManager: transactional collection storage. Legacy keys are read once, never deleted.
   1つのデータベース・1つのストアに、グループごとに1件の記録を置く（＝LOVE は今までと同じ "collection"）。
   データベースの版は上げない。古い版のアプリは "collection" だけを読み書きし、ほかのグループの記録には触れない。 */
(() => {
  "use strict";
  const DB_NAME = "equal-love-photo-manager-collection";
  const STORE = "snapshots", ROOT = "collection";
  const MIGRATION_MARK="equal-love-photo-manager-collection-migrated-v1";
  const SAVED_MARK="equal-love-photo-manager-collection-saved-v1";
  const LEGACY = Object.freeze({counts:"equal-love-photo-manager-counts-v03",signs:"equal-love-photo-manager-signatures-v04",wants:"equal-love-photo-manager-wants-v05",oshis:"equal-love-photo-manager-oshi-v099",notes:"equal-love-photo-manager-notes-v110",preferences:"equal-love-photo-manager-preferences-v095",history:"equal-love-photo-manager-auto-backups-v102"});
  /** @type {readonly [string, number][]} */
  const KEY_PARTS = Object.freeze([["counts",3],["signs",3],["wants",3],["notes",2],["oshis",1]]); // キーを作る ID の数
  const object = v => v && typeof v === "object" && !Array.isArray(v);
  const isDefault = groupId => groupId === PhotoGroups.DEFAULT_ID;
  const recordKey = groupId => PhotoGroups.storageName(ROOT,groupId);
  // 一度でも保存した印。あるのに記録が無い時は、空の記録で始めずに止める
  const markKey = groupId => isDefault(groupId) ? MIGRATION_MARK : PhotoGroups.storageName(SAVED_MARK,groupId);
  function emptySnapshot(groupId){
    const data={revision:0,format:1,countVersions:{},countEpoch:0,counts:{},signs:{},wants:{},oshis:{},notes:{},preferences:{},history:[],signNotesDone:true};
    return isDefault(groupId)?data:{...data,group:groupId};
  }
  // 旧データの形。履歴は配列、ほかは「名前と値」の入れ物
  const legacyShape = (field,value) => field === "history" ? Array.isArray(value) : object(value);
  function legacySnapshot(storage) {
    if(storage.getItem(MIGRATION_MARK)){const error=/** @type {Error & {code?: string}} */(new Error("新しい保存領域が見つかりません。旧版コピーからの自動復元は停止しました。バックアップをご確認ください。"));error.code="MIGRATED_DATA_MISSING";throw error;}
    const data = emptySnapshot(PhotoGroups.DEFAULT_ID);
    for (const [field,key] of Object.entries(LEGACY)) {
      const raw = storage.getItem(key);
      const value = raw === null ? (field === "history" ? [] : {}) : JSON.parse(raw);
      if (!legacyShape(field,value)) throw new Error(`旧データの形式が不正です: ${field}`);
      data[field] = value;
    }
    data.signNotesDone = !!storage.getItem("equal-love-photo-manager-sign-notes-v113");
    return data;
  }
  // 旧版（1.01.13 以前）の記録が、まだ移されずに残っているか。読めない中身も、形の違う中身（空でも）も「残っている」とみなす（無いことにしない）
  function legacyWaiting(storage){
    if(storage.getItem(MIGRATION_MARK))return false;
    return Object.entries(LEGACY).some(([field,key])=>{
      const raw=storage.getItem(key);
      if(raw===null)return false;
      try{const value=JSON.parse(raw);return !legacyShape(field,value)||Object.keys(value).length>0;}catch(error){return true;}
    });
  }
  // 記録がまだ無い時の始め方。旧版からの移行があるのは ＝LOVE だけ
  function firstSnapshot(groupId,storage){
    if(isDefault(groupId))return legacySnapshot(storage);
    if(storage.getItem(markKey(groupId))){const error=/** @type {Error & {code?: string}} */(new Error(`${PhotoGroups.get(groupId).name}の保存領域が見つかりません。バックアップをご確認ください。`));error.code="GROUP_DATA_MISSING";throw error;}
    return emptySnapshot(groupId);
  }
  function checkSnapshot(data,groupId) {
    if (!object(data) || data.format !== 1 || !Number.isSafeInteger(data.revision) || data.revision < 0 || Object.keys(LEGACY).some(k=>k==="history"?!Array.isArray(data[k]):!object(data[k]))) throw new Error("保存データの形式が不正です。上書きは行いません。");
    if (!isDefault(groupId) && data.group !== groupId) throw new Error("保存データのグループが違います。上書きせず中止しました。");
    if(data.countVersions===undefined)data.countVersions={};
    if(data.countEpoch===undefined)data.countEpoch=0;
    if(!object(data.countVersions)||!Number.isSafeInteger(data.countEpoch)||data.countEpoch<0)throw new Error("保存履歴の形式が不正です");
    return data;
  }
  // 保存のたびに全部のキーを見るので、右から区切りを探すだけにする（区切り方は PhotoRules.splitKey と同じ）
  function ownKey(groupId,key,parts){
    if(parts===1)return PhotoGroups.owns(groupId,key);
    const end=parts===3?key.lastIndexOf("__"):key.length, at=end<2?-1:key.lastIndexOf("__",end-2);
    return at>=0&&PhotoGroups.owns(groupId,key.slice(0,at))&&PhotoGroups.owns(groupId,key.slice(at+2,end));
  }
  // そのグループのものではない ID の記録（衣装とメンバーの両方を見る）。書き込みで新しく混ざったら止める
  function foreignKeys(data,groupId){
    const keys=new Set();
    for(const [field,parts] of KEY_PARTS)for(const key in data[field]){
      if(!ownKey(groupId,key,parts))keys.add(`${field}/${key}`);
    }
    return keys;
  }
  /** @param {{group?: string, indexedDB?: any, legacy?: any}} [options] group は必ず指定する */
  function createStore({group,indexedDB:factory=window.indexedDB,legacy=window.localStorage}={}) {
    PhotoGroups.get(group);
    let dbPromise;
    function open(){
      if(!dbPromise){
        dbPromise=new Promise((resolve,reject)=>{
          if(!factory){reject(new Error("IndexedDBが利用できません"));return;}
          const request=factory.open(DB_NAME,1);
          let blocked=false;
          request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains(STORE))request.result.createObjectStore(STORE);};
          request.onsuccess=()=>{const db=request.result;if(blocked){db.close();return;}db.onversionchange=()=>{db.close();dbPromise=null;};db.onclose=()=>{dbPromise=null;};resolve(db);};
          request.onerror=()=>reject(request.error);
          request.onblocked=()=>{blocked=true;reject(new Error("他のタブを閉じて再読み込みしてください"));};
        });
        dbPromise.catch(()=>{dbPromise=null;});
      }
      return dbPromise;
    }
    // 記録の保存が終わった後に印を付ける。印を書けなくても、記録の保存は成功のまま（次に読み書きした時に付け直す）
    function mark(groupIds){
      for(const id of groupIds)try{if(!legacy.getItem(markKey(id)))legacy.setItem(markKey(id),"1");}catch(error){/* IDB commit remains authoritative. */}
    }
    function begin(db,mode){
      try{return db.transaction(STORE,mode,{durability:"strict"});}catch(error){if(!(error instanceof TypeError))throw error;return db.transaction(STORE,mode);}
    }
    /**
     * 選んだグループの記録を、1回のまとまった書き込みで変える。途中で失敗したら、全部のグループが元のまま。
     * @param {string[]} groupIds
     * @param {((data: Record<string, any>) => any)|null} mutator
     * @param {{recoverMissing?: boolean, allowMissing?: boolean}} [options] recoverMissing: 記録が無い時だけ空で作る / allowMissing: 印があって記録が無い時も、空から始める（復元で中身を入れる時だけ）
     */
    async function transact(groupIds,mutator,{recoverMissing=false,allowMissing=false}={}){
      if(!Array.isArray(groupIds)||!groupIds.length||new Set(groupIds).size!==groupIds.length)throw new Error("グループの指定が正しくありません");
      groupIds.forEach(PhotoGroups.get);
      const db=await open();
      return new Promise((resolve,reject)=>{
        // One readwrite transaction serializes all tabs. A failed put/commit rolls back all fields.
        const tx=begin(db,"readwrite");
        const store=tx.objectStore(STORE);
        let result, failure;
        const abort=error=>{failure=error;try{tx.abort();}catch(_){reject(error);}};
        tx.oncomplete=()=>{mark(groupIds);resolve(result);};
        tx.onabort=()=>reject(failure||tx.error||new Error("保存が中断されました"));
        const found=new Map();
        const apply=()=>{
          try{
            const data={};
            for(const id of groupIds){
              const existing=found.get(id);
              if(recoverMissing&&existing!==undefined)throw new Error("既存データが見つかりました。上書きしません。");
              data[id]=existing===undefined?(recoverMissing||(allowMissing&&legacy.getItem(markKey(id)))?emptySnapshot(id):firstSnapshot(id,legacy)):checkSnapshot(existing,id);
            }
            const strangers=mutator?groupIds.map(id=>foreignKeys(data[id],id)):[];
            const value=mutator?mutator(data):undefined;
            if(value&&typeof value.then==="function")throw new Error("非同期の更新処理は使用できません");
            for(const id of groupIds){
              if(mutator){data[id].revision++;checkSnapshot(data[id],id);}
              if(mutator)for(const key of foreignKeys(data[id],id))if(!strangers[groupIds.indexOf(id)].has(key))throw new Error("別のグループの記録が混ざっています。保存を中止しました。");
              if(found.get(id)===undefined||mutator)store.put(data[id],recordKey(id));
            }
            result={data,value};
          }catch(error){abort(error);}
        };
        for(const id of groupIds){
          const req=store.get(recordKey(id));
          req.onsuccess=()=>{found.set(id,req.result);if(found.size===groupIds.length)apply();};
        }
      });
    }
    /**
     * 端末にある全グループの記録を、同じ時点のものとして読む。記録が無いグループは作らない。
     * missing は、保存した印があるのに記録が見つからないグループ（使ったことが無いグループとは区別する）
     * broken は、記録はあるが形が壊れていて読めないグループ（1つが壊れていても、ほかのグループは読める）
     * pending は、旧版の記録が残っていて、まだ移していないグループ（＝LOVE だけ。その画面を開いた時に移す）
     * @returns {Promise<{records: Record<string, any>, missing: string[], broken: string[], pending: string[]}>}
     */
    async function readAll(){
      const db=await open();
      const marked=PhotoGroups.ids.filter(id=>legacy.getItem(markKey(id))); // 読む前に見る（読んだ後に別のタブが作った記録を、消えたと間違えない）
      const waiting=legacyWaiting(legacy)?[PhotoGroups.DEFAULT_ID]:[];
      return new Promise((resolve,reject)=>{
        const tx=db.transaction(STORE,"readonly"),store=tx.objectStore(STORE);
        const requests=PhotoGroups.ids.map(id=>({id,request:store.get(recordKey(id))}));
        tx.oncomplete=()=>{
          try{
            const data={},broken=[];
            for(const {id,request} of requests)if(request.result!==undefined)try{data[id]=checkSnapshot(request.result,id);}catch(error){broken.push(id);}
            mark(Object.keys(data));
            resolve({records:data,missing:marked.filter(id=>!data[id]&&!broken.includes(id)),broken,pending:waiting.filter(id=>!data[id]&&!broken.includes(id))});
          }catch(error){reject(error);}
        };
        tx.onabort=()=>reject(tx.error||new Error("保存データを読み込めませんでした"));
      });
    }
    // 1つのグループだけを扱う入口。開いている画面のグループは、作る時に決めて、後から変えられない
    async function one(mutator,options){
      const result=await transact([group],mutator&&(data=>mutator(data[group])),options);
      return {data:result.data[group],value:result.value};
    }
    return Object.freeze({
      group,
      read:()=>one(null),
      update:fn=>one(fn),
      recoverEmpty:()=>one(null,{recoverMissing:true}),
      readAll,
      restoreGroups:(groupIds,fn)=>transact(groupIds,fn,{allowMissing:true})
    });
  }
  window.PhotoStorage=Object.freeze({createStore,LEGACY});
})();
