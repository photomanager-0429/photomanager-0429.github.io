// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
  // Ver1.01.15（R-01）: Google Analytics を撤去し、外部のホストは1つも許可しない
  assert.deepEqual(csp['script-src'], ["'self'"], 'script-src は同一サイトだけにする（外部のホスト・ハッシュ・unsafe-* を足さない）');
  assert.deepEqual(csp['connect-src'], ["'self'"], 'connect-src は同一サイトだけにする');
  assert.deepEqual(csp['img-src'], ["'self'", 'blob:', 'data:'], 'img-src に外部のホストがある');
  assert.deepEqual(csp['style-src'], ["'self'", "'unsafe-inline'"]);
  const hosts = Object.values(csp).flat().filter((v) => !v.startsWith("'") && !/^(blob|data):$/.test(v));
  assert.deepEqual(hosts, [], 'CSP に外部のホストがある');
});

test('index.html: インラインスクリプトが1つも無い', () => {
  const inline = [...readText(root, 'index.html').matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g)];
  assert.equal(inline.length, 0, `インラインスクリプトが ${inline.length} 個ある`);
});

test('HTML にインラインのイベントハンドラ属性・javascript: URL が無い', () => {
  for (const file of ['index.html', 'tools/add-event.html']) {
    const html = readText(root, file);
    assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i, `${file}: on*= 属性がある`);
    assert.doesNotMatch(html, /javascript:/i, `${file}: javascript: がある`);
  }
});

test('外部のスクリプト・スタイル・画像を読み込まず、アクセス解析の名残が無い（公開する HTML・JS）', () => {
  for (const file of ['index.html', 'tools/add-event.html']) {
    const external = [...readText(root, file).matchAll(/<(?:script|link|img|iframe)[^>]+(?:src|href)="((?:https?:)?\/\/[^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(external, [], file);
  }
  for (const file of ['index.html', ...fs.readdirSync(path.join(root, 'js')).filter((name) => name.endsWith('.js')).map((name) => `js/${name}`), 'service-worker.js', 'tools/add-event.html', 'tools/add-event.js']) {
    assert.doesNotMatch(readText(root, file), /googletagmanager|google-analytics\.com|\bgtag\b|\bdataLayer\b|G-385XD642LL/, file);
  }
  assert.equal(JSON.parse(readText(root, 'data/config.json')).analyticsEnabled, false);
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

test('E2E は、Chromium でも WebKit でも Service Worker を有効にして動かす（KI-008 を直したので、WebKit で止める必要が無くなった）', () => {
  assert.equal(serviceWorkersFor('webkit'), 'allow');
  assert.equal(serviceWorkersFor('chromium'), 'allow');
});
