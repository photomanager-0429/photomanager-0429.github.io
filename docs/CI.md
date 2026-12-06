# GitHub Actions（CI）の設定

## 構成

| ワークフロー | いつ動くか | 内容 |
|---|---|---|
| `ci.yml` の `static` | `push`（main）・`pull_request` | ロックファイル確認 → **公開版との比較** → `npm ci --ignore-scripts` → `npm audit --audit-level=high` → `check` → `lint` → `typecheck` → `test:unit` → `test:static` → `build` |
| `ci.yml` の `e2e` | 同上 | `npm ci` → Chromium 取得 → `build` → `PM_ROOT=dist` で `test:e2e`・`test:security` → `test:perf`（参考計測。失敗しても全体を落とさない）→ 結果のアップロード |
| `deploy-pages.yml` | `push`（main）だけ | `build` ジョブ: **公開版との比較** → `npm ci` → `npm audit` → `check` → `lint` → `typecheck` → `test:unit` → `test:static` → `build` → Chromium 取得 → `PM_ROOT=dist` で `test:e2e`・`test:security` → `dist:verify` → dist をアップロード。`deploy` ジョブ: Pages へ配信 |

- 公開用ワークフローは、CI と同じ検査・テストを**自分でも実行**し、テストした dist そのものを配信します（r7・M-06）。main へ直接コミットした場合（iPhone の追加ツールなど）でも、検査を通らないものは公開されず、公開版は前の状態のまま残ります。
- **公開版との比較**（r8・`npm run published:check`）は、GitHub のデプロイ履歴から最後に公開に成功したコミットを特定し、そのコミット時点の衣装データと比べます。公開済みのセットの ID の変更・削除を止めます。CDN キャッシュには頼りません。依存パッケージのインストール前に実行し、読み取り専用のトークン（`deployments: read`・`contents: read`）だけを、このステップに渡します。API の失敗・レート制限・公開成功の記録が無い場合は、公開を止めます。
- **未公開の追加との比較**（Phase 1A-2・同じステップで実行）は、公開版との比較では守れない「まだ公開されていない追加」を守ります。GitHub の比較 API で、最後に公開に成功したコミットから現在のコミット（`GITHUB_SHA`）までの範囲を取り、範囲内の各コミットの `events-add.json` に一度でも現れた未公開の ID が、現在のデータに残っていることを確かめます。衣装を続けて追加したときに、前の追加が上書きで消える事故（RESIDUAL_RISKS R-21）を止めるためです。直前のコミットとだけ比べないのは、待機中・実行中の実行が取り消され、途中のコミットの検査が走らないことがあるためです。
  - 未公開の行の項目（`sort` など）の修正は止めません（まだ利用者のデータが結びついていないため）。
  - **同じ ID の衣装名（`work`・`officialName`）が変わったら止めます**（第三者監査 P1-H01）。追加ツールは手元の公開データから ID と sort を決めるので、別の端末や古い公開データからは、同じ ID・同じ sort で別の衣装ができます。基準は、公開済みの行なら公開版、未公開の行なら範囲で最初に現れた版です。
  - 意図した取り下げ・衣装名の変更は `docs/data-corrections.json` に書きます（エラーに追記する1件が表示されます）。取り下げは「公開中のコミット」と「消える行の内容」に、衣装名の変更は「変更前後の衣装名」に結び付けるので、古い記録が別の事故を通すことはありません（P1-M01）。公開済みのセットは取り下げられません。
  - 現在のコミットが公開中のコミットより**古い**、または履歴が分かれている場合は止めます。古い実行を「Re-run all jobs」しても、古い版は公開されません。
  - 途中のコミットの `events-add.json` が 404 のときは、`data/` の一覧で本当に無いことを確かめてから、その版を外して警告します。一覧にあるのに取得できない場合は止めます（P1-M02）。JSON として壊れている版は外して警告します（止めると、その版が範囲から抜けるまで公開できなくなるため。壊れた版にだけあった衣装は守れません）。範囲のコミットを読み切れない（500 件超・件数の食い違い）・API の失敗は、公開を止めます。
  - **基準更新の記録は追記のみ**（P1-M05）: 公開版の `docs/baseline-changes.json` の各件が、現在の記録の先頭に同じ内容で残っていることを確かめます（GitHub 上でだけ強制。手元の `npm run check` は最後の記録との一致だけを見ます）。
- `concurrency`（`group: pages`・`cancel-in-progress: false`）は、公開の実行が**同時に動かない**ことを保証します。実行中の1件があるあいだ、次の実行は待機し、比較（build の最初）から配信（deploy）までの間に、別の公開が割り込むことはありません。ただし、**すべての実行が push の順に必ず処理されることや、待機中の実行がすべて保持されることは保証されません**（待機できるのは最新の1件だけで、それより前の待機中の実行は取り消されます）。取り消された実行のコミットは公開されないので、比較の対象にもなりません。次に動いた実行が、その時点の最新の公開版と比べます。
- 公開物とコミットの対応: build ジョブは checkout の `ref` 指定を禁止しているので、常に push されたコミットを公開します。デプロイ履歴のコミット SHA と、公開されたデータは一致します。古い実行を**全ジョブ**再実行した場合は、そのコミットが公開中のコミットより古いため、未公開の追加との比較で止まります（1A-2）。ロールバックは、古い実行の再実行ではなく、戻した内容を新しい版番号のコミットとして出します（手順は 1A-6）。
- **運用ルール（M-07）: 公開用ワークフロー（Deploy (dist only)）を再実行するときは、必ず「Re-run all jobs」を使います。** 「Re-run failed jobs」や deploy ジョブだけの再実行は、build ジョブ（公開版との比較・検査・テスト）を通らずに、その実行で以前作った成果物を配信します。間に別の公開があった場合、古い版に戻ってしまいます。技術的な対策は、Phase 1 のジョブ分離で行います（RESIDUAL_RISKS R-19）。
- 公開版との比較は、**デプロイ一覧を毎回すべてのページで読み切り**、作成日時の新しい順に並べ直してから、`success` の状態を一度でも持つ最初のデプロイを比較先にします（r8.2）。API が返す並び順には依存しません。各デプロイの状態もページ単位で最後まで読みます。後から付く `inactive` は判定に使いません。公開版の `events.json`・`events-add.json` を取得できない（404 を含む）場合は、公開を止めます。作成日時の順と公開成功の順が食い違う場合の扱いは、見直しの材料を集めています: 1A-3 から、新しいデプロイ5件の作成日時・コミット・状態（API の返す順）をログに出します（RESIDUAL_RISKS R-20）。
- **`npm audit`（high 以上）は、公開の停止条件です**（r8 で戻しました）。開発用ツールのコードが公開物を作る前に動く構成である間（Phase 1 で分離予定）は、既知の脆弱性がある開発用ツールで公開しないためです。開発用ツールに重大な脆弱性情報が出ると、修正（PC でロックを更新）するまで、衣装の追加を含む公開が止まります（RESIDUAL_RISKS R-15）。

### 上限に達したとき（P1-M03）

- 公開に成功していないコミットが 100 件を超えると、公開前の検査が警告を出します。上限の 500 件を超えると比較できず、公開が止まります。デプロイの記録も、4000 件を超えると警告し、5000 件を超えると止まります。
- 止まったときは、検査を外すのではなく、`scripts/check-published.mjs` の上限（`MAX_RANGE_PAGES`・`MAX_PAGES`）を引き上げる変更を PR で出し、監査を受けてからマージします。比較が最後まで終われば公開に成功し、比較の起点（公開中のコミット）が進むので、範囲は元の大きさに戻ります。
- どちらも、この1人用のリポジトリの通常の運用では起きにくい件数です（2026-12 時点のデプロイは 137 件）。

## 権限・安全性の方針

- ワークフロー全体の `permissions` は **`contents: read` のみ**。シークレット・`pull_request_target`・`workflow_run`・自己ホストランナーは使いません。
- ジョブ単位の例外は次だけです。
  - `ci.yml` の `static` と `deploy-pages.yml` の `build`: `contents: read`＋`deployments: read`（公開版との比較のため）
  - `deploy-pages.yml` の `deploy`: `pages: write`＋`id-token: write`（ちょうどこの2つ）。このジョブはチェックアウトもシェル実行もしません。
- `actions/checkout` は `persist-credentials: false` だけを入力にします（`ref` などは不可）。
- `scripts/check-workflows.mjs`（`npm run workflows:check`）は、各ワークフローの「あるべき姿」を完全に書き下した仕様（SPEC）と、実物を1項目ずつ照合します（r8）。
  - ファイル、トップレベルのキー、トリガー、`concurrency`
  - ジョブの集合と設定（`runs-on`・`timeout-minutes`・`needs`・`permissions`・`environment`）
  - ステップの並び（欠落・重複・順序の入れ替え・追加をすべて検出）と、各ステップの Action（名前＋SHA）・`with`・`env`・`if`・`continue-on-error`・`id`
  - 解析しにくい書き方（アンカー・別名・引用符付きキー・重複キー・複数行の run・フロー形式の対応表・複雑なキー・タブ）は、それ自体を失敗にします。
- 検査の限界（YAML パーサではない・npm スクリプトの中身は見ない）は `docs/phase0/UNVERIFIED.md` U-25。正式な YAML パーサへの移行は Phase 1 以降です。

## リポジトリの設定（推奨）

1. Settings → Actions → General で、ワークフロー権限（Workflow permissions）を **Read repository contents permission** にする。
2. Settings → Rules → Rulesets で main に、**削除の禁止（Restrict deletions）** と **force push の禁止（Block force pushes）** を設定する。
   - 「PR を必須」「ステータスチェック必須」は、Phase 0 の時点では付けません。iPhone の追加ツールは main へ直接コミットするためです。Phase 1 で、PR 必須＋自動マージ（auto-merge）を iPhone で試し、採否を決めます。
   - **このため現時点では、main への直接コミットが可能で、ロックファイル・アプリ本体・ワークフローの変更を PR 経由に限定することは、技術的に強制されていません**（RESIDUAL_RISKS R-17）。直接コミットされた変更も、公開前の検査・テストは通ります。
   - ファイル・パス単位で push を止める push rulesets は、GitHub のドキュメント上、Team / Enterprise プランの private・internal リポジトリ向けで、このリポジトリでは使えません。
3. Settings → Code security（Advanced Security）で **Dependabot alerts** を有効にする（開発依存の脆弱性情報の通知）。
4. Action の版を上げるときは、新しいタグが指すコミットSHAを公開リポジトリで確認し、ワークフローと `scripts/check-workflows.mjs` の許可リスト（ACTIONS・SPEC）を同時に更新する。

## 公開の分離（M-04・A案を採用）

従来の公開は「main ブランチの `/root` を GitHub Pages が直接配信」で、`scripts/` `tests/` `docs/` など**開発用ファイルも公開URLから取得できました**。
この対策として、`deploy-pages.yml` が CI と同じ検査・テストを通したうえで `dist/`（公開用ファイルだけ・元ファイルとバイト同一）を配信します。

**切り替えの手順（マージ後に利用者が行う）**
1. PR をマージする（`deploy-pages.yml` が main に入り、Actions の「Deploy (dist only)」が動く）。
2. Settings → Pages → Build and deployment → **Source を「GitHub Actions」** に変更する。
3. Actions で「Deploy (dist only)」が成功していることを確認する（Source 変更後にまだ動いていなければ、Actions から再実行する）。
4. 公開URLで、アプリが起動することと、`/tests/`・`/scripts/`・`/docs/` が 404 になることを確認する。
5. 問題があれば、Source を「Deploy from a branch」（main / root）へ戻せば、従来の配信に戻ります。

**結果（2026-12-01）**: 切り替えを実施し、公開URLでアプリが起動すること・`/tests/` 等が 404 になることを利用者が確認しました。既存端末での Service Worker・保存データの引き継ぎは、実機確認で確かめます（UNVERIFIED U-27）。

## 【未検証】

- r8.2 の `ci.yml`・`deploy-pages.yml` は GitHub 上で成功しました（PR #132 の CI・マージ後の公開。公開は 2分32秒）。公開版との比較は、実際の API でデプロイ 136 件を読み切って比較先を選びました（`docs/phase0/UNVERIFIED.md` U-29・U-31。利用者の画面・ログで確認）。
- **未公開の追加との比較（1A-2）とデプロイの状態の記録（1A-3）は、手元の模擬 API でのみ試験しています。** 実際の比較 API（ページ送り・PR のマージ結果のコミット・状態の値）での動作は、この変更を GitHub に反映したあとの CI・公開のログで確かめます（U-33）。
