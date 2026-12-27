// @ts-check
/** 生写真セット 追加ツール（tools/add-event.html）のグループの選択（第2回・2-6）。作ったファイルが、公開前の検査を通ることまで確かめる。 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, openApp, pollPage } from '../helpers/app.mjs';
import { REPO_ROOT } from '../../scripts/lib/paths.mjs';
import { dataFolder, validateAllGroups } from '../../scripts/lib/master-data.mjs';

/** @type {Awaited<ReturnType<typeof launch>>} */ let env;
before(async () => { env = await launch(); });
after(async () => { await env.close(); });
const TOOL = '/tools/add-event.html';
const PREFIX = /** @type {Record<string, string>} */ ({ 'equal-love': '', 'not-equal-me': 'nme-', 'nearly-equal-joy': 'njy-' });
const message = (/** @type {import('playwright').Page} */ page) => page.locator('#addMessage').innerText();

test('追加ツール: 最初はグループが選ばれておらず、選ぶまで入力欄を出さない。知らない名前でも同じ', async () => {
  const s = await env.newSession({ serviceWorkers: 'block' });
  for (const query of ['', '?group=', '?group=other', '?group=equal-love&group=not-equal-me']) {
    const { page, pageErrors } = await openApp(s, { path: `${TOOL}${query}`, wait: false });
    await page.locator('#groupChoices a').first().waitFor();
    assert.deepEqual(await page.locator('#groupChoices a').evaluateAll((l) => l.map((a) => [a.textContent, a.getAttribute('aria-current')])), [['＝LOVE', null], ['≠ME', null], ['≒JOY', null]]);
    assert.equal(await page.locator('#toolBody').isVisible(), false, query); assert.equal(await page.locator('#outputText').inputValue(), '');
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage)), []); assert.deepEqual(pageErrors, []);
    await page.close();
  }
});

for (const [group, prefix] of Object.entries(PREFIX)) {
  test(`追加ツール（${group}）: ID の接頭辞と保存先が自動で決まり、別のグループの ID を作れない。作ったファイルが検査を通る`, async () => {
    const s = await env.newSession({ serviceWorkers: 'block' });
    const { page, pageErrors } = await openApp(s, { path: TOOL, wait: false });
    await page.locator(`#groupChoices a[data-group="${group}"]`).click();
    await pollPage(page, () => document.getElementById('countMaster')?.textContent !== '-' && document.querySelectorAll('[data-member-check]').length > 0);
    assert.match(await page.locator('#groupNote').innerText(), new RegExp(`${dataFolder(group)}events-add\\.json`));
    const master = JSON.parse(fs.readFileSync(path.join(env.root, dataFolder(group), 'events.json'), 'utf8'));
    assert.equal(await page.locator('#countMaster').innerText(), String(master.length));
    await page.locator('#yearInput').fill('2031'); await page.locator('#yearInput').dispatchEvent('change'); await page.locator('#monthInput').selectOption('3');
    await page.locator('#workInput').fill('試験の衣装');
    await page.locator('#urlInput').fill(group === 'nearly-equal-joy' ? 'https://nearly-equal-joy.jp/news/detail/1' : group === 'not-equal-me' ? 'https://not-equal-me.jp/news/detail/1' : 'https://equal-love.jp/news/detail/1');
    assert.equal(await page.locator('#idInput').inputValue(), `${prefix}2031-03-01`);
    const auto = await page.locator('#idInput').inputValue();
    for (const wrong of Object.values(PREFIX).filter((p) => p !== prefix).map((p) => `${p}2031-03-01`)) {
      await page.locator('#idInput').evaluate((e, v) => { const input = /** @type {HTMLInputElement} */ (e); input.value = v; input.dispatchEvent(new Event('input')); }, wrong);
      await page.locator('#addButton').click(); assert.match(await message(page), /で始めてください|ほかのグループのもの/, wrong);
    }
    await page.locator('#idInput').evaluate((e, v) => { const input = /** @type {HTMLInputElement} */ (e); input.value = v; input.dispatchEvent(new Event('input')); }, auto);
    await page.locator('#addButton').click(); assert.match(await message(page), /追加リストへ入れました：2031\.March｜試験の衣装$/);
    const text = await page.locator('#outputText').inputValue(), added = JSON.parse(text).events.at(-1);
    assert.equal(added.id, auto);
    const url = await page.evaluate(() => { let opened = ''; window.open = (/** @type {any} */ u) => { opened = String(u); return null; }; document.getElementById('githubButton')?.click(); return opened; });
    assert.equal(url, `https://github.com/photomanager-0429/photomanager-0429.github.io/edit/main/${dataFolder(group)}events-add.json`);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-tool-'));
    try {
      for (const rel of ['data', 'js', 'tools']) fs.cpSync(path.join(env.root, rel), path.join(dir, rel), { recursive: true });
      fs.chmodSync(path.join(dir, dataFolder(group), 'events-add.json'), 0o644); fs.writeFileSync(path.join(dir, dataFolder(group), 'events-add.json'), text);
      assert.deepEqual(validateAllGroups(dir, path.join(REPO_ROOT, 'tests/fixtures')).errors, []);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }

    // 下書きはグループごと。別のグループを開いても出てこない
    const other = Object.keys(PREFIX).find((g) => g !== group);
    await page.goto(`${s.origin}${TOOL}?group=${other}`); await pollPage(page, () => document.getElementById('countMaster')?.textContent !== '-');
    assert.doesNotMatch(await page.locator('#outputText').inputValue(), /試験の衣装/);
    await page.goto(`${s.origin}${TOOL}?group=${group}`); await pollPage(page, () => document.getElementById('countMaster')?.textContent !== '-');
    assert.match(await page.locator('#outputText').inputValue(), /試験の衣装/);
    assert.deepEqual(pageErrors, []);
  });
}
