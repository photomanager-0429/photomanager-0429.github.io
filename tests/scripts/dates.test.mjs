// @ts-check
// 日付・日時を厳しく読む（scripts/lib/dates.mjs・第三者監査 P1-R2-L05）の試験。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTimestamp, isRealDate } from '../../scripts/lib/dates.mjs';

test('dates: GitHub が返す形の日時を UTC のミリ秒にする（小数秒・時差つきも同じ時刻）', () => {
  const base = Date.UTC(2026, 11, 16, 1, 23, 45);
  assert.equal(parseTimestamp('2026-12-16T01:23:45Z'), base);
  assert.equal(parseTimestamp('2026-12-16T10:23:45+09:00'), base);
  assert.equal(parseTimestamp('2026-12-15T20:23:45-05:00'), base);
  assert.equal(parseTimestamp('2026-12-16T01:23:45.678Z'), base + 678);
  assert.equal(parseTimestamp('2026-12-16T01:23:45.6Z'), base + 600);
  assert.equal(parseTimestamp('2026-12-16T01:23:45.123456789Z'), base + 123, 'ミリ秒より下は切り捨て');
  assert.equal(parseTimestamp('2028-02-29T00:00:00Z'), Date.UTC(2028, 1, 29), 'うるう年の2月29日');
  assert.equal(parseTimestamp('2026-12-31T23:59:59Z'), Date.UTC(2026, 11, 31, 23, 59, 59));
});

// Date.parse は受け付けてしまう（補正する・環境の時間帯で読む）もの。どれも NaN にする。
const LENIENT = [
  '2026-02-30T00:00:00Z', // 3月2日に補正される
  '2027-02-29T00:00:00Z', // うるう年でない
  '2026-04-31T00:00:00Z',
  '2026-12-16T24:00:00Z', // 翌日0時に補正される
  '2026-12-16 10:00', // 環境の時間帯で読まれる
  '2026-12-16T10:00:00', // 時差が無い（環境の時間帯で読まれる）
  'Dec 16 2026',
  '2026-12-16', // 日付だけ（時刻が無い）
  '2026-12-16T10:00Z', // 秒が無い
  '+002026-12-16T00:00:00Z', // 拡張された年
];
const BROKEN = [
  '', 'not-a-date', 'yesterday', '2026-13-01T00:00:00Z', '2026-00-10T00:00:00Z', '2026-12-00T00:00:00Z',
  '2026-12-16T10:60:00Z', '2026-12-16T10:00:60Z', '2026-12-16T10:00:00+24:00', '2026-12-16T10:00:00+09:60',
  '2026-12-16T10:00:00.Z', '2026-12-16T10:00:00.1234567890Z', '2026-12-16t10:00:00z', ' 2026-12-16T10:00:00Z',
  '2026-12-16T10:00:00Z ', '1969-12-31T23:59:59Z', '0099-01-01T00:00:00Z',
];
for (const value of [...LENIENT, ...BROKEN]) {
  test(`dates: 不正・あいまいな日時は NaN: ${JSON.stringify(value)}`, () => {
    assert.ok(Number.isNaN(parseTimestamp(value)));
  });
}

test('dates: 1970 年より前かどうかは UTC に直してから判定する（第三者監査 P1-R3-L03）', () => {
  // 監査の再現ケース: その土地では 1970 年でも、UTC では 1969 年
  assert.ok(Number.isNaN(parseTimestamp('1970-01-01T00:00:00+01:00')), '1970-01-01T00:00:00+01:00 は UTC で 1969-12-31T23:00:00Z');
  assert.ok(Number.isNaN(parseTimestamp('1970-01-01T00:59:59.999+01:00')));
  assert.ok(Number.isNaN(parseTimestamp('1970-01-01T08:59:59+09:00')));
  assert.equal(parseTimestamp('1970-01-01T01:00:00+01:00'), 0, 'UTC でちょうど 1970-01-01T00:00:00Z');
  assert.equal(parseTimestamp('1970-01-01T00:00:00Z'), 0);
  // 逆に、その土地では 1969 年でも、UTC で 1970 年なら受け付ける
  assert.equal(parseTimestamp('1969-12-31T23:00:00-01:00'), 0);
  assert.ok(Number.isNaN(parseTimestamp('1969-12-31T22:59:59-01:00')));
  assert.ok(Number.isNaN(parseTimestamp('1969-12-30T23:00:00-23:59')), '1969-12-31 より前の日付は時差があっても 1970 年にならない');
  assert.ok(Number.isNaN(parseTimestamp('1968-12-31T23:00:00-01:00')));
});

test('dates: 文字列でないものは NaN', () => {
  for (const value of [null, undefined, 0, 1797382800000, {}, [], new Date(), ['2026-12-16T01:23:45Z']]) assert.ok(Number.isNaN(parseTimestamp(value)), String(value));
});

test('dates: YYYY-MM-DD の実在日だけを受け付ける', () => {
  for (const ok of ['2017-08-01', '2026-12-31', '2028-02-29', '1970-01-01']) assert.equal(isRealDate(ok), true, ok);
  for (const bad of ['2026-02-30', '2027-02-29', '2026-04-31', '2026-13-01', '2026-00-01', '2026-01-00', '2026-1-01', '2026/01/01', '2026-01-01T00:00:00Z', ' 2026-01-01', '1969-12-31', '', null, 20260101, ['2026-01-01']]) {
    assert.equal(isRealDate(bad), false, String(bad));
  }
});
