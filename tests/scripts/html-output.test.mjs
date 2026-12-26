// @ts-check
/**
 * HTML の出力の検査（scripts/lib/eslint-plugin-pm.mjs）の試験。
 * 値の出どころを変数・関数・引数・配列までたどり、安全だと確かめられないものを必ず報告することを確かめる。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Linter } from 'eslint';
import pm, { SAFE_HELPERS } from '../../scripts/lib/eslint-plugin-pm.mjs';

const linter = new Linter();
/** @param {string} body @param {string} [helpers] @returns {string[]} 報告された理由 */
function scan(body, helpers = `${SAFE_HELPERS.esc}\n${SAFE_HELPERS.num}`) {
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
  ['確かめたリンク先', 'function eventOfficialUrl(e){return e.url}const url=eventOfficialUrl(user);el.innerHTML=`<a href="${esc(url)}">x</a>`'],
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
  ['画像でない src', 'el.innerHTML=`<iframe src="${esc(user.a)}"></iframe>`', /リンク先/],
  ['script の中', 'el.innerHTML=`<script>${esc(user.a)}</script>`', /<script> への/],
  ['タグの途中で切った文字列', "let html='<a href=\"';html+=esc(user.a);html+='\">';el.innerHTML=html", /途中で切れた/],
];
for (const [name, body, why] of UNSAFE) test(`報告する: ${name}`, () => { const found = scan(body); assert.ok(found.length > 0, '報告されない'); assert.match(found.join('\n'), why); });

test('決まった実装でない esc()・num() は認めない（弱い実装・同じ名前の引数や変数）', () => {
  const use = 'el.innerHTML=`<b>${esc(user.a)}${num(user.b)}</b>`';
  assert.equal(scan(use, `${SAFE_HELPERS.esc.replace('.replaceAll("<","&lt;")', '')}\n${SAFE_HELPERS.num}`).length, 1);
  assert.equal(scan(use, `${SAFE_HELPERS.esc}\nfunction num(v){return v}`).length, 1);
  assert.equal(scan(use, 'const esc=user.esc,num=user.num;').length, 2);
  assert.equal(scan(`function f(esc){${use}}f(String)`).length, 1);
  assert.equal(scan(`${use};esc=user.esc`).length, 1);
});
