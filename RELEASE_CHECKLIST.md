# リリースチェックリスト（Phase 0 版・Phase 1 第3回で反映の照合を追加）

過去バージョンごとの手動確認項目（Ver1.00.93〜Ver1.01.14）は `docs/archive/RELEASE_CHECKLIST_until_v1.01.14.md` に移しました。
**画面の見た目・操作感に関する項目は、自動テストでは代替できないため、引き続きそちらを退行確認として使ってください。**

自動で確認できること／できないことの区別は次のとおりです。

- 【自動】= `npm run check` / `npm test` で確認される（CI でも実行）
- 【手動】= 人が確認する。自動テストは存在しない、または実機でしか確認できない

> 【未検証】 この表の【自動】の項目は、Phase 0 の作業環境（Linux・ヘッドレス Chromium）で実行した結果です。
> 実機（iPhone Safari / ホーム画面PWA、Android Chrome 等）での結果ではありません。

## A. バージョンを上げるとき

- [ ] 【自動】`node scripts/version.mjs write <新しい版>` で全箇所を一括更新した（`data/config.json` を正とし、`manifest`・`package.json`・`index.html` の `?v=`・`service-worker.js`・`js/bootstrap.js` の登録URL・`CACHE_NAME` を更新）
- [ ] 【手動】`js/app.js` のバージョン情報の説明文に新しい版の注記を追加した（`version:check` が警告する）
- [ ] 【手動】`CHANGELOG.md` に変更内容を書いた（リリース日付つき）
- [ ] 【自動】`npm run runtime:baseline` を、**意図した変更の内容を確認した上で**実行して基準を更新した
  - 基準を更新した場合は、PR に「どのファイルのどこを変えたか」を必ず書く（`docs/phase0/AUDIT_TRACE.md` の形式）
  - 【自動】基準ファイル（`tests/fixtures` の4つ）を更新したら、`docs/baseline-changes.json` の末尾に、日付・版・理由・新しい SHA-256 を1件追記した（無いと `npm run check` が失敗し、新しい SHA-256 を表示する）。理由の記載は必要条件で、妥当かどうかは監査で確かめる
- [ ] 【自動】マスターデータ（`data/*.json`）を変えた場合、`npm run master:validate` が通る。IDを追加したときだけ `npm run master:baseline` で基準を更新した（既存IDの変更・削除は基準比較でエラーになる）

## B. 自動検査（マージ前・公開前）

- [ ] 【自動】`npm run check`（版数整合・マスター検証・セキュリティ静的スキャン・ワークフロー検査・ランタイム基準比較・基準更新の記録）
- [ ] 【自動】`npm run lint` / `npm run typecheck`
- [ ] 【自動】`npm run test:unit`（既存23項目）と `npm run test:static`
- [ ] 【自動】`npm run build` の後、`PM_ROOT=dist npm run test:e2e` と `PM_ROOT=dist npm run test:security`（**公開物そのもの**に対するテスト）
- [ ] 【自動】`npm run test:perf` を実行し、`build/perf/perf-results.json` を前回値と比較した（合否基準は無い。極端な悪化がないかの目視）
- [ ] 【手動】CI（GitHub Actions）が緑であることを確認した。**ロックファイル（`package-lock.json`）がコミットされていること**を確認した

## C. ファイル投入前（GitHub）

- [ ] 【手動】Pull Request の変更ファイルを確認した（意図しないファイル・`.github/workflows` の変更がない）
  - 注: Phase 0 以降は `.github/workflows/ci.yml` が**意図して**存在する。旧チェックリストの「`.github/workflows` が存在しないこと」は読み替える（内容が `docs/CI.md` の想定と同じか確認）
- [ ] 【手動】CodeQL と Secret scanning の結果を確認した
- [ ] 【手動】main の保護（`docs/MAIN_PROTECTION.md`）が有効で、必須のチェックがすべて通った。`ci.yml` のジョブの名前を変えたときは、GitHub の設定も変えた
- [ ] 【手動】Action の版・E2E のコンテナのイメージを変えたときは、Action の SHA が公式のリポジトリのタグと同じであること（`https://api.github.com/repos/actions/<名前>/commits/<タグ>` の `sha`）と、イメージの digest が CI の「Initialize containers」のログと同じであることを確かめた（`docs/CI.md`「E2E のコンテナと Action の版」・`docs/phase0/UNVERIFIED.md` U-39）
- [ ] 【手動】`dist/` の中身が公開用ファイルだけ（`dist-manifest.json` の一覧と一致）であることを確認した
- [ ] 【手動】公開方式を確認した。現在は、検査を通した `dist/` だけを GitHub Actions で配信する（`docs/CI.md`。`docs/phase0/RESIDUAL_RISKS.md` R-03 は解消済み）

## C2. 反映の照合（Phase 1 第3回から必須。第2回のインシデントの再発防止）

**対象は、コード・文書の PR です。** 衣装の追加だけの PR は、変わったファイルが `data/events-add.json` だけであることを CI（`pr:scope`）と PR の「Files changed」で確かめるので、ZIP の照合は要りません（手順は `HOW_TO_ADD_EVENT.md`）。

監査を通ったのは「Claude が納品した全体 ZIP」です。リポジトリに届いた中身がそれと同じであることを、マージの前と後に全件で確かめます。照合のコマンドは `npm run repo:manifest`（`docs/CI.md`「反映の照合」）。

**必須の照合は、監査済みの全体 ZIP と GitHub の Download ZIP を直接比べます**（第三者監査 P1-R3-M01）。SHA-256 の一覧ファイルには実行権限が無く、一覧との照合では実行権限だけの違いを見つけられないためです。一覧ファイルは、`sha256sum -c` などで中身を確かめるための補助として残します（照合に使うと、`WARN 実行権限は比べていません` が出ます）。

- [ ] 【自動】納品のとき、Claude が全体 ZIP を作り、その一覧（補助）・一覧の要約・git のツリー番号を、監査依頼書に書いた（`npm run repo:manifest -- <全体 ZIP> --out <一覧>`）。全体 ZIP には `package-lock.json` も入れる（第3回から。別扱いにしない）。照合に使う全体 ZIP は、監査を通ったものと同じファイルであること（一覧の要約とツリー番号で確かめる）
- [ ] 【手動】アップロードの前に、コミット先が **PR のブランチ**であることを確かめた（main ではない）。`.github` の中のファイルは別にアップロードし、行数を確かめた
- [ ] 【自動】アップロードの後、PR のブランチの Download ZIP（ブランチを選んでから Code → Download ZIP）を、**監査済みの全体 ZIP** と照合した: `npm run repo:manifest -- --compare <監査済みの全体 ZIP> <ブランチの ZIP>`。**終了コードが 0 でなければマージしない**（不足・余分・内容の不一致・実行権限の違い・重複・大文字小文字・衝突がどれも 0 件で、git のツリー番号も一致し、`WARN 実行権限は比べていません` が出ていないこと）
- [ ] 【手動】次の3つの番号を記録した。**PR の head**（ブランチの最後のコミット。ブランチの ZIP のコメントにも出る）、**base**（main の基準のコミット）、**CI が検査した仮のマージコミット**（CI の実行の checkout のログ「HEAD is now at …」）。CI が検査するのは head を main に合わせた仮のマージコミットなので、head とは番号が違う。照合したのは head
- [ ] 【手動】照合の後に PR のブランチへコミットが増えたら、照合をやり直した。main が先に進んだら（衣装の追加など）、CI を再実行して合わせた結果を検査し直した。監査の後にコードが変わったら、監査し直した
- [ ] 【手動】マージは「Create a merge commit」で行った
- [ ] 【自動】マージの後、main の Download ZIP を、**監査済みの全体 ZIP** と照合した（`npm run repo:manifest -- --compare <監査済みの全体 ZIP> <main の ZIP>`）。main が base から進んでいなければ一致（0）。進んでいた場合は、main で増えた分（衣装のデータなど）だけが違いとして出ることを確かめた
- [ ] 【手動】公開（Actions の Deploy）の実行が対象にしたコミットが、マージのコミットであることを確かめた
- [ ] 【手動】git のツリー番号: 監査済みの全体 ZIP のツリー番号と、PR の head のツリー番号（`https://api.github.com/repos/photomanager-0429/photomanager-0429.github.io/commits/<head の番号>` の `commit.tree.sha`）が同じことを確かめて、記録した。第3回で、ZIP の照合と同じ結論になることを確かめた（`docs/phase0/UNVERIFIED.md` U-38）。必須の照合は、引き続き ZIP どうしで行う

## D. 公開後（本番URL）

- [ ] 【手動】サイト表示（TOPの一番下）が新しい版になっている
- [ ] 【手動】本番のレスポンスヘッダー・CSP・HTTPS を確認した（`<meta>` の CSP のため、`frame-ancestors` 等は効かない）
- [ ] 【手動】旧版から更新した端末で、所持枚数・メモ・推し・画像・封入生写真・履歴が残っている（**自動テストは同一環境内の模擬更新のみ**）
- [ ] 【手動】`docs/phase0/DEVICE_CHECKS.md` の実機確認項目を実施した
- [ ] 【手動】GitHub 設定（Enforce HTTPS・CodeQL・Secret Protection・Push protection・Private vulnerability reporting・main Ruleset・別 Pages サイトが無いこと）

すべて確認できた時点で、公開版として告知できます。

## D2. 公開後の監視と、次のアップデート（2026-12-28 に変更）

- 公開後の経過観察は、**続けて行う不具合の監視**です。次のアップデートのマージと公開のために、決まった日数を待つ必要はありません。
- 次のアップデートへ進めるのは、次の全部を満たすときです。A〜D の検査と基準は緩めません。
  - [ ] 【手動】第三者監査に合格した
  - [ ] 【自動】必須の CI がすべて成功し、CodeQL の新しい警告が無い
  - [ ] 【自動】ロールバックの試験に合格した
  - [ ] 【手動】公開中の版の実機の確認が終わっている
  - [ ] 【手動】公開中の版に、重大な未解決の不具合が無い
- データの消失・破損、セキュリティの問題、更新できないなどの**重大な不具合**が見つかったら、新しい開発と公開を止め、その対応を先に行います。

## E. リリースごとの記録（Phase 1 以降）

アプリ本体を変えるリリースごとに、次の表を PR の説明（または監査依頼）に貼って埋めます。1つでも埋まらない場合は公開しません。

| 項目 | 記入 |
|---|---|
| 版（`data/config.json`） | 例: 1.01.15 |
| 変更の内容と理由 | |
| 基準の更新（`docs/baseline-changes.json` の追記） | 更新したファイルと理由。無ければ「なし」 |
| E2E（Chromium・ソースと dist） | 成功・失敗・todo の件数 |
| E2E（WebKit・CI） | 成功・失敗の件数（PR の CI の「E2E・WebKit」。オフラインは対象外） |
| 第三者監査（公開前） | 点数・条件・指摘への対応 |
| 反映の照合（C2） | 監査済みの全体 ZIP の一覧の要約・ツリー番号、ブランチの ZIP と全体 ZIP の照合結果、head・base・CI の仮のマージコミットの番号、マージ後の main の照合結果 |
| 公開（Actions の Deploy） | 実行番号・コミット・結果。deploy ジョブのログで「配信直前の公開版との比較」と「配信する公開物の照合」が OK であること |
| iPhone 実機（公開後。Safari とホーム画面の PWA） | 更新バナー・データの保持・オフライン（`docs/phase0/DEVICE_CHECKS.md` と、1A-1 の比較基準との照合） |
| ロールバックの準備 | 戻す先の版（`docs/ROLLBACK.md` の手順。新しい版番号で出し直す） |
