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
 * 限界（docs/phase0/RESIDUAL_RISKS.md R-02）:
 *   - 1ファイルの中だけをたどる。esc()・num() は決まった実装（SAFE_HELPERS）と一字一句同じものだけを認める
 *   - length・size は数とみなす
 *   - style 属性に入る値は、引用符から抜け出せないことだけを確かめる（CSS としての妥当性は見ない）
 *   - 要素のプロパティ名を変数で決める代入（el[key]=…）は追わない
 */

/** 認める実装。空白の違いだけを無視して比べる。 */
export const SAFE_HELPERS = Object.freeze({
  esc: `function esc(v){return String(v||"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("'","&#039;")}`,
  num: `function num(v){const n=Number(v);return Number.isFinite(n)?String(n):"0"}`,
});
/** 公式サイトの URL（https・決まったホスト）だけを返す関数。 */
const URL_SOURCES = new Set(['eventOfficialUrl', 'safeOfficialUrl']);
const URL_ATTRIBUTES = new Set(['href', 'xlink:href', 'action', 'formaction', 'data', 'ping', 'poster', 'background']);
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
/** @param {string} text */
const squash = (text) => text.replace(/\s+/g, '');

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

    /** @param {any} node @returns {any} 変数（見つからない・グローバルなら null） */
    const variableOf = (node) => {
      for (let scope = /** @type {any} */ (source.getScope(node)); scope; scope = scope.upper) {
        const found = scope.set.get(node.name);
        if (found) return found.defs.length ? found : null;
      }
      return null;
    };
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
    const isHelper = (node, name) => {
      if (node.type !== 'Identifier' || node.name !== name) return false;
      const fn = functionOf(node);
      return Boolean(fn) && squash(source.getText(fn)) === squash(/** @type {any} */ (SAFE_HELPERS)[name]);
    };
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
      return value?.type === 'CallExpression' && value.callee.type === 'Identifier' && URL_SOURCES.has(value.callee.name) && Boolean(functionOf(value.callee));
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
            if (isGlobal(callee.object, ['Math'])) return fixed();
            if (callee.property.name === 'toFixed') return fixed();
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
    /** @param {any} node @returns {string} プロパティ名 */
    const propertyName = (node) => (node.computed ? (node.property.type === 'Literal' ? String(node.property.value) : '') : node.property.name);

    return {
      /** @param {any} node */
      AssignmentExpression(node) {
        if (node.left.type === 'MemberExpression' && propertyName(node.left) === 'innerHTML') {
          if (node.operator === '=' || node.operator === '+=') inspect(node, node.right, 'innerHTML');
          else inspect(node, null, 'innerHTML');
        }
      },
      /** @param {any} node */
      CallExpression(node) {
        if (node.callee.type === 'MemberExpression' && propertyName(node.callee) === 'insertAdjacentHTML') inspect(node, node.arguments[1], 'insertAdjacentHTML');
      },
    };
  },
};

export default { meta: { name: 'eslint-plugin-pm' }, rules: { 'html-output': htmlOutput } };
