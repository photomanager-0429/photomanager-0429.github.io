// @ts-check
/**
 * 依存ゼロの静的サーバー（テスト専用）。
 * - ルートを実行中に差し替えられる（Service Worker 更新テスト用）
 * - 特定パスの応答を差し替えられる（悪意あるデータの注入テスト用）
 * - ルート外へ出るパス（../ や %2e%2e）は 403/404 にする
 * - 全応答に Cache-Control: no-cache を付け、テストの再現性を確保する
 *   （GitHub Pages 本番の max-age=600 とは異なる点は docs/TESTING.md に明記）
 * - transformHtml を渡すと、ファイルから読んだ .html を返す前に変換する（WebKit 用。tests/helpers/app.mjs の
 *   stripUpgradeInsecureRequests だけに使う）
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.svg', 'image/svg+xml'],
  ['.md', 'text/plain; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
]);

/**
 * @typedef {{status?: number, body?: string | Buffer, headers?: Record<string,string>}} Override
 * @typedef {{method: string, pathname: string, status: number}} LoggedRequest
 */

/**
 * @param {{root: string, host?: string, port?: number, transformHtml?: (html: string) => string}} options
 */
export async function startStaticServer({ root, host = '127.0.0.1', port = 0, transformHtml }) {
  let currentRoot = path.resolve(root);
  /** @type {Map<string, Override>} */
  const overrides = new Map();
  /** @type {LoggedRequest[]} */
  const log = [];

  const server = http.createServer((req, res) => {
    const method = req.method || 'GET';
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname);
    } catch {
      res.writeHead(400).end('bad request');
      log.push({ method, pathname: String(req.url), status: 400 });
      return;
    }

    const done = (/** @type {number} */ status, /** @type {Record<string,string>} */ headers, /** @type {string|Buffer} */ body) => {
      log.push({ method, pathname, status });
      res.writeHead(status, { 'cache-control': 'no-cache', ...headers });
      res.end(method === 'HEAD' ? undefined : body);
    };

    const override = overrides.get(pathname);
    if (override) {
      done(override.status ?? 200, override.headers ?? { 'content-type': 'application/json; charset=utf-8' }, override.body ?? '');
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      done(405, { 'content-type': 'text/plain' }, 'method not allowed');
      return;
    }

    const rel = pathname.endsWith('/') ? `${pathname}index.html` : pathname;
    const target = path.resolve(currentRoot, `.${rel}`);
    if (target !== currentRoot && !target.startsWith(currentRoot + path.sep)) {
      done(403, { 'content-type': 'text/plain' }, 'forbidden');
      return;
    }
    fs.stat(target, (err, stat) => {
      if (err || !stat.isFile()) {
        done(404, { 'content-type': 'text/plain' }, 'not found');
        return;
      }
      fs.readFile(target, (readErr, data) => {
        if (readErr) {
          done(500, { 'content-type': 'text/plain' }, 'read error');
          return;
        }
        const ext = path.extname(target).toLowerCase();
        let body = data;
        if (transformHtml && ext === '.html') {
          try {
            body = Buffer.from(transformHtml(data.toString('utf8')), 'utf8');
          } catch (error) {
            done(500, { 'content-type': 'text/plain' }, `transform error: ${error instanceof Error ? error.message : String(error)}`);
            return;
          }
        }
        done(200, { 'content-type': MIME.get(ext) || 'application/octet-stream' }, body);
      });
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(undefined));
  });
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  const url = `http://${host}:${address.port}/`;

  return {
    url,
    origin: `http://${host}:${address.port}`,
    log,
    /** ルートを差し替える（SW更新テスト用）。 */
    setRoot(/** @type {string} */ next) {
      currentRoot = path.resolve(next);
    },
    /** 特定パスの応答を固定する。 */
    override(/** @type {string} */ pathname, /** @type {Override} */ value) {
      overrides.set(pathname, value);
    },
    clearOverride(/** @type {string} */ pathname) {
      overrides.delete(pathname);
    },
    close() {
      return new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve(undefined));
      });
    },
  };
}
