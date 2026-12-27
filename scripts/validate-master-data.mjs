// @ts-check
/**
 * マスターデータの自動検証。
 *   node scripts/validate-master-data.mjs [--root <dir>]        … 3グループとも調べる
 *   node scripts/validate-master-data.mjs --update-baseline [グループID]   … 基準（既存ID）を作り直す（省略すると ＝LOVE）。意図したときだけ
 *
 * 検証内容は scripts/lib/master-data.mjs を参照。基準は tests/fixtures/master-baseline.json（≠ME・≒JOY は master-baseline.<グループID>.json）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, resolveRoot, report } from './lib/paths.mjs';
import { DEFAULT_GROUP, baselineFile, loadMasterData, makeBaseline, readGroups, validateAllGroups } from './lib/master-data.mjs';

const FIXTURES = path.join(REPO_ROOT, 'tests', 'fixtures');

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const root = resolveRoot(argv);
  const updateIndex = argv.indexOf('--update-baseline');
  if (updateIndex >= 0) {
    const group = argv[updateIndex + 1] && !argv[updateIndex + 1].startsWith('--') ? argv[updateIndex + 1] : DEFAULT_GROUP;
    if (!readGroups(root).some((g) => g.id === group)) throw new Error(`グループ「${group}」はありません`);
    const file = path.join(FIXTURES, baselineFile(group));
    const baseline = { generatedFrom: `${group} のデータ（Ver.${loadMasterData(root).config.version}）`, ...makeBaseline(loadMasterData(root, group)) };
    fs.writeFileSync(file, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(`基準を更新しました: イベント${Object.keys(baseline.events).length}件・メンバー${Object.keys(baseline.members).length}名 → ${path.relative(process.cwd(), file)}`);
  } else {
    const result = validateAllGroups(root, FIXTURES);
    process.exitCode = report('マスターデータ', result, result.info);
  }
}
