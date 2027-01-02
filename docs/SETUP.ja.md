# 3つの開発環境を1画面で確認する

[English](SETUP.md) · [インストール](../README.ja.md#インストール)

`studio`、`laptop`、`build-vm` は架空の環境です。
各環境で tabane が利用量を収集し、tabane-work がその環境の Git リポジトリとタスクを管理します。
共有するのは暗号化した利用量と、任意で送る実績です。
タスクの割り当てや承認は各環境で行います。

```mermaid
flowchart LR
  A["studio<br/>開発用 PC"] -->|利用量・実績| L
  B["laptop<br/>ノート PC"] -->|利用量・実績| L
  C["build-vm<br/>開発用 VM"] -->|利用量・実績| L
  L["暗号化した台帳<br/>非公開 GitHub / Google Drive / OneDrive"] --> D["studio で復号<br/>tabane build"]
  D --> R["アカウントの残量"]
  D --> T["プロジェクト別の実績"]
```

![3環境の週枠と5時間枠、トークン使用量](images/overview.ja.png)

## 1. ダッシュボードを表示する環境で保存先を選ぶ

GitHub、同期フォルダ、rclone のいずれかを選びます。
コマンドは Bash 用です。
`--env` には環境ごとに違う名前を付け、タイムゾーンはすべての環境でそろえます。
設定済みなら初期化を繰り返さず、`tabane doctor` で現状を確認します。

### GitHub を使う場合

ソースコードの公開先とは別に、台帳専用の **非公開** リポジトリを用意します。
README を付けて main ブランチを作成し、各環境から読み書きできる SSH 鍵を設定します。
以下の OWNER を所有者名に置き換えます。
`init` は clone も公開範囲の判定も行いません。

```sh
git clone --branch main git@github.com:OWNER/tabane-ledger.git "$HOME/tabane-ledger"
git -C "$HOME/tabane-ledger" ls-remote --exit-code origin refs/heads/main
tabane init --env studio --storage git --path "$HOME/tabane-ledger" --branch main --time-zone Asia/Tokyo
```

### Google Drive または OneDrive の同期アプリを使う場合

Google ドキュメントの本文や共有 URL は使いません。
同期アプリで台帳専用のフォルダを選び、オフラインでも利用できるようにします。
次の2行のうち実際のパスに合う方を使います。

```sh
SYNC="$HOME/Google Drive"
# SYNC="$HOME/OneDrive"
test -d "$SYNC" && tabane init --env studio --storage folder --path "$SYNC/tabane-ledger" --time-zone Asia/Tokyo
```

フォルダが存在しない場合は同期アプリの設定を確認してください。
同期先に秘密鍵、設定ファイル、生成した HTML、SQLite ファイルを入れないでください。

### 同期アプリのない VM で Google Drive または OneDrive を使う場合

`rclone config` で [Google Drive](https://rclone.org/drive/) の `drive` または [OneDrive](https://rclone.org/onedrive/) の `onedrive` を選び、接続名を `cloud` とします。
[ブラウザーが使えない場合の認証手順](https://rclone.org/remote_setup/)も参照してください。
クラウド上の同じフォルダを各環境で指定してください。
手元の作業用ディレクトリは同期対象から外します。

```sh
rclone config
rclone mkdir cloud:tabane-ledger
rclone lsd cloud:tabane-ledger
tabane init --env studio --storage rclone --remote cloud:tabane-ledger --path "$HOME/tabane-staging" --time-zone Asia/Tokyo
```

## 2. ほかの環境を追加する

最初に `tabane init` を実行したときに表示された **Dashboard public key** だけを、新しい環境に渡してください。
各環境で同じ保存先を準備し、上の初期化コマンドの `--env studio` を固有の仮名に替えて `--dashboard-key` を追加します。
次の例は Git 用です。
`PUBLIC_KEY` を実際の公開鍵に置き換えてください。

```sh
tabane init --env laptop --storage git --path "$HOME/tabane-ledger" --branch main --dashboard-key PUBLIC_KEY --time-zone Asia/Tokyo
```

アカウントの仮名は、同じ契約を使う環境間でそろえます。
非対話実行では `--account codex=team` などを追加します。

## 3. 収集と集約を確認する

各環境で `tabane doctor` と `tabane preview` を実行します。
これだけではリモートへの書き込み確認にはなりません。
送信先と内容を確認したら `tabane collect` を実行します。
同期完了後、ダッシュボード側で `tabane build -o "$HOME/tabane-report.html"` を実行し、作業場所に各環境が表示されるか確認します。
残量が出ない場合は[読み取り元と設定](OPERATIONS.ja.md)を確認します。

## 4. タスクの実績も表示する場合

ダッシュボードを表示するだけの環境では、作業する環境のリポジトリを複製する必要はありません。
開発する環境ごとに[tabane-work を導入](https://github.com/connect24h/tabane-work/blob/main/docs/STRATUM.ja.md)し、[Git の作業コピーを登録](https://github.com/connect24h/tabane-work/blob/main/docs/PROJECTS.ja.md)してください。
同じプロジェクトの ID をそろえると、環境別の実績をまとめて表示できます。
`tabane-work project list` で登録と有効状態を確認し、共有する ID を確認してから件数を送ります。

Stratum の実行履歴も共有する場合は、下の送信コマンドに代えて `tabane-stratum-sync publish` を使います。
同じ環境から件数だけを再送すると、最新の集計から履歴が外れます。

```sh
tabane-work results --json --counts-only
tabane-work results --json --counts-only | tabane work-results publish
```

ダッシュボードを再生成すると、完了、失敗、却下、取り込み待ちなどを確認できます。
下の架空例は `--counts-only` を外し、直近のタスク名も含めています。
画面に表示されるのは、各環境で最後に送信した時点の実績です。
タスクの詳細や実行中の状態は各環境の `tabane-work board` で確認します。

![2プロジェクトを3環境に分けて表示した実績](images/results.ja.png)

## 困ったとき

- Git の送信に失敗したら、origin、ブランチ名、SSH の書き込み権限を確認します。
  強制 push は使いません。
- フォルダにほかの環境のデータがなければ、同期先と同期完了を確認します。
  rclone は `rclone lsd cloud:tabane-ledger/data` で確認できます。
- 復号できない場合は設定済みの受信者と dashboard の公開鍵を照合します。
  秘密鍵を上書きしないでください。
- 開発者向けの再現テストは Linux で Git と rclone を用意し、ソースのルートで `pnpm build && node scripts/smoke-storage.mjs` を実行します。
  ローカルのテスト用接続先を使います。
