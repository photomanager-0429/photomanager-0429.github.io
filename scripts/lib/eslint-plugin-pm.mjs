// @ts-check
/**
 * プロジェクト専用の ESLint ルール。
 *
 * pm/html-output:
 *   画面へ HTML として渡す文字列（innerHTML / insertAdjacentHTML）について、差し込む値の出どころを
 *   変数・関数の戻り値・引数・配列の join までたどり、次のどれかだと確かめられないものを報告する。
 *     - コードに直接書いた文字
 *     - 数・真偽値（num()・Number()・length・計算・比較）
 *     - esc() を通した文字
 *   報告するのは「安全だと確かめられなかった箇所」で、1件でもあれば security-scan が失敗する。
 *
 * 入る場所も見る:
 *     - タグの中の、引用符で囲まれていない場所 … データは esc() を通しても不可
 *     - on… の属性 … 何も差し込めない
 *     - href などのリンク先 … URL を確かめる関数（URL_SOURCES）の結果だけ
 *     - タグや引用符の途中で切れた文字列 … 不可（続きの場所を確かめられないため）
 *
 * 信用する関数（esc・num・公式サイトの URL の確認）は、名前では信用しない。決まった実装（TRUSTED）と構文木が
 * 同じで、中で使っている名前も本物であるときだけ認める（P1-R6-M01・M02）。
 *
 * pm/forbidden-api:
 *   HTML や属性を文字列で入れる、ほかの方法（outerHTML・srcdoc・setHTMLUnsafe・parseFromString など）を禁止する。
 *   el["…"]・el[`…`] の書き方、関数を取り出して使う書き方も見る（P1-R6-M03）。
 *
 * 限界（docs/phase0/RESIDUAL_RISKS.md R-02）:
 *   - 1ファイルの中だけをたどる
 *   - length・size は数とみなす
 *   - style 属性に入る値は、引用符から抜け出せないことだけを確かめる（CSS としての妥当性は見ない）
 *   - 要素のプロパティ名を変数で決める代入（el[key]=…）は追わない
 */

/**
 * 信用する定義。構文木（文字列の中身・演算子・順序をすべて含む。空白とコメントだけは無視）が同じものだけを認める。
 *   uses: 中で使ってよい、ほかの信用する定義。これ以外の名前は、ブラウザの標準のものでなければならない。
 *   only: この定義を使ってよい関数（ほかの場所から中身を変えられないようにする）。
 *   guard: この関数が返す控えの使い方。読み書きしてよいのは properties の項目だけで、そのうち property に書き込めるのは writer だけ。
 *     控えそのものを、ほかへ渡すことも、控えの関数を呼ぶことも認めない（P1-R6-M02）。アプリで控えの項目を増やすときは、ここにも加える。
 * アプリ側の実装を変えるときは、ここも同じ内容に変え、理由を残して監査を受ける。
 * @type {Readonly<Record<string, { code: string, uses?: string[], only?: string[], guard?: { properties: string[], property: string, writer: string } }>>}
 */
export const TRUSTED = Object.freeze({
  esc: { code: `function esc(v){return String(v||"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;")}` },
  num: { code: `function num(v){const n=Number(v);return Number.isFinite(n)?String(n):"0"}` },
  OFFICIAL_LINK_HOSTS: { code: 'const OFFICIAL_LINK_HOSTS = new Set(["equal-love.jp", "sp.equal-love.jp", "store.plusmember.jp", "not-equal-me.jp", "nearly-equal-joy.jp"]);', only: ['safeOfficialUrl'] },
  safeOfficialUrl: {
    uses: ['OFFICIAL_LINK_HOSTS'],
    code: `function safeOfficialUrl(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "https:" || !OFFICIAL_LINK_HOSTS.has(url.hostname)) return "";
    url.username = "";
    url.password = "";
    return url.href;
  } catch (error) {
    return "";
  }
}`,
  },
  eventDerivedCache: { code: 'const eventDerivedCache=new WeakMap();', only: ['eventDerived'] },
  eventDerived: { uses: ['eventDerivedCache'], guard: { properties: ['officialUrl', 'positions', 'year', 'searchText'], property: 'officialUrl', writer: 'eventOfficialUrl' }, code: 'function eventDerived(e){let derived=eventDerivedCache.get(e);if(!derived){derived={};eventDerivedCache.set(e,derived)}return derived;}' },
  eventOfficialUrl: {
    uses: ['eventDerived', 'safeOfficialUrl'],
    code: 'function eventOfficialUrl(event){const derived=eventDerived(event);if(derived.officialUrl===undefined)derived.officialUrl=safeOfficialUrl(event.officialUrl);return derived.officialUrl;}',
  },
});
/** 公式サイトの URL（https・決まったホスト）だけを返す関数。 */
const URL_SOURCES = ['eventOfficialUrl', 'safeOfficialUrl'];
const URL_ATTRIBUTES = new Set(['href', 'xlink:href', 'action', 'formaction', 'data', 'ping', 'poster', 'background']);
/** 必ず数を返す Math の関数。Math.constructor() などは含めない（P1-R6-M02）。 */
const MATH_FUNCTIONS = new Set(['abs', 'ceil', 'cos', 'floor', 'hypot', 'max', 'min', 'pow', 'random', 'round', 'sign', 'sin', 'sqrt', 'trunc']);
const NUMERIC_GLOBALS = new Set(['Number', 'parseInt', 'parseFloat', 'isFinite', 'isNaN', 'Boolean']);

/** @typedef {{ data: 'none'|'escaped'|'unsafe', markup: boolean, leaks: {node: any, why: string}[] }} Verdict */
const RANK = { none: 0, escaped: 1, unsafe: 2 };
/** @returns {Verdict} */
const fixed = () => ({ data: 'none', markup: false, leaks: [] });
/** @param {any} node @param {string} why @returns {Verdict} */
const unsafe = (node, why) => ({ data: 'unsafe', markup: false, leaks: [{ node, why }] });
/** @param {Verdict[]} list @returns {Verdict} */
const join = (list) => list.reduce(
  (a, b) => ({ data: RANK[b.data] > RANK[a.data] ? b.data : a.data, markup: a.markup || b.markup, leaks: [...a.leaks, ...b.leaks] }),
  fixed(),
);

const POSITION_KEYS = new Set(['type', 'parent', 'loc', 'range', 'start', 'end', 'raw', 'tokens', 'comments']);
/** 構文木を、位置と書き方の違い（空白・コメント・引用符の種類）を除いて文字にする。 @param {any} node @returns {string} */
function shape(node) {
  if (Array.isArray(node)) return `[${node.map(shape).join(',')}]`;
  if (node && typeof node === 'object' && typeof node.type === 'string') {
    return `${node.type}{${Object.keys(node).filter((key) => !POSITION_KEYS.has(key)).sort().map((key) => `${key}:${shape(node[key])}`).join(',')}}`;
  }
  if (node && typeof node === 'object') return `{${Object.keys(node).sort().map((key) => `${key}:${shape(node[key])}`).join(',')}}`;
  return `${typeof node}:${typeof node === 'string' ? JSON.stringify(node) : String(node)}`;
}

/** 名前の定義と、信用する定義かどうかを調べる道具。2つのルールで使う。 @param {any} context */
function inspector(context) {
  const source = context.sourceCode;
  /** @param {any} node @returns {any} 変数（見つからない・ブラウザの標準のものなら null） */
  const variableOf = (node) => {
    for (let scope = source.getScope(node); scope; scope = scope.upper) {
      const found = scope.set.get(node.name);
      if (found) return found.defs.length ? found : null;
    }
    return null;
  };
  /** @type {Map<any, boolean>} */ const cache = new Map();
  /** @param {any} variable @param {string} name @returns {boolean} 決まった実装そのものか */
  const isTrusted = (variable, name) => {
    if (!variable || variable.name !== name || variable.defs.length !== 1) return false;
    const known = cache.get(variable);
    if (known !== undefined) return known;
    cache.set(variable, false);
    const { code, uses = [], only, guard } = TRUSTED[name];
    const expected = context.languageOptions.parser.parse(code, { ecmaVersion: 2023, sourceType: 'script' }).body[0];
    const [def] = variable.defs;
    const constant = expected.type === 'VariableDeclaration';
    const same = constant
      ? def.type === 'Variable' && def.parent.kind === 'const' && shape(def.node) === shape(expected.declarations[0])
      : def.type === 'FunctionName' && shape(def.node) === shape(expected);
    if (!same || variable.references.some((/** @type {any} */ r) => r.isWrite() && !r.init)) return false;
    // 中で使っている名前が、すり替えられていないこと
    /** @param {any} id */
    const genuine = (id) => {
      const inner = variableOf(id);
      if (!inner) return !uses.includes(id.name);
      return inner === variable || within(inner.defs[0].node, def.node) || (uses.includes(id.name) && isTrusted(inner, id.name));
    };
    if (!identifiersIn(def.node).every(genuine)) return false;
    // 中身を変えられる値（一覧・控え）は、決まった関数の中だけで使われていること
    if (only && !variable.references.every((/** @type {any} */ r) => r.init || only.some((user) => insideFunction(r.identifier, variable.scope, user)))) return false;
    if (guard && !variable.references.every((/** @type {any} */ r) => isContained(r.identifier, variable.scope, guard))) return false;
    cache.set(variable, true);
    return true;
  };
  /** @param {any} inner @param {any} outer */
  const within = (inner, outer) => inner.range[0] >= outer.range[0] && inner.range[1] <= outer.range[1];
  /** その場所（scope）で定義した関数の中か。別の場所にある、同じ名前の関数は認めない。 @param {any} node @param {any} scope @param {string} name */
  const insideFunction = (node, scope, name) => {
    const fn = scope.set.get(name)?.defs[0]?.node;
    return fn?.type === 'FunctionDeclaration' && within(node, fn);
  };
  /**
   * 控えを返す関数の使い方が、決まった形だけか。認めるのは次の2つで、決まった項目（properties）の読み書きだけ。
   *   eventDerived(x).項目 ／ const derived=eventDerived(x); derived.項目
   * それ以外（Object.assign などの関数へ渡す・別の名前や入れ物に入れる・返す・分割代入）は、書き換えを追えないので認めない。
   * @param {any} id @param {any} scope @param {{ properties: string[], property: string, writer: string }} guard
   */
  const isContained = (id, scope, { properties, property, writer }) => {
    const call = id.parent;
    if (call.type !== 'CallExpression' || call.callee !== id) return false;
    /** @param {any} value 控えそのもの */
    const safeUse = (value) => {
      const member = value.parent;
      if (member.type !== 'MemberExpression' || member.object !== value) return false;
      const name = propertyName(member);
      if (!properties.includes(name)) return false;
      // 呼び出し（derived.項目(…)・new・タグ付きテンプレート）は、控えの中身を変えられるので認めない
      if ([member.parent.callee, member.parent.tag].includes(member)) return false;
      return !(name === property && isWriteTarget(member) && !insideFunction(member, scope, writer));
    };
    if (safeUse(call)) return true;
    const holder = call.parent;
    if (holder.type !== 'VariableDeclarator' || holder.init !== call || holder.id.type !== 'Identifier' || holder.parent.kind !== 'const') return false;
    return source.getDeclaredVariables(holder)[0].references.every((/** @type {any} */ r) => r.init || safeUse(r.identifier));
  };
  /** 値として使っている名前（プロパティ名・キーは除く）。 @param {any} root @returns {any[]} */
  const identifiersIn = (root) => {
    /** @type {any[]} */ const list = [];
    /** @param {any} node */
    const walk = (node) => {
      if (!node || typeof node.type !== 'string') return;
      if (node.type === 'Identifier') { list.push(node); return; }
      for (const key of source.visitorKeys[node.type] || []) {
        if (!node.computed && ((node.type === 'MemberExpression' && key === 'property') || (node.type === 'Property' && key === 'key'))) continue;
        for (const child of [node[key]].flat()) walk(child);
      }
    };
    walk(root);
    return list;
  };
  /** 書いてある文字だけで決まる値。 @param {any} node @returns {string|null} */
  const staticText = (node) => {
    if (!node) return null;
    if (node.type === 'Literal') return String(node.value);
    if (node.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0].value.cooked;
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      const [left, right] = [staticText(node.left), staticText(node.right)];
      return left === null || right === null ? null : left + right;
    }
    if (node.type === 'Identifier') {
      const variable = variableOf(node);
      const def = variable?.defs[0];
      if (variable?.defs.length === 1 && def.type === 'Variable' && def.parent.kind === 'const' && def.node.id.type === 'Identifier' && def.node.init?.type !== 'Identifier') return staticText(def.node.init);
    }
    return null;
  };
  /** プロパティの名前（変数で決まるときは空文字）。 @param {any} node MemberExpression @returns {string} */
  const propertyName = (node) => (node.computed ? staticText(node.property) ?? '' : node.property.name);
  return { variableOf, isTrusted, staticText, propertyName };
}

/**
 * HTML の文字列を先頭から読み、今いる場所を返す小さな状態機械。
 */
function htmlPosition() {
  const state = { where: /** @type {'text'|'tag'|'attribute'} */ ('text'), quote: '', name: '', tag: '', buffer: '' };
  return {
    state,
    /** @param {string} text */
    feed(text) {
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (state.where === 'text') {
          if (ch === '<' && /[a-z/!]/i.test(text[i + 1] ?? 'a')) {
            state.where = 'tag';
            state.buffer = '';
            state.tag = (/^[a-z][a-z0-9-]*/i.exec(text.slice(i + 1)) || [''])[0].toLowerCase();
          }
        } else if (state.where === 'tag') {
          if (ch === '>') state.where = 'text';
          else if (ch === '"' || ch === "'") {
            state.where = 'attribute';
            state.quote = ch;
            state.name = (/([^\s"'<>=/]+)\s*=\s*$/.exec(state.buffer) || ['', ''])[1].toLowerCase();
          } else state.buffer += ch;
        } else if (ch === state.quote) {
          state.where = 'tag';
          state.buffer = '';
        }
      }
    },
  };
}

/** @type {import('eslint').Rule.RuleModule} */
const htmlOutput = {
  meta: { type: 'problem', schema: [], messages: { unproven: 'PM-HTML:unproven:{{why}}:{{text}}', sink: 'PM-HTML:sink:{{name}}' } },
  create(context) {
    const source = context.sourceCode;
    /** @type {Set<any>} */ const active = new Set();

    const { variableOf, isTrusted, propertyName } = inspector(context);
    /** @param {any} node 関数の名前（Identifier） @returns {any} 書き換えられない関数の定義 */
    const functionOf = (node) => {
      const variable = variableOf(node);
      if (!variable || variable.defs.length !== 1) return null;
      const [def] = variable.defs;
      if (def.type === 'FunctionName') return variable.references.some((/** @type {any} */ r) => r.isWrite()) ? null : def.node;
      if (def.type === 'Variable' && def.parent.kind === 'const' && /^(Arrow)?Function/.test(def.node.init?.type || '')) return def.node.init;
      return null;
    };
    /** @param {any} node @param {string} name */
    const isHelper = (node, name) => node.type === 'Identifier' && node.name === name && isTrusted(variableOf(node), name);
    /** @param {any} node @param {string[]} names */
    const isGlobal = (node, names) => node.type === 'Identifier' && names.includes(node.name) && !variableOf(node);

    /** 循環（自分自身を使う定義）は、ほかの定義の判定に任せる。 @param {any} key @param {() => Verdict} fn */
    const once = (key, fn) => {
      if (active.has(key)) return fixed();
      active.add(key);
      try { return fn(); } finally { active.delete(key); }
    };

    /** @param {any} fn @returns {Verdict} 関数の戻り値 */
    const returned = (fn) => once(fn, () => {
      if (fn.async || fn.generator) return unsafe(fn, '戻り値をたどれない関数');
      if (fn.body.type !== 'BlockStatement') return classify(fn.body);
      /** @type {Verdict[]} */ const list = [];
      /** @param {any} node */
      const walk = (node) => {
        if (!node || typeof node.type !== 'string' || /Function/.test(node.type)) return;
        if (node.type === 'ReturnStatement') { if (node.argument) list.push(classify(node.argument)); return; }
        for (const key of source.visitorKeys[node.type] || []) for (const child of [node[key]].flat()) walk(child);
      };
      walk(fn.body);
      return join(list);
    });

    /** @param {any} variable @param {any} at @returns {Verdict} */
    const assigned = (variable, at) => {
      /** @type {Verdict[]} */ const list = [];
      for (const ref of /** @type {any[]} */ (variable.references)) {
        if (!ref.isWrite() || ref.init) continue;
        const parent = ref.identifier.parent;
        if (parent.type === 'UpdateExpression') continue;
        if (parent.type !== 'AssignmentExpression' || parent.left !== ref.identifier) return unsafe(at, 'たどれない代入');
        if (parent.operator === '=' || parent.operator === '+=') list.push(classify(parent.right));
        else if (/^(\|\||&&|\?\?)=$/.test(parent.operator)) list.push(classify(parent.right));
      }
      return join(list);
    };

    /** @param {any} node @returns {Verdict} */
    const identifier = (node) => {
      if (isGlobal(node, ['undefined', 'NaN', 'Infinity'])) return fixed();
      const variable = variableOf(node);
      if (!variable || variable.defs.length !== 1) return unsafe(node, '出どころをたどれない名前');
      const [def] = variable.defs;
      return once(variable, () => {
        if (def.type === 'Variable') {
          if (def.node.id.type !== 'Identifier') return unsafe(node, '分割代入で受け取った値');
          if (/^For(In|Of)Statement$/.test(def.parent.parent.type)) return unsafe(node, '繰り返しで受け取った値');
          if (def.parent.kind !== 'const' && variable.scope.type === 'global') return unsafe(node, 'ほかのファイルから書き換えられる変数');
          return join([def.node.init ? classify(def.node.init) : fixed(), assigned(variable, node)]);
        }
        if (def.type === 'Parameter') return join([parameter(def, variable, node), assigned(variable, node)]);
        return unsafe(node, 'たどれない名前');
      });
    };

    /** 引数は、その関数を呼んでいる全部の場所の値を調べる。 @param {any} def @param {any} variable @param {any} at @returns {Verdict} */
    const parameter = (def, variable, at) => {
      const fn = def.node;
      const index = fn.params.findIndex((/** @type {any} */ p) => p === def.name || (p.type === 'AssignmentPattern' && p.left === def.name));
      const nameNode = fn.type === 'FunctionDeclaration' ? fn.id : fn.parent.type === 'VariableDeclarator' && fn.parent.parent.kind === 'const' ? fn.parent.id : null;
      if (index < 0 || !nameNode || nameNode.type !== 'Identifier') return unsafe(at, '引数の出どころをたどれない');
      const owner = source.getDeclaredVariables(fn.type === 'FunctionDeclaration' ? fn : fn.parent).find((/** @type {any} */ v) => v.name === nameNode.name);
      if (!owner || owner.scope.type === 'global') return unsafe(at, 'ほかのファイルから呼べる関数の引数');
      /** @type {Verdict[]} */ const list = [];
      if (fn.params[index].type === 'AssignmentPattern') list.push(classify(fn.params[index].right));
      for (const ref of /** @type {any[]} */ (owner.references)) {
        if (ref.init) continue;
        const call = ref.identifier.parent;
        if (ref.isWrite() || call.type !== 'CallExpression' || call.callee !== ref.identifier) return unsafe(at, '呼び出し元をたどれない引数');
        if (call.arguments.slice(0, index + 1).some((/** @type {any} */ a) => a.type === 'SpreadElement')) return unsafe(at, '呼び出し元をたどれない引数');
        if (call.arguments[index]) list.push(classify(call.arguments[index]));
      }
      return join(list);
    };

    /** 配列の各要素（join する前）。 @param {any} node @returns {Verdict} */
    const elements = (node) => {
      if (node.type === 'ArrayExpression') return join(node.elements.map((/** @type {any} */ e) => (e && e.type !== 'SpreadElement' ? classify(e) : unsafe(node, '中身をたどれない配列'))));
      if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed) {
        const { object, property } = node.callee;
        const mapper = property.name === 'map' ? node.arguments[0] : property.name === 'from' && isGlobal(object, ['Array']) ? node.arguments[1] : null;
        if (mapper) {
          const fn = /^(Arrow)?FunctionExpression$/.test(mapper.type) ? mapper : mapper.type === 'Identifier' ? functionOf(mapper) : null;
          if (fn) return returned(fn);
        }
      }
      if (node.type === 'Identifier') {
        const variable = variableOf(node);
        const def = variable?.defs[0];
        if (variable && variable.defs.length === 1 && def.type === 'Variable' && def.parent.kind === 'const' && def.node.id.type === 'Identifier' && def.node.init) {
          const list = [elements(def.node.init)];
          for (const ref of variable.references) {
            if (ref.init) continue;
            const member = ref.identifier.parent;
            const call = member.type === 'MemberExpression' && member.object === ref.identifier && !member.computed ? member.parent : null;
            if (member.property?.name === 'length' && call) continue;
            if (!call || call.type !== 'CallExpression' || call.callee !== member || !['push', 'join'].includes(member.property.name)) return unsafe(node, '中身をたどれない配列');
            if (member.property.name === 'push') list.push(join(call.arguments.map(classify)));
          }
          return join(list);
        }
      }
      return unsafe(node, '中身をたどれない配列');
    };

    /** @param {any} node @returns {any} esc() の中身が URL を確かめた値か */
    const isCheckedUrl = (node) => {
      if (node.type !== 'CallExpression' || !isHelper(node.callee, 'esc') || node.arguments.length !== 1) return false;
      let value = node.arguments[0];
      if (value.type === 'Identifier') {
        const def = variableOf(value)?.defs[0];
        if (!def || def.type !== 'Variable' || def.parent.kind !== 'const' || def.node.id.type !== 'Identifier') return false;
        value = def.node.init;
      }
      return value?.type === 'CallExpression' && URL_SOURCES.some((name) => isHelper(value.callee, name));
    };

    /** 必ず数を返す Math の関数の呼び出しか。 @param {any} callee */
    const isMath = (callee) => callee.type === 'MemberExpression' && !callee.computed && isGlobal(callee.object, ['Math']) && MATH_FUNCTIONS.has(callee.property.name);
    /** 計算の結果など、必ず数になる式か。 @param {any} node @returns {boolean} */
    const isNumeric = (node) => {
      if (node.type === 'Literal') return typeof node.value === 'number';
      if (node.type === 'UnaryExpression') return ['+', '-', '~'].includes(node.operator);
      if (node.type === 'UpdateExpression') return true;
      if (node.type === 'BinaryExpression') return ['-', '*', '/', '%', '**', '|', '&', '^', '<<', '>>', '>>>'].includes(node.operator) || (node.operator === '+' && isNumeric(node.left) && isNumeric(node.right));
      if (node.type === 'ConditionalExpression') return isNumeric(node.consequent) && isNumeric(node.alternate);
      if (node.type === 'CallExpression') return isGlobal(node.callee, ['Number', 'parseInt', 'parseFloat']) || isMath(node.callee);
      return false;
    };

    /** 文字列のつなぎ（テンプレート・+）を、書いた順に「文字」と「値」に分ける。 @param {any} node @returns {any[]} */
    const parts = (node) => {
      if (node.type === 'Literal' && typeof node.value === 'string') return [node.value];
      if (node.type === 'TemplateLiteral') return node.quasis.flatMap((/** @type {any} */ q, /** @type {number} */ i) => [q.value.cooked, ...(node.expressions[i] ? [node.expressions[i]] : [])]);
      if (node.type === 'BinaryExpression' && node.operator === '+') return [...parts(node.left), ...parts(node.right)];
      return [node];
    };

    /** @param {any} node @returns {Verdict} */
    const text = (node) => {
      const position = htmlPosition();
      /** @type {Verdict[]} */ const list = [];
      let markup = false;
      for (const part of parts(node)) {
        if (typeof part === 'string') {
          position.feed(part);
          if (position.state.where !== 'text' || /<[a-z/!]/i.test(part)) markup = true;
          continue;
        }
        const verdict = classify(part);
        const { where, name, tag } = position.state;
        if (verdict.data === 'unsafe' || where === 'text') list.push(verdict);
        else if (where === 'attribute' && /^on/.test(name)) list.push(unsafe(part, 'on… の属性への差し込み'));
        else if (where === 'attribute' && verdict.markup) list.push(unsafe(part, '属性の中の HTML'));
        else if (verdict.data === 'none') list.push(verdict);
        else if (where === 'tag') list.push(unsafe(part, '引用符の無い場所へのデータの差し込み'));
        else if ((URL_ATTRIBUTES.has(name) || (name === 'src' && tag !== 'img')) && !isCheckedUrl(part)) list.push(unsafe(part, '確かめていないリンク先'));
        else if (name === 'srcdoc' || name === 'srcset') list.push(unsafe(part, `${name} への差し込み`));
        else list.push(verdict);
        if (/^(script|style|iframe|object|embed|template)$/.test(tag)) list.push(unsafe(part, `<${tag}> への差し込み`));
      }
      const result = join(list);
      result.markup = result.markup || markup;
      return position.state.where === 'text' ? result : join([result, unsafe(node, 'タグの途中で切れた HTML')]);
    };

    /** @param {any} node @returns {Verdict} */
    function classify(node) {
      switch (node.type) {
        case 'Literal':
          return typeof node.value === 'string' ? text(node) : fixed();
        case 'TemplateLiteral':
          return text(node);
        case 'BinaryExpression':
          return node.operator === '+' ? text(node) : fixed();
        case 'UnaryExpression':
        case 'UpdateExpression':
          return fixed();
        case 'ConditionalExpression':
          return join([classify(node.consequent), classify(node.alternate)]);
        case 'LogicalExpression':
          return join([classify(node.left), classify(node.right)]);
        case 'ChainExpression':
          return classify(node.expression);
        case 'Identifier':
          return identifier(node);
        case 'MemberExpression':
          return !node.computed && (node.property.name === 'length' || node.property.name === 'size') ? fixed() : unsafe(node, 'データをそのまま差し込んでいる');
        case 'CallExpression': {
          const { callee } = node;
          if (isHelper(callee, 'num')) return fixed();
          if (isHelper(callee, 'esc')) return { data: 'escaped', markup: false, leaks: [] };
          if (isGlobal(callee, [...NUMERIC_GLOBALS])) return fixed();
          if (isGlobal(callee, ['String']) && node.arguments.length === 1 && node.arguments[0].type !== 'SpreadElement') return classify(node.arguments[0]);
          if (callee.type === 'Identifier') {
            const fn = functionOf(callee);
            return fn ? returned(fn) : unsafe(node, '戻り値をたどれない関数');
          }
          if (callee.type === 'MemberExpression' && !callee.computed) {
            if (isMath(callee)) return fixed();
            if (callee.property.name === 'toFixed' && isNumeric(callee.object)) return fixed();
            if (callee.property.name === 'join' && node.arguments[0]?.type === 'Literal') return join([elements(callee.object), classify(node.arguments[0])]);
          }
          return unsafe(node, '戻り値をたどれない呼び出し');
        }
        default:
          return unsafe(node, 'たどれない式');
      }
    }

    /** @type {Set<any>} */ const reported = new Set();
    /** @param {any} at @param {any} value @param {string} name */
    const inspect = (at, value, name) => {
      context.report({ node: at, messageId: 'sink', data: { name } });
      const verdict = value ? classify(value) : unsafe(at, '値が無い');
      for (const { node, why } of verdict.leaks) {
        if (reported.has(node)) continue;
        reported.add(node);
        context.report({ node, messageId: 'unproven', data: { why, text: source.getText(node).replace(/\s+/g, ' ').slice(0, 100) } });
      }
    };
    /** 全体を読み終えてから調べる（あとに書いてある代入も見るため）。 @type {(() => void)[]} */
    const pending = [];
    return {
      /** @param {any} node */
      AssignmentExpression(node) {
        if (node.left.type === 'MemberExpression' && propertyName(node.left) === 'innerHTML') {
          pending.push(() => inspect(node, node.operator === '=' || node.operator === '+=' ? node.right : null, 'innerHTML'));
        }
      },
      /** @param {any} node */
      CallExpression(node) {
        if (node.callee.type === 'MemberExpression' && propertyName(node.callee) === 'insertAdjacentHTML') pending.push(() => inspect(node, node.arguments[1], 'insertAdjacentHTML'));
      },
      'Program:exit'() { for (const run of pending) run(); },
    };
  },
};

/** 代入される側か（分割代入・繰り返しの変数・delete・++ を含む）。 @param {any} node MemberExpression */
function isWriteTarget(node) {
  const { parent } = node;
  if (parent.type === 'AssignmentExpression' || parent.type === 'AssignmentPattern' || /^For(In|Of)Statement$/.test(parent.type)) return parent.left === node;
  if (parent.type === 'Property') return parent.value === node && parent.parent.type === 'ObjectPattern';
  return ['ArrayPattern', 'RestElement', 'UpdateExpression'].includes(parent.type) || (parent.type === 'UnaryExpression' && parent.operator === 'delete');
}

/** 文字列をそのまま HTML にするものと、値の中身をあとからすり替えるもの（__defineGetter__ など。P1-R6-M02）。使うこと自体を禁止する。 */
const BANNED_MEMBERS = new Set(['setHTMLUnsafe', 'parseHTMLUnsafe', 'parseFromString', 'createContextualFragment', 'createAttribute', 'createAttributeNS', 'setAttributeNode', 'setAttributeNodeNS', '__defineGetter__', '__defineSetter__']);
/** 直接呼び出すときだけ中身を確かめられるもの。取り出して使う書き方（分割代入・Reflect.get などを含む）を禁止する。 */
const DIRECT_CALL_ONLY = new Set(['insertAdjacentHTML', 'setAttribute', 'setAttributeNS']);
/** 信用する関数が使う、ブラウザの標準のもの。すり替えを禁止する。 */
const STANDARD = new Set(['String', 'Number', 'Math', 'URL', 'Set', 'WeakMap', 'Array', 'Object']);
/** 読むと document が得られるもの。 */
const DOCUMENT_PROPERTIES = new Set(['document', 'ownerDocument', 'contentDocument']);
const GLOBAL_OBJECTS = new Set(['window', 'self', 'globalThis', 'top', 'parent', 'frames']);
/** document から使うと HTML を書き込むもの。stream.write のような、ほかの物の write は対象外。 */
const DOCUMENT_WRITERS = new Set(['write', 'writeln']);
const HTML_PROPERTIES = new Set(['innerHTML', 'outerHTML', 'srcdoc']);
/** @param {string} name */
const isHtmlName = (name) => HTML_PROPERTIES.has(name) || BANNED_MEMBERS.has(name) || DIRECT_CALL_ONLY.has(name);

/** @type {import('eslint').Rule.RuleModule} */
const forbiddenApi = {
  meta: { type: 'problem', schema: [], messages: { forbidden: 'SECURITY:{{id}}' } },
  create(context) {
    const { variableOf, isTrusted, staticText, propertyName } = inspector(context);
    /** @param {any} node @param {string} id */
    const forbid = (node, id) => context.report({ node, messageId: 'forbidden', data: { id } });
    /** @type {Set<any>} */ const visiting = new Set();
    /**
     * document を指す式か（P1-R6-M03）。呼び出し・取り出し・Reflect.get のどれでも、この判定だけを使う。
     * document・window.document・ownerDocument・contentDocument・Document.prototype と、それを入れた変数（const・let・分割代入・あとからの代入）を認識する。
     * @param {any} node @returns {boolean}
     */
    const isDocument = (node) => {
      if (!node) return false;
      switch (node.type) {
        case 'Identifier': {
          if (node.name === 'document') return true;
          const variable = variableOf(node);
          if (!variable || visiting.has(variable)) return false;
          visiting.add(variable);
          try {
            return variable.defs.some((/** @type {any} */ def) => def.type === 'Variable' && def.node.init && bindsDocument(def.node.id, def.node.init, variable.name))
              || variable.references.some((/** @type {any} */ r) => {
                const at = r.identifier.parent;
                return r.isWrite() && !r.init && at.type === 'AssignmentExpression' && at.left === r.identifier && isDocument(at.right);
              });
          } finally { visiting.delete(variable); }
        }
        case 'MemberExpression': {
          const name = propertyName(node);
          return DOCUMENT_PROPERTIES.has(name) || (name === 'prototype' && ['Document', 'HTMLDocument'].includes(node.object.name ?? propertyName(node.object)));
        }
        case 'CallExpression':
          return node.callee.type === 'MemberExpression' && propertyName(node.callee) === 'get' && node.callee.object.name === 'Reflect' && DOCUMENT_PROPERTIES.has(staticText(node.arguments[1]) ?? '');
        case 'LogicalExpression':
          return isDocument(node.left) || isDocument(node.right);
        case 'ConditionalExpression':
          return isDocument(node.consequent) || isDocument(node.alternate);
        case 'AssignmentExpression':
          return isDocument(node.right);
        case 'SequenceExpression':
          return isDocument(node.expressions.at(-1));
        case 'ChainExpression':
          return isDocument(node.expression);
        default:
          return false;
      }
    };
    /** 変数の宣言で、name に document が入るか（const d=document・const {document: d}=window）。 @param {any} id @param {any} init @param {string} name @returns {boolean} */
    const bindsDocument = (id, init, name) => {
      if (id.type === 'Identifier') return isDocument(init);
      if (id.type !== 'ObjectPattern') return false;
      return id.properties.some((/** @type {any} */ p) => {
        const target = p.type === 'Property' && p.value.type === 'AssignmentPattern' ? p.value.left : p.value;
        return p.type === 'Property' && target.type === 'Identifier' && target.name === name && DOCUMENT_PROPERTIES.has(p.computed ? staticText(p.key) ?? '' : p.key.name ?? String(p.key.value));
      });
    };
    return {
      /** @param {any} node */
      MemberExpression(node) {
        const name = propertyName(node);
        const called = node.parent.type === 'CallExpression' && node.parent.callee === node;
        if (BANNED_MEMBERS.has(name)) forbid(node, name);
        if (DIRECT_CALL_ONLY.has(name) && !called) forbid(node, `${name}-alias`);
        if (DOCUMENT_WRITERS.has(name) && isDocument(node.object)) forbid(node, 'document-write');
        if (isWriteTarget(node)) {
          const simple = node.parent.type === 'AssignmentExpression';
          if (HTML_PROPERTIES.has(name) && !(name === 'innerHTML' && simple)) forbid(node, `${name}-assign`);
          if (Object.hasOwn(TRUSTED, name)) forbid(node, 'trusted-helper-overwrite');
          if ((GLOBAL_OBJECTS.has(node.object.name) && STANDARD.has(name)) || (STANDARD.has(node.object.name) && !variableOf(node.object))) forbid(node, 'standard-overwrite');
        }
      },
      /** @param {any} node */
      CallExpression(node) {
        const name = node.callee.type === 'MemberExpression' ? propertyName(node.callee) : '';
        if (name === 'setAttribute' || name === 'setAttributeNS') {
          const attribute = staticText(node.arguments[name === 'setAttribute' ? 0 : 1]);
          if (attribute === null) forbid(node, 'setAttribute-unknown-name');
          else if (/^(on|srcdoc$)/i.test(attribute.trim())) forbid(node, 'dangerous-attribute');
        } else if (node.arguments.some((/** @type {any} */ a) => a.type !== 'SpreadElement' && isHtmlName(staticText(a) ?? ''))) {
          forbid(node, 'html-property-by-name'); // Reflect.set(el, "innerHTML", …) など
        }
        // Reflect.get(document, "write") のように、document と名前を渡して取り出す書き方
        if (node.arguments.some((/** @type {any} */ a) => DOCUMENT_WRITERS.has(staticText(a) ?? '')) && node.arguments.some(isDocument)) forbid(node, 'document-write-by-name');
      },
      /** @param {any} node */
      Property(node) {
        const name = node.computed ? staticText(node.key) ?? '' : node.key.name ?? String(node.key.value);
        if (node.parent.type === 'ObjectExpression' && HTML_PROPERTIES.has(name)) forbid(node, 'html-property-key');
        // const {insertAdjacentHTML: put} = el のように、分割代入で取り出す書き方（引数・入れ子・代入を含む。P1-R6-M03）
        if (node.parent.type === 'ObjectPattern' && (BANNED_MEMBERS.has(name) || DIRECT_CALL_ONLY.has(name) || DOCUMENT_WRITERS.has(name))) forbid(node, `${name}-destructured`);
      },
      /** @param {any} node */
      AssignmentExpression(node) {
        if (node.left.type === 'Identifier' && Object.hasOwn(TRUSTED, node.left.name) && !variableOf(node.left)) forbid(node, 'trusted-helper-overwrite');
      },
      /** ほかのファイルと共有される場所に、同じ名前の別の関数を置いていないか。 @param {any} node */
      Program(node) {
        for (const statement of node.body) {
          const names = statement.type === 'FunctionDeclaration' ? [statement.id] : statement.type === 'VariableDeclaration' ? statement.declarations.map((/** @type {any} */ d) => d.id) : [];
          for (const id of names) if (id.type === 'Identifier' && Object.hasOwn(TRUSTED, id.name) && !isTrusted(variableOf(id), id.name)) forbid(statement, 'trusted-helper-overwrite');
        }
      },
    };
  },
};

export default { meta: { name: 'eslint-plugin-pm' }, rules: { 'html-output': htmlOutput, 'forbidden-api': forbiddenApi } };
