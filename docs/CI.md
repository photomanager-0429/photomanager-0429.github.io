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
- 公開用ワークフロー `.github/workflows/deploy-pages.yml`（r6〜）は、`push`（main）だけで動き、`dist/` だけを Pages へ配信します。`pages: write` / `id-token: write` は **`deploy` ジョブにだけ**付け（ちょうどこの2つ）、そのジョブはチェックアウトもシェル実行もしません。`workflows:check` がこれを強制します（他のワークフロー・他のジョブへの write は引き続き不可）。

## 初回設定の手順

1. 接続できる環境で `npm install` を実行して `package-lock.json` を生成し、コミットする（CI はこれが無いと失敗します）。
2. リポジトリへ `.github/workflows/ci.yml` を含めてプッシュする。
3. Settings → Actions → General で、ワークフロー権限（Workflow permissions）を **Read repository contents permission** にする。
4. Settings → Rules（main の Ruleset）で、`static` と `e2e` を Required status checks にする（任意だが推奨）。
5. 各 action は**完全なコミットSHAに固定済み**です（`workflows:check` が、タグ固定・仮の値をエラーにします）。版を上げるときは、新しいタグが指すコミットSHAを公開リポジトリで確認して置き換えます。
   現在は `@v4` のタグ参照であり、`workflows:check` が警告を出します。固定すべき SHA は、公開リポジトリ上で確認してください（Phase 0 の作業環境では確認できなかったため、推測の値は入れていません）。

## 公開の分離（M-04・A案を採用）

従来の公開は「main ブランチの `/root` を GitHub Pages が直接配信」で、`scripts/` `tests/` `docs/` など**開発用ファイルも公開URLから取得できました**。
この対策として、`deploy-pages.yml` が `npm run check` を通したうえで `dist/`（公開用ファイルだけ・元ファイルとバイト同一）を配信します。

**切り替えの手順（マージ後に利用者が行う）**
1. PR をマージする（`deploy-pages.yml` が main に入り、Actions の「Deploy (dist only)」が動く）。
2. Settings → Pages → Build and deployment → **Source を「GitHub Actions」** に変更する。
3. Actions で「Deploy (dist only)」が成功していることを確認する（Source 変更後にまだ動いていなければ、Actions から再実行する）。
4. 公開URLで、アプリが起動することと、`/tests/`・`/scripts/`・`/docs/` が 404 になることを確認する。
5. 問題があれば、Source を「Deploy from a branch」（main / root）へ戻せば、従来の配信に戻ります。

**注意**: 配信元が変わっても、URL は同じなので Service Worker・保存データは引き継がれる想定です。ただし本番での確認は未実施です（UNVERIFIED U-27）。

## 【未検証】

- この CI ワークフローを **GitHub Actions 上で実行したことはありません**。ローカルで各コマンドを同じ順序で実行して通ることだけを確認しています。
- `actions/*@v4` の動作、`node-version-file: .nvmrc` の解決、ubuntu-latest 上での Chromium 起動（`--no-sandbox` の要否）は未確認です。
  `tests/helpers/app.mjs` は root 実行または `PM_NO_SANDBOX=1` のときだけ `--no-sandbox` を付けます。
  ubuntu-latest の一般ユーザーでサンドボックスが使えない場合は、`PM_NO_SANDBOX=1` を環境変数に追加してください（その場合はサンドボックス無しで動くため、テスト用ブラウザであることを理解した上で）。
