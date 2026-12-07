// @ts-check
/**
 * 公開物（dist/）の要約（Phase 1A-4。docs/phase0/RESIDUAL_RISKS.md R-16）。
 *   node scripts/dist-digest.mjs [--root <dir>] [--output] [--expect]
 *
 * dist/ の各ファイルの SHA-256 を「ハッシュ  相対パス」の形で並べた一覧を作り、その一覧の SHA-256 を要約とする。
 * ファイルの中身・名前・数のどれか1つでも違えば、要約が変わる。
 *  --output: 要約を GitHub Actions のジョブ出力（$GITHUB_OUTPUT の digest=…）に書く（公開物を作った build ジョブ）。
 *  --expect: 環境変数 PM_EXPECTED_DIGEST（build ジョブの出力）と一致することを確かめる（検査する test ジョブ）。
 *            一致すれば、test ジョブで検査した dist と、build ジョブが登録して配信する dist は、同じバイト列である。
 * 終了コード: 0=問題なし / 1=要約の不一致 / 2=実行できない（dist が無い・出力先が無い・期待値が不正）
 * Node 標準機能のみを使う（依存パッケージのコードが動く前に実行できる）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveRoot, EXIT } from './lib/paths.mjs';

class DigestError extends Error {}

/**
 * @param {string} distDir
 * @returns {{digest: string, lines: string[]}}
 */
export function digestDist(distDir) {
  if (!fs.existsSync(distDir) || !fs.statSync(distDir).isDirectory()) throw new DigestError(`公開物のディレクトリがありません: ${distDir}（先に npm run build を実行してください）`);
  /** @type {string[]} */ const lines = [];
  /** @param {string} dir */
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      const rel = path.relative(distDir, abs).split(path.sep).join('/');
      if (entry.isSymbolicLink()) throw new DigestError(`公開物にシンボリックリンクがあります: ${rel}`);
      if (entry.isDirectory()) { walk(abs); continue; }
      if (!entry.isFile()) throw new DigestError(`公開物に通常のファイルでないものがあります: ${rel}`);
      lines.push(`${crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex')}  ${rel}`);
    }
  };
  walk(distDir);
  if (!lines.length) throw new DigestError('公開物が空です');
  lines.sort((a, b) => (a.slice(66) < b.slice(66) ? -1 : a.slice(66) > b.slice(66) ? 1 : 0));
  const digest = crypto.createHash('sha256').update(`${lines.join('\n')}\n`).digest('hex');
  return { digest, lines };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const distDir = path.join(resolveRoot(argv), 'dist');
  try {
    const { digest, lines } = digestDist(distDir);
    for (const line of lines) console.log(line);
    console.log(`公開物の要約（SHA-256・${lines.length} ファイル）: ${digest}`);
    if (argv.includes('--output')) {
      const out = process.env.GITHUB_OUTPUT;
      if (!out) throw new DigestError('GITHUB_OUTPUT がありません（GitHub Actions の中で実行してください）');
      fs.appendFileSync(out, `digest=${digest}\n`);
      console.log('OK    要約をジョブの出力（digest）に書きました');
    }
    if (argv.includes('--expect')) {
      const expected = process.env.PM_EXPECTED_DIGEST || '';
      if (!/^[0-9a-f]{64}$/.test(expected)) throw new DigestError(`期待する要約（PM_EXPECTED_DIGEST）がありません・形式が不正です: 「${expected}」`);
      if (expected !== digest) {
        console.error(`ERROR 公開物の要約が、公開物を作ったジョブ（build）のものと一致しません（期待: ${expected}・実際: ${digest}）`);
        console.error('FAIL  検査する公開物が、配信する公開物と同じではありません。公開を止めます');
        process.exit(EXIT.FINDING);
      }
      console.log('OK    公開物の要約が build ジョブのものと一致しました（検査する公開物＝配信する公開物）');
    }
  } catch (error) {
    if (!(error instanceof DigestError)) throw error;
    console.error(`ENV   公開物の要約を作れません: ${error.message}`);
    process.exit(EXIT.ENV);
  }
}
