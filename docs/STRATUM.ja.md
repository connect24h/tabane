# 複数の環境で作業結果を共有する

各環境は自分のタスクだけを実行します。
**台帳**は、集計結果を受け渡すための非公開の保存先です。
タスクの割り当てやデータベースの同期には使いません。

## 初めて設定する場合

1. [保存先の設定](SETUP.ja.md)に沿って、ダッシュボードを作る環境で台帳を準備します。
   GitHub を使う場合はソースコードとは別の非公開リポジトリを用意します。
   Google Drive と OneDrive でも、同じ台帳を同期できます。
2. ほかの環境でも同じ台帳を設定します。
   環境名は重複させず、タイムゾーンをそろえます。
   初期設定の `--dashboard-key` にはダッシュボード側の公開鍵を指定します。
   秘密鍵はコピーしません。
3. 各環境で `tabane doctor` と `tabane preview` を実行します。
   設定済みの場合は初期化を繰り返さず、既存の台帳を使います。
4. [tabane-work の一括導入手順](https://github.com/connect24h/tabane-work/blob/main/docs/STRATUM.ja.md)に従って、集計を送る側と画面を作る側に必要なコマンドを用意します。

## 同じ番号のタスクを区別する

たとえば `east:12` と `west:12` は、それぞれの環境で登録した別のタスクです。
Stratum で全環境を選んで `#12` を検索すると両方が見つかります。
`west:12` で検索すると、対象を1件に絞れます。
このタスクのリンクは `stratum.html#task-west:12` です。
CSV では `taskKey` 列で区別できます。

環境 ID には tabane の設定ファイルの `env` を使います。
初回の `tabane init` で `--env` を省略すると ID を自動で発行します。
既存の環境では `env` をそのまま使ってください。
別の環境に設定を複製すると同じ ID の集計を上書きしてしまうため、環境ごとに初期設定します。

画面に「開発用ノート」と表示するには、初期設定で `--display-name "開発用ノート"` を指定します。
後から変更するときは tabane の `config.json` の最上位にある `displayName` だけを追加または編集します。
表示名は集計と一緒に共有されます。
個人名やホスト名を避け、変更後に再送信して画面を更新してください。

## 共有範囲を選ぶ

プロジェクトごとの件数だけを共有する場合は、次のコマンドで送信前にプロジェクト ID と件数を確認します。

```bash
set -o pipefail
tabane-work results --json --counts-only
tabane-work results --json --counts-only | tabane work-results publish
```

実行履歴も共有する場合は、先にダッシュボード側を更新します。
旧版の読み込み処理は追加の `trace` 項目を受け付けません。
各環境で次のコマンドを実行すると、前回の同じ環境の集計を置き換えます。

```bash
tabane-stratum-sync publish
```

このコマンドは、非公開の一時ディレクトリで次の処理相当を実行し、完了後に一時ファイルを削除します。

```bash
umask 077
set -o pipefail
tabane-stratum --share metrics.json > report.json
tabane-work results --json --counts-only | tabane work-results publish --trace-file metrics.json
```

実行履歴にはタスク番号、エージェント名、レビュー番号、開始時刻、所要時間、イベント数、ツールの使用回数とエラー数、トークン数、異常の種類と件数が含まれます。
タスク名、説明文、プロンプト、ログ本文はこの送信手順に含めません。
台帳には暗号化した `work/<環境名>.json.age` を保存します。
同じ環境で件数だけの送信を再開すると、最新の集計から実行履歴が外れます。
Git の過去のコミットには以前の暗号文が残ります。

### 必要な場合だけタスク名と概要を共有する

先に表示側の tabane と tabane-work を更新してください。
送信側で `tabane-stratum-sync publish --share-task-text` を実行すると、履歴のあるタスクのタイトルと説明の抜粋を暗号化して送ります。
抜粋には機密情報が残ることがあります。
事前にローカルの Stratum で内容を確認してください。
復号後は `tabane work-results export` の出力と表示用 HTML にも抜粋が含まれます。

次回から通常の `tabane-stratum-sync publish` に戻すと、最新の集計から抜粋が外れます。
過去の Git 履歴や生成済みのファイルには残ります。

## ダッシュボードを更新する

```bash
tabane-stratum-sync dashboard
```

このコマンドは台帳から読み込み、3つの HTML をローカルに生成します。
既定の出力先は `$XDG_STATE_HOME/tabane/views` です。
変数が未設定の場合は `~/.local/state/tabane/views` になります。
出力先を変更する場合は `TABANE_VIEW_DIR` を指定します。
HTML と復号後の JSON は台帳に置かず、Web で配信する場合は3ページとも認証を必須にしてください。

- **`index.html`**：環境別の利用量とプロジェクト別の作業結果を確認できます。
  末尾の Stratum 集計は画面を作った環境の値です。
- **`work.html`**：環境別集計を切り替えると、ほかの環境の件数を確認できます。
  承認や却下は画面を作った環境のタスクだけが対象です。
- **`stratum.html`**：環境名とタスク番号の組み合わせで履歴を識別します。
  送信側が共有を許可した場合はタスク名と概要も確認できます。

## 表示されない環境がある場合

`tabane work-results export` は同期した台帳を復号し、最近のタスク一覧を除いた JSON を標準出力に返します。
次の例では環境名、更新時刻、セッション数だけを表示します。

```bash
tabane work-results export | jq '.snapshots[] | [.env, .results.generatedAt, (.results.trace.rows // [] | length)]'
```

環境名がない場合は、台帳の保存先、公開鍵、送信元の最終実行結果、同期時の警告を確認してください。
件数だけが表示される場合は、送信元で解析できるログがあるか、別の定期処理が件数だけの集計で上書きしていないかを確認します。
1環境のファイル上限は 4 MiB、読み込む環境数の上限は64です。

## 集計画面の例

架空のデータで作成した画面です。
プロジェクトの集計は環境別に表示し、セッションの集計にはこの環境の値を使います。

![環境別のタスク集計](images/results.ja.png)

![この環境のセッション数とツールエラー](images/stratum-summary.ja.png)
