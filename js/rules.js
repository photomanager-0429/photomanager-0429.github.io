/* Shared validation for the main app and event-authoring tool. */
(() => {
  "use strict";
  const forbidden=new Set(["__proto__","prototype","constructor"]);
  function keyPart(value){return typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value)&&!value.includes("__")&&!forbidden.has(value);}
  function eventId(value){return keyPart(value)&&value.length>=3&&value.length<=40;}
  // Split from the right so a trailing single underscore in a legacy ID is preserved.
  function splitKey(key,parts){
    if(typeof key!=="string")return [];
    const result=[];let rest=key;
    for(let i=1;i<parts;i++){const at=rest.lastIndexOf("__");if(at<0)return [];result.unshift(rest.slice(at+2));rest=rest.slice(0,at);}
    result.unshift(rest);return result.every(keyPart)?result:[];
  }
  const MAX_COUNT=Number.MAX_SAFE_INTEGER;
  // 画面の操作で増やせる枚数（1種につき）。保存済みの記録とバックアップの復元には当てはめない
  const MAX_INPUT_COUNT=9999;
  function count(value){return typeof value==="number"&&Number.isSafeInteger(value)&&value>=0&&value<=MAX_COUNT;}
  window.PhotoRules=Object.freeze({keyPart,eventId,splitKey,count,MAX_COUNT,MAX_INPUT_COUNT});
})();
