# 変更ファイル一覧（Phase 0）

基準は、受領した `PhotoManager_v1_01_14_RC_security.zip`（33ファイル）です。
「原本との差分」は、展開したディレクトリ同士を `cmp` でバイト比較して作成しました（Phase 0 の最後に再実行して確認済み）。

## 1. 原本から変更したファイル（2件・どちらもドキュメント）

| ファイル | 変更内容 | 実行への影響 |
|---|---|---|
| `CHANGELOG.md` | 先頭に Phase 0 の節を追加（既存の記述は変更なし） | なし（公開物ではない） |
| `RELEASE_CHECKLIST.md` | 自動／手動を区別する形に作り直し。旧内容は `docs/archive/` へ全文移動 | なし |

## 2. アプリ本体（公開物）は変更なし

次の **20ファイル**は原本とバイト単位で同一です（`tests/fixtures/runtime-baseline.json` に SHA-256 を固定し、`npm run runtime:verify` で照合）。

`index.html` / `manifest.webmanifest` / `service-worker.js` / `tools/add-event.html` / `tools/add-event.js` /
`css/*.css` / `js/*.js`（rules・storage・backup・image-safety・app・bootstrap）/ `data/*.json`（events・members・positions・config・member-theme-config・events-add）/ `icons/*.png`

その他の原本ファイルも未変更です: `tests/unit-audit.cjs`・`tests/unit-audit-results.txt`・`tests/browser_audit.py`・`README.md`・`SECURITY.md`・`PRIVACY.md`・`DISCLAIMER.md`・`GITHUB_SECURITY_SETUP.md`・`HOW_TO_ADD_EVENT.md`・`AUDIT_V10114.md`・`tools/README.md`。

## 3. 追加したファイル（41件＋本ドキュメント群）

### 開発基盤
| ファイル | 役割 |
|---|---|
| `package.json` / `.nvmrc` / `.gitignore` | スクリプト定義・Node 22・生成物の除外。依存は開発用のみ（完全一致の版固定）。`private: true` |
| `eslint.config.mjs` / `scripts/lib/lint-shared.mjs` / `scripts/lib/eslint-plugin-pm.mjs` | ESLint 設定（外部設定パッケージ非依存）、共有の規則定義、`innerHTML` 補間を分類する自作ルール |
| `tsconfig.json` / `types/globals.d.ts` | 型チェック設定とグローバル宣言 |
| `scripts/version.mjs` | 版数の一元管理（`data/config.json` が正）。`check` / `write` / `print` |
| `scripts/build-dist.mjs` | 公開ファイルだけを `dist/` へバイト単位で複製（加工なし）。許可リスト方式 |
| `scripts/verify-runtime.mjs` | ランタイム21ファイルを基準のハッシュと照合（r7 から `data/events-add.json` は存在のみ） |
| `scripts/verify-dist.mjs` | 配信直前の dist 検証（r7 新規。`npm run dist:verify`） |
| `scripts/validate-master-data.mjs` / `scripts/lib/master-data.mjs` | マスターデータ検証と、期待値の独立計算 |
| `scripts/security-scan.mjs` | 危険API・出力箇所のラチェット方式の静的スキャン |
| `scripts/typecheck-runtime.mjs` | 公開ランタイムの型チェック（ラチェット方式。ファイルには手を入れない） |
| `scripts/check-workflows.mjs` / `scripts/lib/paths.mjs` | ワークフロー検査／共通ユーティリティ |
| `.github/workflows/ci.yml` | CI（最小権限）。公開用は `deploy-pages.yml`（r6 で有効化、r7 で CI と同じ検査に連動） |

### テスト
`tests/helpers/`（`app.mjs`・`static-server.mjs`・`png.mjs`）／`tests/e2e/`（7ファイル）／`tests/security/`（1）／`tests/static/`（1）／`tests/master/`（1）／`tests/scripts/`（1）／`tests/perf/`（1）／`tests/fixtures/`（基準4ファイル）

### 2026-12-07 の更新分（Phase 1A-0・Phase 0 の締め）
- `docs/phase0/{PHASE_GATE,UNVERIFIED,RESIDUAL_RISKS,TEST_RESULTS,CHANGED_FILES,AUDIT_TRACE}.md`・`docs/phase0/SHA256SUMS.txt`（GitHub 上での確認結果、持ち越し、Phase 1 の作業番号、R-21・R-22・U-33 を記録）
- `HOW_TO_ADD_EVENT.md`（衣装を1つずつ追加する暫定運用）
- 文書のみ。アプリ本体・スクリプト・テスト・ワークフローは r8.2 から変更なし

### 2026-12-06 の更新分（r8.2・PR #132 r8.1 の実コード監査への対応）
- `scripts/check-published.mjs`（デプロイ一覧を全ページ読み切って並べ直す・公開版の追加データ 404 は止める）・`tests/scripts/published.test.mjs`
- `docs/CI.md`・`docs/phase0/{AUDIT_TRACE,CHANGED_FILES,PHASE_GATE,RESIDUAL_RISKS,TEST_RESULTS,UNVERIFIED,SHA256SUMS}`・`docs/phase0/logs/*`
- ワークフロー・アプリ本体は変更なし

### 2026-12-06 の更新分（r8.1・PR #132 のマージ前監査への対応）
- `scripts/check-published.mjs`（一覧・状態のページ送り、並び順に頼らない判定）・`tests/scripts/published.test.mjs`（4 件追加）・`scripts/check-workflows.mjs`（メッセージの表現のみ）
- `.github/workflows/deploy-pages.yml`（注釈のみ: concurrency の表現と再実行の運用ルール）
- `HOW_TO_ADD_EVENT.md`・`docs/CI.md`・`docs/phase0/{AUDIT_TRACE,CHANGED_FILES,PHASE_GATE,RESIDUAL_RISKS,TEST_RESULTS,UNVERIFIED,SHA256SUMS}`・`docs/phase0/logs/*`

### 2026-12-06 の更新分（r8・r7 を含めて1つの PR で反映。第三者監査の r8 設計評価への対応）
- `scripts/check-published.mjs`（新規。公開版との比較）・`scripts/lib/master-data.mjs`（比較の見出し・説明を切り替え可能に）・`scripts/check-workflows.mjs`（仕様（SPEC）との完全一致照合に作り直し）・`package.json`（`published:check` を追加）
- `.github/workflows/ci.yml`（static ジョブに公開版との比較と `deployments: read`）・`.github/workflows/deploy-pages.yml`（公開版との比較・npm audit を公開条件に戻す・build ジョブに `deployments: read`）
- `tests/scripts/published.test.mjs`（新規。模擬 API で10件）・`tests/scripts/scripts.test.mjs`（変異試験を追加）
- `HOW_TO_ADD_EVENT.md`・`docs/CI.md`・`docs/DEV_SETUP.md`・`docs/TESTING.md`・`docs/phase0/*`・`docs/phase0/logs/*`
- 配信ファイル（アプリ本体）は変更なし

### 2026-12-01 の更新分（r7・自己精査で見つけた欠陥の修正、M-05 / M-06 / L-05）
- `scripts/lib/master-data.mjs`（`events-add.json` の追記は警告）・`scripts/verify-runtime.mjs`（追加データは存在のみ）・`scripts/verify-dist.mjs`（新規）・`scripts/check-workflows.mjs`（許可リスト方式に作り直し）・`package.json`（`dist:verify` を追加）
- `.github/workflows/deploy-pages.yml`（CI と同じ検査・テスト → `dist:verify` → 配信。`npm audit` は CI のみ）
- `tests/master/master-data.test.mjs`・`tests/scripts/scripts.test.mjs`
- `HOW_TO_ADD_EVENT.md`・`docs/CI.md`・`docs/TESTING.md`・`docs/phase0/*`・`docs/phase0/logs/*`
- 配信ファイル（アプリ本体）は変更なし

### 2026-12-01 の更新分（最終版・Phase 0 終了時の文書更新）
`docs/phase0/{PHASE_GATE,UNVERIFIED,RESIDUAL_RISKS,CHANGED_FILES}.md`・`docs/phase0/SHA256SUMS.txt`（文書のみ。アプリ本体・スクリプト・テストは r6.1 から変更なし）

### 2026-12-01 の更新分（r6・公開の分離 M-04 A案）
- `.github/workflows/deploy-pages.yml`（新規。旧 `deploy-pages.yml.example` は削除）・`scripts/check-workflows.mjs`（deploy-pages.yml だけの例外と専用ルール・仮SHAの拒否）・`tests/scripts/scripts.test.mjs`（変異試験を追加）・`docs/CI.md`・`docs/phase0/{AUDIT_TRACE,CHANGED_FILES,RESIDUAL_RISKS,UNVERIFIED,TEST_RESULTS}.md`・`docs/phase0/logs/*`
- 配信ファイル（アプリ本体）は変更なし

### 2026-12-01 の更新分（r5・第三者監査 88点の指摘対応）
- `scripts/lib/paths.mjs`（終了コード規約 0/1/2 と `exitEnvironment`）・`scripts/security-scan.mjs`（eslint を動的 import し、依存不足は終了コード 2。基準ファイル欠落はエラー）・`scripts/typecheck-runtime.mjs`（`ファイル｜コード｜メッセージ` 単位のラチェット。解析不能な診断・tsc 異常終了は失敗）・`scripts/check-workflows.mjs`（許可リスト方式・ステップ単位の検査に全面改訂）
- `tests/fixtures/typecheck-baseline.json`（形式のみ更新。指摘 263 件は不変）
- `tests/scripts/scripts.test.mjs`（変異試験を終了コード＋メッセージで検証。依存不足=2 などを追加）・`tests/static/lock.test.mjs`（新規）・`tests/e2e/pwa.test.mjs`（キャッシュ名を厳密一致）・`tests/e2e/consistency.test.mjs`（検索を独立計算で厳密一致）・`tests/e2e/migration.test.mjs`（直筆・欲しい・設定・履歴・DB削除の確認を強化）
- `docs/phase0/*`・`docs/phase0/logs/*`

### 2026-12-01 の更新分（r4）
`tests/fixtures/{master,runtime}-baseline.json`（追加4件を反映）・`tests/master/master-data.test.mjs`（固定値の見直し）・`tests/e2e/pwa.test.mjs`（CodeQL指摘の無意味な置換を削除）・`docs/TESTING.md` `docs/phase0/{AUDIT_TRACE,UNVERIFIED,CHANGED_FILES}.md`

### 2026-11-30 の更新分
`tests/helpers/zip.mjs`・`tests/scripts/zip.test.mjs`（r3 追加）・`tests/fixtures/legacy-v13.zip`（追加）・`tests/e2e/migration.test.mjs`（旧版アップグレード試験を追加）・`.github/workflows/ci.yml`（SHA固定・`npm audit`・`--ignore-scripts`）・`docs/TESTING.md` `docs/phase0/{TEST_RESULTS,UNVERIFIED,AUDIT_TRACE,CHANGED_FILES}.md`

### ドキュメント
`docs/TESTING.md` `docs/DEV_SETUP.md` `docs/CI.md` `docs/archive/RELEASE_CHECKLIST_until_v1.01.14.md` `docs/phase0/*`

## 4. 納品 ZIP に含めないもの
`node_modules/`（作業環境のシンボリックリンク）・`dist/`・`build/`（生成物。`npm run build` で再生成）・`.scratch/`（探索用の使い捨てスクリプト）。

## 5. 公開リポジトリへ載せたときの注意
現在の公開方式（main の `/root` を Pages が直接配信）では、上記の開発用ファイルも公開URLから取得可能になります。詳細は `RESIDUAL_RISKS.md` R-03。
