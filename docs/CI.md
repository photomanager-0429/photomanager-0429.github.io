# GitHub Actions（CI）の設定

## 構成

`.github/workflows/ci.yml` が `push`（main）と `pull_request` で動きます。

| ジョブ | 内容 |
|---|---|
| `static` | ロックファイル存在確認 → `npm ci` → `check` → `lint` → `typecheck` → `test:unit` → `test:static` → `build` |
| `e2e` | `npm ci` → Chromium 取得 → `build` → `PM_ROOT=dist` で `test:e2e`・`test:security` → `test:perf`（失敗しても全体を落とさない参考計測）→ 結果のアップロード |

## 権限・安全性の方針

- ワークフロー全体の `permissions` は **`contents: read` のみ**。書き込み系の権限・シークレット・`pull_request_target`・自己ホストランナーは使いません。
- `actions/checkout` は `persist-credentials: false`（ジョブ内に認証情報を残さない）。
- ジョブごとに `timeout-minutes`、`concurrency` で古い実行を取り消します。
- `scripts/check-workflows.mjs`（`npm run workflows:check`）が上記の方針を機械的に検査します（write 権限・`pull_request_target`・`permissions` 欠落・`curl | sh`・信頼できない入力の式展開・`persist-credentials` 欠落）。YAML パーサを使わない行ベースの簡易検査であり、**GitHub 上での実行結果の代わりにはなりません**。
- デプロイ用の雛形 `.github/workflows/deploy-pages.yml.example` は**無効**です（拡張子 `.example`）。`pages: write` / `id-token: write` を含むため、有効化する場合は権限を個別にレビューしてください。

## 初回設定の手順

1. 接続できる環境で `npm install` を実行して `package-lock.json` を生成し、コミットする（CI はこれが無いと失敗します）。
2. リポジトリへ `.github/workflows/ci.yml` を含めてプッシュする。
3. Settings → Actions → General で、ワークフロー権限（Workflow permissions）を **Read repository contents permission** にする。
4. Settings → Rules（main の Ruleset）で、`static` と `e2e` を Required status checks にする（任意だが推奨）。
5. 各 action（`actions/checkout`・`actions/setup-node`・`actions/upload-artifact`）を**完全なコミットSHAに固定**する。
   現在は `@v4` のタグ参照であり、`workflows:check` が警告を出します。固定すべき SHA は、公開リポジトリ上で確認してください（Phase 0 の作業環境では確認できなかったため、推測の値は入れていません）。

## 公開方式について（重要）

現在の公開は「main ブランチの `/root` を GitHub Pages が直接配信」です。この方式では、`scripts/` `tests/` `docs/` など
**開発用ファイルも公開URLから取得できます**（秘密情報は含めていませんが、攻撃面と混乱の原因になります）。
`npm run build` で作る `dist/` は公開用ファイルだけを含むため、これを配信する方式（`deploy-pages.yml.example`）への移行が
「公開用ファイルと開発用ファイルの分離」の完成形です。**Phase 0 では公開方式を変更していません**（本番への影響が大きく、
同一オリジン配下の Service Worker・保存データの扱いを実機で確認する必要があるため）。

## 【未検証】

- この CI ワークフローを **GitHub Actions 上で実行したことはありません**。ローカルで各コマンドを同じ順序で実行して通ることだけを確認しています。
- `actions/*@v4` の動作、`node-version-file: .nvmrc` の解決、ubuntu-latest 上での Chromium 起動（`--no-sandbox` の要否）は未確認です。
  `tests/helpers/app.mjs` は root 実行または `PM_NO_SANDBOX=1` のときだけ `--no-sandbox` を付けます。
  ubuntu-latest の一般ユーザーでサンドボックスが使えない場合は、`PM_NO_SANDBOX=1` を環境変数に追加してください（その場合はサンドボックス無しで動くため、テスト用ブラウザであることを理解した上で）。
