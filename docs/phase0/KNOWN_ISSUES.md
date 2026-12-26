# 既知の不具合・問題点（Phase 0・Phase 1A では修正しない）

Phase 0 は「アプリ本体を変更しない」ことが前提のため、以下は**記録のみ**です。再現するテストは `todo`（期待される失敗）として自動テストに残してあり、
修正したときに `todo` が通るようになるため、修正の確認にそのまま使えます。

| ID | 内容 | 影響 | 確認方法 | 自動テスト | 対応時期 |
|---|---|---|---|---|---|
| KI-001 | 統計画面の「直筆あり」の欄に **`undefined`** と表示される。`js/app.js` 1932行付近の統計ヘッダが `${all.signed}` を参照しているが、集計オブジェクト `all` に `signed` が無い（Ver1.01.13 で直筆が画面から外れた際の取り残し・【推測】） | 表示のみ。データには影響しない | 統計画面を開く（メンバー選択後に下部メニューの「統計」） | `tests/e2e/consistency.test.mjs` の `todo` | Phase 1 |
| KI-002 | `tests/browser_audit.py`（旧 Python 製ブラウザ検査）は、CSP が文字列評価（`wait_for_function("...")`）を拒否するため現行アプリでは失敗する。CSP を緩める（`bypass_csp`）ことはしていない | 旧検査が使えない。新しい E2E で置き換え済み | `python3 tests/browser_audit.py` | 置換: `tests/e2e/*` | 原本のまま保管。削除は監査後に判断 |
| KI-003 | ESLint の既存コード由来の警告 5 件（`js/app.js` の不規則な空白、未使用関数 `refreshMatrixStepper`、`tools/add-event.js` の未使用定数、既存単体テストの `DOMException` 未定義 2 件） | なし（警告のみ。実行時に影響しない） | `npm run lint` | — | Phase 2（構造改修で整理） |
| KI-004 | `data/members.json` の `emoji` が HTML エスケープされずに挿入され、`<img>` などの**要素が生成される**。スクリプトの実行は CSP（`script-src-attr 'none'`）が阻止することを確認済み。`name` は文字として表示される（エスケープされている） | データは開発者が管理するため悪用経路は限定的。CSP が最後の防御になっている | `tests/security` の `todo` と観測ログ | `tests/security/browser-security.test.mjs` の `todo` | **Phase 1B で直す**（第3回で整理・2026-12-19。計画 v2 の第4回-A／v3 の第5回）。Phase 2 でノイミー・ニアジョイのメンバーのデータが増える前に、必ず直す。それまでは CSP が防ぐ |
| KI-005 | マスターデータの軽微な不整合（検証は警告扱い）: イベント `2021-birthday-saito-nagisa` に `officialUrl` が無い。`2024-arena-tour-anniversary-06-costume-02` のIDが41文字（追加ツール・追加データの上限は40文字。マスター側は対象外） | なし | `npm run master:validate` | 警告として出力 | 方針判断が必要（IDは変更しない） |
| KI-006 | 枚数の上限が `Number.MAX_SAFE_INTEGER`（`js/rules.js`）。バックアップに `1e9` のような値があっても有効として受理される。**仕様どおり**だが、画面の桁あふれは未確認 | 不正・誤入力バックアップでレイアウトが崩れる可能性（【未検証】） | `tests/e2e/backup.test.mjs` の注記 | 安全整数を超える値の拒否のみ検証 | Phase 1 で上限値を判断 |
| KI-007 | **更新ボタンを押した直後に、同じ版の更新バナーがもう一度出る**（Phase 1A-6 のロールバックの E2E で発見・2026-12-07）。`js/bootstrap.js` は Service Worker を `./service-worker.js?v=<版>` で登録する。新しい版は、古い登録 URL（`?v=<古い版>`）の更新確認で見つかり、更新ボタンで切り替わる。切り替わった新しいページが `?v=<新しい版>` で登録し直すと、登録 URL が変わるため、ブラウザは中身が同じ Service Worker をもう一度入れ、待機させる。このとき `controller` があるので、バナーがもう一度出る | 低（データは失われない。利用者は更新ボタンを2回押すことになる。2回目で新しい版のまま落ち着く。実機確認 D-09「押した後に再びバナーが出ないこと」に当たる） | Chromium の作業環境で再現（`.scratch` の確認と `tests/e2e/rollback.test.mjs`） | `tests/e2e/rollback.test.mjs` の KI-007（`todo`）。ロールバックの E2E は、利用者と同じく2回押す前提で確かめている | Phase 1B（アプリ本体の変更。登録 URL の扱いを変えると全利用者の Service Worker の登録に影響するため、設計と実機確認が必要） |
| KI-008 | **更新確認（`registration.update()`）の失敗を扱っていない**（Phase 1 第2回 fix3 の CI・WebKit の E2E で発見・2026-12-16）。`js/bootstrap.js` は、Service Worker の登録の後に `registration.update()` を呼ぶが、待たず、失敗も受け止めていない。ページの再読み込み（バックアップの復元の後など）と更新確認が重なると、WebKit では更新確認が中断され、`SecurityError: Script …service-worker.js?v=… load failed` などが、受け止められていない例外としてページに出る | 低（データ・画面への影響なし。例外が開発者ツールに出るだけ。更新は次の読み込みで確認される） | WebKit（Linux・Playwright）の CI で1回（fix1・fix2 の CI では出ず、時機による）。Chromium の作業環境では再現していない | WebKit の E2E は、既定で Service Worker の登録を止める（`tests/helpers/app.mjs` の `serviceWorkersFor`。Service Worker は WebKit の対象外） | Phase 1B（アプリ本体の変更。`registration.update()` の失敗を受け止める。KI-007 と同じ箇所なので一緒に直す） |

## 観測（不具合と断定していないもの）
- **20 連打の試験が1回だけ失敗**（Phase 1 第2回 fix3b の作業中・2026-12-16・作業環境の Chromium・E2E 全体を2ファイル同時に実行していたとき）: 連打の 0.8 秒後の表示が 19、その直後に読んだ保存値が 20。単独で5回・全体でもう1回流すと、すべて成功。保存は正しく、表示の更新が負荷で遅れただけか、表示が保存に追いつかないままになるのかは、切り分けていない（アプリ本体を変えない段階のため）。Phase 1B で、表示が落ち着くまで待ってから保存値と比べる形にして確かめ直す（ログ `docs/phase1/logs/round2/test-e2e-flaky-fix3b.log`）。
- 悪意ある追加データ（`events-add.json`）の文字列は、画面では**文字としてそのまま表示**され、要素生成・実行は起きない（`tests/security` のログ）。
- `innerHTML` への出力箇所は約130箇所。静的スキャンの分類で「未エスケープの可能性」と出た箇所は `node scripts/security-scan.mjs --details` で一覧できる。**これはヒューリスティックであり、危険の証明でも安全の証明でもない**（`RESIDUAL_RISKS.md` R-02）。
