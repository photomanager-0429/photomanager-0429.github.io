# テストの実行方法

## 方針

- **既存のUI・機能・保存キー・IDを変更せず、現状を「基準」として固定する**ためのテストです。
- テストを通すためにセキュリティ対策を緩めていません。具体的には、CSP の回避（Playwright の `bypassCSP`）、`unsafe-eval` の許可、
  アプリ側コードの書き換えは行っていません。ページ内の確認は `page.evaluate(関数)` だけで行います（文字列評価は CSP が拒否します）。
- ブラウザの外部通信は、テスト用コンテキストで**既定ですべて遮断**し、試行を記録します（許可リスト外への通信試行を検出）。
- Playwright は**ライブラリ（`playwright`）だけ**を使い、`@playwright/test` は使いません。テストランナーは Node 標準の `node:test` です。
- 既知の不具合を再現するテストは、失敗を隠さず `todo`（期待される失敗）として残します（`docs/phase0/KNOWN_ISSUES.md`）。第5回で、残っていた `todo` は0件になりました。

## コマンド

```sh
npm run check            # 版数・マスター・セキュリティスキャン・ワークフロー・ランタイム基準（数秒）
npm run test:unit        # 既存の単体テスト 23 項目（VM と模擬IndexedDB。実ブラウザではない）
npm run test:static      # マスターデータ検証／開発スクリプト検証／CSP 静的テスト
npm run test:e2e         # E2E（Chromium。約 1〜2 分）
npm run test:e2e:webkit  # E2E の一部を WebKit で（Phase 1A-5。WebKit の取得が必要）
npm run test:security    # ブラウザ上のセキュリティ回帰
npm run compare:release -- <前の公開物のフォルダ>   # 前の公開物と、画面の HTML・保存データを比べる（Phase 2 第1回）
npm run test:perf        # 性能測定 → build/perf/perf-results.json
npm test                 # 上記のうち perf 以外を順に実行
PM_ROOT=dist npm run test:e2e   # 公開物（npm run build の出力）に対して実行
```

個別実行: `node --test --test-reporter=spec tests/e2e/backup.test.mjs`（テスト名の絞り込みは `--test-name-pattern="…"`）。
並列度は `--test-concurrency=2`（E2E・セキュリティ）。CPU が少ない環境で間欠的に失敗する場合は `=1` にしてください。

## テストの一覧

### E2E（`tests/e2e/`）
| ファイル | 内容 |
|---|---|
| `collection.test.mjs` | 生写真の登録、−による削除、↶取り消し、0枚からの−、20連打、−→取り消しの反復 |
| `multitab-and-failure.test.mjs` | 複数タブの同時操作（直列化）、別タブへの反映、保存失敗時のロールバック・通知 |
| `backup.test.mjs` | バックアップ生成→全削除→復元、復元前履歴、不正バックアップ拒否 17 種（5MB超・`__proto__`・負数・小数・安全整数超ほか）、旧形式・未知キーの互換 |
| `photos.test.mjs` | 写真付きバックアップの往復、壊れた/偽装バックアップの拒否と既存保持、画像形式偽装（SVG・HTML・テキスト・切り詰めPNG）の拒否、正常PNGの受理 |
| `migration.test.mjs` | 旧版（localStorage）からの移行、旧キー保持、壊れた旧データでの安全な停止、移行後に新領域が消えた場合の自動復元停止、**実旧版アプリ（`tests/fixtures/legacy-v13.zip`）で+1した値が同一オリジンの現行版へ引き継がれる**こと |
| `pwa.test.mjs` | Service Worker 登録とキャッシュ、オフライン起動・操作・保存、更新（旧キャッシュ削除・他アプリのキャッシュ保持）、更新後のデータ保持 |
| `rollback.test.mjs` | **ロールバック**（Phase 1A-6・`docs/ROLLBACK.md`）: 正常版で保存した所持・直筆・欲しい・メモが、不具合版・復旧版へそのまま引き継がれる。正常版 → 不具合版 → 新しい版番号で復旧しても、不具合版の間に追加した衣装・保存データが残り、キャッシュが各段階でその版のものだけになり、復旧後は、動いているものも待機しているものも復旧版の Service Worker で、オフラインで動く。**R-22**: 更新時に追加データを取得できず、そのままオフラインになっても、追加した衣装の保存データが消えない（その間、追加した衣装は表示されず、マスターのセットは表示される。通信と追加データが戻れば表示も戻る）。**KI-007**（第5回で修正）: 更新のお知らせが1回で済み、開き直すと待機も無くなり、その次の本当の更新は見落とさない。版を答えない Service Worker には、今までどおりお知らせを出す。**KI-008**（第5回で修正）: 更新の確認が失敗しても例外を出さない |
| `update.test.mjs` | **更新のお知らせと再読み込み**（第5回 fix1）: 初めて開いたままのタブ、インストール中に開いた別のタブ、待機中の版の置き換え、制御の無いタブ。順番を細かく決めた試験は `tests/scripts/bootstrap-update.test.mjs`（模擬の環境） |
| `consistency.test.mjs` | 全12メンバーの総所持枚数・所持種類・コンプ率分母・表示セット数、統計のカテゴリ別/年代別分母、検索、コンプ判定。**マスターから独立計算した期待値**と突き合わせ |
| `groups.test.mjs` | **グループ別の記録とバックアップ形式3**（Phase 2 第1回）: ＝LOVE の操作でほかのグループの記録・写真が1バイトも変わらないこと、形式3の往復・途中の失敗・空での上書き・5MB 超、1.01.16 へ戻して上げ直しても差が無いこと、1.01.16 のタブとの同時利用、`?group=`、KI-006・KI-010。1.01.16 の公開物は `tests/fixtures/release-1.01.16.zip`（要約 `adb00635…5802` を確かめてから使う） |
| `three-groups.test.mjs` | **3グループ対応**（Phase 3 第2回）: トップの集計（別に計算した値と一致）、≠ME・≒JOY の全操作でほかの2グループの記録と写真が変わらないこと、保存の途中の切り替え、「戻る」と複数のタブ、まとめて保存 → 全削除 → 復元、公開の停止、1.02.00 → 1.01.17 → 1.02.00、オフライン、大きなデータ |
| `add-tool.test.mjs` | 追加ツールのグループの選択（Phase 3 第2回）: 選ぶまで入力できない、別のグループの ID を作れない、作ったファイルが公開前の検査を通る |
| `usability.test.mjs` | **操作性**（Phase 4 第3回）: 「戻る」で1つ前の画面・絞り込み・位置へ戻ること、縦だけの動き、下から出る画面の閉じ方、追加データの裏での入れ替え、未所持の開け閉め、背景の色、絞り込み・並び順のシート、虫めがね、下のメニューの「入力」、同梱した文字に一覧の漢字が全部あること |
| `layout.test.mjs` | **見た目の回帰**（Phase 4 第3回）: 3グループの主な画面を、幅 320・390・1280 と白・黒で開き、横のはみ出し・押す所の大きさ（32px 以上）・文字の切れ・文字の濃さ（4.5 以上）を調べる。最初のカードまでの高さ、開いた直後の色、開くのに失敗した時の案内も確かめる。画像の比較は、環境で絵文字の描き方が違うので使わない |

### WebKit（`tests/webkit/`。Phase 1A-5）
`basic.test.mjs` は、`PM_BROWSER=webkit` にして E2E の `collection.test.mjs`（登録・削除・取り消し・連打）と `backup.test.mjs`（バックアップの生成・復元・不正バックアップの拒否）をそのまま WebKit で動かします。
- `service-worker.test.mjs`（第5回）は、Service Worker の登録・制御・キャッシュと、再読み込みを続けても例外が出ないこと（KI-008）、更新のお知らせが1回で済むこと（KI-007）を確かめます。オフラインは対象外です（Playwright の WebKit では扱いが限られるため）。
- Service Worker は、WebKit でも有効にして動かします（第5回）。以前は、アプリが更新確認の失敗を受け止めていなかったため（KI-008）、止めていました。
- **WebKit のときだけ、テスト用サーバーが HTML の CSP から `upgrade-insecure-requests` の1語を外して返します**（`tests/helpers/app.mjs` の `stripUpgradeInsecureRequests`）。WebKit は 127.0.0.1 にもこの指示を適用し、http のテスト用サーバーからの読み込みを https に書き換えて失敗させるためです（Chromium・Firefox は書き換えない。WebKit Bug 250776）。本番は https なので、この指示は本番では何も変えません。ほかの指示は1文字も変えないこと、CSP の書き方が変わったら黙って通さないことを `tests/static/csp.test.mjs` で確かめています。CSP の回避（`bypassCSP`）はしません。
- Linux の WebKit は iOS Safari と同じではありません。iPhone での確認（`docs/phase0/DEVICE_CHECKS.md`）の代わりにはなりません。
- 作業環境（Claude 側）では WebKit を取得できないため、**GitHub 上の CI（`ci.yml` の `e2e`・`deploy-pages.yml` の `test`）でだけ動かしています**（docs/phase0/UNVERIFIED.md）。
- 手元で動かす場合: `npm run browsers:install`（Chromium と WebKit）→ `npm run test:e2e:webkit`。Linux では `npx playwright install-deps webkit` で依存ライブラリも必要です。

### セキュリティ回帰
| ファイル | 内容 |
|---|---|
| `tests/static/csp.test.mjs` | CSP の主要ディレクティブ固定（緩和の検出）、外部のホスト0件、インラインスクリプト・`on*=` 属性なし、外部のスクリプト・画像なし、アクセス解析の名残なし（第5回） |
| `tests/security/browser-security.test.mjs` | CSP の実効（インライン・eval・`new Function`・文字列 `setTimeout`・インラインハンドラの拒否）、外部通信の許可リスト、悪意ある追加データ／メモ／マスターデータ・設定・履歴の全項目による XSS・プロトタイプ汚染、起動できなかった時の画面、バックアップ件数上限、Service Worker のキャッシュ対象制限 |
| `tests/scripts/html-output.test.mjs` | HTML の出力の検査（第6回）: 値の出どころを変数・関数・引数・配列までたどり、安全だと確かめられないものを必ず報告すること。`esc()`・`num()`・公式サイトの URL の確認は、文字列の中の空白1つの違いも別の実装とみなすこと。HTML を入れる別の書き方（角括弧・`srcdoc` 属性・取り出して使う書き方・分割代入など）を禁止すること（fix1〜fix3・156 件） |
| `tests/scripts/scripts.test.mjs`（一部） | `security-scan` が `eval` / `new Function` / `document.write` / `outerHTML` / HTML を入れる別の書き方 / インラインハンドラ属性、`esc()` を通していない出力を検出し、基準の書き換えやコメントでの無効化（`eslint-disable` など）では合格しないこと |
| `tests/scripts/backup-format.test.mjs` | **形式3の決まり**（Phase 2 第1回）: 6項目が全部そろうこと、知らない項目・グループ・接頭辞・値の種類・件数（40万件）の拒否、書き出した内容と復元した内容の一致、救出専用ファイルの区別、`js/groups.js` の ID と保存場所の名前 |

### マスターデータ・開発スクリプト
| ファイル | 内容 |
|---|---|
| `tests/master/master-data.test.mjs` | 現行データがエラー0、独立計算（大谷映美里=756種など）、**壊したデータを確実に検出する負のテスト 19 種**（ID重複・参照切れ・卒業の maxSort・ポジション・URL ドメイン・既存ID変更・アプリ判定ロジックの変化 ほか） |
| `tests/scripts/scripts.test.mjs` | 版数チェック・一括更新、ビルド（バイト同一・混入拒否）、ランタイム基準（改変・削除の検出）、ワークフロー検査、既存単体テスト |
| `tests/scripts/published.test.mjs` | 公開版との比較・未公開の追加との比較・配信中のデプロイの選び方（L-07。デプロイと状態を GraphQL で全件読むこと、比較先が一意に決まらないときの停止〔21 件目以降を含む。fix3・M03〕、ID・作成日時・状態の値が不正なとき・GraphQL の異常・読み切れないときの停止、正常な多数の履歴での合格を含む）・基準更新の記録（模擬 API） |
| `tests/scripts/baselines.test.mjs` | 基準更新の記録（Phase 1A-7） |
| `tests/scripts/digest.test.mjs` | 公開物の要約（Phase 1A-4）: 中身・名前・数・置き場所の違いの検出、パス全体の順、シンボリックリンク・空の拒否、ジョブ出力への書き出し、照合 |
| `tests/scripts/artifact.test.mjs` | 配信する公開物の照合（Phase 1A-4・fix2。模擬 API）: 実行・試行ごとに一意の名前の公開物がちょうど1件で、ID・実行・コミットが一致すること。同じ名前の重複・削除・ID 違い・期限切れ・別の実行やコミットの検出（終了コード 1）。件数（total_count）の食い違い・不正な ID・重複 ID・項目の欠け・形式の異常・設定の誤りでは合格にせず止めること（終了コード 2）。ページ送り |

### 性能（`tests/perf/`）
初回起動、所持枚数変更（ページ内計測）、一覧表示、大量データ（全メンバー全セット約8,300件）、バックアップ生成・検証。
**合否の閾値は設けていません**。値の読み方は「参考値（この環境のヘッドレス Chromium）」であり、実機の性能ではありません。

### 前の公開物との比較（`tests/compare/compare-release.mjs`。Phase 2 第1回）
前の版と今の版の公開物を同じデータで動かし、画面の HTML（版番号・更新の履歴の文を除く）と保存データ・書き出したファイルを1文字ずつ比べます。決めた変更は `tests/compare/decided.mjs` に1つずつ書き、それ以外の違いは全部「違う」と出ます。`dist` を作ってから、`npm run compare:release -- <前の dist>` で動かします。CI では動かしません。

## 注意事項

- E2E は端末内のデータ（IndexedDB・localStorage）をテストごとに新しいブラウザコンテキストで隔離して使います。実データには触れません。
- E2E の「旧版データ」は、`js/storage.js` の旧キーと検証条件から**再構築した固定データ**です。実際の旧版ビルドが出力したデータではありません（`docs/phase0/UNVERIFIED.md`）。
- 画面の描画は非同期です。テストは「表示が期待値になるまで待つ」関数（`waitCount` 等）を使います。固定の待ち時間だけに頼ると間欠失敗の原因になります。

## テストが失敗したとき

1. `npm run check` が失敗 → 先頭の `ERROR` 行を読む（版数の不整合、ランタイムの変更、基準を超える `innerHTML` の増加など）。
2. `runtime:verify` が失敗 → **アプリ本体が受領時点から変わっています**。意図した変更なら基準を更新し、理由を記録する。意図していなければ元に戻す。
3. E2E が失敗 → 失敗したテスト名と `AssertionError` を確認。再現しない場合は `--test-concurrency=1` で再実行し、結果を記録する（原因不明のまま「通った」と扱わない）。


## イベントを追加したとき（`tools/add-event.html` → そのグループの `events-add.json`）
**基準ファイルの更新は不要です**（r7 以降）。`events-add.json` への追記は、検査で「基準に無い追加イベント」という**警告**になるだけで、CI と公開は通ります。

既存 ID の保護は二重です（r8）。
1. **公開版との比較（`npm run published:check`）**: GitHub のデプロイ履歴から「最後に公開に成功したデプロイ」のコミットを特定し、そのコミット時点の `events.json`・`events-add.json` と比べます。公開済みのセットの ID・sort・カテゴリ・ポジション・除外メンバーの変更や削除は、公開前に止まります。追加したセットも、公開に成功した時点から保護されます。CDN のキャッシュには頼りません。GitHub Actions の中でだけ動き（公開用ワークフローと CI の static ジョブ）、ローカルではスキップします。API の失敗・レート制限・公開成功の記録が無い場合は、公開を止めます（fail closed）。
   - **未公開の追加との比較**（Phase 1A-2）: 最後に公開に成功したコミットから現在のコミットまでの全コミットの `events-add.json` に現れた未公開の ID が、現在のデータに残っていることを確かめます（続けて追加したときの上書きを止める）。同じ ID の衣装名の変更（別の端末・古い公開データからの ID 衝突）も止めます。意図した取り下げ・衣装名の変更は `docs/data-corrections.json`。現在のコミットが公開中より古い・履歴が分かれている場合も止めます。公開版の基準更新の記録が書き換えられていないこと（追記のみ）も確かめます。試験は `tests/scripts/published.test.mjs`（模擬 API）。
2. **固定基準との比較（`master:validate`）**: 受領時の 260 件と、これまでに取り込んだ追加分（2026年12月時点で計 264 件）を、`tests/fixtures/master-baseline.json` で保護します。≠ME・≒JOY は、最初に公開する 173 件・86 件を `master-baseline.<グループID>.json` で保護します。

その他:
- エラーのまま: マスター（`data/events.json`）への追加（追加は `events-add.json` で行う運用）、アプリ本体（HTML・JS・CSS・Service Worker など）の変更。
- `runtime:verify` は、`data/events-add.json`（≠ME・≒JOY は `data/<グループ>/events-add.json`）の中身を比較しません（存在だけ確認）。中身は上の2つの検査が担当します。
- 一度公開したセットを、どうしても削除・変更する必要がある場合は、保存データへの影響を確認した上で、検査の仕組みそのものを変更する必要があります（通常の運用では行いません）。

テストの数値（件数・合計）は、受領時の260セットの値だけを固定しています。追加分は、基準ファイルと、別の書き方の独立計算との一致で確認します。

## 検査スクリプトの終了コード（r5）
`security-scan` / `typecheck-runtime` / `check-workflows` など `scripts/` の検査は次の規約です。
- `0` = 合格 / `1` = 検査が問題を見つけた / `2` = **検査を実行できなかった**（依存パッケージ不足・tsc 異常終了など。`npm ci` を実行してください）
- 負例テスト（わざと壊して失敗を確認する試験）は「0以外」ではなく `1` とメッセージで確認します。依存不足で「失敗したように見えるだけ」の誤合格を防ぐためです。

## 基準更新の記録（Phase 1A-7）
`npm run baselines:verify`（`npm run check` に含む）は、基準ファイル4つ（`tests/fixtures` のランタイム・マスター・セキュリティ・型）の SHA-256 が `docs/baseline-changes.json` の最後の記録と一致することを確かめます。記録のない基準更新は失敗します。試験は `tests/scripts/baselines.test.mjs`。
