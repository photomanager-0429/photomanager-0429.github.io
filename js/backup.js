/* Pure backup transformations, shared by manual export and transactional history. */
(() => {
  "use strict";
  const APP="equal-love-photo-manager";
  const RESCUE_APP="equal-love-photo-manager-rescue-only"; // 復元できない「救出専用ファイル」の印
  const FIELDS=["counts","signs","wants","oshis","notes","preferences"];
  const LEGACY_SCHEMA_VERSION=2;
  const MAX_BYTES=5*1024*1024;
  const MAX_TEXT_FIELD=160;
  const NOTE_MAX=200;
  function payload(data,config,reason="manual"){
    return {app:APP,backupVersion:2,schemaVersion:2,reason,exportedAt:new Date().toISOString(),sourceVersion:config.version,dataVersion:config.dataVersion||config.dataUpdatedAt||"",data:Object.fromEntries(FIELDS.map(k=>[k,structuredClone(data[k])]))};
  }
  function addHistory(data,config,reason){
    data.history=[data.group&&data.group!==PhotoGroups.DEFAULT_ID?payloadV3({[data.group]:data},config,reason):payload(data,config,reason),...data.history.filter(item=>item&&item.app===APP)].slice(0,Math.max(1,Math.min(20,Number(config.maxAutoBackups)||3)));
  }
  function migrateMap(map,migrations,parts){
    const data=Object.create(null);let migrationCount=0;
    for(const [key,value] of Object.entries(map||{})){
      const ids=PhotoRules.splitKey(key,parts);
      if(ids.length!==parts)throw new Error("バックアップのキーが不正です");
      if(ids.length===parts&&Object.prototype.hasOwnProperty.call(migrations,ids[0])&&typeof migrations[ids[0]]==="string"&&migrations[ids[0]]&&migrations[ids[0]]!==ids[0]){
        if(!PhotoRules.keyPart(migrations[ids[0]]))throw new Error("移行先IDが不正です");
        ids[0]=migrations[ids[0]];migrationCount++;
      }
      const target=ids.join("__");
      if(Object.hasOwn(data,target)&&data[target]!==value)throw new Error("旧IDの移行先が重複しています。データを保持するため復元を中止します。");
      data[target]=value;
    }
    return {data,migrationCount};
  }
  function restore(data,backup,config){
    const migrations=config.eventIdMigrations||{};let migrated=0;
    for(const field of ["counts","signs","wants","notes"]){
      if(field==="notes"&&!backup.notes)continue;
      const result=migrateMap(backup[field],migrations,field==="notes"?2:3);
      data[field]=result.data;migrated+=result.migrationCount;
    }
    data.oshis=backup.oshis||{};data.preferences=backup.preferences||{};data.signNotesDone=false;
    data.countVersions={};data.countEpoch=data.revision+1;
    return migrated;
  }

  // ---------- 形式1・2の検査（Ver1.01.17 で js/app.js から移した。中身は同じ） ----------
  function validObject(value){
    return value!==null&&typeof value==="object"&&!Array.isArray(value);
  }
  function validDateString(value){return typeof value==="string"&&value.length<=64&&!Number.isNaN(Date.parse(value))}
  function cleanShortText(value,fallback="不明"){
    const text=String(value??fallback).replace(/[\u0000-\u001f\u007f]/g,"").trim();
    return (text||fallback).slice(0,MAX_TEXT_FIELD);
  }
  // Ver1.01.04：形が正しければ、今のデータに無いセットの行も消さずに保持する。
  // （追加データを読み込めなかった時や、あとでセットを外した時に、復元そのものが失敗しないようにするため）

  function backupKeyStatus(key,master){
    if(typeof key!=="string"||key.length<5||key.length>240)return "bad";
    const parts=PhotoRules.splitKey(key,3);
    if(parts.length!==3||!PhotoGroups.owns(PhotoGroups.DEFAULT_ID,key))return "bad";
    const [eventId,memberId,positionId]=parts;
    if(!PhotoGroups.owns(PhotoGroups.DEFAULT_ID,memberId))return "bad";
    const migrations=master.config.eventIdMigrations&&typeof master.config.eventIdMigrations==="object"?master.config.eventIdMigrations:{};
    const currentEventId=typeof migrations[eventId]==="string"?migrations[eventId]:eventId;
    const event=master.eventById(currentEventId);
    if(!event||!master.members.some(member=>member.id===memberId))return "unknown";
    return master.eventPositions(event).some(position=>position.id===positionId)?"ok":"unknown";
  }
  function backupEntryLimit(master){
    return master.members.length*master.events.reduce((sum,event)=>sum+master.eventPositions(event).length,0)+3000;
  }
  function sanitizeBackupMap(value,type,report,master){
    if(!validObject(value))throw new Error(`${type}データがオブジェクトではありません`);
    const entries=Object.entries(value);
    const maximum=backupEntryLimit(master);
    if(entries.length>maximum)throw new Error(`${type}データの件数が多すぎます`);
    const clean=Object.create(null);
    for(const [key,item] of entries){
      const status=backupKeyStatus(key,master);
      if(status==="bad")throw new Error(`${type}データに不正なキーがあります`);
      if(status==="unknown"&&report)report.unknown++;
      if(type==="所持"){
        const n=typeof item==="number"?item:typeof item==="string"&&/^\d+$/.test(item)?Number(item):NaN;
        if(!PhotoRules.count(n))throw new Error(`${type}データの値が不正です`);
        if(n>0)clean[key]=n;
      }else{
        if(item!==true&&item!==false)throw new Error(`${type}データの値が不正です`);
        if(item===true)clean[key]=true;
      }
    }
    return clean;
  }
  function sanitizePreferences(value,master){
    if(!validObject(value))return {};
    const out=Object.create(null);
    const memberIds=new Set(master.members.map(item=>item.id));
    const eventIds=new Set(master.events.map(item=>item.id));
    const positionIds=new Set(master.positions.map(item=>item.id));
    const categories=new Set(master.events.map(item=>item.category).filter(Boolean));
    const memberFields=["memberId","pageMemberId","missingMemberId"];
    memberFields.forEach(key=>{const v=String(value[key]||"");out[key]=memberIds.has(v)?v:""});
    ["quickEventId","matrixEventId"].forEach(key=>{const v=String(value[key]||"");out[key]=eventIds.has(v)?v:""});
    out.missingPositionId=positionIds.has(String(value.missingPositionId||""))?String(value.missingPositionId):"";
    out.category=categories.has(String(value.category||""))?String(value.category):"";
    out.missingCategory=categories.has(String(value.missingCategory||""))?String(value.missingCategory):"";
    ["yearFilter","missingYear","quickYear","matrixYear"].forEach(key=>{
      const v=String(value[key]||"");out[key]=/^20\d{2}$/.test(v)?v:"";
    });
    ["sort","missingEventOrder","quickOrder","matrixOrder"].forEach(key=>{
      out[key]=value[key]==="asc"?"asc":"desc";
    });
    ["search","missingSearch","quickSearch","matrixSearch"].forEach(key=>{out[key]=cleanShortText(value[key]||"","").slice(0,200)});
    out.ownership=master.ownershipValues.includes(value.ownership)?value.ownership:"";
    out.newFilter=value.newFilter==="new"?"new":"";
    out.oshiOnly=value.oshiOnly===true;
    return out;
  }
  function readLegacy(payload,master){
    if(!validObject(payload))throw new Error("JSONの中身が正しくありません");
    if(payload.app!==APP)throw new Error("別のアプリのバックアップです");
    if(![1,2].includes(Number(payload.backupVersion)))throw new Error("バックアップのバージョンが不正です");
    const schemaVersion=Number(payload.schemaVersion||1);
    if(!Number.isInteger(schemaVersion)||schemaVersion<1||schemaVersion>LEGACY_SCHEMA_VERSION)throw new Error("対応していないデータ形式です");
    if(!validDateString(payload.exportedAt))throw new Error("バックアップ作成日時がありません");
    if(!validObject(payload.data))throw new Error("バックアップデータがありません");
    const oshis=Object.create(null);
    if(validObject(payload.data.oshis)){
      const entries=Object.entries(payload.data.oshis);
      if(entries.length>master.members.length)throw new Error("推し設定の件数が多すぎます");
      entries.forEach(([id,rank])=>{if(master.members.some(member=>member.id===id)&&["favorite","oshi","interest"].includes(rank))oshis[id]=rank});
    }
    const report={unknown:0};
    return {
      exportedAt:new Date(payload.exportedAt),
      counts:sanitizeBackupMap(payload.data.counts,"所持",report,master),
      signs:sanitizeBackupMap(payload.data.signs,"直筆",report,master),
      wants:sanitizeBackupMap(payload.data.wants,"欲しい",report,master),
      notes:sanitizeBackupNotes(payload.data.notes,master),
      unknownCount:report.unknown,
      oshis,
      preferences:sanitizePreferences(payload.data.preferences,master),
      sourceVersion:cleanShortText(payload.sourceVersion),
      schemaVersion,
      dataVersion:cleanShortText(payload.dataVersion)
    };
  }
  // バックアップのメモ（"イベントID__メンバーID" → 文）を確かめる。古い版のバックアップには無いので、その時は null
  function sanitizeBackupNotes(value,master){
    if(value===undefined||value===null)return null;
    if(!validObject(value))throw new Error("メモデータがオブジェクトではありません");
    const entries=Object.entries(value);
    if(entries.length>backupEntryLimit(master))throw new Error("メモデータの件数が多すぎます");
    const clean=Object.create(null);
    for(const [key,text] of entries){
      const parts=PhotoRules.splitKey(key,2);
      if(parts.length!==2||!parts.every(id=>PhotoRules.keyPart(id)&&PhotoGroups.owns(PhotoGroups.DEFAULT_ID,id)))throw new Error("メモデータに不正なキーがあります");
      if(typeof text!=="string")throw new Error("メモデータの値が不正です");
      const cleaned=cleanNoteText(text);
      if(cleaned)clean[key]=cleaned;
    }
    return clean;
  }
  function cleanNoteText(value){
    return String(value??"").replace(/\r\n?/g,"\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g,"").trim().slice(0,NOTE_MAX);
  }

  // =====================================================================
  // 形式3（Ver1.01.17）: 1つのファイルに、グループごとに分けて入れる。
  //   読み込むか断るかは、ここの決まりだけで決める。衣装の一覧や、グループの公開の状態には頼らない。
  //   通った値は、直さずにそのまま返す（復元で、記録・メモ・推し・表示設定が変わらないようにするため）。
  //   公開した後は、決まりを変えない。変える時は形式の番号を上げる。
  // =====================================================================
  const FORMAT=3;
  const MAX_ENTRIES=400000;      // 全グループ・全項目の合計。5MB に入るのは約37万件までなので、正常なファイルは超えない
  const MAX_NOTE=1000;
  const MAX_PREFERENCES=100;
  const MAX_PREFERENCE_TEXT=10000;
  const RANKS=["favorite","oshi","interest"];
  const TOP_KEYS=["app","backupVersion","schemaVersion","reason","exportedAt","sourceVersion","groups"];
  function exactKeys(value,names,label){
    if(!validObject(value))throw new Error(`${label}がありません`);
    for(const name of names)if(!Object.hasOwn(value,name))throw new Error(`${label}の「${name}」がありません`);
    for(const name of Object.keys(value))if(!names.includes(name))throw new Error(`${label}に、この版で扱えない項目「${cleanShortText(name)}」があります`);
  }
  // 書き出す6項目。古い版から移した記録で、枚数が数字の「文字」になっているものだけ、数に直す（形式1・2の読み込みと同じ扱い）
  function part(data){
    const counts={};
    for(const [key,value] of Object.entries(data.counts))counts[key]=typeof value==="string"&&/^\d+$/.test(value)?Number(value):value;
    return {counts,signs:data.signs,wants:data.wants,oshis:data.oshis,notes:data.notes,preferences:data.preferences};
  }
  /** @param {Record<string, any>} records グループごとの記録 @param {any} config @param {string} reason @param {Record<string, string>} [dataVersions] */
  function payloadV3(records,config,reason,dataVersions={}){
    const groups={};
    for(const id of PhotoGroups.ids){
      if(!records[id])continue;
      groups[id]={dataVersion:String(dataVersions[id]||""),signNotesDone:records[id].signNotesDone===true,data:structuredClone(part(records[id]))};
    }
    return {app:APP,backupVersion:FORMAT,schemaVersion:FORMAT,reason,exportedAt:new Date().toISOString(),sourceVersion:config.version,groups};
  }
  function readMap(groupId,value,parts,label,valid,budget){
    if(!validObject(value))throw new Error(`${label}データがオブジェクトではありません`);
    const out=Object.create(null);
    for(const [key,item] of Object.entries(value)){
      if(++budget.count>MAX_ENTRIES)throw new Error("データの件数が多すぎます");
      // 衣装とメンバーの両方が、そのグループの ID であること（推しのキーはメンバーだけ）
      const ids=parts===1?[key].filter(PhotoRules.keyPart):PhotoRules.splitKey(key,parts);
      if(ids.length!==parts||!ids.slice(0,2).every(id=>PhotoGroups.owns(groupId,id)))throw new Error(`${label}データに不正なキーがあります`);
      if(!valid(item))throw new Error(`${label}データの値が不正です`);
      out[key]=item;
    }
    return out;
  }
  function readPreferences(value){
    if(!validObject(value))throw new Error("表示設定がオブジェクトではありません");
    const entries=Object.entries(value);
    if(entries.length>MAX_PREFERENCES)throw new Error("表示設定の件数が多すぎます");
    const out=Object.create(null);
    for(const [key,item] of entries){
      if(!/^[A-Za-z][A-Za-z0-9]{0,39}$/.test(key)||["constructor","prototype"].includes(key))throw new Error("表示設定の名前が不正です");
      if(!(item===null||typeof item==="boolean"||Number.isFinite(item)||(typeof item==="string"&&item.length<=MAX_PREFERENCE_TEXT)))throw new Error("表示設定の値が不正です");
      out[key]=item;
    }
    return out;
  }
  function readV3(payload){
    if(payload.schemaVersion!==FORMAT)throw new Error("対応していないデータ形式です");
    exactKeys(payload,TOP_KEYS,"バックアップ");
    if(!validDateString(payload.exportedAt))throw new Error("バックアップ作成日時がありません");
    if(!validObject(payload.groups)||!Object.keys(payload.groups).length)throw new Error("バックアップデータがありません");
    const budget={count:0},groups={};
    for(const [id,group] of Object.entries(payload.groups)){
      if(!PhotoGroups.has(id))throw new Error("この版で扱えないグループのデータが入っています");
      const name=PhotoGroups.get(id).name;
      exactKeys(group,["dataVersion","signNotesDone","data"],`${name}のデータ`);
      if(typeof group.dataVersion!=="string"||typeof group.signNotesDone!=="boolean")throw new Error(`${name}のデータの形式が不正です`);
      exactKeys(group.data,FIELDS,`${name}のデータ`);
      const flag=item=>item===true||item===false;
      groups[id]={
        dataVersion:cleanShortText(group.dataVersion,""),
        signNotesDone:group.signNotesDone,
        counts:readMap(id,group.data.counts,3,"所持",PhotoRules.count,budget),
        signs:readMap(id,group.data.signs,3,"直筆",flag,budget),
        wants:readMap(id,group.data.wants,3,"欲しい",flag,budget),
        notes:readMap(id,group.data.notes,2,"メモ",item=>typeof item==="string"&&item.length<=MAX_NOTE,budget),
        oshis:readMap(id,group.data.oshis,1,"推し",item=>RANKS.includes(item),budget),
        preferences:readPreferences(group.data.preferences)
      };
    }
    return {format:FORMAT,exportedAt:new Date(payload.exportedAt),sourceVersion:cleanShortText(payload.sourceVersion),groups};
  }
  /** 形式1〜3のファイルの中身を確かめて、使える形にする。master（衣装の一覧など）を使うのは形式1・2だけ。 @param {any} payload @param {any} master @returns {any} */
  function read(payload,master){
    if(validObject(payload)&&payload.app===RESCUE_APP)throw new Error("これは救出専用ファイルです。アプリでは復元できません。捨てずに保管してください");
    if(validObject(payload)&&payload.app===APP&&payload.backupVersion===FORMAT)return readV3(payload);
    return {format:2,...readLegacy(payload,master)};
  }
  /** 復元（形式3の、1つのグループの分）。直前の状態を、そのグループの履歴に残す。 @param {any} data @param {any} group @param {any} config @param {string} reason */
  function restoreGroup(data,group,config,reason){
    addHistory(data,config,reason);
    for(const field of FIELDS)data[field]=structuredClone(group[field]);
    data.signNotesDone=group.signNotesDone;
    data.countVersions={};data.countEpoch=data.revision+1;
  }
  // 項目の順番の違いは、違いとみなさない
  const canonical=map=>JSON.stringify(Object.entries(map).sort(([x],[y])=>x<y?-1:x>y?1:0));
  // 形式2で書き出した時に残るはずの中身。推しと表示設定は、今の一覧に合わせて整える仕様なので比べない。
  // 0枚・印なし・空のメモは「記録なし」と同じ意味なので、読み込みで省かれる（今までの仕様）
  function legacyView(data){
    const keep=(map,change=value=>value)=>Object.fromEntries(Object.entries(map).map(([key,value])=>[key,change(value)]).filter(([,value])=>value));
    return {counts:keep(part(data).counts),signs:keep(data.signs),wants:keep(data.wants),notes:keep(data.notes,cleanNoteText)};
  }
  /** 書き出すファイルを、読み込みと同じ検査に通し、中身が元の記録と同じかまで確かめる。 @returns {string} 問題（空なら復元できる） */
  function problemOf(text,records,master){
    if(new TextEncoder().encode(text).length>MAX_BYTES)return "ファイルが5MBを超えています";
    let parsed;
    try{parsed=read(JSON.parse(text),master);}catch(error){return error instanceof Error?error.message:"中身を確かめられませんでした";}
    const groups=parsed.format===FORMAT?parsed.groups:{[PhotoGroups.DEFAULT_ID]:parsed};
    const ids=Object.keys(records);
    if(ids.length!==Object.keys(groups).length)return "入っていないグループがあります";
    for(const id of ids){
      if(!groups[id])return "入っていないグループがあります";
      const source=parsed.format===FORMAT?part(records[id]):legacyView(records[id]);
      for(const field of Object.keys(source))if(canonical(groups[id][field]||{})!==canonical(source[field]))return "元の記録と同じ内容にできませんでした";
      if(parsed.format===FORMAT&&groups[id].signNotesDone!==(records[id].signNotesDone===true))return "元の記録と同じ内容にできませんでした";
    }
    return "";
  }
  // 形式2のファイルを復元した時に戻らない項目（形式2は、今の一覧に無い推しと表示設定を省く仕様）。あれば画面で知らせ、形式3での保存を案内する
  function omissions(data,parsed){
    const tidy=value=>typeof value==="string"?value.replace(/[\u0000-\u001f\u007f]/g,"").trim():value;
    const lost=[];
    if(Object.entries(data.oshis).some(([id,rank])=>parsed.oshis[id]!==rank))lost.push("推し設定");
    if(Object.entries(data.preferences).some(([key,value])=>!Object.hasOwn(parsed.preferences,key)||(value&&parsed.preferences[key]!==tidy(value))))lost.push("表示設定");
    return lost;
  }
  /**
   * 保存するファイルの中身を作る。復元できると確かめられたものだけを「バックアップ」にし、確かめられなければ「救出専用ファイル」にする。
   * omitted は、形式2のファイルを復元しても戻らない項目
   * @returns {{text: string, restorable: boolean, problem: string, bytes: number, omitted: string[]}}
   */
  function build(payloadObject,records,master,{pretty=false}={}){
    const size=text=>new TextEncoder().encode(text).length;
    let text=JSON.stringify(payloadObject,null,pretty?2:undefined);
    if(pretty&&size(text)>MAX_BYTES)text=JSON.stringify(payloadObject);
    const problem=problemOf(text,records,master);
    if(problem)text=JSON.stringify({...payloadObject,app:RESCUE_APP});
    const omitted=problem||payloadObject.backupVersion===FORMAT?[]:omissions(payloadObject.data,readLegacy(payloadObject,master));
    return {text,restorable:!problem,problem,bytes:size(text),omitted};
  }

  window.PhotoBackup=Object.freeze({APP,MAX_BYTES,NOTE_MAX,FORMAT,payload,addHistory,restore,read,payloadV3,restoreGroup,build,cleanNoteText,validObject,validDateString});
})();
