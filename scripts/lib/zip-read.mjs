// @ts-check
/**
 * 依存ゼロの ZIP 読み取り（照合専用・Phase 1 第3回）。
 *
 * ファイルを展開せず、メモリ上で中身を取り出す（展開先の外へ書き出す危険が無い）。
 * 対応: 無圧縮(0)・deflate(8)。次は「読めない」として止める（fail closed）:
 *   暗号化（中央ディレクトリ・ローカルヘッダのどちらか）・ZIP64・複数ディスク・未対応の圧縮方式・シンボリックリンク・
 *   中央ディレクトリとローカルヘッダの食い違い（名前・フラグ・圧縮方式・CRC32・大きさ。ディレクトリの項目も確かめる）・
 *   CRC32 の不一致・大きさの不一致・
 *   危険なパス（絶対パス・ドライブ名・'..'・'.'・空の区切り・'\'・NUL）・UTF-8 の印の無い非 ASCII の名前。
 * 重複したパスは止めずにそのまま返す（重複の検出は呼び出し側の照合で「問題」として報告する）。
 */
import fs from 'node:fs';
import zlib from 'node:zlib';

export class ZipReadError extends Error {}

/** 取り出す中身の合計の上限（照合する ZIP はリポジトリ全体。想定より桁違いに大きければ止める）。 */
export const MAX_TOTAL_BYTES = 512 * 1024 * 1024;

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const HOST_UNIX = 3;
const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;

/**
 * ZIP の中のパスとして安全な形かを確かめる（ディレクトリの項目は末尾の / を除いてから渡す）。
 * @param {string} name
 * @returns {string|null} 問題があれば理由
 */
export function unsafePathReason(name) {
  if (!name) return '空の名前';
  if (name.includes('\0')) return 'NUL 文字を含む';
  if (name.includes('\\')) return '「\\」を含む（区切りは「/」だけ）';
  if (name.startsWith('/')) return '絶対パス';
  if (/^[A-Za-z]:/.test(name)) return 'ドライブ名を含む';
  for (const part of name.split('/')) {
    if (part === '') return '空の区切りを含む';
    if (part === '.' || part === '..') return `「${part}」を含む`;
  }
  return null;
}

/**
 * @typedef {{name: string, data: Buffer, exec: boolean}} ZipFileEntry
 * @typedef {{files: ZipFileEntry[], directories: string[], comment: string}} ZipContents
 */

/**
 * @param {Buffer} buf
 * @returns {ZipContents}
 */
export function readZipBuffer(buf) {
  if (buf.length < 22) throw new ZipReadError('ZIP として短すぎます');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipReadError('ZIP の終端情報が見つかりません');
  const commentLen = buf.readUInt16LE(eocd + 20);
  if (eocd + 22 + commentLen !== buf.length) throw new ZipReadError('ZIP の終端情報の後ろに余分なデータがあります');
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === SIG_ZIP64_LOCATOR) throw new ZipReadError('ZIP64 には対応していません');
  const disk = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const onDisk = buf.readUInt16LE(eocd + 8);
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new ZipReadError('ZIP64 には対応していません');
  if (disk !== 0 || cdDisk !== 0 || onDisk !== total) throw new ZipReadError('複数ディスクの ZIP には対応していません');
  if (cdOffset + cdSize !== eocd) throw new ZipReadError('中央ディレクトリの位置・大きさが終端情報と合いません');
  const comment = buf.toString('utf8', eocd + 22, eocd + 22 + commentLen);

  /** @type {ZipFileEntry[]} */ const files = [];
  /** @type {string[]} */ const directories = [];
  let totalBytes = 0;
  let p = cdOffset;
  for (let n = 0; n < total; n++) {
    if (p + 46 > eocd || buf.readUInt32LE(p) !== SIG_CENTRAL) throw new ZipReadError(`中央ディレクトリの ${n + 1} 件目が不正です`);
    const host = buf.readUInt8(p + 5);
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const entryCommentLen = buf.readUInt16LE(p + 32);
    const startDisk = buf.readUInt16LE(p + 34);
    const external = buf.readUInt32LE(p + 38);
    const localOffset = buf.readUInt32LE(p + 42);
    const next = p + 46 + nameLen + extraLen + entryCommentLen;
    if (next > eocd) throw new ZipReadError(`中央ディレクトリの ${n + 1} 件目が範囲外です`);
    const nameBytes = buf.subarray(p + 46, p + 46 + nameLen);
    p = next;

    const nonAscii = nameBytes.some((b) => b > 0x7f);
    if (nonAscii && !(flags & 0x800)) throw new ZipReadError(`UTF-8 の印が無い非 ASCII の名前があります（文字コードを決められない）: ${nameBytes.toString('latin1')}`);
    const name = nameBytes.toString('utf8');
    if (nonAscii && !Buffer.from(name, 'utf8').equals(nameBytes)) throw new ZipReadError(`名前が UTF-8 として正しくありません: ${name}`);
    if (flags & 0x1) throw new ZipReadError(`暗号化された項目には対応していません: ${name}`);
    if (startDisk !== 0) throw new ZipReadError(`複数ディスクの ZIP には対応していません: ${name}`);
    if (compSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) throw new ZipReadError(`ZIP64 には対応していません: ${name}`);

    const isDirName = name.endsWith('/');
    const path = isDirName ? name.slice(0, -1) : name;
    const reason = unsafePathReason(path);
    if (reason) throw new ZipReadError(`危険なパスがあります（${reason}）: ${name}`);

    const mode = host === HOST_UNIX ? external >>> 16 : 0;
    const type = mode & S_IFMT;
    if (type !== 0 && type !== S_IFREG && type !== S_IFDIR) throw new ZipReadError(`通常のファイルでない項目（シンボリックリンクなど）には対応していません: ${name}`);

    // ローカルヘッダが中央ディレクトリと一致することを、ファイルとディレクトリの両方で確かめる（第三者監査 P1-R3-L01）。
    // GitHub の Download ZIP は、両方が同じ値で、データ記述子（フラグ 0x8）も使わない。
    if (localOffset + 30 > cdOffset || buf.readUInt32LE(localOffset) !== SIG_LOCAL) throw new ZipReadError(`ローカルヘッダが不正です: ${name}`);
    const localFlags = buf.readUInt16LE(localOffset + 6);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    if (localOffset + 30 + localNameLen + localExtraLen > cdOffset) throw new ZipReadError(`ローカルヘッダが範囲外です: ${name}`);
    if (!buf.subarray(localOffset + 30, localOffset + 30 + localNameLen).equals(nameBytes)) throw new ZipReadError(`中央ディレクトリとローカルヘッダで名前が違います: ${name}`);
    if (localFlags & 0x1) throw new ZipReadError(`暗号化された項目には対応していません（ローカルヘッダ）: ${name}`);
    if (localFlags !== flags) throw new ZipReadError(`中央ディレクトリとローカルヘッダでフラグが違います: ${name}`);
    if (buf.readUInt16LE(localOffset + 8) !== method) throw new ZipReadError(`中央ディレクトリとローカルヘッダで圧縮方式が違います: ${name}`);
    if (!(flags & 0x8) && (buf.readUInt32LE(localOffset + 14) !== crc || buf.readUInt32LE(localOffset + 18) !== compSize || buf.readUInt32LE(localOffset + 22) !== size)) {
      throw new ZipReadError(`中央ディレクトリとローカルヘッダで CRC32・大きさが違います: ${name}`);
    }
    if (isDirName || type === S_IFDIR) {
      if (!isDirName || compSize !== 0 || size !== 0) throw new ZipReadError(`ディレクトリの項目が不正です: ${name}`);
      directories.push(path);
      continue;
    }
    const start = localOffset + 30 + localNameLen + localExtraLen;
    if (start + compSize > cdOffset) throw new ZipReadError(`データが範囲外です: ${name}`);
    totalBytes += size;
    if (totalBytes > MAX_TOTAL_BYTES) throw new ZipReadError(`中身の合計が上限（${MAX_TOTAL_BYTES} バイト）を超えます`);
    const raw = buf.subarray(start, start + compSize);
    /** @type {Buffer} */ let data;
    if (method === 0) {
      if (compSize !== size) throw new ZipReadError(`無圧縮なのに大きさが一致しません: ${name}`);
      data = Buffer.from(raw);
    } else if (method === 8) {
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, size) });
      } catch (error) {
        throw new ZipReadError(`展開できません: ${name}（${error instanceof Error ? error.message : String(error)}）`);
      }
    } else {
      throw new ZipReadError(`未対応の圧縮方式（${method}）です: ${name}`);
    }
    if (data.length !== size) throw new ZipReadError(`展開後の大きさが一致しません: ${name}`);
    if (zlib.crc32(data) !== crc) throw new ZipReadError(`CRC32 が一致しません（壊れている）: ${name}`);
    files.push({ name, data, exec: Boolean(mode & 0o111) });
  }
  if (p !== eocd) throw new ZipReadError('中央ディレクトリの後ろに余分なデータがあります');
  return { files, directories, comment };
}

/**
 * @param {string} zipPath
 * @returns {ZipContents}
 */
export function readZip(zipPath) {
  /** @type {Buffer} */ let buf;
  try {
    const stat = fs.statSync(zipPath);
    if (!stat.isFile()) throw new ZipReadError(`ZIP がファイルではありません: ${zipPath}`);
    if (stat.size > MAX_TOTAL_BYTES) throw new ZipReadError(`ZIP が大きすぎます（${stat.size} バイト）: ${zipPath}`);
    buf = fs.readFileSync(zipPath);
  } catch (error) {
    if (error instanceof ZipReadError) throw error;
    throw new ZipReadError(`ZIP を読めません: ${zipPath}（${error instanceof Error ? error.message : String(error)}）`);
  }
  return readZipBuffer(buf);
}
