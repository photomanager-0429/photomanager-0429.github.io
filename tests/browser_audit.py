"""Run with Python + playwright and Chromium (CHROMIUM_PATH optional). No external requests."""
import os,json,threading,functools,tempfile,hashlib,base64,re
from pathlib import Path
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parent.parent
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass
server=ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=str(ROOT)))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}/'
passes=[]
def check(name,test):
    assert test,name
    passes.append(name);print('PASS',name,flush=True)
READ='async()=> (await PhotoStorage.createStore().read()).data'
KEY='2017-08-01__hana__yori'
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM_PATH','/usr/bin/chromium'),args=['--no-sandbox'])
    ctx=browser.new_context(service_workers='allow',accept_downloads=True)
    # Abort external analytics to avoid sending test activity to any real service.
    ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(url) else r.abort())
    a=ctx.new_page();errors=[];a.on('pageerror',lambda e:errors.append(str(e)))
    a.add_init_script('''if(!localStorage.getItem('test-seeded')){localStorage.setItem('test-seeded','1');localStorage.setItem('equal-love-photo-manager-counts-v03',JSON.stringify({'2017-08-01__hana__yori':100}));localStorage.setItem('equal-love-photo-manager-signatures-v04',JSON.stringify({'2017-08-01__hana__yori':true}));localStorage.setItem('equal-love-photo-manager-notes-v110',JSON.stringify({'2017-08-01__hana':'old note'}));localStorage.setItem('equal-love-photo-manager-oshi-v099',JSON.stringify({'hana':'favorite'}));}''')
    a.goto(url);a.wait_for_function("!!document.getElementById('eventMatrixDashboardButton')?.onclick",timeout=10000)
    initial=a.evaluate(READ);check('legacy migration, 100 counts and oshi',initial['counts'][KEY]==100 and initial['oshis']['hana']=='favorite')
    a.wait_for_function('async()=> (await PhotoStorage.createStore().read()).data.signNotesDone')
    check('legacy signed note migration', 'old note' in a.evaluate(READ)['notes']['2017-08-01__hana'] and '直筆' in a.evaluate(READ)['notes']['2017-08-01__hana'])
    b=ctx.new_page();b.on('pageerror',lambda e:errors.append(str(e)));b.goto(url);b.wait_for_function("!!document.getElementById('eventMatrixDashboardButton')?.onclick")
    for p in [a,b]:
        p.locator('#eventMatrixDashboardButton').click();p.locator('#matrixEventSelect').select_option('2017-08-01')
    # Concurrent clicks in different tabs, same key; use evaluate to send without serial waits.
    sel='.matrix-plus[data-member="hana"][data-position="yori"]'
    a.evaluate('(sel)=>{for(let i=0;i<5;i++)document.querySelector(sel).click()}',sel)
    b.evaluate('(sel)=>{for(let i=0;i<5;i++)document.querySelector(sel).click()}',sel)
    a.wait_for_function(f'async()=> (await PhotoStorage.createStore().read()).data.counts["{KEY}"]===110',timeout=10000)
    check('two tabs simultaneous same-key increments',a.evaluate(READ)['counts'][KEY]==110)
    sel2='.matrix-plus[data-member="emiri"][data-position="chuu"]';b.evaluate('(s)=>document.querySelector(s).click()',sel2)
    a.wait_for_function('async()=> (await PhotoStorage.createStore().read()).data.counts["2017-08-01__emiri__chuu"]===1')
    check('two tabs distinct-key increments',a.evaluate(READ)['counts'][KEY]==110)
    # Inject failure at real IDB put, and ensure stored snapshot and UI remain unchanged.
    a.evaluate('''()=>{window.testOriginalPut=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){if(this.name==='snapshots')throw new DOMException('test quota','QuotaExceededError');return window.testOriginalPut.apply(this,args)}}''')
    a.evaluate('(s)=>document.querySelector(s).click()',sel)
    a.wait_for_function("document.getElementById('actionToast').textContent.includes('保存できませんでした')")
    check('save failure leaves stored count unchanged',a.evaluate(READ)['counts'][KEY]==110)
    check('save failure leaves displayed count unchanged',a.locator(sel).locator('..').locator('b').inner_text()=='110')
    a.evaluate('IDBObjectStore.prototype.put=window.testOriginalPut')
    # Rollback actual transaction after mutator changes and after queued put (forced abort).
    before=a.evaluate(READ)
    outcome=a.evaluate('''async()=>{try{await PhotoStorage.createStore().update(d=>{d.counts={bad:1};d.notes={};throw new Error('forced')});return false}catch(e){return true}}''')
    check('mutation exception rolls back all fields',outcome and a.evaluate(READ)==before)
    outcome=a.evaluate('''async()=>{const original=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){const r=original.apply(this,args);if(this.name==='snapshots')this.transaction.abort();return r};try{await PhotoStorage.createStore().update(d=>{d.counts={bad:1};d.notes={};});return false}catch(e){return true}finally{IDBObjectStore.prototype.put=original}}''')
    check('forced transaction abort after put preserves all fields',outcome and a.evaluate(READ)==before)
    # Backup UI, export round trip through normal validated import.
    b.close();a.reload();a.wait_for_function("!!document.getElementById('openSettingsButton')?.onclick")
    a.locator('#openSettingsButton').click();a.locator('[data-settings-page="backup"]').click()
    with a.expect_download() as dl: a.locator('#exportBackupButton').click()
    payload=json.loads(Path(dl.value.path()).read_text());check('actual backup export contains 110 counts',payload['data']['counts'][KEY]==110)
    payload['data']['counts'][KEY]=123;payload['data']['counts']['extra_event__hana__yori']=4
    payload['data']['notes']['extra_event__hana']='new note'
    a.locator('#importBackupInput').set_input_files({'name':'restore.json','mimeType':'application/json','buffer':json.dumps(payload).encode()})
    a.locator('#restoreBackupButton').wait_for();a.on('dialog',lambda d:d.accept());a.locator('#restoreBackupButton').click();a.wait_for_function(f'async()=> (await PhotoStorage.createStore().read()).data.counts["{KEY}"]===123')
    a.wait_for_function("!!document.getElementById('openSettingsButton')?.onclick")
    d=a.evaluate(READ);check('validated restore above 99 + underscore ID + note',d['counts']['extra_event__hana__yori']==4 and d['notes']['extra_event__hana']=='new note')
    check('pre-restore history contains previous data',any(h['data']['counts'].get(KEY)==110 for h in d['history']))
    check('legacy localStorage retained',a.evaluate("JSON.parse(localStorage.getItem('equal-love-photo-manager-counts-v03'))['2017-08-01__hana__yori']")==100)
    check('key rules reject delimiter and prototype names',a.evaluate("PhotoRules.eventId('extra_event')&&!PhotoRules.eventId('bad__event')&&!PhotoRules.eventId('constructor')"))
    # Generate valid formats in real browser; check mismatched and oversize headers.
    result=a.evaluate('''async()=>{const c=document.createElement('canvas');c.width=32;c.height=24;let out=[];for(const type of ['image/png','image/jpeg','image/webp']){const b=await new Promise(r=>c.toBlob(r,type));const bytes=new Uint8Array(await b.arrayBuffer());const d=PhotoImageSafety.checkDimensions(bytes,b.type);out.push(d.width===32&&d.height===24&&!PhotoImageSafety.headerMatches(bytes,b.type==='image/png'?'image/jpeg':'image/png'));if(b.type==='image/png'){new DataView(bytes.buffer).setUint32(16,30000);try{PhotoImageSafety.checkDimensions(bytes,b.type);out.push(false)}catch(e){out.push(true)}}}return out.every(Boolean)}''')
    check('real PNG/JPEG/WebP header validation, MIME mismatch and oversized image',result)
    # PWA: all new modules in cache, unrelated cache retained; offline reload.
    a.wait_for_function('async()=>!!(await navigator.serviceWorker.ready).active',timeout=10000)
    a.wait_for_function('!!navigator.serviceWorker.controller',timeout=10000)
    check('PWA caches all new modules',a.evaluate('''async()=>{const c=await caches.open('equal-love-photo-manager-public-v10114');return (await Promise.all(['rules','storage','backup','image-safety'].map(x=>c.match('./js/'+x+'.js?v=1.01.14')))).every(Boolean)}'''))
    ctx.set_offline(True);a.reload();a.wait_for_function("!!document.getElementById('eventMatrixDashboardButton')?.onclick",timeout=10000)
    check('offline reload retains collection',a.evaluate(READ)['counts'][KEY]==123)
    ctx.set_offline(False)
    check('no uncaught page errors',not errors)
    browser.close()
# master and CSP static assertions
html=(ROOT/'index.html').read_text();inline=re.search(r'<script>(.*?)</script>',html,re.S).group(1)
check('CSP hash matches existing inline script',base64.b64encode(hashlib.sha256(inline.encode()).digest()).decode() in html)
print(f'{len(passes)} tests passed')
server.shutdown()
