// @ts-check
/**
 * マスターデータ（data/*.json と、≠ME・≒JOY の data/<グループ>/*.json）の検証と、期待値の独立計算。
 *
 * - ID の形式判定は、アプリ本体と同じ js/rules.js を VM 上で読み込んで使う（二重定義しない）。
 * - 参加資格・ポジション構成・年の判定は js/app.js の実装を読んだ上での独立した再実装。
 *   E2E テストが UI の数値（コンプ率の分母など）と突き合わせて、再実装の誤りも検出する。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { readText, exists } from './paths.mjs';
import { isRealDate } from './dates.mjs';

export const DEFAULT_GROUP = 'equal-love';
export const DEFAULT_POSITION_IDS = ['yori', 'chuu', 'hiki'];
export const EVENT_CATEGORIES = ['通常', 'イベント', 'コラボ'];
const POSITION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/;
const COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/;
const EVENT_ADD_MAX = 300;

/**
 * @typedef {{id: string, sort: number, category: string, period?: string, work?: string, officialName?: string,
 *   officialUrl?: string, addedDate?: string, excludeMemberIds?: string[], eventName?: string,
 *   positions?: {id: string, name: string, group?: string}[]}} MasterEvent
 * @typedef {{id: string, name: string, emoji: string, status: string, kana?: string, maxSort?: number,
 *   graduation?: string, includeEventIds?: string[], excludeEventIds?: string[], accent: string, soft: string,
 *   accent2?: string, accent3?: string, soft2?: string, soft3?: string}} MasterMember
 * @typedef {{events: MasterEvent[], additions: MasterEvent[], members: MasterMember[], positions: {id: string, name: string}[],
 *   config: Record<string, any>, theme: any}} MasterData
 */

/**
 * アプリ本体の js/rules.js をそのまま評価して PhotoRules を得る。
 * @param {string} root
 * @returns {{keyPart(v: unknown): boolean, eventId(v: unknown): boolean, splitKey(k: unknown, n: number): string[], count(v: unknown): boolean}}
 */
export function loadRules(root) {
  const sandbox = { window: /** @type {Record<string, any>} */ ({}) };
  vm.runInNewContext(readText(root, 'js/rules.js'), sandbox, { timeout: 2000 });
  return sandbox.window.PhotoRules;
}

/**
 * @param {string} root
 * @param {string} rel
 */
function readJson(root, rel) {
  return JSON.parse(readText(root, rel));
}

/** @param {any} json @param {string} key */
function listOf(json, key) {
  if (Array.isArray(json)) return json;
  if (json && Array.isArray(json[key])) return json[key];
  throw new Error(`配列、または {"${key}": [...]} の形式ではありません`);
}

/**
 * js/groups.js の GROUPS の定義を、文字として読む（公開版のファイルも読むので、実行はしない）。
 * 書き方が想定と違えば例外（読めないまま合格にしない）。since は、1.01.17 には無い。
 * @typedef {{id: string, name: string, prefix: string, published: boolean, since: string | null}} Group
 * @param {string} text
 * @returns {Group[]}
 */
export function parseGroups(text) {
  const list = /const GROUPS=Object\.freeze\(\[\n([\s\S]*?)\n {2}\]\);/.exec(text);
  const defaultId = /const DEFAULT_ID="([a-z-]+)";/.exec(text);
  if (!list || !defaultId) throw new Error('js/groups.js のグループの定義を読み取れません');
  const groups = list[1].split('\n').map((line) => {
    const m = /^ {4}Object\.freeze\(\{id:(DEFAULT_ID|"[a-z-]+"),name:"([^"\\]+)",(?:kana:"[^"\\]+",mark:"[^"\\]+",)?prefix:"([a-z]+-|)"(?:,published:(true|false))(?:,since:"(\d+\.\d{2}\.\d{2})")?\}\),?$/.exec(line);
    if (!m) throw new Error(`js/groups.js のグループの定義を読み取れません: ${line.trim()}`);
    return { id: m[1] === 'DEFAULT_ID' ? defaultId[1] : m[1].slice(1, -1), name: m[2], prefix: m[3], published: m[4] === 'true', since: m[5] || null };
  });
  if (new Set(groups.map((g) => g.id)).size !== groups.length || new Set(groups.map((g) => g.prefix)).size !== groups.length || groups.filter((g) => !g.prefix).length !== 1 || groups[0].id !== DEFAULT_GROUP || groups[0].prefix) {
    throw new Error('js/groups.js のグループの ID・接頭辞の組み合わせが想定外です');
  }
  return groups;
}
/** @param {string} root */
export const readGroups = (root) => parseGroups(readText(root, 'js/groups.js'));
/** グループのデータの場所。＝LOVE は data/ のまま @param {string} group */
export const dataFolder = (group) => (group === DEFAULT_GROUP ? 'data/' : `data/${group}/`);
/** その ID が、そのグループのものか（js/groups.js の owns と同じ決まり） @param {Group[]} groups @param {string} group @param {unknown} id */
export function ownsId(groups, group, id) {
  const prefix = groups.find((g) => g.id === group)?.prefix;
  if (prefix === undefined || typeof id !== 'string' || !id) return false;
  return prefix ? id.startsWith(prefix) && id.length > prefix.length : !groups.some((g) => g.prefix && id.startsWith(g.prefix));
}

/**
 * JSON を読み込む。構文エラーはファイル名つきで投げる。種類・設定は3グループ共通、色の設定は ＝LOVE だけにある。
 * @param {string} root
 * @param {string} [group]
 * @returns {MasterData}
 */
export function loadMasterData(root, group = DEFAULT_GROUP) {
  const folder = dataFolder(group);
  /** @param {string} rel */
  const load = (rel) => {
    try {
      return readJson(root, rel);
    } catch (error) {
      throw new Error(`${rel}: JSONを読み込めません（${error instanceof Error ? error.message : error}）`);
    }
  };
  const events = listOf(load(`${folder}events.json`), 'events');
  const members = listOf(load(`${folder}members.json`), 'members');
  const positions = listOf(load('data/positions.json'), 'positions');
  const config = load('data/config.json');
  const theme = group === DEFAULT_GROUP ? load('data/member-theme-config.json') : null;
  const additions = exists(root, `${folder}events-add.json`) ? listOf(load(`${folder}events-add.json`), 'events') : [];
  return { events, additions, members, positions, config, theme };
}

/** @param {unknown} value */
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
/** @param {unknown} value */
const hasMarkup = (value) => typeof value === 'string' && /[<>\u0000-\u001f\u007f]/.test(value);

/**
 * @param {string} root
 * @returns {Set<string>}
 */
function hostsFromApp(root) {
  const match = readText(root, 'js/app.js').match(/OFFICIAL_LINK_HOSTS\s*=\s*new Set\(\[([^\]]*)\]\)/);
  return new Set(match ? [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : []);
}
/**
 * @param {string} root
 * @returns {Set<string>}
 */
function hostsFromTool(root) {
  const match = readText(root, 'tools/add-event.js').match(/ALLOWED_HOSTS\s*=\s*\[([^\]]*)\]/);
  return new Set(match ? [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : []);
}

/**
 * アプリ本体の判定ロジックが、この検証の前提（再実装元）から変わっていないか。
 * 変わっていたら、検証と期待値計算を見直す必要がある。
 * @param {string} root
 */
export function checkAppAssumptions(root) {
  /** @type {string[]} */ const errors = [];
  /** @type {[string, string, string?][]} 3つ目は、その行があるファイル（省略すると js/app.js） */
  const expectedSnippets = [
    ['参加資格の判定（卒業メンバーは sort<=maxSort）', 'return m.status!=="graduated"||Number(e.sort)<=Number(m.maxSort);', 'js/master.js'],
    ['参加資格の判定は js/master.js のものを使う', 'return !m||PhotoMaster.available(e,m);'],
    ['イベント側の除外', 'if(Array.isArray(e.excludeMemberIds)&&e.excludeMemberIds.includes(m.id))return false;', 'js/master.js'],
    ['メンバー側の除外', 'if(exclude.includes(e.id))return false;', 'js/master.js'],
    ['メンバー側の追加', 'if(include.includes(e.id))return true;', 'js/master.js'],
    ['卒業の判定', 'function isGraduated(m){return m?.status==="graduated"}'],
    ['年の判定', 'const s=(e.period||e.id||"").match(/20\\d{2}/);derived.year=s?s[0]:"不明"'],
    ['ポジションID形式', 'const POSITION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/;', 'js/master.js'],
    ['追加データの上限', 'const EVENT_ADD_MAX = 300;', 'js/master.js'],
    ['カテゴリ', 'const EVENT_CATEGORIES = ["通常", "イベント", "コラボ"];', 'js/master.js'],
  ];
  for (const [label, snippet, file = 'js/app.js'] of expectedSnippets) {
    if (!readText(root, file).includes(snippet)) errors.push(`${file} の「${label}」が検証の前提と変わっています。master-data の再実装を見直してください`);
  }
  const fromApp = hostsFromApp(root);
  const fromTool = hostsFromTool(root);
  if (!fromApp.size) errors.push('js/app.js の OFFICIAL_LINK_HOSTS を読み取れません');
  if (!fromTool.size) errors.push('tools/add-event.js の ALLOWED_HOSTS を読み取れません');
  if ([...fromApp].sort().join(',') !== [...fromTool].sort().join(',')) {
    errors.push(`公式URLの許可ドメインがアプリ(${[...fromApp].join(', ')})と追加ツール(${[...fromTool].join(', ')})で食い違っています`);
  }
  return { errors, hosts: fromApp };
}

/**
 * @param {MasterMember} member
 * @param {MasterEvent} event
 */
export function eventAvailableForMember(member, event) {
  if (Array.isArray(event.excludeMemberIds) && event.excludeMemberIds.includes(member.id)) return false;
  const include = Array.isArray(member.includeEventIds) ? member.includeEventIds : [];
  const exclude = Array.isArray(member.excludeEventIds) ? member.excludeEventIds : [];
  if (exclude.includes(event.id)) return false;
  if (include.includes(event.id)) return true;
  return member.status !== 'graduated' || Number(event.sort) <= Number(member.maxSort);
}

/**
 * @param {MasterEvent} event
 * @param {{id: string}[]} defaults
 * @returns {string[]}
 */
export function positionIdsOf(event, defaults) {
  if (Array.isArray(event.positions) && event.positions.length) {
    const seen = new Set();
    /** @type {string[]} */ const ids = [];
    for (const item of event.positions.slice(0, 12)) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || '');
      if (!POSITION_ID_PATTERN.test(id) || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    if (ids.length) return ids;
  }
  return defaults.map((p) => p.id);
}

/** @param {MasterEvent} event */
export function yearOf(event) {
  const match = String(event.period || event.id || '').match(/20\d{2}/);
  return match ? match[0] : '不明';
}

/**
 * 画面の数値と突き合わせる期待値（マスター＋追加データ全体）。
 * @param {MasterData} data
 */
export function computeExpectations(data) {
  const events = [...data.events, ...data.additions];
  /** @type {Record<string, {events: number, types: number}>} */ const perMember = {};
  /** @type {Record<string, number>} */ const perCategory = {};
  /** @type {Record<string, number>} */ const perYear = {};
  let allTypes = 0;
  for (const member of data.members) {
    let eventCount = 0;
    let types = 0;
    for (const event of events) {
      if (!eventAvailableForMember(member, event)) continue;
      const n = positionIdsOf(event, data.positions).length;
      eventCount += 1;
      types += n;
      perCategory[event.category] = (perCategory[event.category] || 0) + n;
      const year = yearOf(event);
      perYear[year] = (perYear[year] || 0) + n;
    }
    perMember[member.id] = { events: eventCount, types };
    allTypes += types;
  }
  return { perMember, perCategory, perYear, allTypes, eventCount: events.length };
}

/**
 * @typedef {{generatedFrom?: string, events: Record<string, {sort: number, category: string, positions: string[] | null, excludeMemberIds: string[], source: string}>,
 *   members: Record<string, {status: string, maxSort: number | null, includeEventIds: string[], excludeEventIds: string[]}>, positions: string[]}} Baseline
 */

/**
 * 現在のデータから基準（既存IDと、保存キーに影響する項目）を作る。
 * @param {MasterData} data
 * @returns {Baseline}
 */
export function makeBaseline(data) {
  /** @type {Baseline} */
  const baseline = { events: {}, members: {}, positions: data.positions.map((p) => p.id) };
  /** @param {MasterEvent[]} list @param {string} source */
  const add = (list, source) => {
    for (const event of list) {
      baseline.events[event.id] = {
        sort: event.sort,
        category: event.category,
        positions: Array.isArray(event.positions) ? event.positions.map((p) => p.id) : null,
        excludeMemberIds: [...(event.excludeMemberIds || [])].sort(),
        source,
      };
    }
  };
  add(data.events, 'events.json');
  add(data.additions, 'events-add.json');
  for (const member of data.members) {
    baseline.members[member.id] = {
      status: member.status,
      maxSort: typeof member.maxSort === 'number' ? member.maxSort : null,
      includeEventIds: [...(member.includeEventIds || [])].sort(),
      excludeEventIds: [...(member.excludeEventIds || [])].sort(),
    };
  }
  return baseline;
}

/**
 * @param {string} root
 * @param {{group?: string, baseline?: Baseline | null, baselineLabel?: string, newAdditionNote?: string}} [options]
 *   group: 調べるグループ（既定は ＝LOVE）
 *   baselineLabel: メッセージの見出し（既定「基準比較」。公開版との比較では「公開版との比較」）
 *   newAdditionNote: 比較先に無い追加イベントの警告に添える説明
 */
export function validateMasterData(root, options = {}) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  /** @param {string} message */ const fail = (message) => errors.push(message);
  /** @param {string} message */ const warn = (message) => warnings.push(message);

  const group = options.group || DEFAULT_GROUP;
  const isDefault = group === DEFAULT_GROUP;
  /** @type {MasterData} */ let data;
  /** @type {Group[]} */ let groups;
  try {
    groups = readGroups(root);
    data = loadMasterData(root, group);
  } catch (error) {
    return { errors: [error instanceof Error ? error.message : String(error)], warnings, data: null, expectations: null };
  }
  const rules = loadRules(root);
  const assumptions = checkAppAssumptions(root);
  errors.push(...assumptions.errors);
  const hosts = assumptions.hosts;

  // ---- positions.json
  const positionIds = new Set();
  for (const position of data.positions) {
    if (!isObject(position) || typeof position.id !== 'string' || typeof position.name !== 'string' || !position.name) {
      fail('positions.json: id と name を持つオブジェクトの配列である必要があります');
      continue;
    }
    if (positionIds.has(position.id)) fail(`positions.json: ポジションIDが重複しています: ${position.id}`);
    positionIds.add(position.id);
    if (!rules.keyPart(position.id) || !POSITION_ID_PATTERN.test(position.id)) fail(`positions.json: ポジションIDの形式が不正です: ${position.id}`);
    if (/[<>&"']/.test(position.name)) fail(`positions.json: ポジション名に使えない文字があります: ${position.name}`);
  }
  for (const id of DEFAULT_POSITION_IDS) {
    if (!positionIds.has(id)) fail(`positions.json: 既定ポジション「${id}」がありません（保存キーの一部のため必須）`);
  }
  if (data.positions.map((p) => p.id).join(',') !== DEFAULT_POSITION_IDS.join(',')) {
    fail(`positions.json: 既定ポジションの構成・順序が ${DEFAULT_POSITION_IDS.join(' → ')} ではありません（表示順と保存キーに影響）`);
  }

  // ---- ID の接頭辞（js/groups.js）。別のグループの衣装・メンバーが混ざっていないこと
  const own = groups.find((g) => g.id === group);
  if (!own) fail(`js/groups.js に、グループ「${group}」がありません`);
  for (const item of [...data.events, ...data.additions, ...data.members]) {
    if (own && !ownsId(groups, group, item && item.id)) fail(`${item && item.id}: ${own.name}の ID ではありません（${own.prefix ? `「${own.prefix}」で始める` : `ほかのグループの「${groups.filter((g) => g.prefix).map((g) => g.prefix).join('」「')}」では始められない`}）`);
  }

  // ---- members.json
  const memberIds = new Set();
  const maxSort = Math.max(0, ...[...data.events, ...data.additions].map((e) => Number(e.sort) || 0));
  for (const member of data.members) {
    const label = `members.json[${member && member.id}]`;
    if (!isObject(member) || typeof member.id !== 'string') {
      fail('members.json: id を持つオブジェクトの配列である必要があります');
      continue;
    }
    if (memberIds.has(member.id)) fail(`${label}: メンバーIDが重複しています`);
    memberIds.add(member.id);
    if (!rules.keyPart(member.id)) fail(`${label}: メンバーIDが共通ルール(PhotoRules.keyPart)に違反しています`);
    for (const field of ['name', 'emoji']) {
      const value = /** @type {any} */ (member)[field];
      if (typeof value !== 'string' || !value.trim()) fail(`${label}: ${field} が空です`);
      else if (/[<>&"'\u0000-\u001f]/.test(value)) fail(`${label}: ${field} にHTML記号・制御文字が含まれています`);
    }
    if (!member.kana) warn(`${label}: kana（並び順用）がありません`);
    for (const field of ['accent', 'soft']) {
      if (!COLOR_PATTERN.test(String(/** @type {any} */ (member)[field]))) fail(`${label}: ${field} が #RRGGBB 形式ではありません`);
    }
    for (const field of ['accent2', 'accent3', 'soft2', 'soft3']) {
      const value = /** @type {any} */ (member)[field];
      if (value !== undefined && !COLOR_PATTERN.test(String(value))) fail(`${label}: ${field} が #RRGGBB 形式ではありません`);
    }
    if (member.status !== 'active' && member.status !== 'graduated') fail(`${label}: status は active か graduated のみです（実際: ${member.status}）`);
    if (member.status === 'graduated') {
      if (!Number.isFinite(member.maxSort)) fail(`${label}: 卒業メンバーに有限の maxSort がありません（参加資格の判定が NaN になり、全セットが対象外になる）`);
      else if (/** @type {number} */ (member.maxSort) < 0 || /** @type {number} */ (member.maxSort) > maxSort) fail(`${label}: maxSort(${member.maxSort}) が 0〜${maxSort} の範囲外です`);
      if (!member.graduation) warn(`${label}: graduation（卒業日）がありません`);
    } else if (member.maxSort !== undefined) {
      warn(`${label}: 現役メンバーに maxSort があります（無視されます）`);
    }
    for (const field of ['includeEventIds', 'excludeEventIds']) {
      const value = /** @type {any} */ (member)[field];
      if (value !== undefined && !Array.isArray(value)) fail(`${label}: ${field} が配列ではありません`);
    }
  }
  if (!data.members.some((m) => m.status === 'active')) fail('members.json: 現役メンバーが1人もいません');

  // ---- events.json / events-add.json
  let withoutUrl = 0; // ≠ME・≒JOY は件数だけを知らせる（1件ずつの理由は docs/phase3/data-sources.csv）
  const eventIds = new Set();
  const sorts = new Set();
  let previousSort = -Infinity;
  /**
   * @param {MasterEvent} event
   * @param {string} label
   * @param {boolean} isAddition
   */
  const checkEvent = (event, label, isAddition) => {
    if (!isObject(event) || typeof event.id !== 'string') {
      fail(`${label}: id を持つオブジェクトである必要があります`);
      return;
    }
    const where = `${label}[${event.id}]`;
    if (eventIds.has(event.id)) fail(`${where}: イベントIDが重複しています`);
    eventIds.add(event.id);
    if (!rules.keyPart(event.id)) fail(`${where}: イベントIDが共通ルール(PhotoRules.keyPart)に違反しています`);
    if (!rules.eventId(event.id)) {
      const message = `${where}: イベントID長が ${event.id.length} 文字（追加ツール・追加データの上限は3〜40文字）`;
      if (isAddition) fail(message);
      else warn(message);
    }
    if (!Number.isInteger(event.sort) || event.sort <= 0) {
      if (!isAddition) fail(`${where}: sort は正の整数である必要があります（実際: ${event.sort}）`);
    } else if (!isAddition) {
      if (sorts.has(event.sort)) fail(`${where}: sort(${event.sort}) が重複しています（表示順・卒業判定が曖昧になる）`);
      sorts.add(event.sort);
      if (event.sort <= previousSort) warn(`${where}: 配列の並びが sort の昇順ではありません`);
      previousSort = event.sort;
    }
    if (!EVENT_CATEGORIES.includes(event.category)) {
      const message = `${where}: category が不正です: ${JSON.stringify(event.category)}`;
      if (isAddition) warn(`${message}（アプリは「通常」として扱う）`);
      else fail(message);
    }
    if (!event.work && !event.officialName) fail(`${where}: work も officialName もありません`);
    if (!event.period) warn(`${where}: period がありません`);
    for (const field of ['id', 'period', 'work', 'officialName', 'eventName']) {
      if (hasMarkup(/** @type {any} */ (event)[field])) fail(`${where}: ${field} に < > または制御文字が含まれています`);
    }
    if (event.addedDate !== undefined && event.addedDate !== '' && !isRealDate(event.addedDate)) {
      fail(`${where}: addedDate が YYYY-MM-DD の実在日ではありません: ${event.addedDate}`);
    }
    if (event.officialUrl) {
      try {
        const url = new URL(event.officialUrl);
        if (url.protocol !== 'https:') fail(`${where}: officialUrl が https ではありません`);
        else if (!hosts.has(url.hostname)) fail(`${where}: officialUrl のドメイン(${url.hostname})が許可リストにありません`);
        if (url.username || url.password) fail(`${where}: officialUrl にユーザー情報が含まれています`);
      } catch {
        fail(`${where}: officialUrl がURLとして不正です`);
      }
    } else if (!isAddition) {
      withoutUrl += 1;
      if (isDefault) warn(`${where}: officialUrl がありません`);
    }
    if (event.excludeMemberIds !== undefined) {
      if (!Array.isArray(event.excludeMemberIds)) fail(`${where}: excludeMemberIds が配列ではありません`);
      else for (const id of event.excludeMemberIds) if (!memberIds.has(id)) fail(`${where}: excludeMemberIds に存在しないメンバー「${id}」があります`);
    }
    if (event.positions !== undefined) {
      if (!Array.isArray(event.positions) || !event.positions.length) fail(`${where}: positions は空でない配列である必要があります`);
      else {
        if (event.positions.length > 12) fail(`${where}: positions が12個を超えています（アプリは12個で打ち切る）`);
        const seen = new Set();
        for (const position of event.positions) {
          if (!isObject(position) || typeof position.id !== 'string') {
            fail(`${where}: positions に不正な要素があります`);
            continue;
          }
          if (!POSITION_ID_PATTERN.test(position.id) || !rules.keyPart(position.id)) fail(`${where}: ポジションID「${position.id}」の形式が不正です`);
          if (seen.has(position.id)) fail(`${where}: ポジションID「${position.id}」が重複しています（アプリは黙って除外する）`);
          seen.add(position.id);
          if (typeof position.name !== 'string' || !position.name.trim()) fail(`${where}: ポジション「${position.id}」に name がありません`);
          else if (/[<>&"']/.test(position.name)) fail(`${where}: ポジション名「${position.name}」にHTML記号があります（アプリは除去するため表示が変わる）`);
        }
        if (!event.positions.some((p) => p && p.id === 'yori')) warn(`${where}: 独自ポジション構成に既定の「yori」がありません`);
      }
    }
  };
  data.events.forEach((event) => checkEvent(event, 'events.json', false));
  data.additions.forEach((event) => checkEvent(event, 'events-add.json', true));
  if (data.additions.length > EVENT_ADD_MAX) fail(`events-add.json: ${data.additions.length}件あります（アプリは${EVENT_ADD_MAX}件を超える分を無視する）`);
  if (!data.events.length) fail('events.json: セットが1件もありません');

  // ---- メンバー × イベントの参照整合
  for (const member of data.members) {
    for (const field of ['includeEventIds', 'excludeEventIds']) {
      const value = /** @type {any} */ (member)[field];
      if (!Array.isArray(value)) continue;
      for (const id of value) if (!eventIds.has(id)) fail(`members.json[${member.id}]: ${field} に存在しないイベント「${id}」があります`);
    }
  }

  // ---- 保存キーの往復（eventId__memberId__positionId が一意に分解できること）
  const keys = new Set();
  let keyProblems = 0;
  for (const event of [...data.events, ...data.additions]) {
    for (const member of data.members) {
      if (!eventAvailableForMember(member, event)) continue;
      for (const positionId of positionIdsOf(event, data.positions)) {
        const key = `${event.id}__${member.id}__${positionId}`;
        const parts = rules.splitKey(key, 3);
        if (parts.length !== 3 || parts[0] !== event.id || parts[1] !== member.id || parts[2] !== positionId) {
          if (keyProblems++ < 5) fail(`保存キー「${key}」が3要素に正しく分解できません`);
        }
        if (keys.has(key)) fail(`保存キー「${key}」が重複しています`);
        keys.add(key);
      }
    }
  }
  for (const member of data.members) {
    if (!data.events.concat(data.additions).some((event) => eventAvailableForMember(member, event))) fail(`members.json[${member.id}]: 参加資格のあるセットが1件もありません`);
  }

  // ---- テーマ設定（＝LOVE だけ）
  if (!isDefault) { /* ≠ME・≒JOY の色は members.json だけに書く */ }
  else if (!isObject(data.theme) || !Array.isArray(data.theme.members)) fail('member-theme-config.json: members 配列がありません');
  else {
    const themeIds = new Set();
    for (const entry of data.theme.members) {
      if (!entry || !memberIds.has(entry.id)) fail(`member-theme-config.json: 存在しないメンバー「${entry && entry.id}」があります`);
      else themeIds.add(entry.id);
      for (const color of (entry && entry.colors) || []) if (!COLOR_PATTERN.test(String(color))) fail(`member-theme-config.json[${entry.id}]: 色が #RRGGBB 形式ではありません: ${color}`);
    }
    for (const id of memberIds) if (!themeIds.has(id)) warn(`member-theme-config.json: メンバー「${id}」の設定がありません`);
  }

  // ---- config.json
  const config = data.config;
  if (!/^\d+\.\d{2}\.\d{2}$/.test(String(config.version))) fail('config.json: version の形式が不正です');
  if (!Number.isInteger(config.schemaVersion)) fail('config.json: schemaVersion が整数ではありません');
  if (!isObject(config.eventIdMigrations)) fail('config.json: eventIdMigrations がオブジェクトではありません');
  else {
    for (const [from, to] of Object.entries(config.eventIdMigrations)) {
      if (!rules.keyPart(from) || typeof to !== 'string' || !rules.keyPart(to)) fail(`config.json: eventIdMigrations「${from}→${to}」のIDが不正です`);
      else if (!isDefault) continue; // 旧 ID からの移行は ＝LOVE だけ
      else if (!eventIds.has(to)) fail(`config.json: eventIdMigrations の移行先「${to}」が存在しません`);
      else if (eventIds.has(from)) fail(`config.json: eventIdMigrations の移行元「${from}」が現存IDと衝突しています`);
    }
  }
  if (config.maxAutoBackups !== undefined && !(Number.isInteger(config.maxAutoBackups) && config.maxAutoBackups >= 1 && config.maxAutoBackups <= 20)) {
    fail('config.json: maxAutoBackups は1〜20の整数にしてください');
  }

  // ---- 既存IDの意図しない変更（基準との比較）
  if (options.baseline) {
    const baseline = options.baseline;
    const label = options.baselineLabel || '基準比較';
    const current = makeBaseline(data);
    for (const [id, expected] of Object.entries(baseline.events)) {
      const now = current.events[id];
      if (!now) {
        fail(`${label}: 既存のイベントID「${id}」が消えました（IDの変更・削除は保存データを孤立させる）`);
        continue;
      }
      for (const field of /** @type {const} */ (['sort', 'category', 'positions', 'excludeMemberIds'])) {
        if (JSON.stringify(now[field]) !== JSON.stringify(expected[field])) {
          fail(`${label}: イベント「${id}」の ${field} が変わりました（${JSON.stringify(expected[field])} → ${JSON.stringify(now[field])}）`);
        }
      }
    }
    // 新しいセットの追加（events-add.json への追記）は、iPhone からの通常の運用なので通す。
    // 既存IDの変更・削除は上でエラーにしているので、保存データの結びつきは守られる。
    // マスター（events.json）への追加は運用外なのでエラーのまま。
    for (const id of Object.keys(current.events)) {
      if (id in baseline.events) continue;
      if (current.events[id].source === 'events-add.json') {
        warn(`${label}: 基準に無い追加イベント「${id}」（events-add.json）。${options.newAdditionNote || '検査は通ります。公開に成功すると、以後は公開版との比較（published:check）で変更・削除が止まります'}`);
      } else {
        fail(`${label}: マスター（events.json）に基準に無いイベントID「${id}」があります。追加は events-add.json に行ってください。意図した変更なら npm run master:baseline で基準を更新してください`);
      }
    }
    for (const [id, expected] of Object.entries(baseline.members)) {
      const now = current.members[id];
      if (!now) {
        fail(`${label}: 既存のメンバーID「${id}」が消えました`);
        continue;
      }
      for (const field of /** @type {const} */ (['status', 'maxSort', 'includeEventIds', 'excludeEventIds'])) {
        if (JSON.stringify(now[field]) !== JSON.stringify(expected[field])) {
          fail(`${label}: メンバー「${id}」の ${field} が変わりました（${JSON.stringify(expected[field])} → ${JSON.stringify(now[field])}）`);
        }
      }
    }
    for (const id of Object.keys(current.members)) if (!(id in baseline.members)) fail(`${label}: 基準に無いメンバーID「${id}」があります`);
    if (JSON.stringify(current.positions) !== JSON.stringify(baseline.positions)) fail(`${label}: ポジションIDの構成が変わりました`);
  }

  return { errors, warnings, data, expectations: computeExpectations(data), keyCount: keys.size, withoutUrl };
}

/** 基準のファイルの名前。＝LOVE は今までの名前のまま @param {string} group */
export const baselineFile = (group) => (group === DEFAULT_GROUP ? 'master-baseline.json' : `master-baseline.${group}.json`);

/**
 * js/groups.js にある全部のグループを調べる。メッセージの頭に、グループの名前を付ける（＝LOVE は今までどおり付けない）。
 * 基準が無いグループは、既存 ID の変更に気づけないので失敗にする。
 * @param {string} root
 * @param {string} fixturesDir 基準のファイルがある場所
 */
export function validateAllGroups(root, fixturesDir) {
  /** @type {string[]} */ const errors = [];
  /** @type {string[]} */ const warnings = [];
  /** @type {string[]} */ const info = [];
  /** @type {Group[]} */ let groups;
  try { groups = readGroups(root); } catch (error) { return { errors: [error instanceof Error ? error.message : String(error)], warnings, info }; }
  /** @type {Map<string, string>} */ const seen = new Map();
  let version = '';
  try { version = String(loadMasterData(root).config.version); } catch { /* 下の検査が報告する */ }
  for (const group of groups) {
    if (group.published && !group.since) errors.push(`js/groups.js: ${group.name} を公開しているのに、since（初めて公開した版）がありません`);
    else if (version && group.since && group.since > version) errors.push(`js/groups.js: ${group.name} の since（${group.since}）が、今の版（${version}）より先の番号です`);
  }
  if (groups[0].published === false) errors.push('js/groups.js: ＝LOVE の公開は止められません');
  for (const group of groups) {
    const label = group.id === DEFAULT_GROUP ? '' : `${group.name}: `;
    const baseline = readBaseline(root, path.join(fixturesDir, baselineFile(group.id)));
    if (!baseline) errors.push(`${label}基準のファイル ${baselineFile(group.id)} がありません（既存 ID の変更を検出できない）`);
    const result = validateMasterData(root, { group: group.id, baseline });
    errors.push(...result.errors.map((m) => label + m));
    warnings.push(...result.warnings.map((m) => label + m));
    for (const item of result.data ? [...result.data.events, ...result.data.additions, ...result.data.members] : []) {
      const other = seen.get(item.id);
      if (other && other !== group.id) errors.push(`${label}ID「${item.id}」が、ほかのグループ（${other}）と重複しています`);
      seen.set(item.id, group.id);
    }
    if (result.expectations) info.push(`${group.name}: イベント${result.expectations.eventCount}件・メンバー${result.data?.members.length}名・保存キー（参加資格のある組み合わせ）${result.keyCount}件・公式リンクなし${result.withoutUrl}件`);
  }
  return { errors, warnings, info };
}

/** @param {string} root @param {string} baselinePath */
export function readBaseline(root, baselinePath) {
  return fs.existsSync(baselinePath) ? /** @type {Baseline} */ (JSON.parse(fs.readFileSync(baselinePath, 'utf8'))) : null;
}

