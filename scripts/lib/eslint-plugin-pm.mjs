// @ts-check
/**
 * プロジェクト専用の ESLint ルール。
 *
 * pm/html-sink-interpolation:
 *   innerHTML への代入 / insertAdjacentHTML に渡す HTML 文字列の「補間 ${...}」を AST で分類して報告する。
 *   エスケープ済みか、定数か、数値か、内部ヘルパーか、未エスケープの可能性があるデータかを区別する。
 *   報告メッセージは  PM-HTML:<分類>:<出力先>  の形式。scripts/security-scan.mjs が集計し、
 *   「未エスケープの可能性（data / other）」が基準値を超えて増えたら失敗させる（ラチェット）。
 *
 * 注意: これはヒューリスティックな静的解析であり、安全性の証明ではない。
 *   - 'helper'（内部関数の戻り値）は中身を追跡しない
 *   - 'escaped' は呼び出し名が esc であることだけを見ており、esc() の実装の正しさは別途テストする
 */

const RANK = /** @type {Record<string, number>} */ ({ literal: 0, numeric: 0, escaped: 0, helper: 1, data: 2, other: 3 });
const NUMERIC_CALLS = new Set(['Number', 'parseInt', 'parseFloat', 'isFinite', 'isNaN']);
const NUMERIC_METHODS = new Set(['toFixed', 'toLocaleString', 'round', 'floor', 'ceil', 'max', 'min', 'abs']);
const HELPER_NAME = /(Html|HTML|Markup|Options|Vars|Style|Background|Badge|Chips?|Summary)$|^(render|build)[A-Z]/;

/** @param {string[]} categories */
const worst = (categories) => categories.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'literal');

/**
 * @param {any} node
 * @returns {string}
 */
function classify(node) {
  if (!node) return 'other';
  switch (node.type) {
    case 'Literal':
      return 'literal';
    case 'TemplateLiteral':
      return worst(node.expressions.map(classify));
    case 'ConditionalExpression':
      return worst([classify(node.consequent), classify(node.alternate)]);
    case 'LogicalExpression':
      return worst([classify(node.left), classify(node.right)]);
    case 'BinaryExpression':
      if (node.operator === '+') return worst([classify(node.left), classify(node.right)]);
      return 'numeric';
    case 'UnaryExpression':
      return 'numeric';
    case 'ChainExpression':
      return classify(node.expression);
    case 'MemberExpression':
      if (!node.computed && (node.property.name === 'length' || node.property.name === 'size')) return 'numeric';
      return 'data';
    case 'Identifier':
      return node.name === 'undefined' ? 'literal' : 'data';
    case 'CallExpression': {
      const callee = node.callee;
      if (callee.type === 'Identifier') {
        if (callee.name === 'esc') return 'escaped';
        if (NUMERIC_CALLS.has(callee.name)) return 'numeric';
        if (callee.name === 'String') return classify(node.arguments[0]);
        if (HELPER_NAME.test(callee.name)) return 'helper';
        return 'other';
      }
      if (callee.type === 'MemberExpression' && !callee.computed) {
        const name = callee.property.name;
        if (callee.object.type === 'Identifier' && callee.object.name === 'Math') return 'numeric';
        if (NUMERIC_METHODS.has(name)) return 'numeric';
        if (name === 'join' && callee.object.type === 'CallExpression') {
          const inner = callee.object.callee;
          const mapper = callee.object.arguments[0];
          if (inner.type === 'MemberExpression' && inner.property.name === 'map' && mapper && mapper.type === 'ArrowFunctionExpression' && mapper.body.type !== 'BlockStatement') {
            return classify(mapper.body);
          }
          return 'helper';
        }
        if (HELPER_NAME.test(name)) return 'helper';
      }
      return 'other';
    }
    default:
      return 'other';
  }
}

/** @type {import('eslint').Rule.RuleModule} */
const htmlSinkInterpolation = {
  meta: { type: 'problem', schema: [], messages: { report: 'PM-HTML:{{category}}:{{sink}}:{{text}}' } },
  create(context) {
    const source = context.sourceCode;
    /** @param {any} expression @param {string} sink */
    const inspect = (expression, sink) => {
      if (!expression) return;
      if (expression.type === 'TemplateLiteral') {
        for (const part of expression.expressions) {
          context.report({ node: part, messageId: 'report', data: { category: classify(part), sink, text: source.getText(part).replace(/\s+/g, ' ').slice(0, 80) } });
        }
        return;
      }
      if (expression.type === 'Literal') return;
      context.report({ node: expression, messageId: 'report', data: { category: `whole-${classify(expression)}`, sink, text: source.getText(expression).replace(/\s+/g, ' ').slice(0, 80) } });
    };
    return {
      AssignmentExpression(node) {
        if (node.left.type === 'MemberExpression' && !node.left.computed && /** @type {any} */ (node.left.property).name === 'innerHTML') inspect(node.right, 'innerHTML');
      },
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type === 'MemberExpression' && !callee.computed && /** @type {any} */ (callee.property).name === 'insertAdjacentHTML') inspect(node.arguments[1], 'insertAdjacentHTML');
      },
    };
  },
};

export default { meta: { name: 'eslint-plugin-pm' }, rules: { 'html-sink-interpolation': htmlSinkInterpolation } };
