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
npm run browsers:install   # Playwright 用 Chromium を取得（E2E 等を動かす場合のみ）
npm test                   # 検査・単体・静的テスト・E2E・セキュリティ回帰を一括実行
```

> **【重要・未検証】`package-lock.json` は Phase 0 の納品物に含まれていません。**
> 作業環境から npm レジストリへ接続できず、`npm install` を実行できなかったためです。ロックファイルを手で作ることは、
> 内容（整合性ハッシュ）を検証できないため行っていません。**最初に、接続できる環境で次を実行してコミットしてください。**
>
> ```sh
> npm install            # package-lock.json が生成される
> git add package-lock.json && git commit -m "Add package-lock.json"
> ```
>
> `package.json` の依存は完全一致の版（`playwright 1.63.0`・`eslint 10.1.0`・`typescript 6.0.3`・`@types/node 26.6.3`）で固定済みです。
> CI は `package-lock.json` が無いと失敗する設計にしてあります（`ci.yml` の「ロックファイルの存在確認」）。
> また、上記の版が実在し互いに互換であることは、作業環境にあった同一版のツールで検証しましたが、
> **`npm ci` の成功自体は【未検証】**です。

## 主なコマンド

| コマンド | 内容 | ブラウザ |
|---|---|---|
| `npm run check` | 版数整合・マスター検証・セキュリティ静的スキャン・ワークフロー検査・ランタイム基準比較 | 不要 |
| `npm run lint` | ESLint | 不要 |
| `npm run typecheck` | JSDoc 型チェック（開発用スクリプト・テストが対象） | 不要 |
| `npm run build` | `dist/` に公開ファイルだけを複製（加工なし） | 不要 |
| `npm run test:unit` | 既存の単体テスト23項目 | 不要 |
| `npm run test:static` | マスターデータ・開発スクリプト・CSP 静的テスト | 不要 |
| `npm run test:e2e` | E2E | 必要 |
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

`write` が更新するもの: `data/config.json`・`manifest.webmanifest`・`package.json`・`index.html` / `service-worker.js` / `js/bootstrap.js` / `js/app.js` の `?v=`・`CACHE_NAME`（`public-v10115`）。
`js/app.js` のバージョン説明文と `CHANGELOG.md` は人が書きます（`check` が警告します）。

## 基準ファイルの扱い

- `tests/fixtures/runtime-baseline.json` … 受領時点のランタイム20ファイルのSHA-256。`npm run runtime:verify` が現行と比較する。
  **アプリ本体を意図して変更したときだけ** `npm run runtime:baseline` で更新する。更新はレビューで「何をなぜ変えたか」と対にする。
- `tests/fixtures/master-baseline.json` … 既存のイベントID・メンバーIDと、保存キーや参加資格に影響する項目。IDの変更・削除はエラー。追加したときだけ `npm run master:baseline`。
- `tests/fixtures/security-baseline.json` … `innerHTML` 等の出力箇所の分類別件数。**増えるとエラー、減ると更新を促す**（ラチェット）。

基準ファイルを更新して「テストを通す」ことは、緩和ではなく**変更の承認**です。更新するコミットでは、理由を CHANGELOG と `docs/phase0/AUDIT_TRACE.md` に残してください。
