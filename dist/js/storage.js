/* PhotoManager: transactional collection storage. Legacy keys are read once, never deleted. */
(() => {
  "use strict";
  const DB_NAME = "equal-love-photo-manager-collection";
  const STORE = "snapshots", ROOT = "collection";
  const MIGRATION_MARK="equal-love-photo-manager-collection-migrated-v1";
  const LEGACY = Object.freeze({counts:"equal-love-photo-manager-counts-v03",signs:"equal-love-photo-manager-signatures-v04",wants:"equal-love-photo-manager-wants-v05",oshis:"equal-love-photo-manager-oshi-v099",notes:"equal-love-photo-manager-notes-v110",preferences:"equal-love-photo-manager-preferences-v095",history:"equal-love-photo-manager-auto-backups-v102"});
  const object = v => v && typeof v === "object" && !Array.isArray(v);
  function emptySnapshot(){return {revision:0,format:1,countVersions:{},countEpoch:0,counts:{},signs:{},wants:{},oshis:{},notes:{},preferences:{},history:[],signNotesDone:true};}
  function legacySnapshot(storage) {
    if(storage.getItem(MIGRATION_MARK)){const error=new Error("新しい保存領域が見つかりません。旧版コピーからの自動復元は停止しました。バックアップをご確認ください。");error.code="MIGRATED_DATA_MISSING";throw error;}
    const data = emptySnapshot();
    for (const [field,key] of Object.entries(LEGACY)) {
      const raw = storage.getItem(key);
      const value = raw === null ? (field === "history" ? [] : {}) : JSON.parse(raw);
      if (field === "history" ? !Array.isArray(value) : !object(value)) throw new Error(`旧データの形式が不正です: ${field}`);
      data[field] = value;
    }
    data.signNotesDone = !!storage.getItem("equal-love-photo-manager-sign-notes-v113");
    return data;
  }
  function checkSnapshot(data) {
    if (!object(data) || data.format !== 1 || !Number.isSafeInteger(data.revision) || data.revision < 0 || Object.keys(LEGACY).some(k=>k==="history"?!Array.isArray(data[k]):!object(data[k]))) throw new Error("保存データの形式が不正です。上書きは行いません。");
    if(data.countVersions===undefined)data.countVersions={};
    if(data.countEpoch===undefined)data.countEpoch=0;
    if(!object(data.countVersions)||!Number.isSafeInteger(data.countEpoch)||data.countEpoch<0)throw new Error("保存履歴の形式が不正です");
    return data;
  }
  function createStore({indexedDB:factory=window.indexedDB,legacy=window.localStorage}={}) {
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
    async function transact(mutator,recoverMissing=false){
      const db=await open();
      return new Promise((resolve,reject)=>{
        // One readwrite transaction serializes all tabs. A failed put/commit rolls back all fields.
        let tx;try{tx=db.transaction(STORE,"readwrite",{durability:"strict"});}catch(error){if(!(error instanceof TypeError))throw error;tx=db.transaction(STORE,"readwrite");}
        const store=tx.objectStore(STORE);
        let result, failure;
        tx.oncomplete=()=>{try{if(!legacy.getItem(MIGRATION_MARK))legacy.setItem(MIGRATION_MARK,"1");}catch(error){/* IDB commit remains authoritative. */}resolve(result);};
        tx.onabort=()=>reject(failure||tx.error||new Error("保存が中断されました"));
        const req=store.get(ROOT);
        req.onsuccess=()=>{
          try{
            const existing=req.result;
            if(recoverMissing&&existing!==undefined)throw new Error("既存データが見つかりました。上書きしません。");
            const data=existing===undefined?(recoverMissing?emptySnapshot():legacySnapshot(legacy)):checkSnapshot(existing);
            const value=mutator?mutator(data):undefined;
            if(value&&typeof value.then==="function")throw new Error("非同期の更新処理は使用できません");
            if(mutator){data.revision++;checkSnapshot(data);}
            if(existing===undefined||mutator)store.put(data,ROOT);
            result={data,value};
          }catch(error){failure=error;try{tx.abort();}catch(_){reject(error);}}
        };
      });
    }
    return Object.freeze({read:()=>transact(null),update:fn=>transact(fn),recoverEmpty:()=>transact(null,true)});
  }
  window.PhotoStorage=Object.freeze({createStore,LEGACY});
})();
