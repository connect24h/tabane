# tabane

tabane は、複数の開発環境で使っている AI コーディング CLI のトークン数と利用枠の残量を、1つのダッシュボードに表示します。
たとえば、ノート PC と開発用 VM で同じアカウントを使っているときに、環境別の使用量とアカウント全体の残量を見比べられます。

[English](README.md) · [保存先の選び方と3環境の画面例](docs/SETUP.ja.md) · [複数環境での作業結果と Stratum 集計の共有](docs/STRATUM.ja.md)

タスクも管理する場合は、[3つのツールをまとめて導入](https://github.com/connect24h/tabane-work/blob/main/docs/STRATUM.ja.md)し、作業する環境ごとに[既存の Git プロジェクトを登録](https://github.com/connect24h/tabane-work/blob/main/docs/PROJECTS.ja.md)します。
`tabane collect` は利用量を収集します。
プロジェクトの登録とタスクの集計は tabane-work が担当します。

![架空の2環境での Claude と Codex の残量、作業場所、日別のトークン数](docs/images/dashboard.ja.png)

各環境でログを集計し、月ごとのファイルを非公開の Git リポジトリ、同期フォルダ、または rclone の接続先に保存します。
専用のサーバーや tabane のアカウントは不要です。
Claude Code が古い会話ログを削除した後も、集計済みの記録は台帳に残ります。

台帳には日付、モデル名、トークン数、費用、利用枠の使用率を記録します。
herdr の集計を有効にすると、作業場所の名前も記録します。
プロンプト、ログのパス、ホスト名、アカウント ID は保存しません。
書き込む前に `tabane preview` で変更内容を JSON として確認できます。

既定では、ダッシュボードの公開鍵を使って [age](https://age-encryption.org) でファイルを暗号化します。
環境名、対象月、ファイルサイズは保存先からも見えます。

現在のバージョンは 0.7（公開ベータ版、`0.7.0-beta.1`）です。
1.0 までに台帳の形式が変わる可能性があります。
変更点は [CHANGELOG.md](CHANGELOG.md) をご覧ください。

## 対応するツール

表にないツールは[宣言型の定義](#読み取り対象を足す)やローカルのプラグインで追加できます。

| CLI                    | トークン数                                      | 費用                                 | 利用枠の割合                                                              |
| ---------------------- | ----------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------- |
| Claude Code            | 入力、出力、キャッシュの読み取りと書き込み      | 価格表にあるモデルは API 価格で推定  | ステータスラインの5時間枠と週枠                                           |
| Codex CLI              | 入力、出力、キャッシュの読み取りと書き込み      | 取得不可                             | セッションログに記録された枠（5時間枠や週枠など）                         |
| Antigravity CLI（agy） | 入力、出力、キャッシュ読み取りの推定値          | 取得不可                             | Gemini と Claude/GPT（3p）の5時間枠と週枠。ログで上限到達中と分かれば100% |
| Grok Build CLI         | 入力、出力、キャッシュの読み取りと書き込み      | 取得不可                             | 取得不可                                                                  |
| OpenRouter             | activity モードで入力、出力、キャッシュ読み取り | 両モードで OpenRouter が報告する実額 | credits モードで API キーの支出上限に対する割合（上限設定時）             |

各 CLI のログは、既定の保存場所から読み取ります。
Claude Code では `CLAUDE_CONFIG_DIR`、Codex では `CODEX_HOME` の設定が優先されます。
収集を止めるには `sources.<cli>` を `false` にします。
ログの保存場所を変更した場合は `sources.<cli>.dir` にパスを指定してください。
詳しくは[ファイルの場所](docs/OPERATIONS.ja.md#ファイルの場所)をご覧ください。

## 仕組み

```
laptop      ─ tabane collect ─┐
workstation ─ tabane collect ─┼─► data/<環境>/<YYYY-MM>.json.age ─► tabane serve / tabane build
server      ─ tabane collect ─┘   (git, 同期フォルダ, rclone)        (ダッシュボードの鍵で復号)
```

環境ごとに異なる名前を付けると、同じ保存先でも別々のフォルダに記録できます。
台帳の構造は[アーキテクチャ](docs/ARCHITECTURE.md)、暗号化の仕組みと制約は[脅威モデル](docs/threat-model.md)にまとめています。

## インストール

Git、pnpm 10、npm と Node.js を用意してください。
Node.js は 22 系なら 22.13 以上、23 系なら 23.4 以上が必要です。
24 以降も使えます。

```sh
git clone https://github.com/connect24h/tabane.git
cd tabane
pnpm install --frozen-lockfile
pnpm pack --out ./tabane.tgz
npm install -g ./tabane.tgz
tabane --version
```

インストール後は、元のリポジトリを削除しても CLI を使えます。
タスクの管理や、残量に応じたワーカーの割り当てには [tabane-work](https://github.com/connect24h/tabane-work) を追加してください。

## 使い始める

GitHub、Google Drive、OneDrive を使う場合は、[保存先ごとの設定手順](docs/SETUP.ja.md)をご覧ください。

### 1. ダッシュボードを表示する環境を設定する

この例では同期フォルダを使います。
各環境で同期アプリを設定し、`~/synced-folder` を実際のパスに置き換えてください。

```sh
tabane init --env laptop --storage folder --path ~/synced-folder/tabane --time-zone UTC
```

`init` は、この環境の鍵とダッシュボードの鍵、設定ファイルを作成します。
保存先の親フォルダがあれば、`tabane` フォルダを権限 `0700` で作成します。

設定ファイルの既定の場所は Linux と macOS では `~/.config/tabane/config.json`、Windows では `%APPDATA%\tabane\config.json` です。
保存場所を変えるには `TABANE_CONFIG_DIR` を指定します。

`--env` の値は保存先のフォルダ名に使われます。
ホスト名を公開せずに済むよう、環境ごとに `laptop` や `work-1` などの仮名を付けてください。

### 2. ほかの環境を追加する

先ほど表示されたダッシュボードの公開鍵で、次の例の `age1...` を置き換えます。
各環境で同じ共有フォルダを指定し、日付の区切りがそろうようにタイムゾーンを統一します。

```sh
tabane init --env workstation --storage folder --path ~/synced-folder/tabane --dashboard-key age1... --time-zone UTC
```

端末で `tabane init` を実行すると、Claude、Codex、Gemini（`agy`）のアカウント名を入力できます。
スクリプトでは `--account claude=personal --account agy=work-gemini` のように指定します。
同じアカウントを共有する環境では名前をそろえます。
プロファイルごとに名前を付ける場合は `--source-config` を使います。
[初期設定でのアカウント名の登録](docs/OPERATIONS.ja.md#初期設定でアカウント名を登録する)

### 3. 使用量を収集する

```sh
tabane preview     # 台帳に反映する予定の変更を JSON で表示する
tabane collect     # ログを読み、暗号化した月ファイルを保存する
```

初回は、CLI が残しているログの全期間を読みます。
使用履歴を記録した後は、直近14日を数え直します。
`--backfill` を付けると、保持されている全期間のログを読み直します。

`tabane preview` は保存先の同期と月ファイルの書き込みを省きます。
OpenRouter の `credits` モードが有効なら、読み取り時に使用額のローカル状態を更新します。

使用量に変化がない環境では、収集に成功してから最終収集時刻を更新するまでの間隔を `collect.heartbeatHours`（既定 `12`、設定範囲は0〜2,160時間）で決めます。
決め方は[ハートビート間隔と停止判定の閾値の決め方](docs/OPERATIONS.ja.md#ハートビート間隔と停止判定の閾値の決め方)をご覧ください。

### 4. ダッシュボードを開く

```sh
tabane serve                 # 表示されたローカル URL を開く
tabane build -o report.html  # 1ファイルの HTML
```

最初の画面には、直近30日間の使用量が作業場所ごとに表示されます。
アカウントのカードでは、週と5時間の利用枠を並べて確認できます。
特定の CLI だけを表示するには、カードの上にある絞り込みボタンを使います。

上限に近い利用枠、収集の停止、保存先の問題は、画面上部の件数から確認できます。
グラフの詳細は、ポインターを合わせるか、キーボードでフォーカスするか、タップすると表示されます。

| ダッシュボード設定項目        | 既定値     | 内容                                                                                                                                     |
| ----------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `dashboard.lang`              | `"en"`     | 画面と通知の言語（`"en"` または `"ja"`）。日付には設定した `timeZone` を使います。                                                       |
| `dashboard.defaultTheme`      | `"system"` | 初期配色。 `"system"`、`"dark"`、`"light"` から選びます。                                                                                |
| `dashboard.links`             | `[]`       | 上部のバーに `{ "label": "...", "href": "/..." }` 形式でリンクを最大6件表示します。相対パスと認証情報を含まない HTTP(S) URL が使えます。 |
| `dashboard.identityFile`      | 未設定     | 台帳を復号するダッシュボードの秘密鍵。                                                                                                   |
| `dashboard.staleCollectHours` | `26`       | 収集が止まったと判定するまでの時間。1〜2,160時間の範囲で指定します。                                                                     |

CLI ごとに1アカウントなら `sources.claude.account` または `sources.codex.account` に仮名を設定し、複数なら対応する `accounts` を使います。
Claude のステータスラインでは `tabane hook claude-statusline --account <label>` または環境変数 `TABANE_ACCOUNT` で仮名を指定します。
詳しくは[複数アカウントの設定](docs/OPERATIONS.ja.md#claude-と-codex-の複数アカウント)をご覧ください。

「作業場所」には、最終収集時刻と収集に使った tabane のバージョンが表示されます。
当日の記録がまだ届いていない環境があれば、概要に注記が付きます。
tabane-work から送った実績は、環境別の内訳とプロジェクトごとの合計で確認できます。

初期画面は JavaScript を無効にしていても開けます。
外部のスクリプトやフォントは読み込みません。

## 定期実行

すべての環境で `tabane collect` を1時間ごとに実行します。
ダッシュボード側では、HTML を更新する `tabane build` と通知を送る `tabane watch --once --ledger` を15分ごとに実行します。
WSL 内の AI CLI を対象にする場合は、tabane のインストールと定期実行の設定も WSL 内で行います。
設定手順とひな型は[運用ガイド](docs/OPERATIONS.ja.md)にあります。

## 保存先

| 保存先                                                          | 設定                                                                                   | 補足                                                                                                                                                                                                       |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 同期フォルダ（Google Drive、OneDrive、Dropbox、Syncthing、NAS） | `{"type": "folder", "path": "~/synced-folder/tabane"}`                                 | tabane はファイルを書くだけで、転送はデスクトップの同期アプリが行います。tabane はクラウドの認証情報を持ちません。                                                                                         |
| git（GitHub、GitLab、自前のサーバー）                           | `{"type": "git", "path": "~/tabane-ledger", "branch": "main"}`                         | 非公開のリポジトリと、環境ごとの deploy key を使います。コミットの作者は `tabane-<env>@users.noreply.invalid` になります。                                                                                 |
| rclone                                                          | `{"type": "rclone", "path": "~/.local/state/tabane/staging", "remote": "dash:tabane"}` | 同期アプリを使えないサーバーでも利用できます。Tailscale などのプライベートネットワーク経由で SFTP を使う場合は、受信側の鍵で利用できるサービスを SFTP に限定し、アクセス先を専用フォルダに絞ってください。 |

SFTP の受け側で直接ファイルを読む場合は `folder` を使います。
クラウドからダウンロードする場合は、ダッシュボード側でも `rclone` を選び、同じ接続先を指定します。

## 目標と警告

定額プランでは、利用枠の使用率に加えて、今のペースで使い続けた場合のリセット時の使用率と残量を表示します。
OpenRouter などの従量課金では、設定した月間予算と使用額を比較できます。
既定では使用率が 70% に達すると注意、90% に達すると警告を送ります。

- `tabane status` は手元の利用枠の使用率をアカウントごとに表示します。
  期限内の枠の新しい観測値が警告の閾値に達すると、終了コード 2 を返します。
  `--ledger` を付けると、同期せずに手元の台帳の当月分と前月分を合算します。
- `tabane watch` は既定で15分間隔で点検し、`--once` を付けると1回で終了します。
  同じアカウントの同じ利用枠について、リセットまでに各通知先へ送る注意と警告はそれぞれ1回までです。
  同じ実行で両方の閾値に初めて達した場合は、警告だけを送ります。
  `--ledger` を付けると、共有台帳にあるすべての環境の枠に加え、収集が止まった環境も通知します。

```json
{
  "goals": { "cautionPercent": 70, "warnPercent": 90, "monthlyBudgetUsd": { "openrouter": 30 } },
  "notify": { "desktop": true, "webhookUrlFile": "~/.config/tabane/webhook" }
}
```

`goals.cautionPercent` は `goals.warnPercent` より小さくします。
Webhook の URL は権限 600 のファイルに保存し、設定にはファイルのパスを書きます。
Slack Bot には `chat:write` スコープを付け、投稿先のチャンネルへ招待します。

| 目標と通知の設定項目        | 既定値  | 内容                                                                                                                                                  |
| --------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `goals.cautionPercent`      | `70`    | 「注意（caution）」通知を送る利用枠の使用率（%）。                                                                                                    |
| `goals.warnPercent`         | `90`    | 「警告（critical）」通知を送る利用枠の使用率（%）。`tabane status` が終了コード 2 を返す閾値。                                                        |
| `notify.agmsg`              | 未設定  | 利用枠の通知を agmsg に送ります。`team`、`from`、`to` を指定し、必要に応じて `sendScript` を指定します。                                              |
| `notify.herdr`              | 未設定  | 利用枠の通知を herdr に表示します。`true` を指定するか、`bin` に絶対パスを指定します。                                                                |
| `notify.desktop`            | `false` | デスクトップ通知を送ります（macOS は `osascript`、Linux は `notify-send`）。                                                                          |
| `notify.webhookUrlFile`     | 未設定  | HTTPS の Incoming Webhook URL（Slack と Discord 互換）を収めた権限 600 のファイル。                                                                   |
| `notify.slack.botTokenFile` | 未設定  | `chat.postMessage` 用の Slack Bot トークン（`chat:write` 権限）を収めた権限 600 のファイル。                                                          |
| `notify.slack.botTokenEnv`  | 未設定  | `chat.postMessage` 用の Slack Bot トークン（`chat:write` 権限）を入れる環境変数名。                                                                   |
| `notify.slack.channel`      | 未設定  | 投稿先。80文字以内で、`C`、`G`、`D` のいずれかに6文字以上の英大文字または数字が続く ID、または `#` に1文字以上の英小文字、数字、`_`、`-` が続く名前。 |

### herdr の作業場所別の使用量（実験的）

`sources.herdr.enabled` を `true` にすると、Claude と Codex の使用量を herdr の作業場所ごとに日別で集計し、暗号化台帳に記録します。
既定では無効です。
実行ファイルを指定する場合は、`sources.herdr.bin` に絶対パスを書きます。
[設定と保存期間](docs/OPERATIONS.ja.md#herdr-の作業場所別の使用量実験的)をご覧ください。

### ステータスライン

`tabane hook install all` で Claude Code、Antigravity CLI（agy）、Codex のステータスラインを設定します。
3つの CLI とも、既存設定が同じなら書き込みを行いません。
置き換えるには `--force` が必要です。
置き換える前に権限 `0600` のバックアップを設定ファイルと同じ場所に作り、UTC の時刻を含む保存先を表示します。
個別に設定するには `claude`、`agy`、`codex` のいずれかを指定します。
Claude Code と agy には `tabane hook claude-statusline --rich`（agy では `agy-statusline --rich`）を書き込みます。
Claude Code の設定は、`CLAUDE_CONFIG_DIR` があれば `$CLAUDE_CONFIG_DIR/settings.json` に書きます。
`--print` やオプション無しにしたい場合は、書き込まれたコマンドをあとで編集します。
Codex には、`~/.codex/config.toml`（`CODEX_HOME` があれば `$CODEX_HOME/config.toml`）の `tui.status_line` に Codex 組み込みの表示項目を設定します。
Codex の枠はセッションログから読みます。
`--dry-run` で設定の変更内容を確認できます。
tabane の実行ファイル名やパスを指定するには `--command <bin>` を使います。
既定値は `tabane` です。

Claude Code と agy で `--rich` を付けると、コンテキスト、使用量、セッションの統計を2行で表示します。
`NO_COLOR` を設定すると ANSI カラーを無効にできます。
`--print` では枠の使用率だけを表示します。
どちらのオプションも指定しなければ、何も表示せずに残量を保存します。

ステータスラインから台帳に入るのは、枠の使用率とリセット時刻だけです。
表示用の履歴は権限 `0600` のローカルファイルに保存します。

## 読み取り対象を足す

### 宣言型の定義（コードを書かない）

ツールが使用量を書き出す場所と、数値の入った項目を JSON で書きます。

```json
{
  "id": "my-tool",
  "path": "~/.local/share/my-tool/usage/**/*.jsonl",
  "format": "jsonl",
  "fields": {
    "time": "created_at",
    "model": "model",
    "input": "usage.prompt_tokens",
    "cachedInput": "usage.cached_tokens",
    "output": "usage.completion_tokens",
    "inputIncludesCached": true,
    "cost": "usage.cost"
  }
}
```

```sh
tabane source test my-tool.json   # 手元のファイルに当てて確認する
```

読み取り結果を確認したら、設定の `customSources` に定義ファイルのパスを追加します。
定義ファイル自体はコードを実行しません。
共有する前に、個人名や非公開のパスが含まれていないか確認してください。
形式は `jsonl`、`json`（配列の場所を `records` で指す）、`csv`（項目名は列の見出し）の3つに対応します。
エディタ向けの JSON Schema は [`schemas/source.schema.json`](schemas/source.schema.json) にあります。

`2026-12-02T10:00:00` のように `Z` もオフセットもない ISO 形式の時刻は、収集プロセスのタイムゾーンに関係なく、台帳の `timeZone` の時刻として読みます。
日付だけの値は、その日の始まりとして扱います。

### プラグイン

既定のエクスポートが `{ id, read(ctx) }` の ES モジュールを、設定の `plugins` に絶対パスで書きます。
プラグインは利用者の権限で動くので、中身を読んで確かめたものだけを入れます。
共有の保存先の中に置かれたプラグインと定義は、tabane が読み込みを拒否します。

### OpenRouter

OpenRouter は設定で有効にします。
次の設定では `credits` モードで有効になります。

```json
{ "sources": { "openrouter": { "mode": "credits" } } }
```

- `credits`（既定）：通常の API キー（`OPENROUTER_API_KEY`）で `GET /api/v1/key` を呼び、日ごとの使用額を記録します。
- `activity`：`GET /api/v1/activity` で、日ごと、モデルごとのトークン数を取ります。
  **管理用キー**（`OPENROUTER_MANAGEMENT_KEY`）が必要です。
  管理用キーはキーの作成と削除までできるので、ダッシュボードを表示する環境だけで使います。

OpenRouter は activity を UTC の日単位で報告します。
`sources.openrouter.activityDay` で、その日を台帳のどの日付に記録するかを選びます。
`credits` モードには影響しません。

- `"utc-noon"`（既定）：その日の 12:00 UTC が、台帳のタイムゾーンで属する日付に記録します。
  UTC-12 から UTC+11 では報告日と同じ日付になり、UTC+12 以東では翌日になります。
  `Pacific/Auckland` では、12月31日として報告された支出が1月1日に入ります。
- `"reported"`：どのタイムゾーンでも、OpenRouter が報告した日付に記録します。

```json
{ "sources": { "openrouter": { "mode": "activity", "activityDay": "reported" } } }
```

最初の `tabane collect` の前に値を決めておくと、日付の重複や抜けを防げます。
既存の台帳で値を切り替えても、記録済みの分は移動しません。
tabane は、再集計する14日間より前の日を書き換えません。
この期間内でも、再集計でその日の記録が出ない場合と、合計が保存済みの値より小さい場合は、保存済みの OpenRouter の記録を残します。
そのため、旧日付の記録が残ることがあります。
切り替えの前後では、同じ支出が2つの日付に入ることも、どちらにも入らないこともあります。
台帳を共有する環境では、同じ値を使います。

キーを別の環境変数から読むには、`sources.openrouter.keyEnv` にその変数名を書きます。
`sources.openrouter.keyFile` には、キーを収めた権限 600 のファイルを指定できます。
このファイルは、環境変数が未設定か空のときだけ読みます。

## コマンド

| コマンド                                                                                                                                                                                                               | 内容                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tabane init --env <name> --storage <folder\|git\|rclone> --path <dir> [--remote <name:path>] [--branch <b>] [--dashboard-key <age1...>] [--time-zone <IANA>] [--account <source=label> ...] [--source-config <file>]` | この環境の鍵と設定を作ります。`--account` で読み取り対象ごとにアカウント名を1つ付け、`--source-config` で名前付きプロファイルを含む `sources` の JSON を取り込みます。                                                                                                                               |
| `tabane collect [--backfill] [--no-publish] [--reencrypt] [--json]`                                                                                                                                                    | この環境のログを集計し、月別ファイルを送信します。宛先の鍵を変更した場合は `--reencrypt` ですべての月を再暗号化します。                                                                                                                                                                              |
| `tabane preview`                                                                                                                                                                                                       | 台帳に反映する予定の変更を JSON で表示します。                                                                                                                                                                                                                                                       |
| `tabane status [--ledger] [--json]`                                                                                                                                                                                    | 手元の利用枠をアカウントごとに表示します。同じ CLI と枠に複数のアカウントがあるときは、テキスト出力で `account 1/2` のように番号を付けます。JSON には `account` と `accounts` が含まれます。警告の閾値に達すると終了コード 2 を、閾値に達していなくても読み取りに失敗した対象があれば 1 を返します。 |
| `tabane watch [--once] [--ledger] [--interval <minutes>]`                                                                                                                                                              | 注意と警告の閾値で通知します。`--ledger` ではすべての環境の台帳を点検し、収集停止も通知します。                                                                                                                                                                                                      |
| `tabane serve [--port <n>]`                                                                                                                                                                                            | 127.0.0.1 でダッシュボードを表示します。                                                                                                                                                                                                                                                             |
| `tabane build [-o, --output <file>] [--json]`                                                                                                                                                                          | ダッシュボードを1ファイルの HTML にします。`--json` では出力先と問題点を JSON で表示します。                                                                                                                                                                                                         |
| `tabane source test <definition.json> [--days <n>]`                                                                                                                                                                    | 宣言型の定義を試します。                                                                                                                                                                                                                                                                             |
| `tabane hook <claude-statusline\|agy-statusline> [--account <label>] [--print\|--rich]`                                                                                                                                | Claude Code または agy の残量を、指定があればアカウント名を付けて保存し、オプションに応じて表示します。                                                                                                                                                                                              |
| `tabane hook install <claude\|agy\|codex\|all> [--dry-run] [--force] [--command <bin>]`                                                                                                                                | 指定した CLI のステータスラインを設定します。                                                                                                                                                                                                                                                        |
| `tabane doctor`                                                                                                                                                                                                        | 設定、鍵、通知用の秘密ファイル、保存先、読み取り対象を点検します。                                                                                                                                                                                                                                   |

## プライバシーとセキュリティ

- 通信先は、設定した保存先、有効にした読み取り対象の API、設定した通知先です。
  利用統計は送りません。
- 鍵、設定、出力のファイルは権限 600 で作ります。
  ほかの利用者が読める鍵ファイルと Webhook のファイルは、読み込みを拒否します。
- 暗号化が有効な場合、平文の月ファイルは読み飛ばし、ファイル名を警告に表示します。
  信頼できる平文の履歴を移行するには、収集前に一時的に `encryption.allowPlaintextMigration` を `true` にし、暗号化できたらこの設定を削除します。
- ダッシュボードは外部のファイルを読み込まず、台帳の値をエスケープして表示します。
  ローカルのサーバーは、127.0.0.1 と localhost からの接続のうち、起動時に表示したランダムなトークンを含むリクエストだけを受け付けます。

共有先への書き込みは、信頼できる利用者だけに許可してください。
書き込み権限があれば、別の環境名でファイルを追加したり、既存の台帳を差し替えたりできます。
大量のデータを追加すると、ダッシュボードの生成時にメモリが不足するおそれもあります。

`tabane build` が出力する HTML には復号済みの情報が含まれます。
閲覧を許可した人だけがアクセスできる場所に保存してください。

脆弱性の報告方法は [SECURITY.md](SECURITY.md)、脅威と対策の一覧は [docs/threat-model.md](docs/threat-model.md) にあります。

## ドキュメント

- [運用ガイド](docs/OPERATIONS.ja.md)（[English](docs/OPERATIONS.md)）：定期実行、環境の追加、認証付き公開、通知設定、更新と切り戻し、トラブルシューティング
- [ダッシュボードの見方](docs/DASHBOARD.ja.md)（[English](docs/DASHBOARD.md)）：各セクションの説明、色とペース目盛り、表示しない情報
- [アーキテクチャ](docs/ARCHITECTURE.md)：層構成、台帳形式、暗号化モデル
- [脅威モデル](docs/threat-model.md)：保護対象、プライバシー設計、脅威と対策
- 定期実行のひな型：
  - systemd：[tabane-collect.service](examples/systemd/tabane-collect.service)、[tabane-collect.timer](examples/systemd/tabane-collect.timer)、[tabane-build.service](examples/systemd/tabane-build.service)、[tabane-build.timer](examples/systemd/tabane-build.timer)、[tabane-watch.service](examples/systemd/tabane-watch.service)、[tabane-watch.timer](examples/systemd/tabane-watch.timer)
  - cron：[crontab.example](examples/cron/crontab.example)
  - launchd：[tabane-collect.plist](examples/launchd/tabane-collect.plist)
  - Windows タスクスケジューラ：[register-tabane-collect.ps1](examples/windows/register-tabane-collect.ps1)

## 関連するツール

複数の環境で利用枠を管理しながら、個々のセッションの内訳も調べたい場合は、[ccusage](https://github.com/ccusage/ccusage) や [tokscale](https://github.com/junhoyeo/tokscale) を併用できます。
これらのツールは tabane より多くの CLI に対応しています。

## 開発

```sh
pnpm install
pnpm check   # 型検査、lint、整形検査、生成済みスキーマの検査、テスト
pnpm build   # dist/tabane.mjs
```

[CONTRIBUTING.md](CONTRIBUTING.md) をご覧ください。

## ライセンス

[MIT](LICENSE)
