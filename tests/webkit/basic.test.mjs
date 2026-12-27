// @ts-check
/**
 * WebKit での E2E（Phase 1A-5・最低限の操作）。npm run test:e2e:webkit（CI では PM_ROOT=dist）。
 *
 * Chromium の E2E のうち、次の2つを WebKit でも同じ内容で動かす（試験の中身は tests/e2e/ と共通）。
 *  - collection.test.mjs: 起動・生写真の登録（＋）・削除（−）・取り消し・連続タップ・保存領域への書き込み
 *  - backup.test.mjs: バックアップの生成・全削除・復元・履歴・旧形式との互換・未知のセットのキーの保持・形式3の復元
 * Service Worker の登録と更新は service-worker.test.mjs（第5回）。オフライン（pwa.test.mjs）は対象外: Playwright の WebKit では扱いが限られるため。
 * Linux の WebKit は iOS Safari と同じではない（保存データの自動削除・ホーム画面の PWA は再現しない）ので、
 * iPhone の実機確認の代わりにはしない。この作業環境（Claude）には WebKit が無く、GitHub の CI でだけ動かしている。
 */
process.env.PM_BROWSER = 'webkit';
await import('../e2e/collection.test.mjs');
await import('../e2e/backup.test.mjs');
