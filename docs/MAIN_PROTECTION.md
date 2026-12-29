# main の保護（Phase 1A-8・第4回）

main への変更を、すべて Pull Request（PR）と検査に通すための GitHub の設定です。設定は GitHub の画面で利用者が行います（コードでは変えられません）。

**目的**: main への直接のコミットを止める（`docs/phase0/RESIDUAL_RISKS.md` R-17）。衣装の追加も PR を通す（`HOW_TO_ADD_EVENT.md`）。

## 決めたこと（利用者・2026-12-27）

- 衣装追加の PR も、毎回、第三者監査（ChatGPT など。頼めない時は `HOW_TO_ADD_EVENT.md` の確認の項目を自分で見る）を受けてからマージする。
- マージは、いつも利用者が手で行う。自動マージ（auto-merge）は使わない。

## 設定

### 1. ルールセットを加える

Settings → Rules → Rulesets → New ruleset → New branch ruleset

今ある「削除の禁止・force push の禁止」のルールセットは、**そのまま残します**。緊急時に下のルールセットを一時的に変えても、削除と force push の禁止が外れないようにするためです。

| 項目 | 値 |
|---|---|
| Ruleset Name | `main-pr-required` |
| Enforcement status | **Active** |
| Bypass list | **空のまま**（管理者も入れない。入れると、編集画面から main に直接コミットできてしまう） |
| Target branches | Include default branch |
| Restrict deletions・Block force pushes | オン（重ねて付けてよい） |
| Require a pull request before merging | オン |
| 　Required approvals | **0**（1人で運用しているため。1以上にすると、自分の PR を誰も承認できず、マージできなくなる） |
| 　Allowed merge methods | **Merge だけ**（Squash・Rebase を外す） |
| Require status checks to pass | オン |
| 　Require branches to be up to date before merging | **オン**（検査した中身と、マージ後の中身を同じにする） |
| 　必須のチェック | 下の2つ。どちらも発行元（source）は GitHub Actions |
| Require code scanning results | オン。CodeQL を加え、Security alerts・Alerts とも **All** |
| そのほか | 変えない |

必須のチェックの名前（1文字でも違うと、いつまでも「待ち」のままになる）:

```
静的検査・単体・マスター検証
E2E・セキュリティ回帰（dist を対象）
```

名前は `.github/workflows/ci.yml` のジョブの `name` です。**ジョブの名前を変えるときは、この設定も同時に変えます**。変えないと、どの PR もマージできなくなります。

### 2. マージの方法をそろえる

Settings → General → Pull Requests

- Allow merge commits: **オン**
- Allow squash merging・Allow rebase merging: **オフ**
- Allow auto-merge: **オフ**

## 設定が効いていることの確認

1 と 2 は、2026-12-27 に確かめました（`docs/phase0/UNVERIFIED.md` U-41）。3 は、最初の本物の衣装追加の PR で確かめます（U-42）。

1. **PR の画面**: 必須のチェックに「Required」と出る。マージの方法が「Create a merge commit」だけになっている。
2. **編集画面**: GitHub で `README.md` の編集を開き、空白を1つ足して `Commit changes…` を押す。main に直接コミットする選択肢が選べないことを見て、**コミットせずに閉じる**。iPhone でも同じことを確かめる。
3. **最初の本物の衣装追加の PR**: CI の2つと CodeQL の結果がすべて出て、マージできる状態になる。

3 で CodeQL の結果が出ずに「待ち」のまま止まったときは、設定を外さずに、画面を Claude に見せます（データだけの PR で CodeQL が動くかを、まだ確かめていないため）。最初の本物の衣装の追加で、ほかの検査が失敗したときも同じで、保護は外さず、先に原因を調べます（第6回の第三者監査の方針）。

**「Update branch」について**: PR の画面に「Update branch」が出ることがあります。照合と監査の後は押しません（ブランチにコミットが増え、照合と CI がやり直しになる）。

## 緊急時の手順

**先に確かめること**: 公開中のアプリは、main や CI が止まっても動き続けます。急いで公開し直す必要がなければ、待つのが一番安全です。

保護を一時的に変えてよいのは、次の**両方**に当てはまるときだけです。

- GitHub Actions・CodeQL・Microsoft のイメージの配布元の障害などで、検査そのものが**動かない**。検査が動いて**失敗した**ときは当てはまらない（原因を直す）。
- 公開中のアプリに、データを失うなどの重大な不具合があり、待てない。

手順:

1. 障害の発生を確かめる（<https://www.githubstatus.com/>）。画面の写しを残す。
2. 変更の監査を受ける（省かない）。動かない検査は、Claude の作業環境で動かせる分を動かし、結果を監査に渡す。
3. `main-pr-required` から、**動かない項目だけ**を外す。ルールセット全体を Disabled にしない。Bypass list にも加えない。
4. PR でマージする。main への直接のコミットはしない。
5. **すぐに設定を元へ戻す**。上の表と見比べ、「設定が効いていることの確認」の 1 と 2 をもう一度行う。
6. 下の表に記録する。検査が動くようになったら、main で検査をやり直す。

公開用ワークフロー（`deploy-pages.yml`）は、保護とは別に、公開の前に検査とテストをもう一度行います。保護を一時的に変えても、その検査に通らなければ公開されません。公開用ワークフローの検査は、緊急時でも外しません。

## 設定を変えた記録

| 日付 | 変えたこと | 理由 | 元に戻した日時 |
|---|---|---|---|
| 2026-12-27 | 最初の設定 | 1A-8 | — |

## この保護で防げないもの

- **アカウントの乗っ取り・管理者による設定の変更**: 管理者は、このルールセットそのものを変えられます。2要素認証（パスキー）で守ります。
- **検査ごと書き換える PR**: 検査は PR のコードで動きます。検査を弱める変更は、監査で見つけます。
