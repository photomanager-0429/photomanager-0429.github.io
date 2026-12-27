// @ts-check
/**
 * 1.01.17 → 1.02.00（第2回・3グループ対応）で、＝LOVE の画面・保存データに入れると決めた変更。
 * compare-release.mjs が、新しい版の文字から、ここに書いた変更だけを前の版の形に戻してから比べる。
 * ここに無い違いは、すべて「違う」と出る。どれか1つでも当てはまらなくなれば、失敗にする（古い決まりを残さない）。
 */
const G3 = '＝LOVE・≠ME・≒JOY';

/** 全部の画面 @type {[string, string | RegExp, string][]} [説明, 新しい版の文字, 前の版の文字] */
const EVERY = [
  ['3グループを選ぶ画面と、その設定', /<section id="groupTop"[\s\S]*?<\/section>\s*<div id="topSettingsOverlay"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>\s*(?=<section id="homeScreen")/, ''],
  ['グループを選ぶ画面へ戻るリンク', '  <a id="backToGroupsLink" class="back-to-groups" href="./" aria-label="グループを選ぶ画面へ戻る">← グループ</a>\n', ''],
  ['グループの名前の目印', '<div id="homeGroupName" class="eyebrow">', '<div class="eyebrow">'],
  ['一覧などの見出しのグループの名前', '<span id="managerGroupName" class="group-chip">＝LOVE</span>', ''],
  ['バックアップのお知らせのグループの名前', '＝LOVEの記録は、この端末でまだバックアップを保存していません。', 'この端末でバックアップを保存した記録がまだありません。'],
  ['データの更新日（≠ME・≒JOY の一覧の日付）', 'データ更新日：2026/12/27</div>', 'データ更新日：2026/10/14</div>'],
  ['非公式の案内のグループの名前', `運営しており、${G3}および関係各社`, '運営しており、＝LOVEおよび関係各社'],
];
/** 決まった画面だけ @type {[RegExp, [string, string | RegExp, string][]][]} */
const SOME = [
  [/^画面 (設定 backup|復元の確認|復元できないファイル|書き出した後)$/, [
    ['3グループをまとめて保存', 'バックアップを保存（3グループ共通）</h3>', 'バックアップを保存</h3>'],
    ['同上（説明）', `<p>${G3}の所持枚数`, '<p>所持枚数'], ['同上（説明2）', 'JSONファイルにまとめて保存します', 'JSONファイルに保存します'],
    ['保存される記録の一覧', /\s*<ul id="backupScope"[\s\S]*?<\/ul>/, ''], ['グループごとの保存のボタンの場所', /\s*<div id="splitBackupButtons"><\/div>/, ''],
    ['復元の説明', 'バックアップから復元（3グループ共通）</h3>', 'バックアップから復元</h3>'], ['同上（変わる範囲）', '変わるのは、ファイルに入っているグループの記録だけです。', ''],
    ['グループだけのデータの見出し', /<h3 class="backup-section-title">ここから下は、＝LOVEだけのデータです<\/h3>\s*/, ''],
    ['写真・履歴・全削除のグループの名前', 'セットごとの写真（＝LOVE）</h3>', 'セットごとの写真</h3>'], ['同上（履歴）', '自動バックアップ履歴（＝LOVE）</h3>', '自動バックアップ履歴</h3>'],
    ['同上（全削除）', '＝LOVEの保存データを全削除</h3>', '保存データを全削除</h3>'], ['同上（全削除の説明）', '<p>＝LOVEの所持枚数', '<p>所持枚数'], ['同上（全削除のボタン）', '＝LOVEの保存データを削除</button>', 'すべての保存データを削除</button>'],
  ]],
  [/^画面 書き出した後$/, [['保存したグループの名前', '保存しました（＝LOVEの記録）。', '保存しました。']]],
  [/^画面 設定 help$/, [
    ['使い方: グループを選ぶ', /グループとメンバーを選ぶ<\/h3><p>最初の画面で.*?続けて、TOPから/, 'メンバーを選ぶ</h3><p>TOPから'],
    ['使い方: まとめて保存', '1つのファイルに3グループの記録がまとめて入ります。', ''],
  ]],
  [/^画面 設定 legal$/, [
    ['注意: 3グループ', `本サイトは、${G3}のファンが`, '本サイトは、＝LOVEのファンが'], ['同上（関係）', '各グループ、所属事務所', '＝LOVE、所属事務所'], ['同上（権利）', `${G3}に関する名称`, '＝LOVEに関する名称'],
  ]],
  [/^画面 設定 about$/, [['データの更新日（版の情報の中）', 'データ更新日：2026/12/27</p>', 'データ更新日：2026/10/11</p>'], ['アプリの名前', '<p>イコノイジョイ PhotoManager</p>', '<p>＝LOVE 生写真管理</p>'], ['件数のグループの名前', '＝LOVEの登録イベント', '登録イベント'], ['非公式の案内（版の情報の中）', `運営しており、${G3}および関係各社`, '運営しており、＝LOVEおよび関係各社']]],
  [/^保存 /, [['履歴に書く、一覧の版', /"dataVersion": "2026-12-27\.1"/g, '"dataVersion": "2026-10-11.1"']]],
  [/^ファイル名$/, [['ファイルの名前', 'photo-manager-backup-all-', 'equal-love-photo-backup-']]],
  [/^確認の文$/, [
    ['全削除', 'confirm: ＝LOVEの所持枚数', 'confirm: 所持枚数'], ['全削除（ほかのグループ）', '\n\n消えるのは＝LOVEの記録だけです。≠ME・≒JOYの記録は、この端末に残ります。', ''],
    ['全削除（最後の確認）', '最終確認です。＝LOVEの記録を削除します。', '最終確認です。'], ['全削除（結果）', '＝LOVEの保存データを削除しました', 'すべての保存データを削除しました'],
    ['履歴', '＝LOVEの自動バックアップ', '自動バックアップ'],
    ['復元の確認（形式3の書き方）', /\n＝LOVE\n今：[^\n]*\n復元後：所持 246件・直筆 0件・欲しい 0件・推し 3人・メモ 5件/, '所持 246件\n直筆 0件\n欲しい 0件\n推し設定 3人\nメモ 5件'],
  ]],
];

/** キーの順番を揃える（形式3は、項目を並べ替えずにそのまま戻すため） @param {any} v @returns {any} */
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
/** 書き込みの回数の番号は比べない（形式2の復元だけ、直後にもう1回書いていた） @param {any} v @returns {any} */
const withoutNumbers = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === 'revision' || k === 'countEpoch' ? undefined : x)));

/**
 * @param {Record<string, string>} before 前の版（ファイルの中身・復元した後の記録の書き方だけを揃える）
 * @param {Record<string, string>} after 新しい版
 * @returns {string[]} 一度も当てはまらなかった決まり
 */
export function applyDecided(before, after) {
  /** @type {Set<string>} */ const used = new Set();
  /** @param {string} name @param {[string, string | RegExp, string][]} rules */
  const apply = (name, rules) => {
    for (const [label, from, to] of rules) {
      const next = after[name].replace(from, () => to);
      if (next !== after[name]) used.add(label);
      after[name] = next;
    }
  };
  for (const name of Object.keys(after)) {
    if (name.startsWith('画面')) apply(name, EVERY);
    for (const [pattern, rules] of SOME) if (pattern.test(name)) apply(name, rules);
  }
  // 書き出したファイル: 形式3・＝LOVE だけ。中の記録は、形式2と同じ
  const [old, now] = [JSON.parse(before['書き出したファイル']), JSON.parse(after['書き出したファイル'])];
  if (now.backupVersion === 3 && Object.keys(now.groups).join() === 'equal-love') used.add('書き出しは形式3');
  before['書き出したファイル'] = JSON.stringify(sorted(old.data));
  after['書き出したファイル'] = JSON.stringify(sorted(now.groups?.['equal-love']?.data));
  for (const name of ['保存 復元', '保存 履歴から復元']) for (const side of [before, after]) side[name] = JSON.stringify(sorted(withoutNumbers(JSON.parse(side[name]))), null, 1);
  return [...EVERY, ...SOME.flatMap(([, rules]) => rules)].map(([label]) => label).concat('書き出しは形式3').filter((label) => !used.has(label));
}
