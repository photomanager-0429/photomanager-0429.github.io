/* No dependencies. Node VM with a deliberately small serial transaction test double.
   Tests application logic and error paths, NOT the real browser's IndexedDB engine. */
'use strict';
const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm'), assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const src=f=>fs.readFileSync(path.join(root,f),'utf8');
function legacyStore(seed={}){const map=new Map(Object.entries(seed));return {getItem:k=>map.has(k)?map.get(k):null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k),map};}
function fakeIDB(){
  let saved,tail=Promise.resolve(),putError=false,abortAfterPut=false,created=false;
  const db={objectStoreNames:{contains:()=>created},createObjectStore(){created=true;},close(){},transaction(){
    let resolveTurn;
    const previous=tail;tail=new Promise(r=>{resolveTurn=r;});
    let aborted=false,wrote=false,next,finished=false;
    const tx={error:null,abort(){if(aborted||finished)return;aborted=true;queueMicrotask(()=>{tx.onabort?.();resolveTurn();});},objectStore(){return {
      get(){const req={};previous.then(()=>{if(aborted)return;req.result=structuredClone(saved);req.onsuccess?.();if(!aborted){finished=true;if(wrote)saved=structuredClone(next);tx.oncomplete?.();resolveTurn();}});return req;},
      put(v){if(putError)throw new DOMException('injected quota','QuotaExceededError');next=structuredClone(v);wrote=true;if(abortAfterPut)tx.abort();return {};}
    };}};return tx;
  }};
  return {open(){const req={result:db};queueMicrotask(()=>{if(!created)req.onupgradeneeded?.();req.onsuccess?.();});return req;},fault(v){putError=v;},abortPut(v){abortAfterPut=v;},clear(){saved=undefined;}};
}
const factory=fakeIDB(),legacy=legacyStore({});
const ctx=vm.createContext({console,structuredClone,DOMException,Uint8Array,DataView,ArrayBuffer,TextEncoder,URLSearchParams,window:{indexedDB:factory,localStorage:legacy}});
for(const f of ['js/rules.js','js/groups.js','js/storage.js','js/backup.js','js/image-safety.js'])vm.runInContext(src(f),ctx,{filename:f});
Object.assign(ctx,ctx.window);
const {PhotoRules:rules,PhotoGroups:groups,PhotoStorage:storage,PhotoBackup:backup,PhotoImageSafety:images}=ctx;
const APP=src('js/app.js'), config=JSON.parse(src('data/config.json'));
const key='2017-08-01__hana__yori';let count=0;
async function test(name,fn){await fn();console.log('PASS '+name);count++;}
const same=(a,b)=>assert.equal(JSON.stringify(a),JSON.stringify(b));
function seed(){legacy.setItem(storage.LEGACY.counts,JSON.stringify({[key]:100}));legacy.setItem(storage.LEGACY.notes,JSON.stringify({'2017-08-01__hana':'original note'}));legacy.setItem(storage.LEGACY.signs,JSON.stringify({[key]:true}));legacy.setItem(storage.LEGACY.wants,JSON.stringify({[key]:true}));legacy.setItem(storage.LEGACY.oshis,JSON.stringify({hana:'favorite'}));legacy.setItem(storage.LEGACY.preferences,JSON.stringify({sort:'asc'}));legacy.setItem(storage.LEGACY.history,'[]');}
// Use exact production adjustCount function body in the VM; inject only its I/O dependency.
const adjustSrc=APP.slice(APP.indexOf('  function adjustCount('),APP.indexOf('  const OSHI_RANKS='));
const changeSrc=APP.slice(APP.indexOf('  async function changeSlotCount('),APP.indexOf('  // ---------- 演出',APP.indexOf('  async function changeSlotCount(')));
function appHarness(store){
  const harness=vm.createContext({PhotoRules:rules,store,console,ui:{success:0,refresh:0,toast:0},state:{mode:'all'},k:(e,m,p)=>`${e}__${m}__${p}`});
  vm.runInContext(`async function commitCollection(fn){try{const result=await store.update(fn);return {ok:true,value:result.value};}catch(error){ui.toast++;return {ok:false,error};}}\nfunction complete(){return false;}function syncAfterUndo(){ui.refresh++;}function showUndoSnack(args){ui.success++;ui.last=args;}function pressBounce(){}function fanBurst(){}function playRowComplete(){}function playCompleteStamp(){}function showActionToast(){ui.toast++;}\n${adjustSrc}\n${changeSrc}`,harness);
  return harness;
}
(async()=>{
 seed();const a=storage.createStore({group:groups.DEFAULT_ID,indexedDB:factory,legacy}),b=storage.createStore({group:groups.DEFAULT_ID,indexedDB:factory,legacy});
 await test('legacy localStorage migrated once: counts/notes/signs/wants/oshi/preferences/history',async()=>{const d=(await a.read()).data;assert.equal(d.counts[key],100);assert.equal(d.notes['2017-08-01__hana'],'original note');assert.equal(d.signs[key],true);assert.equal(d.wants[key],true);assert.equal(d.oshis.hana,'favorite');assert.equal(d.preferences.sort,'asc');assert.equal(d.history.length,0);});
 await test('legacy source preserved and not reimported',async()=>{legacy.setItem(storage.LEGACY.counts,JSON.stringify({[key]:1}));assert.equal((await b.read()).data.counts[key],100);legacy.setItem(storage.LEGACY.counts,JSON.stringify({[key]:100}));});
 const A=appHarness(a),B=appHarness(b);
 const inc=(h,e='2017-08-01',m='hana',p='yori',delta=1,expect=null)=>h.adjustCount(e,m,p,delta,expect);
 await test('two clients update same key 50 times without lost increments (simulated IDB)',async()=>{await Promise.all(Array.from({length:50},(_,i)=>inc(i%2?A:B)));assert.equal((await a.read()).data.counts[key],150);});
 await test('different member and event writes preserved',async()=>{await Promise.all([inc(A,'2017-08-01','emiri','chuu'),inc(B,'2017-09-01','hana','hiki')]);const d=(await a.read()).data;assert.equal(d.counts[key],150);assert.equal(d.counts['2017-08-01__emiri__chuu'],1);assert.equal(d.counts['2017-09-01__hana__hiki'],1);});
 await test('failed put leaves data and exact collection success UI path unchanged',async()=>{const before=(await a.read()).data;factory.fault(true);await A.changeSlotCount({isConnected:false},{id:'2017-08-01',work:'test'},{id:'hana',name:'test'},{id:'yori',name:'ヨリ'},1);factory.fault(false);same((await a.read()).data,before);assert.equal(A.ui.success,0);assert.equal(A.ui.refresh,0);assert.equal(A.ui.toast,1);});
 await test('successful collection update triggers UI after commit',async()=>{await A.changeSlotCount({isConnected:false},{id:'2017-08-01',work:'test'},{id:'hana',name:'test'},{id:'yori',name:'ヨリ'},1);assert.equal((await a.read()).data.counts[key],151);assert.equal(A.ui.success,1);assert.equal(A.ui.refresh,1);});
 await test('undo detects same-count ABA changes from another tab',async()=>{await inc(B,'2017-08-01','hana','yori',1);await inc(B,'2017-08-01','hana','yori',-1);assert.equal(await A.ui.last.undo(),null);assert.equal((await a.read()).data.counts[key],151);});
 await test('normal undo returns previous count',async()=>{await A.changeSlotCount({isConnected:false},{id:'2017-08-01',work:'test'},{id:'hana',name:'test'},{id:'yori',name:'ヨリ'},1);await A.ui.last.undo();assert.equal((await a.read()).data.counts[key],151);});
 await test('failed mutator rolls back multiple changed fields',async()=>{const before=(await a.read()).data;await assert.rejects(a.update(d=>{d.counts={};d.notes={};throw Error('test failure');}));same((await a.read()).data,before);});
 await test('forced abort after put preserves previous snapshot',async()=>{const before=(await a.read()).data;factory.abortPut(true);await assert.rejects(a.update(d=>{d.notes={};d.counts={};}));factory.abortPut(false);same((await a.read()).data,before);});
 await test('backup restore and before-restore history committed together',async()=>{await a.update(d=>{backup.addHistory(d,config,'before');backup.restore(d,{counts:{[key]:123,'extra_event__hana__yori':4},notes:{'extra_event__hana':'memo'},signs:{},wants:{},oshis:{},preferences:{}},config);});const d=(await a.read()).data;assert.equal(d.counts[key],123);assert.equal(d.counts['extra_event__hana__yori'],4);assert.equal(d.history[0].data.counts[key],151);assert.equal(d.notes['extra_event__hana'],'memo');});
 await test('backup restore failed put rolls back history and data',async()=>{const before=(await a.read()).data;factory.fault(true);await assert.rejects(a.update(d=>{backup.addHistory(d,config,'before failure');backup.restore(d,{counts:{[key]:5},signs:{},wants:{},notes:{},oshis:{},preferences:{}},config);}));factory.fault(false);same((await a.read()).data,before);});
 await test('legacy backup missing notes preserves current notes',async()=>{await a.update(d=>backup.restore(d,{counts:{[key]:123},signs:{},wants:{},oshis:{},preferences:{}},config));assert.equal((await a.read()).data.notes['extra_event__hana'],'memo');});
 await test('event ID migration collision fails closed',async()=>{const before=(await a.read()).data;await assert.rejects(a.update(d=>backup.restore(d,{counts:{'old__hana__yori':1,'new__hana__yori':2},signs:{},wants:{},oshis:{},preferences:{}},{eventIdMigrations:{old:'new'}})));same((await a.read()).data,before);});
 await test('count boundary and new IDs are consistent',async()=>{assert(rules.count(100));assert(!rules.count(-1));assert(!rules.count(1.1));assert(!rules.count(Number.MAX_SAFE_INTEGER+1));assert(rules.eventId('extra_event'));assert(!rules.eventId('bad__id'));assert(!rules.eventId('constructor'));assert(!rules.eventId('__proto__'));same(rules.splitKey('extra___hana__yori',3),['extra_','hana','yori']);assert.equal(rules.splitKey('bad__id__hana__yori',3).length,0);});
 await test('async mutator rejected without changing data',async()=>{const before=(await a.read()).data;await assert.rejects(a.update(async d=>{d.counts={};}));same((await a.read()).data,before);});
 await test('zero count never becomes negative',async()=>{await inc(A,'2017-08-01','emiri','hiki',-1);assert.equal((await a.read()).data.counts['2017-08-01__emiri__hiki'],undefined);});
 await test('large or wrong MIME image header rejected; valid PNG dimensions accepted',async()=>{const bytes=new Uint8Array(24);bytes.set([137,80,78,71,13,10,26,10]);bytes.set([73,72,68,82],12);const v=new DataView(bytes.buffer);v.setUint32(16,32);v.setUint32(20,24);same(images.checkDimensions(bytes,'image/png'),{width:32,height:24});assert(!images.headerMatches(bytes,'image/jpeg'));v.setUint32(16,50000);assert.throws(()=>images.checkDimensions(bytes,'image/png'));assert.throws(()=>images.checkDimensions(new Uint8Array(16),'image/webp'));});
 await test('no inline script, CSP allows own scripts only, and modules in cache',async()=>{const html=src('index.html'),v=config.version;assert(!/<script(?![^>]*\bsrc=)/.test(html));assert(html.includes("script-src 'self';"));for(const n of ['rules','storage','backup','image-safety']){assert(html.includes(`js/${n}.js?v=${v}`));assert(src('service-worker.js').includes(`js/${n}.js?v=${v}`));}assert(src('service-worker.js').includes('key !== CACHE_NAME'));});
 await test('all master IDs and positions pass shared key rules',async()=>{const events=JSON.parse(src('data/events.json')),members=JSON.parse(src('data/members.json')),positions=JSON.parse(src('data/positions.json'));assert.equal(events.length,260);assert.equal(members.length,12);for(const e of events)assert(rules.keyPart(e.id),e.id);for(const m of members)assert(rules.keyPart(m.id),m.id);for(const p of positions)assert(rules.keyPart(p.id),p.id);assert.equal(new Set(events.map(e=>e.id)).size,events.length);});
 await test('legacy data corruption fails closed, no overwrite',async()=>{const l=legacyStore({[storage.LEGACY.counts]:'{broken'});const f=fakeIDB();await assert.rejects(storage.createStore({group:groups.DEFAULT_ID,indexedDB:f,legacy:l}).read());assert.equal(l.getItem(storage.LEGACY.counts),'{broken');});
 await test('missing migrated database does not silently resurrect stale legacy data',async()=>{factory.clear();await assert.rejects(a.read(),/自動復元は停止/);assert.equal(JSON.parse(legacy.getItem(storage.LEGACY.counts))[key],100);});
 await test('explicit recovery creates empty store without overwriting legacy copy; refuses existing root',async()=>{await a.recoverEmpty();assert.equal(Object.keys((await a.read()).data.counts).length,0);assert.equal(JSON.parse(legacy.getItem(storage.LEGACY.counts))[key],100);await assert.rejects(a.recoverEmpty());});
 console.log(`${count} tests passed (VM / simulated IDB; no real browser claim)`);
})().catch(e=>{console.error(e);process.exitCode=1;});
