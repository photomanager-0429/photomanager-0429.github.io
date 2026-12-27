/* 写真の保存庫（カードの裏の写真・メンバー画像・封入生写真）。グループごとに別のデータベースを使う。
   ＝LOVE は今までと同じ名前。開く時にグループを1つ決め、後から変えられない。 */
(() => {
  "use strict";
  // データベースを1回だけ開く。失敗したら（retry の時は）次の呼び出しでもう一度開く
  function opener(name,version,upgrade,messages,retry){
    let promise=null;
    return ()=>{
      if(promise)return promise;
      promise=new Promise((resolve,reject)=>{
        if(!("indexedDB" in window)){reject(new Error(messages.unsupported));return;}
        const request=indexedDB.open(name,version);
        request.onupgradeneeded=()=>upgrade(request.result);
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error||new Error(messages.open));
        request.onblocked=()=>reject(new Error(messages.blocked));
      });
      if(retry)promise.catch(()=>{promise=null;});
      return promise;
    };
  }
  function ensureStore(db,name,keyPath){if(!db.objectStoreNames.contains(name))db.createObjectStore(name,{keyPath});}
  // 1回のまとまった読み書き。途中で失敗したら全部取り消されるので、2つのストアが食い違わない
  function pairTransaction(open,names,messages){
    return (mode,work)=>open().then(db=>new Promise((resolve,reject)=>{
      const transaction=db.transaction(names,mode);
      let output,settled=false;
      const fail=error=>{if(settled)return;settled=true;reject(error||new Error("写真データを処理できませんでした"));};
      try{output=work(transaction.objectStore(names[0]),transaction.objectStore(names[1]));}
      catch(error){try{transaction.abort();}catch(abortError){/* 中止できなくても、下で失敗として返す */}fail(error);return;}
      transaction.oncomplete=()=>{
        if(settled)return;
        settled=true;
        resolve(typeof output==="function"?output():output instanceof IDBRequest?output.result:output);
      };
      transaction.onerror=()=>fail(transaction.error);
      transaction.onabort=()=>fail(transaction.error||new Error(messages.aborted));
    }));
  }
  const PHOTO_MESSAGES=Object.freeze({
    unsupported:"このブラウザは端末内への写真保存に対応していません",
    open:"写真の保存領域を開けませんでした",
    blocked:"写真の保存領域の準備がブロックされています",
    aborted:"保存できませんでした。端末の空き容量を確認してください"
  });
  /** 封入生写真。戻り値は (mode,(items,photos)=>…) => Promise @param {string} groupId */
  function enclosed(groupId){
    const open=opener(PhotoGroups.storageName("equal-love-photo-manager-enclosed",groupId),1,db=>{ensureStore(db,"items","id");ensureStore(db,"photos","key");},PHOTO_MESSAGES,true);
    return pairTransaction(open,["items","photos"],PHOTO_MESSAGES);
  }
  /** カードの裏の写真。一覧用の小さい画像（thumbs）と、拡大用の大きい画像（fulls） @param {string} groupId */
  function setPhotos(groupId){
    const open=opener(PhotoGroups.storageName("equal-love-photo-manager-set-photos",groupId),1,db=>{ensureStore(db,"thumbs","key");ensureStore(db,"fulls","key");},PHOTO_MESSAGES,true);
    return pairTransaction(open,["thumbs","fulls"],PHOTO_MESSAGES);
  }
  /** メンバー画像。戻り値は (mode,store=>…) => Promise @param {string} groupId */
  function memberImages(groupId){
    const STORE="memberImages";
    const open=opener(PhotoGroups.storageName("equal-love-photo-manager-member-images",groupId),1,db=>ensureStore(db,STORE,"memberId"),{
      unsupported:"このブラウザは端末内画像保存に対応していません",
      open:"画像保存領域を開けませんでした",
      blocked:"画像保存領域の更新がブロックされています"
    },false);
    return (mode,operation)=>open().then(db=>new Promise((resolve,reject)=>{
      const transaction=db.transaction(STORE,mode);
      const store=transaction.objectStore(STORE);
      let request,result;
      let settled=false;
      const fail=error=>{
        if(settled)return;
        settled=true;
        reject(error||new Error("画像データを処理できませんでした"));
      };
      try{request=operation(store);}catch(error){fail(error);return;}
      if(request){
        request.onsuccess=()=>{result=request.result;};
        request.onerror=()=>fail(request.error||new Error("画像データを処理できませんでした"));
      }
      transaction.oncomplete=()=>{
        if(settled)return;
        settled=true;
        resolve(result);
      };
      transaction.onerror=()=>fail(transaction.error||new Error("画像データを保存できませんでした"));
      transaction.onabort=()=>fail(transaction.error||new Error("画像データの処理が中断されました"));
    }));
  }
  window.PhotoStore=Object.freeze({enclosed,setPhotos,memberImages});
})();
