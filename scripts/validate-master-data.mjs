// @ts-check
/**
 * マスターデータの自動検証。
 *   node scripts/validate-master-data.mjs [--root <dir>] [--baseline <file>]
 *   node scripts/validate-master-data.mjs --update-baseline     … 基準（既存ID）を作り直す。意図したときだけ
 *
 * 検証内容は scripts/lib/master-data.mjs を参照。基準は tests/fixtures/master-baseline.json。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, resolveRoot, report } from './lib/paths.mjs';
import { loadMasterData, makeBaseline, readBaseline, validateMasterData } from './lib/master-data.mjs';

const DEFAULT_BASELINE = path.join(REPO_ROOT, 'tests', 'fixtures', 'master-baseline.json');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const root = resolveRoot(argv);
  const baselineIndex = argv.indexOf('--baseline');
  const baselinePath = path.resolve(baselineIndex >= 0 ? argv[baselineIndex + 1] : DEFAULT_BASELINE);

  if (argv.includes('--update-baseline')) {
    const data = loadMasterData(root);
    const baseline = { generatedFrom: 'data/*.json (Ver.1.01.14 RC の受領時点)', ...makeBaseline(data) };
    fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
    fs.writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(`基準を更新しました: イベント${Object.keys(baseline.events).length}件・メンバー${Object.keys(baseline.members).length}名 → ${path.relative(process.cwd(), baselinePath)}`);
  } else {
    const baseline = readBaseline(root, baselinePath);
    const result = validateMasterData(root, { baseline });
    const info = [];
    if (!baseline) info.push('基準ファイルが無いため、既存IDの変更検出はスキップしました');
    if (result.expectations) {
      info.push(`イベント${result.expectations.eventCount}件・メンバー${result.data?.members.length}名・保存キー（参加資格のある組み合わせ）${result.keyCount}件`);
      info.push(`コンプ率の分母（全メンバー合計）: ${result.expectations.allTypes}種`);
    }
    process.exitCode = report('マスターデータ', result, info);
  }
}
