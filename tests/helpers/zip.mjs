// @ts-check
/**
 * 依存ゼロの最小 ZIP 展開（テスト専用。unzip コマンドは Windows に無いため使わない）。
 * 対応: 無圧縮(0)・deflate(8)。暗号化・ZIP64・複数ディスクは拒否する。
 * 安全性: 展開先の外へ出るパス（Zip Slip）、絶対パス、'..' を含むパスは拒否する。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/**
 * @param {string} zipPath
 * @param {string} destDir
 * @returns {string[]} 展開したファイルの相対パス
 */
export function extractZip(zipPath, destDir) {
  const buf = fs.readFileSync(zipPath);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP の終端情報が見つからない');
  const total = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || p === 0xffffffff) throw new Error('ZIP64 は未対応');
  const root = path.resolve(destDir);
  /** @type {string[]} */ const written = [];
  for (let n = 0; n < total; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('中央ディレクトリが不正');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (flags & 1) throw new Error(`暗号化は未対応: ${name}`);
    const normalized = name.replaceAll('\\', '/');
    if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.split('/').includes('..')) throw new Error(`危険なパス: ${name}`);
    const target = path.resolve(root, normalized);
    if (target !== root && !target.startsWith(root + path.sep)) throw new Error(`展開先の外へ出るパス: ${name}`);
    if (normalized.endsWith('/')) { fs.mkdirSync(target, { recursive: true }); continue; }
    if (buf.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`ローカルヘッダが不正: ${name}`);
    const start = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    const raw = buf.subarray(start, start + compSize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`未対応の圧縮方式 ${method}: ${name}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    written.push(normalized);
  }
  return written;
}
