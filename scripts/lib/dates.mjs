// @ts-check
/**
 * 日付・日時を厳しく読む（第三者監査 P1-R2-L05・Phase 1 第3回）。
 *
 * Date.parse は、存在しない日付を補正する（2026-02-30 → 3月2日、T24:00 → 翌日0時）。
 * 時差の無い形（「2026-12-16 10:00」「Dec 16 2026」）は、実行した環境の時間帯で読む。
 * どちらも、比較の順番を静かに変えてしまうので使わない。
 * ここでは、決まった形だけを受け付け、各部分の範囲を自分で確かめてから、時刻に直す。
 */

const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** @param {number} year @param {number} month 1〜12 */
const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** @param {number} y @param {number} m @param {number} d @param {number} [minYear] */
const validDay = (y, m, d, minYear = 1970) => y >= minYear && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);

/**
 * ISO 8601 の日時（例: 2026-12-16T01:23:45Z・2026-12-16T10:23:45.123+09:00）を、UTC のミリ秒にする。
 * 時差（Z か ±hh:mm）は必須。UTC に直して 1970-01-01T00:00:00Z より前のものは受け付けない。秒は 00〜59（うるう秒の 60 は受け付けない）。小数秒は 9 桁まで（ミリ秒より下は切り捨て）。
 * 形が違う・存在しない日時は NaN。
 * @param {unknown} value
 * @returns {number}
 */
export function parseTimestamp(value) {
  if (typeof value !== 'string') return NaN;
  const m = TIMESTAMP.exec(value);
  if (!m) return NaN;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  // 時差つきの日時は、その土地の日付が 1969-12-31 でも UTC では 1970 年になり得るので、ここでは 1969 年まで通し、
  // UTC に直した後で 1970 年より前を落とす（下）。1969 年より前は Date.UTC に渡さない（0〜99 年は 1900 年代として扱われるため）。
  if (!validDay(year, month, day, 1969) || hour > 23 || minute > 59 || second > 59) return NaN;
  let offset = 0;
  if (m[8] !== 'Z') {
    const oh = Number(m[10]);
    const om = Number(m[11]);
    if (oh > 23 || om > 59) return NaN;
    offset = (m[9] === '-' ? -1 : 1) * (oh * 60 + om);
  }
  const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, '0')) : 0;
  const time = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offset * 60000;
  // 1970 年より前は、時差を引いた後（UTC）で判定する（1970-01-01T00:00:00+01:00 は UTC で 1969 年。第三者監査 P1-R3-L03）
  return time < 0 ? NaN : time;
}

/**
 * YYYY-MM-DD の形で、実在する日付か（1970 年以降）。
 * @param {unknown} value
 * @returns {boolean}
 */
export function isRealDate(value) {
  if (typeof value !== 'string') return false;
  const m = DATE.exec(value);
  return Boolean(m) && validDay(Number(m?.[1]), Number(m?.[2]), Number(m?.[3]));
}
