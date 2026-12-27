# 開発環境の構築

アプリ本体（公開物）は **ビルド不要の静的ファイル**です。以下は、テスト・検査・リリース確認のための開発用環境の説明です。
利用者が使う実行時には、ここで入れる開発用ツールは一切読み込まれません（実行時の外部ライブラリは増やしていません）。

## 必要なもの

| 項目 | 内容 |
|---|---|
| Node.js | 22 以上（`.nvmrc` は `22`）。Phase 0 の検証は v22.23.5 で実施 |
| npm | Node 付属のもの |
| ブラウザ | Chromium（Playwright が管理）。E2E・セキュリティ・性能テストにのみ必要 |
| OS | Linux で検証。macOS / Windows は【未検証】 |

## 手順

```sh
npm ci                     # 依存を、ロックファイルの内容どおりに入れる（※下の注を参照）
npm run browsers:install   # Playwright 用 Chromium と WebKit を取得（E2E 等を動かす場合のみ。CI は Playwright 公式イメージの中で動かすので取得しない。第3回）
npm test                   # 検査・単体・静的テスト・E2E・セキュリティ回帰を一括実行
```

> **`package-lock.json` はリポジトリにコミット済みです**（2026-12-01、利用者が生成。GitHub 上の CI で `npm ci --ignore-scripts` が成功）。
> 納品 ZIP には含めていません。ZIP から作業する場合は、リポジトリの `package-lock.json` を同じ場所に置いてから `npm ci --ignore-scripts` を実行してください。
> 依存を変えたときは `npm install` でロックを更新し、`package.json` と**同じ PR**でコミットします（CI は、ロックが無い・`package.json` と食い違う場合に失敗します）。

## 主なコマンド

| コマンド | 内容 | ブラウザ |
|---|---|---|
| `npm run check` | 版数整合・マスター検証・セキュリティ静的スキャン・ワークフロー検査・ランタイム基準比較・基準更新の記録 | 不要 |
| `npm run lint` | ESLint | 不要 |
| `npm run typecheck` | JSDoc 型チェック（開発用スクリプト・テストが対象） | 不要 |
| `npm run build` | `dist/` に公開ファイルだけを複製（加工なし） | 不要 |
| `npm run dist:verify` | 配信直前の dist 検証（許可リスト・ソースとのバイト一致・ランタイム基準・マスター検査） | 不要 |
| `npm run published:check` | 公開版との比較（GitHub のデプロイ履歴で特定した、最後に公開に成功したコミットのデータと比較）と、未公開の追加との比較（そのコミットから現在までの全コミットと比較）。**GitHub Actions 専用**で、ローカルでは終了コード 2（実行不能）になります。ローカルで試す場合は `node scripts/check-published.mjs`（スキップ） | 不要 |
| `npm run dist:digest` | dist の要約（全ファイルの SHA-256 の一覧の SHA-256）。`--output` で GitHub のジョブ出力へ、`--expect` で環境変数 `PM_EXPECTED_DIGEST` と照合（Phase 1A-4） | 不要 |
| `npm run artifact:check` | 配信する公開物の照合（公開用ワークフローの deploy ジョブ専用。GitHub の外では実行できず、終了コード 2。deploy ジョブでは npm を通さず `node scripts/check-artifact.mjs` で実行する） | 不要 |
| `npm run test:unit` | 既存の単体テスト23項目 | 不要 |
| `npm run test:static` | マスターデータ・開発スクリプト・CSP 静的テスト | 不要 |
| `npm run test:e2e` | E2E | 必要 |
| `npm run test:e2e:webkit` | E2E の一部を WebKit で（Service Worker を含む。オフラインは対象外） | 必要（WebKit） |
| `npm run test:security` | セキュリティ回帰（ブラウザ上） | 必要 |
| `npm run test:perf` | 性能測定（`build/perf/perf-results.json` に出力） | 必要 |

詳細は `docs/TESTING.md`。

## 対象の切り替え（ソース／公開物）

テストは環境変数 `PM_ROOT` で対象ディレクトリを切り替えます（既定はリポジトリ直下）。

```sh
npm run build
PM_ROOT=dist npm run test:e2e        # 公開物（dist/）そのものを検証
```

## ディレクトリ構成

```
js/ css/ data/ icons/ index.html service-worker.js manifest.webmanifest tools/   … 公開物（Phase 0 で変更なし）
scripts/        … 開発用スクリプト（版数・ビルド・検証・スキャン）。公開物ではない
tests/          … テスト（unit-audit.cjs は既存。e2e/ security/ master/ scripts/ static/ perf/ helpers/ fixtures/）
tests/fixtures/ … 基準ファイル（ランタイムのハッシュ・既存ID・セキュリティスキャンの件数）
types/ docs/ .github/    … 型宣言・ドキュメント・CI
dist/ build/    … 生成物（コミットしない）
```

**公開されるファイルは `scripts/build-dist.mjs` の許可リスト（`PUBLIC_FILES` / `PUBLIC_DIRS`）で定義**されており、
許可リストにない拡張子がそれらのディレクトリに紛れ込むとビルドが失敗します（`.map` や `.env` の混入防止）。

## 版数の一元管理

版数の正は `data/config.json` の `version` です。変更は次のコマンドで一括して行います。

```sh
node scripts/version.mjs print        # 現在の版
node scripts/version.mjs check        # 全箇所の整合を検査（npm run version:check）
node scripts/version.mjs write 1.01.15
```

`write` が更新するもの: `data/config.json`・`manifest.webmanifest`・`package.json`・`index.html` / `service-worker.js` / `js/bootstrap.js` / `js/master.js` の `?v=`・TOP の版番号の初期表示（`index.html` の `versionLabel`）・`CACHE_NAME`（`public-v10116`）。
`js/app.js` のバージョン説明文と `CHANGELOG.md` は人が書きます（`check` が警告します）。

## 基準ファイルの扱い

- `tests/fixtures/runtime-baseline.json` … 受領時点のランタイム20ファイルのSHA-256。`npm run runtime:verify` が現行と比較する。
  **アプリ本体を意図して変更したときだけ** `npm run runtime:baseline` で更新する。更新はレビューで「何をなぜ変えたか」と対にする。
- `tests/fixtures/master-baseline.json` … 既存のイベントID・メンバーIDと、保存キーや参加資格に影響する項目。IDの変更・削除はエラー。追加したときだけ `npm run master:baseline`。
- `tests/fixtures/security-baseline.json` … 安全だと確かめられない HTML の出力箇所の、許す件数。**0 で固定**（書き換えても増やせない）。画面に値を出すときは、文字なら `esc()`、数なら `num()` を通す（`npm run security:scan` が全部の箇所を確かめる）。`esc()`・`num()`・公式サイトの URL の確認の実装を変えるときは、`scripts/lib/eslint-plugin-pm.mjs` の `TRUSTED` も同じ内容に変え、監査を受ける。

- `tests/fixtures/typecheck-baseline.json` … ランタイムの型の指摘（ラチェット）。TypeScript の版を上げたときなどに `npm run typecheck:baseline` で更新する。

基準ファイルを更新して「テストを通す」ことは、緩和ではなく**変更の承認**です。

- 4つの基準ファイルのどれかを更新したら、`docs/baseline-changes.json` の `changes` の末尾に1件追記します（日付・版・理由〔10文字以上〕・更新したファイルの新しい SHA-256）。記録と一致しないと `npm run check`（`npm run baselines:verify`）が失敗し、新しい SHA-256 を表示します（Phase 1A-7）。
- 理由の記載は必要条件です。変更が妥当かどうかは、PR の説明と監査で確かめます。
- 記録は**末尾への追記だけ**にします。公開済みの記録を書き換えたり消したりすると、GitHub 上の公開前の検査（`published:check`）が失敗します（第三者監査 P1-M05）。手元の `npm run check` は、最後の記録との一致だけを確かめます。
