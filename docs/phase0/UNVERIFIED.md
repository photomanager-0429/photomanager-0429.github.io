# 未検証事項

「検証した」と言えるのは、**この作業環境（Linux・ヘッドレス Chromium 158・Node 22.23.5）で、表に書いた方法で確認したこと**だけです。
以下は、実施していない・できなかった・条件が異なるため結論を出せないものです。

| ID | 未検証の内容 | 理由 | 確認方法 |
|---|---|---|---|
| U-01 | **`package-lock.json` が無い**。`npm install` / `npm ci` を実行していない | 作業環境から npm レジストリへ接続できない。内容（整合性ハッシュ）を検証できないため手書きもしていない | 接続できる環境で `npm install` → コミット。CI は無いと失敗する |
| U-02 | **GitHub Actions 上での CI 実行**。ワークフローは行ベースの静的検査（`workflows:check`）と、同じコマンドのローカル実行しか確認していない | GitHub への接続・実行権限がない | リポジトリへ載せて実行。`docs/CI.md` |
| U-03 | actions のコミットSHA固定 | 公開リポジトリ上でしか正しい値を確認できない（推測の値を入れていない） | `docs/CI.md` 5 |
| U-04 | **実機**（iPhone Safari・ホーム画面のPWA・Android Chrome・デスクトップ Safari / Firefox / Edge） | Chromium（ヘッドレス・Linux）のみ。WebKit/Gecko は未実行 | `DEVICE_CHECKS.md` |
| U-05 | **実際の旧版データからの移行**。移行テストの旧データは、`js/storage.js` の旧キーと検証条件から再構築した固定データ | 旧版ビルドの実データを持っていない | 旧版を使っていた端末で更新し、`DEVICE_CHECKS.md` D-05 |
| U-06 | 実際の容量不足（`QuotaExceededError`）・ストレージ消去（Safari の自動削除、プライベートブラウズ）。保存失敗は `IDBObjectStore.put` を失敗させて**模擬** | 実環境で再現できない | 実機で容量を逼迫させる／プライベートブラウズで確認 |
| U-07 | **本番ホスティング**（GitHub Pages）での Service Worker 更新・CDN キャッシュ・HTTPヘッダー。更新テストは、一時ディレクトリに作った版 1.01.99 の複製をローカルサーバーで配信して実施 | 本番へ接続していない | 検証用同一オリジンへのデプロイ（`RELEASE_CHECKLIST.md` D） |
| U-08 | 画像の**寸法・画素数の上限**（巨大寸法の PNG など）、実際の JPEG / WebP / HEIC、EXIF 回転。形式偽装（SVG・HTML・テキスト・切り詰め PNG）と正常な PNG のみ確認 | 巨大画像生成の負荷とブラウザ依存のため後回し | `tests/e2e/photos.test.mjs` に追加 |
| U-09 | 大規模データ: 封入生写真 3000 件・400MB バックアップ、数千枚の写真つき一覧 | 作業環境で現実的な時間・容量に収まらない | 性能テストを拡張（`tests/perf`）し実機で測定 |
| U-10 | **実機の性能**。性能テストはヘッドレス Chromium・CPU 制限なしの参考値のみ | — | `DEVICE_CHECKS.md` D-10 |
| U-11 | 管理ツール `tools/add-event.html` の画面操作（追加データ生成）。許可ドメインの一致のみ検証 | Phase 0 の優先度 | E2E を追加 |
| U-12 | Google Analytics の実際の送信内容・同意の扱い。テストでは外部通信を遮断し、**試行**だけを確認 | 外部へ接続していない。GA は次フェーズで撤去予定 | — |
| U-13 | アクセシビリティ（読み上げ・コントラスト）、視覚的な退行（スクリーンショット比較） | 範囲外 | 実機確認・次フェーズ |
| U-14 | macOS / Windows での開発手順 | Linux のみで検証 | — |
| U-15 | 複数タブの同時操作の厳密な競合（同時刻の書き込みの順序保証）。Chromium で 5+5 回の同時操作が失われないことと、反映を確認。他ブラウザの `BroadcastChannel` 挙動は未確認 | — | `DEVICE_CHECKS.md` D-04 |
| U-16 | ESLint の `innerHTML` 分類（自作ルール）の**正確さ**。「esc() 経由」と判定した箇所の `esc()` の実装は、既存の単体テストと E2E（悪意ある文字列の表示）の範囲でのみ確認 | 静的解析の限界 | コードレビュー |
| U-17 | テストの間欠失敗が無いこと。最終構成では、ソース/`dist` の E2E を計 8 回以上連続実行して失敗なし（途中の間欠失敗（3回）は原因をテスト側の即時読み取りと特定し修正済み。`TEST_RESULTS.md` 4） | 回数が有限 | CI で継続観測 |
| U-18 | `tests/fixtures/legacy-v13.zip`（旧版アプリ一式）は、ChatGPT の Phase 0 一式から取り込んだもの。**配布済みの v1.01.13 そのものかは独立に確認できていない**（SHA-256 `759b240b…ed2a5` を固定し、改変は検出できるが真正性は不明） | 旧版の配布物の原本が手元に無い | 公開リポジトリの旧タグから取得した ZIP と SHA-256 を照合 |
| U-19 | CI の Actions は**コミット SHA で固定済み**（checkout v4.2.2 / setup-node v4.4.0 / upload-artifact v4.6.2）。ただし SHA がそれぞれの公式リリースと一致するかは、**接続できる環境で未照合**（ChatGPT 版と同じ値を採用） | 作業環境から GitHub へ接続できない | 各アクションのリリースページでコミットを確認 |
| U-20 | CI に `npm audit --audit-level=high` を追加したが**実行していない**（`package-lock.json` が無く、レジストリへも接続できないため） | U-01 と同じ | ロック生成後に CI で実行 |
| U-21 | **Windows での実行結果（利用者の PowerShell、Node 22 / Windows）**: `check`・`lint`・`typecheck`・`test:unit`・`test:static`・`build`・`npm audit --audit-level=high`・`test:security` は成功。`test:e2e` は r2 で `unzip` コマンド不在により1件失敗（当方の環境依存のテストの不備）→ r3 で ZIP 展開を自前化して修正。**r3 の Windows 再実行は未確認** | 当方は Linux のみ | 利用者の Windows で `$env:PM_ROOT="dist"; npm run test:e2e` を再実行 |
| U-22 | `npm audit` の moderate 2件（ESLint 内の minimatch、開発専用）。`audit fix --force` は未実施（検証済み構成を変えないため） | 版上げは全テストの再確認が必要 | ESLint を上げて全テストを再実行 |
| U-23 | 基準更新（r4）で、`main` 側のランタイムファイルのうち**確認できたのは `data/events-add.json` のみ**。`index.html`・`js/`・`css/` などが `main` で RC 以降に変更されていないことは、利用者から受け取っていない（変更があれば `ランタイムが基準と同一` の検査で CI が失敗して分かる） | `main` の全ファイルを取得していない | CI の結果で確認 |
| U-24 | r5 で追加した `tests/static/lock.test.mjs`（ロックファイルの形式・依存一致・integrity/https）は、**実物のロックに対して未実行**（ロックが無く、スキップされている）。テストの論理は人工データでも未確認 | U-01 と同じ。`package-lock.json` を受け取れていない | 利用者が `npm install` で作ったロックを置き、`CI=1 node --test tests/static/lock.test.mjs` を実行 |
| U-25 | ワークフロー検査は、依然として**簡易な行・インデント解析**（YAML パーサではない）。アンカー・複数行フロー記法・`uses:` の特殊な書き方などは解析できず、見逃す可能性がある（変異試験で確認したのは主要パターンのみ） | 依存ライブラリを増やさない方針 | 実運用で `actionlint` 等を別途検討 |
| U-26 | 型チェックのラチェットは `ファイル｜コード｜メッセージ` 単位。**TypeScript の版を上げるとメッセージ文言が変わり得る**ので、版上げ時は基準の再生成が必要（形式変更のみで指摘件数 263 は不変であることを確認済み） | 仕様上のトレードオフ | `npm run typecheck:baseline` |
| U-27 | **公開用ワークフロー（`deploy-pages.yml`）を GitHub 上で実行していない**。Pages の Source 切り替え後の公開URL（起動・`/tests/` 等が 404 になること・Service Worker と保存データの引き継ぎ・`actions: read` 権限が不要なこと）は未確認 | 作業環境から GitHub Pages・Actions を操作できない | マージ後の手順（`docs/CI.md`「公開の分離」）で確認。問題があれば Source を戻す |
| U-28 | `upload-pages-artifact@v4.0.0`（7b1f4a76…）と `deploy-pages@v4.0.5`（d6db9016…）の SHA は、利用者が GitHub API（`git/ref/tags/…`）の表示を貼ったものを採用した。当方の環境では直接取得できず、独立確認していない（v4.0.0 の SHA は検索結果の短縮表記とは一致） | 外部へ接続できない | `https://github.com/actions/<repo>/releases` でタグのコミットを確認 |

