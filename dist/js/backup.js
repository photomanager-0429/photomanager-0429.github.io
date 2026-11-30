/* Pure backup transformations, shared by manual export and transactional history. */
(() => {
  "use strict";
  function payload(data,config,reason="manual"){
    return {app:"equal-love-photo-manager",backupVersion:2,schemaVersion:2,reason,exportedAt:new Date().toISOString(),sourceVersion:config.version,dataVersion:config.dataVersion||config.dataUpdatedAt||"",data:Object.fromEntries(["counts","signs","wants","oshis","notes","preferences"].map(k=>[k,structuredClone(data[k])]))};
  }
  function addHistory(data,config,reason){
    data.history=[payload(data,config,reason),...data.history.filter(item=>item&&item.app==="equal-love-photo-manager")].slice(0,Math.max(1,Math.min(20,Number(config.maxAutoBackups)||3)));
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
  window.PhotoBackup=Object.freeze({payload,addHistory,restore});
})();
