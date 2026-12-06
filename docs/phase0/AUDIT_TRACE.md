# 監査のための追跡表

第三者監査で「依頼された内容が、どこで・どう実現され、何で確認されたか」を追えるようにした表です。
**「達成」は、`TEST_RESULTS.md` の実行環境での結果を指します。実機・CI での結果ではありません。**

## 1. 最重要方針の遵守状況

| # | 方針 | 結果 | 実現・確認の方法（証拠） |
|---|---|---|---|
| 1 | セキュリティと利用者のデータ保護を最優先 | 達成（範囲は表2・UNVERIFIED 参照） | データ保護経路の E2E（取り消し・複数タブ・保存失敗・バックアップ・移行）とセキュリティ回帰を先に整備 |
| 2 | 既存のUI・デザイン・機能・操作性を変更しない | **達成（機械的に確認）** | 公開20ファイルが原本とバイト同一: `npm run runtime:verify`（基準は原本ZIPから生成）。原本との差分は `CHANGELOG.md` と `RELEASE_CHECKLIST.md` のみ（`CHANGED_FILES.md`） |
| 3 | 既存の生写真ID・メンバーID・保存キーを変更しない | **達成（機械的に確認）** | `data/*.json` は無変更。ID を `tests/fixtures/master-baseline.json`（260イベント・12メンバー）に固定し、変更・削除は `master:validate` でエラー。保存キー（`eventId__memberId__positionId`）の8,301件を分解・重複検査 |
| 4 | 既存のバックアップとの互換性を維持 | 達成（範囲: 構築した旧形式データまで） | バックアップ形式・処理は無変更。旧形式（backupVersion 1）、v2、未知キー保持、100枚以上の枚数を E2E で確認。**実際の旧版バックアップファイルでの確認は未実施（U-05）** |
| 5 | 実行時の外部ライブラリ依存を増やさない | **達成** | `package.json` の依存はすべて `devDependencies`。公開20ファイルは無変更で、`dist/` に含まれるのも同じ20ファイルのみ（`build/dist-manifest.json`）。ESLint 設定も外部パッケージを import しない |
| 6 | テストを通すためにセキュリティ対策を緩和しない | **達成** | CSP・SW・保存処理は無変更。`bypassCSP` 不使用。CSP を緩めるとテストが失敗する固定テスト（`tests/static/csp.test.mjs`）。ページ内の評価は `page.evaluate(関数)` に統一（CSP を回避しないと動かない文字列評価は採用しない） |
| 7 | 未検証の項目を検証済みと報告しない | 達成（本表と `UNVERIFIED.md`） | 未検証17項目を列挙。ロックファイル・CI 実行・実機は**未実施**と明記。各ドキュメントで【未検証】【推測】を区別 |

## 2. 実装内容の対応表

| 依頼 | 状態 | 実体 | 備考・制限 |
|---|---|---|---|
| **1. 自動テスト** | | | |
| Playwright E2E | 実装 | `tests/e2e/*`（48件）、`tests/helpers/app.mjs` | Chromium のみ。ライブラリ版 Playwright＋`node:test`（`@playwright/test` 不使用） |
| 既存23項目の単体テスト維持 | 維持 | `tests/unit-audit.cjs`（原本のまま） | `npm run test:unit` で 23/23。`tests/scripts` でも確認 |
| 生写真の登録・削除・取り消し | 実装 | `collection.test.mjs` | |
| 連続タップ | 実装 | `collection.test.mjs`、`multitab…` | 20連打・取り消し反復 |
| 複数タブの同時操作 | 実装 | `multitab-and-failure.test.mjs` | 5+5 回の合計保持、反映 |
| 保存失敗時のロールバック | 実装（**模擬**） | 同上 | `IDBObjectStore.put` を失敗させる。実容量不足は未検証（U-06） |
| バックアップ生成・復元 | 実装 | `backup.test.mjs` | |
| 不正バックアップの拒否 | 実装 | `backup.test.mjs`（17種）、`browser-security.test.mjs` | 5MB超・`__proto__`・件数上限 ほか |
| 旧版からのデータ移行 | 実装（**構築データ**） | `migration.test.mjs` | 構築データの試験に加え、旧版アプリ一式（フィクスチャ）を同一オリジンで実際に操作して現行版へ切替える試験を追加（U-18: フィクスチャの出所は未確認） |
| 写真付きバックアップ | 実装 | `photos.test.mjs` | |
| オフライン動作 | 実装 | `pwa.test.mjs` | |
| Service Worker の更新 | 実装（**模擬の新版**） | `pwa.test.mjs` | 版 1.01.99 の複製を配信。本番では未確認（U-07） |
| 検索・統計・コンプ率の整合性 | 実装 | `consistency.test.mjs` | マスターから独立計算した期待値と突き合わせ |
| **2. 開発基盤** | | | |
| package.json | 実装 | `package.json` | |
| 依存関係のロックファイル | **未実施** | — | npm レジストリへ接続できず（U-01）。CI は無いと失敗する |
| ESLint | 実装 | `eslint.config.mjs`・`scripts/lib/*` | エラー0・警告5（既存コード）。新規コードは全ルール error |
| JSDoc・型チェック | 実装（**範囲に制限**） | `tsconfig.json`・`types/`・`scripts/typecheck-runtime.mjs` | 新規コードは JSDoc＋`checkJs`（strict）。**公開ランタイムには注釈を足せない**ため、外側から `checkJs`（非 strict）で検査し、指摘263件を基準に固定（増加でエラー）。指摘の大半（253/263件）は TS2339（`getElementById` の戻り値に `.value` 等を使う箇所など、DOM 型の絞り込み不足が中心。全件の内訳は未精査） |
| ビルド環境 | 実装（最小） | `scripts/build-dist.mjs` | **加工なしの複製のみ**（minify・バンドルは行わない）。公開ファイルを許可リストで定義 |
| GitHub Actions CI | 実装・**GitHub 上で実行済み（緑）** | `.github/workflows/ci.yml` | 当初は未実行（U-02 → 解消） |
| 最小権限 | 実装 | `permissions: contents: read`、`persist-credentials: false` 等 | `workflows:check` で機械検査。SHA 固定済み（当初は未固定 U-03 → 解消） |
| 公開用／開発用の分離 | **実装・切替済み**（r6） | `dist/`・`dist-manifest.json`・`deploy-pages.yml` | 当初は雛形のみ。r6 で有効化し、Source を切替（R-03 → 解消） |
| バージョン情報の一元管理 | 実装 | `scripts/version.mjs`（`data/config.json` が正） | |
| **3. マスターデータ検証** | | | |
| JSON構文・ID重複・参照整合・ポジション構成・卒業/撮影不参加・表示順・公式URL許可ドメイン・既存IDの変更検出 | 実装 | `scripts/lib/master-data.mjs`、`tests/master/*` | 各項目に負のテストあり。卒業判定・年は**アプリのコードを読んで再実装**し、アプリ側が変わると検出（`checkAppAssumptions`） |
| **4. セキュリティ回帰** | | | |
| CSP | 実装 | `tests/static/csp.test.mjs`、`browser-security…` | 静的＋ブラウザ上の実効 |
| XSS・HTMLエスケープ | 実装（**範囲に制限**） | `browser-security…` | events-add・members.json・メモの経路。**全出力箇所の網羅ではない**（R-02）。KI-004 を記録 |
| 不正な入力値・プロトタイプ汚染 | 実装 | `backup.test.mjs`・`browser-security…` | |
| 画像形式の偽装 | 実装（**範囲に制限**） | `photos.test.mjs` | 寸法・実形式の網羅は未（U-08） |
| バックアップの容量制限 | 実装 | `backup.test.mjs`（5MB）、`browser-security…`（件数上限） | 400MB（写真つき）は未（U-09） |
| 意図しない外部通信 | 実装 | `browser-security…`、`pwa.test.mjs`、`app.mjs` | 外部は既定で遮断。GA の試行のみ許容（R-01） |
| キャッシュ管理 | 実装 | `pwa.test.mjs`・`browser-security…` | |
| **5. 性能測定** | 実装（**参考値**） | `tests/perf/perf.test.mjs` | 実機は未計測（U-10）。閾値なし |
| **6. ドキュメント** | | | |
| テスト実行方法／開発環境／Actions設定／リリースチェックリスト／変更履歴／残存リスク／実機確認項目 | 実装 | `docs/TESTING.md`・`DEV_SETUP.md`・`CI.md`・`RELEASE_CHECKLIST.md`・`CHANGELOG.md`・`docs/phase0/RESIDUAL_RISKS.md`・`DEVICE_CHECKS.md` | |

## 3. 判断が必要だった点（採用した判断と理由）

| 判断 | 採用 | 理由 |
|---|---|---|
| CSP でブロックされる旧 Python 検査（`browser_audit.py`）への対応 | CSP は緩めず、新しい E2E で置換。原本は残す | 要件「テストのために緩和しない」 |
| テストフレームワーク | `node:test`＋`playwright` ライブラリ | 依存を最小化（`@playwright/test` 不要） |
| ビルド | 加工なしの複製 | 実行コードの差異を作らず、監査時にバイト同一を証明できる |
| 既知の不具合（KI-001・KI-004）の扱い | 修正せず `todo` として記録 | Phase 0 の制約（実行コード不変）。修正後に `todo` が通ることで確認できる |
| 変更の検出方式（`innerHTML`・型指摘） | ラチェット（悪化の阻止） | 一括解消は Phase 0 の範囲外だが、悪化は止めたい |
| 基準ファイルの出所 | 受領した原本 ZIP から生成 | 「変更後の状態を基準にしてしまう」循環を避ける |
| アプリの判定ロジックの再実装 | `js/app.js` の該当行を**文字列で固定**し、変わったら検証側が失敗 | 再実装との乖離を検出するため |

## 4. 作成中に見つけた、テスト自身の誤り（再発防止の記録）

| 内容 | 対応 |
|---|---|
| `page.evaluate` 内の `new Function` は CSP の対象外になり、CSP が効いていなくても通る | 同一オリジンの外部ファイルから試験コードを実行する方式に変更 |
| 描画が非同期のため、操作直後の値読み取りで間欠失敗（計3回） | 「期待値になるまで待つ」関数に統一。固定待ちに依存しない |
| 統計画面や卒業メンバーの選択UIの前提の誤り（卒業メンバーは別のグリッド） | ヘルパーを修正 |
| 性能測定の初版が Playwright のクリック待機を含み過大 | ページ内計測に変更 |
| 枚数上限を 1e9 で拒否されると想定していた（実際は `MAX_SAFE_INTEGER` が上限） | 仕様どおりとしてテストを修正し、KI-006 に記録 |

## 5. 第三者監査が追跡できる手順

```sh
# 1) アプリ本体が原本と同一であること（原本 ZIP から作った基準との比較）
node scripts/verify-runtime.mjs
# 2) 差分の列挙（原本を展開したディレクトリと比較）
diff -rq <原本を展開したディレクトリ> . | grep -v -E "node_modules|dist|build|\.scratch|docs/phase0/logs"
# 3) 全検査・テスト
npm run check && npm run lint && npm run typecheck && npm run test:unit && npm run test:static
npm run build && PM_ROOT=dist npm run test:e2e && PM_ROOT=dist npm run test:security
# 4) 負のテストの確認: 例えば js/rules.js の末尾に1文字追加して runtime:verify が失敗すること
# 5) 納品物の完全性: docs/phase0/SHA256SUMS.txt（納品 ZIP 内の各ファイルのハッシュ）と照合
sha256sum -c docs/phase0/SHA256SUMS.txt
```


## 追記: ChatGPT 版 Phase 0 の第三者監査（2026-11-30）から取り込んだ改善
| 由来 | 取り込み内容 | 状態 |
|---|---|---|
| ChatGPT 版の旧版 ZIP 試験 | 実旧版アプリで +1 → 同一オリジンで現行版へ切替える E2E を追加（`migration.test.mjs`） | 実装・ソース/`dist` とも成功。出所は U-18 |
| ChatGPT 版の CI | Actions のコミット SHA 固定、`npm ci --ignore-scripts`、`npm audit` を追加 | 実装。実行は未検証（U-19, U-20） |
| 監査で見つけた ChatGPT 版の欠陥（取り込まない） | 文字列の `wait_for_function` が CSP で全件失敗／後始末の `evaluate` が `Illegal invocation`／リロード直後の `evaluate` のレース | 当方は関数評価のみ・待機つきで実装済みのため該当なし |
| 当方の欠陥（CI 初回実行で発覚） | 基準が受領時点（260件）に固定され、`main` に追加された4件（`events-add.json`, sort 261〜264）で「基準に無いイベントID」検査が失敗（設計どおりの検出）。テストにも260/8301等の固定値が直書きされていた → 基準2種を更新、固定値は「受領時の260セットでの独立値」と「現在データの独立計算との一致」に分離、更新手順を `docs/TESTING.md` に追記 | r4 で修正。CI 再実行は未確認 |
| 当方の欠陥（Windows 実行で発覚） | 旧版アップグレード試験が外部コマンド `unzip` に依存し、Windows で失敗 → `tests/helpers/zip.mjs`（依存ゼロの ZIP 展開。Zip Slip 拒否）に置換、`tests/scripts/zip.test.mjs` 追加 | r3 で修正。Windows 再実行は未確認（U-21） |
| 当方の欠陥（自己点検） | `package-lock.json` が無いまま納品（U-01）。オフライン生成を試みたが、作業環境のシンボリックリンクを指す不完全なロックになったため**破棄**。ロックの手書きや不完全なロックの同梱は、`npm ci` を壊す恐れがあるため行わない | 未解決（接続できる環境で生成が必要） |

## 追記: r4 の第三者監査（88点・条件付き合格）への対応（r5）
| 指摘 | 対応 | 状態 |
|---|---|---|
| H-01 ロックファイル不在 | `tests/static/lock.test.mjs` を追加（CI ではロック必須）。**ロック自体は未取得** | 一部（U-01, U-24）。利用者の `npm install` 生成物が必要 |
| M-01 依存不足でも負例が通る | 終了コード規約（0=合格 / 1=問題検出 / 2=実行不能）を導入。負例は終了コード 1＋メッセージで検証 | 修正・検証 |
| M-02 ワークフロー検査が緩い | 許可リスト方式・ステップ単位に改訂。変異試験を拡充（別ステップに書かれた persist-credentials を見逃さない等） | 修正・検証（U-25 は残る） |
| M-03 型チェックの基準が件数のみ | `ファイル｜コード｜メッセージ` 単位に変更。解析不能な診断は失敗扱い | 修正・検証（U-26） |
| M-04 公開方式（main の root 直配信） | **未対応（方針決定待ち）**。PR #131 はマージしないこと。マージ前に `build/`・`dist/` を phase0 から除くこと | 保留（RESIDUAL_RISKS R-03） |
| L-01 キャッシュ名 | 期待値と厳密一致 | 修正 |
| L-02 検索テスト | 独立計算で件数の厳密一致＋表記ゆれ | 修正 |
| L-03 旧版移行テスト | 直筆・欲しい・設定・履歴を検証。DB 削除は success を確認、削除後に旧コピーから復元されないことも検証 | 修正（移行の入力は構築データを含む: U-05, U-18） |
| L-04 数値の不一致 | ログを再生成し TEST_RESULTS を更新 | 修正 |

## 追記: r5.1（CodeQL 指摘 1 件の修正）
| 由来 | 内容 | 状態 |
|---|---|---|
| 当方の欠陥（PR #131 の CodeQL: High「Incomplete string escaping or encoding」`tests/scripts/scripts.test.mjs` 189行目） | 型チェックの試験データ作成で、先頭の改行1か所だけを置換する書き方（`replace(/\n/, …)`）が、置換漏れの典型として検出された。置換をやめ、先頭へ追記する形に変更（試験の意味は同じ）。アプリ本体・配信ファイルは無関係 | 修正。scripts テスト 21/21・typecheck・lint 再確認。CodeQL の再実行結果は未確認 |

## 追記: r6（M-04: A案「dist だけを Actions で配信」の実装）
| 由来 | 内容 | 状態 |
|---|---|---|
| M-04（利用者決定: A案） | `deploy-pages.yml` を追加（main への push で `check` → `build` → `dist` を配信）。`pages: write` / `id-token: write` は deploy ジョブだけ。`check-workflows` を「このファイルのこのジョブだけ」の例外に改訂し、変異試験14種を追加 | 実装・ローカル検証。GitHub 上の実行と Source 切り替え後の確認は未検証（U-27, U-28） |

## 追記: r6.1（CI の lint エラー 1 件の修正）
| 由来 | 内容 | 状態 |
|---|---|---|
| 当方の欠陥（PR #131 の CI `lint`: `no-regex-spaces`、`tests/scripts/scripts.test.mjs` 289行目） | r6 で追加した変異試験の正規表現に空白4個をそのまま並べていた。`{4}` に変更。r6 作成時に lint の終了コードを確認せずに通過と報告したのは当方の確認不足。以後は CI と同じ順で全ステップの終了コードを確認する | 修正。CI の静的ジョブと同じ順（check→lint→typecheck→unit→static→build）の終了コードがすべて 0 であることを確認 |

## 追記: r7（2026-12-01・当方の自己精査と第三者監査 M-05 / M-06 / L-05 への対応）
| 由来 | 内容 | 状態 |
|---|---|---|
| **当方の欠陥（自己精査で発見・重大）** | r6 で公開を `npm run check` に連動させた結果、**iPhone の追加ツールでセットを追加すると「基準に無いイベントID」で検査が失敗し、公開されなくなっていた**（再現で確認）。従来の運用（main へのコミットで即公開）を確認せずに連動させた当方の見落とし。`events-add.json` への追記は警告に変更（基準にある ID の変更・削除、マスターへの追加は従来どおりエラー）。`runtime:verify` は `events-add.json` の中身を比較しない（存在のみ。中身は `master:validate`） | 修正・再現試験で公開手順が通ることを確認（TEST_RESULTS 6 節）。GitHub 上は未確認（U-29, U-30） |
| **当方の誤った案内** | ブランチ保護で「PR 必須・ステータスチェック必須」を推奨したが、iPhone からの直接コミットを止めてしまう。推奨を「削除の禁止・force push の禁止」だけに訂正（`docs/CI.md`） | 訂正 |
| M-06（公開が CI に連動していない） | 公開用ワークフローの build ジョブで、CI と同じ検査・テスト（E2E・セキュリティ回帰を dist に対して）を実行し、`dist:verify`（新規）でテスト後の dist が書き換わっていないことを確かめてから、その dist を配信する | 修正。GitHub 上は未確認（U-29） |
| 当方の判断 | 公開用ワークフローから `npm audit` を外した（CI には残す）。公開物に npm パッケージは無く、開発用ツールの脆弱性情報だけで公開が止まるのを避けるため | 変更 |
| M-05（検査の見逃し） | `check-workflows` を許可リスト方式に作り直し（ファイル・トップレベル/ジョブ/ステップの設定・トリガー・Action（名前＋SHA）・run コマンド・if/continue-on-error/env・公開用手順の並びの完全一致・アンカーや複数行 run の禁止）。監査で見逃しが確認された変異（if: false・release トリガー・dist への追加コピー・未知の Action）を含め、公開用 20 種・CI 11 種・未許可ファイル 1 種の変異を検出することを試験 | 修正。YAML 全構文の網羅と npm スクリプトの中身は対象外（U-25） |
| L-05（古い記述） | `RESIDUAL_RISKS`（R-04・R-05）、`UNVERIFIED`（U-01〜U-03・U-20・U-24）、`CI.md`、`TEST_RESULTS`、本書・`CHANGED_FILES` の古い記述を整理。U-23 は「マージで main の修正を巻き戻していないか」の確認方法に書き直し | 修正 |
| 件数の訂正 | r6 で追加した変異試験の件数は **15 件**（公開用 14・CI 1）。r6 の報告文・利用者への説明では 16 件、本書の r6 行では 14 種と書いており、どちらも誤り | 訂正 |

## 追記: r8（2026-12-06・第三者監査による r8 設計評価への対応。r7 と合わせて1つの PR で反映）
| 由来 | 内容 | 状態 |
|---|---|---|
| **当方の誤り（第三者監査の指摘）** | r8 の当初案で「CDN キャッシュで古い公開データが返っても、古い版は今の版の部分集合なので安全側」と説明したが誤り。直前に公開したセットの削除を見逃す（固定基準 264・公開版 265・取得 264 の例） | 訂正。公開URLの直接取得はやめ、下の方式に変更 |
| 指摘1（公開済み衣装の ID 保護） | `published:check` を新設。Deployments API で環境 github-pages の「success」を持つ最新のデプロイを特定し、その SHA に固定して `data/events.json`・`data/events-add.json` を取得して比較。初回・記録なし・API 失敗・レート制限は実行不能（終了コード 2）で公開を止める。連続デプロイは concurrency（cancel-in-progress: false）を検査で固定して順に処理。ロールバック（再実行）も同じ比較で検査。公開物とコミットの対応は checkout の ref 禁止で担保。固定基準との二重保護 | 実装。模擬 API で 10 件の試験（第三者監査の例を含む）と通し再現。実 API では未確認（U-31） |
| 指摘2（ワークフロー検査） | 各ワークフローのあるべき姿（SPEC）と完全一致で照合する方式に作り直し。報告の4種（checkout の ref・引用符付きのジョブ条件・deploy 権限の欠落・deploy の成果物指定）に加え、重複キー・未知のジョブ/ステップ属性（defaults・strategy・container・services・shell・working-directory 等）・必須ステップの欠落/重複/順序・concurrency・env・id・environment・フロー形式・複雑なキーを検出。変異試験は公開用 67 種・CI 37 種・未許可ファイル 1 種 | 実装。正式な YAML パーサは Phase 1 以降（U-25） |
| 指摘3（公開物の確定とテスト環境の分離） | Phase 1 の最初に、公開物確定ジョブ（依存なし）・テストジョブ・デプロイジョブを分離し、最初に確定した成果物を、成果物 ID と SHA-256 で照合して配信する方針で合意 | Phase 1（RESIDUAL_RISKS R-16） |
| **当方の誤り（第三者監査の指摘）**／指摘4（ブランチ保護） | 「ロックを変えられるのは PR 経由だけ」と説明したが、main への直接コミットが可能で、技術的には強制されていない。CI.md・RESIDUAL_RISKS（R-17）に明記。PR 必須＋自動マージは Phase 1 で iPhone から試行して採否を決める | 訂正・Phase 1 |
| 指摘5（npm audit） | 推奨に従い、`npm audit --audit-level=high` を公開の停止条件に戻した（依存のインストール直後・依存コードが動く前）。可用性への影響（脆弱性情報で衣装追加も止まる）を R-15 に明記。Phase 1 の分離後に再評価 | 実装 |
| 指摘6（Phase 0 終了条件） | r7・r8 の統合、第三者監査、GitHub 上の CI・CodeQL 成功、公開ワークフロー成功、iPhone からの実在の衣装追加の公開、既存の保存データの維持、をもって Phase 0 終了（PHASE_GATE） | 合意 |
| **当方の欠陥（通し再現で発見）** | r8 で追加した試験が、試験用 ID に実在しうる `2026-12` を使っており、実際に 2026 年 12 月のセットを追加すると試験が失敗して公開が止まる状態だった。試験用 ID を `pm-test-` で始まるものに変更し、`2026-12` 追加後に静的テストが通ることを確認 | 修正（TEST_RESULTS 6 節） |

