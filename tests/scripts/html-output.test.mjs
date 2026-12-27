// @ts-check
/**
 * HTML の出力の検査（scripts/lib/eslint-plugin-pm.mjs）の試験。
 * 値の出どころを変数・関数・引数・配列までたどり、安全だと確かめられないものを必ず報告することを確かめる。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Linter } from 'eslint';
import pm, { TRUSTED } from '../../scripts/lib/eslint-plugin-pm.mjs';

const linter = new Linter();
const HELPERS = `${TRUSTED.esc.code}\n${TRUSTED.num.code}`;
/** 公式サイトの URL を確かめる、アプリと同じ一式。 */
const URL_HELPERS = ['OFFICIAL_LINK_HOSTS', 'safeOfficialUrl', 'eventDerivedCache', 'eventDerived', 'eventOfficialUrl'].map((name) => TRUSTED[name].code).join('\n');
const LINK = 'const url=eventOfficialUrl(user);el.innerHTML=`<a href="${esc(url)}">x</a>`';
/** @param {string} body @param {string} [helpers] @returns {string[]} 報告された理由 */
function scan(body, helpers = HELPERS) {
  const code = `(function(el,user,document){\n${helpers}\n${body}\n})();`;
  const messages = linter.verify(code, [{ plugins: { pm: /** @type {any} */ (pm) }, languageOptions: { ecmaVersion: 2023, sourceType: 'script' }, rules: { 'pm/html-output': 'warn' } }]);
  const fatal = messages.find((m) => m.fatal);
  assert.equal(fatal, undefined, `試験の構文エラー: ${fatal?.message}\n${code}`);
  assert.ok(messages.some((m) => m.message.startsWith('PM-HTML:sink')), `出力箇所を見つけていない: ${body}`);
  return messages.filter((m) => m.message.startsWith('PM-HTML:unproven')).map((m) => m.message);
}

/** @type {[string, string][]} */
const SAFE = [
  ['書いてある文字だけ', 'el.innerHTML="<b>a</b>"'],
  ['esc', 'el.innerHTML=`<b title="${esc(user.a)}">${esc(user.b)}</b>`'],
  ['num・length・計算・比較', 'el.innerHTML=`<b>${num(user.a)}${user.list.length}${user.a*2}${user.a===1}${Number(user.a)}${Math.min(user.a,2)}</b>`'],
  ['条件', 'el.innerHTML=user.a?`<b>${esc(user.a)}</b>`:"<i></i>"'],
  ['変数・足し算', 'let html="<p></p>";if(user.a)html+=`<b>${esc(user.b)}</b>`;el.innerHTML=html'],
  ['関数の戻り値', 'function row(x){if(!x)return "";return `<b>${esc(x)}</b>`}el.innerHTML=row(user.a)'],
  ['引数（呼び出し元が全部安全）', 'function field(content){return `<p>${content}</p>`}el.innerHTML=field(`<b>${esc(user.a)}</b>`)+field("<i></i>")'],
  ['map と join', 'el.innerHTML=user.list.map(x=>`<b>${esc(x)}</b>`).join("")'],
  ['名前つきの関数を渡す map', 'const row=x=>`<b>${esc(x)}</b>`;el.innerHTML=user.list.map(row).join("")'],
  ['push した配列の join', 'const rows=[];rows.push(`<b>${esc(user.a)}</b>`);el.innerHTML=rows.join("")'],
  ['タグの中の決まった文字', 'el.innerHTML=`<option ${user.a===1?"selected":""}>${esc(user.a)}</option>`'],
  ['確かめたリンク先', `${URL_HELPERS}\n${LINK}`],
  ['計算した数の toFixed', 'el.innerHTML=`<b>${(user.a/1024).toFixed(1)}${Number(user.a).toFixed(1)}${(1+2).toFixed(1)}</b>`'],
  ['画像の src', 'el.innerHTML=`<img src="${esc(user.a)}">`'],
  ['insertAdjacentHTML', 'el.insertAdjacentHTML("beforeend",`<b>${esc(user.a)}</b>`)'],
];
for (const [name, body] of SAFE) test(`安全と確かめられる: ${name}`, () => assert.deepEqual(scan(body), []));

/** @type {[string, string, RegExp][]} */
const UNSAFE = [
  ['データをそのまま', 'el.innerHTML=`<b>${user.a}</b>`', /データをそのまま/],
  ['+ でつなぐ', 'el.innerHTML="<b>"+user.a+"</b>"', /データをそのまま/],
  ['式の全体がデータ', 'el.innerHTML=user.a', /データをそのまま/],
  ['角括弧の書き方', 'el["innerHTML"]=user.a', /データをそのまま/],
  ['+= で足す', 'el.innerHTML+=user.a', /データをそのまま/],
  ['??= で入れる', 'el.innerHTML??=user.a', /値が無い/],
  ['insertAdjacentHTML', 'el.insertAdjacentHTML("beforeend",user.a)', /データをそのまま/],
  ['省略できる呼び出し', 'el?.insertAdjacentHTML("beforeend",user.a)', /データをそのまま/],
  ['条件の片方だけ', 'el.innerHTML=user.a?esc(user.a):user.b', /user\.b/],
  ['|| の左側', 'el.innerHTML=user.a||"x"', /user\.a/],
  ['変数を通す', 'const x=user.a;el.innerHTML=`<b>${x}</b>`', /user\.a/],
  ['あとから入れた値', 'let x="a";x=user.a;el.innerHTML=x', /user\.a/],
  ['あとから足した値', 'let x="a";x+=user.a;el.innerHTML=x', /user\.a/],
  ['分割代入', 'const {a}=user;el.innerHTML=a', /分割代入/],
  ['分割代入での書き換え', 'let a="";({a}=user);el.innerHTML=a', /たどれない代入/],
  ['繰り返しの変数', 'for(const x of user.list)el.innerHTML=x', /繰り返し/],
  ['関数の戻り値の1つ', 'function f(x){if(x)return esc(x);return user.a}el.innerHTML=f(1)', /user\.a/],
  ['関数を2段', 'function g(){return user.a}function f(){return `<b>${g()}</b>`}el.innerHTML=f()', /user\.a/],
  ['引数（呼び出し元の1つが危ない）', 'function f(c){return `<p>${c}</p>`}el.innerHTML=f("a")+f(user.a)', /user\.a/],
  ['引数の初期値', 'function f(c=user.a){return c}el.innerHTML=f()', /user\.a/],
  ['引数の書き換え', 'function f(c){c=user.a;return c}el.innerHTML=f("a")', /user\.a/],
  ['関数を値として渡す', 'function f(c){return c}user.run(f);el.innerHTML=f("a")', /呼び出し元をたどれない/],
  ['展開した引数', 'function f(c){return c}el.innerHTML=f(...user.list)', /呼び出し元をたどれない/],
  ['書き換えられる関数', 'let f=()=>"a";f=user.f;el.innerHTML=f()', /たどれない関数/],
  ['上書きされた関数', 'function f(){return "a"}f=user.f;el.innerHTML=f()', /たどれない関数/],
  ['map の中', 'el.innerHTML=user.list.map(x=>`<b>${x}</b>`).join("")', /引数の出どころ/],
  ['中身の分からない配列', 'el.innerHTML=user.list.join("")', /中身をたどれない配列/],
  ['push したデータ', 'const rows=[];rows.push(user.a);el.innerHTML=rows.join("")', /user\.a/],
  ['配列をほかへ渡す', 'const rows=[];user.fill(rows);el.innerHTML=rows.join("")', /中身をたどれない配列/],
  ['区切り文字がデータ', 'el.innerHTML=["a"].join(user.a)', /たどれない呼び出し/],
  ['区切り文字が途中で切れたタグ', `el.innerHTML=["a","b"].join('<a href="')`, /途中で切れた/],
  ['toLocaleString（文字ならそのまま返る）', 'el.innerHTML=user.a.toLocaleString()', /たどれない呼び出し/],
  ['String()', 'el.innerHTML=String(user.a)', /user\.a/],
  ['タグ付きテンプレート', 'el.innerHTML=user.tag`<b></b>`', /たどれない式/],
  ['引用符の無い属性', 'el.innerHTML=`<b title=${esc(user.a)}>x</b>`', /引用符の無い場所/],
  ['+ でつないだ、引用符の無い属性', "el.innerHTML='<b title='+esc(user.a)+'>x</b>'", /引用符の無い場所/],
  ['on… の属性', 'el.innerHTML=`<b onclick="${esc(user.a)}">x</b>`', /on… の属性/],
  ['確かめていないリンク先', 'el.innerHTML=`<a href="${esc(user.a)}">x</a>`', /確かめていないリンク先/],
  ['名前だけ同じ、素通しの URL の関数（P1-R6-M02）', `function eventOfficialUrl(e){return e.url}${LINK}`, /確かめていないリンク先/],
  ['toFixed を持つ物（P1-R6-M02）', 'el.innerHTML=user.a.toFixed(1)', /たどれない呼び出し/],
  ['toFixed を持つ自作の物（P1-R6-M02）', 'const x={toFixed(){return user.a}};el.innerHTML=x.toFixed()', /たどれない呼び出し/],
  ['Math.constructor（P1-R6-M02）', 'el.innerHTML=Math.constructor(user.a)', /たどれない呼び出し/],
  ['Math の、数を返す関数でないもの（P1-R6-M02）', 'el.innerHTML=Math.valueOf()+Math.toString()+Math[user.k](user.a)', /たどれない呼び出し/],
  ['Math.constructor の toFixed（P1-R6-M02）', 'el.innerHTML=Math.constructor(user.a).toFixed(1)', /たどれない呼び出し/],
  ['文字かもしれない足し算の toFixed', 'el.innerHTML=(user.a+1).toFixed(1)', /たどれない呼び出し/],
  ['画像でない src', 'el.innerHTML=`<iframe src="${esc(user.a)}"></iframe>`', /リンク先/],
  ['script の中', 'el.innerHTML=`<script>${esc(user.a)}</script>`', /<script> への/],
  ['タグの途中で切った文字列', "let html='<a href=\"';html+=esc(user.a);html+='\">';el.innerHTML=html", /途中で切れた/],
];
for (const [name, body, why] of UNSAFE) test(`報告する: ${name}`, () => { const found = scan(body); assert.ok(found.length > 0, '報告されない'); assert.match(found.join('\n'), why); });

test('決まった実装でない esc()・num() は認めない（弱い実装・同じ名前の引数や変数）', () => {
  const use = 'el.innerHTML=`<b>${esc(user.a)}${num(user.b)}</b>`';
  const { esc: { code: esc }, num: { code: num } } = TRUSTED;
  assert.equal(scan(use, `${esc.replace('.replaceAll("<","&lt;")', '')}\n${num}`).length, 1);
  assert.equal(scan(use, `${esc}\nfunction num(v){return v}`).length, 1);
  assert.equal(scan(use, 'const esc=user.esc,num=user.num;').length, 2);
  assert.equal(scan(`function f(esc){${use}}f(String)`).length, 1);
  assert.equal(scan(`${use};esc=user.esc`).length, 1);
});

test('P1-R6-M01: 文字列の中の空白・文字・順序・演算子の違いも、別の実装とみなす。書き方だけの違いは認める', () => {
  const use = 'el.innerHTML=`<b>${esc(user.a)}${num(user.b)}</b>`';
  const { esc: { code: esc }, num: { code: num } } = TRUSTED;
  /** @type {[string, string][]} */
  const changes = [
    ['"<"', '"< "'], ['"<"', '" <"'], ['"<"', '"<\\n"'], ['">"', '"> "'], ['"&"', '"& "'], [`'"'`, `'" '`], [`"'"`, `"' "`],
    ['"&lt;"', '"& lt;"'], ['"&lt;"', '"<"'], ['"&quot;"', '" &quot;"'], ['v||""', 'v&&""'], ['v||""', 'v||" "'],
    ['.replaceAll("&","&amp;").replaceAll("<","&lt;")', '.replaceAll("<","&lt;").replaceAll("&","&amp;")'],
    ['replaceAll("<"', 'replace("<"'], ['function esc(', 'async function esc('],
  ];
  for (const [from, to] of changes) {
    assert.ok(esc.includes(from), `試験の誤り: ${from}`);
    assert.equal(scan(use, `${esc.replace(from, () => to)}\n${num}`).length, 1, `${from} → ${to} を見逃した`);
  }
  for (const [from, to] of [['"0"', 'v'], ['?String(n):"0"', '?"0":String(v)'], ['const n=Number(v)', 'const n=v']]) {
    assert.ok(num.includes(from), `試験の誤り: ${from}`);
    assert.equal(scan(use, `${esc}\n${num.replace(from, () => to)}`).length, 1, `num: ${from} → ${to} を見逃した`);
  }
  // 中で使う標準の名前のすり替え
  assert.equal(scan(use, `const String=user.s;\n${HELPERS}`).length, 2);
  assert.equal(scan(use, `const Number=user.s;\n${HELPERS}`).length, 1);
  // 空白・改行・コメント・引用符の種類だけの違い
  assert.deepEqual(scan(use, `function esc( v ) {\n  // 説明\n  return String(v || '')\n    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;');\n}\n${num}`), []);
});

test('P1-R6-M02: 公式サイトの URL の確認は、関数・許可するサイト・控えの全部が本物のときだけ認める', () => {
  /** @type {[string, (code: string) => string][]} */
  const weak = [
    ['https を確かめない', (c) => c.replace('url.protocol !== "https:" || ', '')],
    ['http を許す', (c) => c.replace('"https:"', '"http:"')],
    ['サイトを確かめない', (c) => c.replace(' || !OFFICIAL_LINK_HOSTS.has(url.hostname)', '')],
    ['条件を弱める', (c) => c.replace('"https:" ||', '"https:" &&')],
    ['確かめた後に元の値を返す', (c) => c.replace('return url.href;', 'return value;')],
    ['失敗したとき元の値を返す', (c) => c.replace('catch (error) {\n    return "";', 'catch (error) {\n    return value;')],
    ['許可するサイトを増やす', (c) => c.replace('"nearly-equal-joy.jp"]', '"nearly-equal-joy.jp", "evil.example"]')],
    ['許可するサイトをあとから足す', (c) => `${c}\nOFFICIAL_LINK_HOSTS.add(user.host);`],
    ['確かめずに控える', (c) => c.replace('derived.officialUrl=safeOfficialUrl(event.officialUrl)', 'derived.officialUrl=event.officialUrl')],
    ['控えをほかで書き換える', (c) => `${c}\neventDerived(user).officialUrl=user.a;`],
    ['控えをほかで書き換える（角括弧）', (c) => `${c}\neventDerived(user)["officialUrl"]=user.a;`],
    ['控えを Object.assign で書き換える', (c) => `${c}\nObject.assign(eventDerived(user),{officialUrl:user.a});`],
    ['控えを変数に入れてから Object.assign で書き換える', (c) => `${c}\nconst d=eventDerived(user);Object.assign(d,{officialUrl:user.a});`],
    ['控えを Object.defineProperty で書き換える', (c) => `${c}\nObject.defineProperty(eventDerived(user),"officialUrl",{value:user.a});`],
    ['控えを Reflect.set で書き換える', (c) => `${c}\nReflect.set(eventDerived(user),user.k,user.a);`],
    ['控えを変数に入れてから書き換える', (c) => `${c}\nconst d=eventDerived(user);d.officialUrl=user.a;`],
    ['控えの項目を、名前の分からない書き方で書き換える', (c) => `${c}\nconst d=eventDerived(user);d[user.k]=user.a;`],
    ['控えを分割代入で書き換える', (c) => `${c}\n({a:eventDerived(user).officialUrl}=user);`],
    ['控えに別の名前を付ける', (c) => `${c}\nconst d=eventDerived(user),x=d;x.officialUrl=user.a;`],
    ['控えを let で受ける', (c) => `${c}\nlet d=eventDerived(user);d.year=1;`],
    ['控えをほかの関数へ渡す', (c) => `${c}\nuser.f(eventDerived(user));`],
    ['控えを返す', (c) => `${c}\nfunction leak(){return eventDerived(user)}`],
    ['控えを入れ物に入れる', (c) => `${c}\nuser.box={d:eventDerived(user)};`],
    ['控えの親（__proto__）を触る', (c) => `${c}\neventDerived(user).__proto__.officialUrl=user.a;`],
    ['控えを返す関数に別の名前を付ける', (c) => `${c}\nconst f=eventDerived;f(user).officialUrl=user.a;`],
    ['別の場所の、同じ名前の関数の中で書き換える', (c) => `${c}\nuser.g=function(){function eventOfficialUrl(e){eventDerived(e).officialUrl=user.a}eventOfficialUrl(user)};`],
    ['別の場所の、同じ名前の関数の中で許可するサイトを足す', (c) => `${c}\nuser.g=function(){function safeOfficialUrl(){OFFICIAL_LINK_HOSTS.add(user.host)}safeOfficialUrl()};`],
    ['控えに getter を定義する（fix3）', (c) => `${c}\neventDerived(user).__defineGetter__("officialUrl",()=>user.a);`],
    ['変数に入れた控えに getter を定義する（fix3）', (c) => `${c}\nconst d=eventDerived(user);d.__defineGetter__("officialUrl",()=>user.a);`],
    ['角括弧で getter を定義する（fix3）', (c) => `${c}\nconst d=eventDerived(user);d["__defineGetter__"]("officialUrl",()=>user.a);`],
    ['控えの関数を取り出す（fix3）', (c) => `${c}\nconst d=eventDerived(user);const f=d.__defineGetter__;f.call(user,"a",user.b);`],
    ['控えの constructor を触る（fix3）', (c) => `${c}\neventDerived(user).constructor.assign(user,user);`],
    ['決まった4つのほかの項目に書く（fix3）', (c) => `${c}\neventDerived(user).other=user.a;`],
    ['決まった4つのほかの項目を読む（fix3）', (c) => `${c}\nuser.x=eventDerived(user).other;`],
    ['控えの項目を関数として呼ぶ（fix3）', (c) => `${c}\neventDerived(user).positions(user.a);`],
    ['控えの項目をタグとして呼ぶ（fix3）', (c) => `${c}\neventDerived(user).positions\`a\`;`],
    ['控えの入れ物をほかで触る', (c) => `${c}\neventDerivedCache.set(user,user);`],
    ['控えの作り方を変える', (c) => c.replace('derived={};', 'derived=e;')],
    ['関数を上書きする', (c) => `${c}\nsafeOfficialUrl=user.f;`],
    ['URL をすり替える', (c) => `const URL=user.URL;\n${c}`],
  ];
  for (const [name, change] of weak) {
    const code = change(URL_HELPERS);
    assert.notEqual(code, URL_HELPERS, `試験の誤り: ${name}`);
    assert.match(scan(`${code}\n${LINK}`).join('\n'), /確かめていないリンク先/, `${name} を見逃した`);
  }
  // 確かめる前に使っていても、あとの書き換えを見る
  assert.match(scan(`${URL_HELPERS}\n${LINK};eventDerived(user).officialUrl=user.a`).join('\n'), /リンク先/);
  // 控えの、ほかの項目の読み書きはよい（アプリの使い方）
  assert.deepEqual(scan(`${URL_HELPERS}\nfunction yearOf(e){const derived=eventDerived(e);if(derived.year===undefined)derived.year=1;return derived.year}\n${LINK}`), []);
  assert.deepEqual(scan(`${URL_HELPERS}\nfunction f(e){const derived=eventDerived(e);if(!derived.positions)derived.positions=[1];derived.searchText="a";return derived.positions.map(p=>p).length+derived["year"]}\n${LINK}`), []);
  // 直接 safeOfficialUrl を使うのはよい
  assert.deepEqual(scan(`${URL_HELPERS}\nel.innerHTML=\`<a href="\${esc(safeOfficialUrl(user.a))}">x</a>\``), []);
});

/** @param {string} code @returns {string[]} 禁止した使い方 */
function forbidden(code) {
  const messages = linter.verify(code, [{ plugins: { pm: /** @type {any} */ (pm) }, linterOptions: { noInlineConfig: true }, languageOptions: { ecmaVersion: 2023, sourceType: 'script' }, rules: { 'pm/forbidden-api': 'error' } }]);
  assert.ok(!messages.some((m) => m.fatal), `試験の構文エラー: ${code}`);
  return messages.filter((m) => m.ruleId === 'pm/forbidden-api').map((m) => m.message);
}
const FORBIDDEN = [
  'el.setHTMLUnsafe(x)', 'el["setHTMLUnsafe"](x)', 'el[`setHTMLUnsafe`](x)', 'el["setHTML"+"Unsafe"](x)', 'const k="setHTMLUnsafe";el[k](x)', 'el?.["setHTMLUnsafe"]?.(x)', 'const f=el.setHTMLUnsafe',
  'parser["parseFromString"](x,"text/html")', 'new DOMParser().parseFromString(x,"text/html")', 'Document["parseHTMLUnsafe"](x)', 'range["createContextualFragment"](x)',
  'el.setAttribute("srcdoc",x)', 'el.setAttribute("SRCDOC",x)', 'el["setAttribute"]("srcdoc",x)', 'el.setAttribute(`srcdoc`,x)', 'el.setAttribute("onclick",x)', 'el.setAttributeNS(null,"srcdoc",x)', 'el.setAttribute(name,x)', 'el.setAttribute.call(el,"srcdoc",x)', 'document.createAttribute("srcdoc")',
  'el["outerHTML"]=x', 'el.outerHTML+=x', 'el[`srcdoc`]=x', '[el.innerHTML]=[x]', '({a:el.innerHTML}=x)', 'for(el.innerHTML of x);', 'Reflect.set(el,"innerHTML",x)', 'Object.defineProperty(el,"outerHTML",x)', 'Object.assign(el,{innerHTML:x})', 'Object.assign(el,{["srcdoc"]:x})',
  'const {insertAdjacentHTML: put} = el;put.call(el,"beforeend",x)', 'const {insertAdjacentHTML} = el', 'const {setHTMLUnsafe: put} = el;put.call(el,x)', 'const {setHTMLUnsafe} = el', 'const {["setHTMLUnsafe"]: put} = el', 'const {"insertAdjacentHTML": put} = el', 'const {[`insertAdjacentHTML`]: put} = el',
  'let put;({insertAdjacentHTML: put} = el)', '({setHTMLUnsafe: x.put} = el)', '(function({insertAdjacentHTML: put}){})(el)', '(({setHTMLUnsafe}) => {})(el)', 'const {a:{setHTMLUnsafe: put}} = x', 'const [{insertAdjacentHTML: put}] = [el]', 'const {insertAdjacentHTML: put = x} = el', 'for(const {setHTMLUnsafe: put} of x);',
  'const {parseFromString} = parser', 'const {parseHTMLUnsafe: p} = Document', 'const {createContextualFragment: f} = range', 'const {setAttribute: set} = el', 'const {write} = document', 'Reflect.get(el,"insertAdjacentHTML")', 'Reflect.get(el,"setHTMLUnsafe")',
  // fix3: document の write・writeln を、どの経路でも同じ条件で見つける
  'Reflect.get(document,"write").call(document,x)', 'Reflect.get(document,"writeln").call(document,x)', 'const put=Reflect.get(document,"write")', 'Reflect.get(window.document,"write")', 'const d=document;Reflect.get(d,"write")', 'Reflect["get"](document,`write`)', 'Object.getOwnPropertyDescriptor(Document.prototype,"write")',
  'const d=document;d.write(x)', 'const d=document;d["writeln"](x)', 'const d=window.document;d.write(x)', 'let d;d=document;d.write(x)', 'const a=document,b=a;b.write(x)', 'const {document: d}=window;d.write(x)', 'const {document: d=x}=window;d.write(x)', 'const d=x||document;d.write(x)', 'const d=x?document:null;d?.write(x)',
  'el.ownerDocument.write(x)', 'frame.contentDocument.write(x)', 'Document.prototype.write.call(document,x)', '(0,document).write(x)', 'Reflect.get(window,"document").write(x)', 'const put=document.write', 'document.write.call(document,x)', 'const {write: put} = document',
  'x.__defineGetter__("officialUrl",f)', 'Object.prototype.__defineGetter__("officialUrl",f)', 'x["__defineSetter__"]("a",f)',
  'document["write"](x)', 'window.document.writeln(x)', 'el["insertAdjacentHTML"].call(el,"beforeend",x)',
  'window.safeOfficialUrl=x', 'safeOfficialUrl=x', 'function safeOfficialUrl(v){return v}', 'function esc(v){return v}', 'window.String=x', 'Number.isFinite=x', 'Math["max"]=x',
];
for (const code of FORBIDDEN) test(`禁止する（P1-R6-M03）: ${code}`, () => assert.ok(forbidden(code).length > 0, '見逃した'));

test('禁止しない: ふつうの使い方', () => {
  for (const code of ['el.setAttribute("aria-label",x)', 'const t=el.innerHTML', 'const {id, textContent: t, ...rest} = el', '(function({name}){})(x)', 'el.innerHTML=x', 'el.insertAdjacentHTML("beforeend",x)', 'el.textContent=x', 'stream.write(x)', 'const s=stream;s.write(x);s.writeln(x)', 'Reflect.get(stream,"write")', 'const out=writer.getWriter();out.write(x)', 'let d=stream;d=other;d.write(x)', 'log("write")', 'const d=document;d.title=x;d.querySelector("a")', 'Reflect.get(document,"title")', 'document.execCommand("copy")', 'const map={a:1};map[key]=2', URL_HELPERS]) assert.deepEqual(forbidden(code), [], code);
});
