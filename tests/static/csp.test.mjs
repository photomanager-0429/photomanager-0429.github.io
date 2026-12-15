// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { resolveRoot, readText } from '../../scripts/lib/paths.mjs';
import { stripUpgradeInsecureRequests, serviceWorkersFor } from '../helpers/app.mjs';

const root = resolveRoot([]);

/** @param {string} html */
function cspOf(html) {
  const match = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/);
  assert.ok(match, 'CSP の meta タグが無い');
  /** @type {Record<string, string[]>} */ const out = {};
  for (const part of match[1].split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out[name] = values;
  }
  return out;
}

/** 既知の許可: Google Analytics / Tag Manager（撤去は次フェーズ。ここに無いホストが増えたらテストが失敗する） */
const GA_SCRIPT = ['https://www.googletagmanager.com'];
const GA_CONNECT = ['https://www.google-analytics.com', 'https://*.google-analytics.com', 'https://*.analytics.google.com', 'https://*.googletagmanager.com'];

test('index.html の CSP: 禁止事項（unsafe-eval・script の unsafe-inline・ワイルドカード）が無い', () => {
  const csp = cspOf(readText(root, 'index.html'));
  const script = csp['script-src'];
  assert.ok(script, 'script-src が無い');
  assert.ok(!script.includes("'unsafe-eval'"));
  assert.ok(!script.includes("'unsafe-inline'"));
  assert.ok(!script.some((v) => v === '*' || v === 'data:' || v === 'blob:' || v.startsWith('*.') || v === 'http:' || v === 'https:'));
  assert.deepEqual(csp['script-src-attr'], ["'none'"], 'インラインイベントハンドラの禁止が緩んでいる');
});

test('index.html の CSP: 主要ディレクティブが現行の厳格さを保つ（緩和の検出）', () => {
  const csp = cspOf(readText(root, 'index.html'));
  assert.deepEqual(csp['default-src'], ["'self'"]);
  assert.deepEqual(csp['object-src'], ["'none'"]);
  assert.deepEqual(csp['base-uri'], ["'none'"]);
  assert.deepEqual(csp['form-action'], ["'none'"]);
  assert.deepEqual(csp['frame-src'], ["'none'"]);
  assert.deepEqual(csp['media-src'], ["'none'"]);
  assert.deepEqual(csp['font-src'], ["'self'"]);
  assert.deepEqual(csp['manifest-src'], ["'self'"]);
  assert.deepEqual(csp['worker-src'], ["'self'"]);
  assert.ok('upgrade-insecure-requests' in csp);
  const scriptHosts = csp['script-src'].filter((v) => !v.startsWith("'"));
  assert.deepEqual(scriptHosts, GA_SCRIPT, 'script-src に許可リスト外のホストがある');
  assert.deepEqual([...csp['connect-src']].filter((v) => v !== "'self'").sort(), [...GA_CONNECT].sort(), 'connect-src に許可リスト外のホストがある');
  assert.ok(csp['connect-src'].includes("'self'"));
  const imgHosts = csp['img-src'].filter((v) => !v.startsWith("'") && !/^(blob|data):$/.test(v));
  assert.deepEqual(imgHosts.sort(), ['https://*.google-analytics.com', 'https://www.google-analytics.com'], 'img-src に許可リスト外のホストがある');
});

test('index.html: インラインスクリプトはGAの初期化1つだけで、そのSHA-256が CSP と一致する', () => {
  const html = readText(root, 'index.html');
  const csp = cspOf(html);
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(inline.length, 1, `インラインスクリプトが ${inline.length} 個ある`);
  const hash = `'sha256-${crypto.createHash('sha256').update(inline[0], 'utf8').digest('base64')}'`;
  assert.ok(csp['script-src'].includes(hash), `CSP のハッシュと一致しない（期待 ${hash}）`);
  assert.equal(csp['script-src'].filter((v) => v.startsWith("'sha256-")).length, 1, '不要なハッシュが残っている');
  assert.match(inline[0], /gtag|dataLayer/, 'インラインスクリプトが GA 初期化以外の内容になっている');
});

test('HTML にインラインのイベントハンドラ属性・javascript: URL が無い', () => {
  for (const file of ['index.html', 'tools/add-event.html']) {
    const html = readText(root, file);
    assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i, `${file}: on*= 属性がある`);
    assert.doesNotMatch(html, /javascript:/i, `${file}: javascript: がある`);
  }
});

test('外部スクリプトの読み込みは GA だけ（<script src> と <link href> の外部URL）', () => {
  const html = readText(root, 'index.html');
  const external = [...html.matchAll(/<(?:script|link|img|iframe)[^>]+(?:src|href)="(https?:[^"]+)"/g)].map((m) => new URL(m[1]).hostname);
  assert.deepEqual([...new Set(external)], ['www.googletagmanager.com']);
  assert.ok(!/<script[^>]+src="https:[^"]+"[^>]*integrity/.test(html), 'GA スクリプトに SRI は付けられない（GA 側が更新するため）。撤去は次フェーズ');
});

test('管理ツール(tools/add-event.html)の CSP は外部通信・インラインスクリプトを許可しない', () => {
  const csp = cspOf(readText(root, 'tools/add-event.html'));
  assert.deepEqual(csp['script-src'], ["'self'"]);
  assert.deepEqual(csp['connect-src'], ["'self'"]);
  assert.deepEqual(csp['script-src-attr'], ["'none'"]);
  assert.deepEqual(csp['object-src'], ["'none'"]);
});

test('WebKit の E2E 用の変換は、index.html の CSP から upgrade-insecure-requests だけを外し、ほかは1文字も変えない', () => {
  const html = readText(root, 'index.html');
  const out = stripUpgradeInsecureRequests(html);
  assert.equal(html.length - out.length, '; upgrade-insecure-requests'.length, '外した文字数が違う');
  assert.equal(out, html.replace('; upgrade-insecure-requests"', '"'), 'CSP の最後の指示以外が変わっている');
  const before = cspOf(html);
  const after = cspOf(out);
  delete before['upgrade-insecure-requests'];
  assert.deepEqual(after, before, 'ほかの指示が変わっている');
  // CSP を持たない HTML（追加ツールなど）はそのまま。最後以外に現れたら黙って通さない
  assert.equal(stripUpgradeInsecureRequests('<p>x</p>'), '<p>x</p>');
  assert.throws(() => stripUpgradeInsecureRequests('<meta http-equiv="Content-Security-Policy" content="upgrade-insecure-requests; default-src \'self\'">'), /外せません/);
  assert.throws(() => stripUpgradeInsecureRequests(`${html}<!-- upgrade-insecure-requests -->`), /外せません/);
});

test('WebKit の E2E は既定で Service Worker の登録を止め、Chromium は許可する（対象外のものを確かめない。KI-008）', () => {
  assert.equal(serviceWorkersFor('webkit'), 'block');
  assert.equal(serviceWorkersFor('chromium'), 'allow');
});
