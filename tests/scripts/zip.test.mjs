// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractZip } from '../helpers/zip.mjs';

/** 無圧縮の最小 ZIP を作る（CRC は検証しないため 0）。 @param {{name: string, data: string}[]} files */
function makeZip(files) {
  /** @type {Buffer[]} */ const locals = []; /** @type {Buffer[]} */ const centrals = []; let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name); const data = Buffer.from(f.data);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(name.length, 26);
    locals.push(l, name, data);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    centrals.push(c, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals); const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, e]);
}

/** @param {{name: string, data: string}[]} files */
function run(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-zip-'));
  const out = path.join(dir, 'out'); fs.mkdirSync(out);
  const zip = path.join(dir, 'a.zip'); fs.writeFileSync(zip, makeZip(files));
  return { dir, out, zip };
}

test('zip: 通常のファイルを展開できる（入れ子フォルダ含む）', () => {
  const t = run([{ name: 'a.txt', data: 'A' }, { name: 'd/b.txt', data: 'B' }]);
  try { extractZip(t.zip, t.out); assert.equal(fs.readFileSync(path.join(t.out, 'd/b.txt'), 'utf8'), 'B'); } finally { fs.rmSync(t.dir, { recursive: true, force: true }); }
});

for (const bad of ['../evil.txt', 'a/../../evil.txt', '/abs.txt', 'C:/abs.txt', '..\\evil.txt']) {
  test(`zip: 展開先の外へ出るパスを拒否する: ${bad}`, () => {
    const t = run([{ name: bad, data: 'X' }]);
    try {
      assert.throws(() => extractZip(t.zip, t.out), /危険なパス|展開先の外/);
      assert.equal(fs.existsSync(path.join(t.dir, 'evil.txt')), false);
    } finally { fs.rmSync(t.dir, { recursive: true, force: true }); }
  });
}
