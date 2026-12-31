# tabane

**複数の機械で使う AI CLI のトークン使用量を、手持ちの保存先を通して、暗号化した1冊の台帳に束ねる。**

tabane は公開ベータ版（0.7）である。台帳の形式は 1.0 までに変わる可能性がある。変更点は [CHANGELOG.md](CHANGELOG.md) にある。

[English](README.md)

![2台分のダッシュボード：Claude と Codex の残量、作業場所、日別のトークン（架空のデータ）](docs/images/dashboard.ja.png)

<sub>画面は、使い捨ての2台に置いた架空のログから作った。</sub>

tabane（束ね）は、各機械の AI コーディング CLI からトークン使用量と上限の使用率を集める。
集めた値は、小さな暗号化ファイルとして、git リポジトリ、同期フォルダ（Google ドライブ、OneDrive、Dropbox、Syncthing、NAS）、rclone の接続先のいずれかに置く。
ダッシュボードは、全機械のファイルをまとめて1画面に表示する。

- **サーバーを持たない。**
  tabane のサービスもアカウントも無く、保存先は利用者のものを使う。
- **既定で暗号化する。**
  各機械は、ダッシュボードの公開鍵に向けて [age](https://age-encryption.org) で暗号化する。
  保存先の事業者に見えるのは、機械の名前、月、ファイルの大きさだけである。
- **履歴が消えない。**
  Claude Code は古い会話ログを消すが、記録済みの日は台帳に残る。
- **契約した枠を使い切れる。**
  上限の枠ごとに、ペースと、今のペースで使い残しが出るかを示し、90% で警告する。
- **残すデータを最小にする。**
  日付、モデル名、トークン数、費用、上限の使用率を残す。herdr の集計を有効にすると、作業場所の名前を暗号化台帳に追加する。
  プロンプト、ログのパス、ホスト名、アカウント ID は残さない。
  `tabane preview` で台帳に反映する予定の変更を JSON で確認できる。

読み取れる対象は、Claude Code、Codex CLI、Antigravity CLI（agy）、Grok Build CLI、OpenRouter である。
これ以外のツールも、[宣言型の定義](#読み取り対象を足す)かローカルのプラグインで足せる。

| CLI                    | トークン数                                      | 費用                                 | 使用枠の割合                                                              |
| ---------------------- | ----------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------- |
| Claude Code            | 入力、出力、キャッシュの読み取りと書き込み      | 価格表にあるモデルは API 価格で推定  | ステータスラインの5時間枠と週枠                                           |
| Codex CLI              | 入力、出力、キャッシュの読み取りと書き込み      | 取得不可                             | セッションログに記録された枠（5時間枠や週枠など）                         |
| Antigravity CLI（agy） | 入力、出力、キャッシュ読み取りの推定値          | 取得不可                             | Gemini と Claude/GPT（3p）の5時間枠と週枠。ログで上限到達中と分かれば100% |
| Grok Build CLI         | 入力、出力、キャッシュの読み取りと書き込み      | 取得不可                             | 取得不可                                                                  |
| OpenRouter             | activity モードで入力、出力、キャッシュ読み取り | 両モードで OpenRouter が報告する実額 | credits モードで API キーの支出上限に対する割合（上限設定時）             |

CLI の読み取り対象は既定で有効で、各 CLI の標準のログフォルダを読む（Claude Code は `CLAUDE_CONFIG_DIR`、Codex は `CODEX_HOME` に従う）。
無効にするには `sources.<cli>` を `false` に、別のフォルダを読むには `sources.<cli>.dir` を設定する。
[ファイルの場所](docs/OPERATIONS.ja.md#ファイルの場所)を参照。

## 仕組み

```
laptop      ─ tabane collect ─┐
workstation ─ tabane collect ─┼─► data/<機械>/<YYYY-MM>.json.age ─► tabane serve / tabane build
server      ─ tabane collect ─┘   (git, 同期フォルダ, rclone)        (ダッシュボードの鍵で復号)
```

各機械に異なる環境名を割り当てると、機械ごとに台帳の書き込み先が分かれる。
詳しくは [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) と [docs/threat-model.md](docs/threat-model.md) にある。

## インストール

Node.js は 22 系なら 22.13 以上、23 系なら 23.4 以上が必要。24 以降も使える。

```sh
git clone https://github.com/connect24h/tabane.git
cd tabane
pnpm install --frozen-lockfile
pnpm pack --out ./tabane.tgz
npm install -g ./tabane.tgz
tabane --version
```

Gitからビルドするにはpnpm 10とnpmが必要です。
配布アーカイブにはCLIと依存コードが入っており、インストール後は元のチェックアウトの外でも動きます。
収集とダッシュボードはtabaneだけで使えます。
タスク管理や残量に応じたワーカー実行には、[tabane-work](https://github.com/connect24h/tabane-work)を追加できます。

## 使い始める

[保存先を選ぶ手順と3環境の画面例](docs/SETUP.ja.md) · GitHub / Google Drive / OneDrive

### 1. ダッシュボードを見る機械

この例では、参加する全機械に同期される共有フォルダを用意する。

```sh
tabane init --env laptop --storage folder --path ~/synced-folder/tabane --time-zone UTC
```

この機械の鍵、**ダッシュボードの鍵**、設定ファイルができる。
既定の設定ファイルは、Linux と macOS では `~/.config/tabane/config.json`、Windows では `%APPDATA%\tabane\config.json` である。
別のディレクトリに置くには `TABANE_CONFIG_DIR` を指定する。
保存先のフォルダが無く、その親フォルダがあれば、`init` が権限 700 で作る。
ダッシュボードの公開鍵（`age1...`）が表示されるので、ほかの機械の設定に使う。

`--env` には、ホスト名ではなく仮名（「laptop」「work-1」など）を付ける。
環境名は保存先で見える。

### 2. ほかの機械

同じ共有フォルダを指すローカルパスと、ダッシュボードの公開鍵を指定する。
日付の区切りを揃えるため、全機械に同じタイムゾーンを設定する。

```sh
tabane init --env workstation --storage folder --path ~/synced-folder/tabane --dashboard-key age1... --time-zone UTC
```

対話端末では `tabane init` でClaude、Codex、Gemini（`agy`）のアカウント名を入力できる。
スクリプトでは `--account claude=personal --account agy=work-gemini` のように指定する。
同じアカウントを収集する機械では名前をそろえる。
プロファイルを個別に命名する場合は `--source-config` を使う。[初期設定でのアカウント名の登録](docs/OPERATIONS.ja.md#初期設定でアカウント名を登録する)

### 3. 集める

```sh
tabane preview     # 台帳に反映する予定の変更を JSON で表示する
tabane collect     # ログを読み、暗号化した月ファイルを保存する
```

初回は、CLI が残しているログの全期間を読む。
使用履歴を記録した後は、直近14日を数え直す。
`--backfill` を付けると、保持されている全期間のログを読み直す。

`tabane preview` は保存先の同期と月ファイルの書き込みを省く。
OpenRouter の `credits` モードが有効なら、読み取り時に使用額のローカル状態を更新する。

使用量に変化がない機械では、収集に成功してから最終収集時刻を更新するまでの間隔を `collect.heartbeatHours`（既定 `12`、設定範囲は0〜2,160時間）で決める。
決め方は [ハートビート間隔と停止判定の閾値の決め方](docs/OPERATIONS.ja.md#ハートビート間隔と停止判定の閾値の決め方) を参照する。

### 4. 見る

```sh
tabane serve                 # 表示されたローカル URL を開く
tabane build -o report.html  # 1ファイルの HTML
```

初期表示では30日分を作業場所別に集計する。
カードにはアカウントの残量と使用率を示し、同じアカウントの週次枠と5時間枠をまとめる。
カードは CLI で絞り込める。
上限に近い枠、収集の停止、ストレージの問題があれば画面上部に件数を表示する。
グラフの項目にポインターを合わせるか、フォーカスまたはタップすると詳細を確認できる。

| ダッシュボード設定項目        | 既定値     | 内容                                                                                                                                 |
| ----------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `dashboard.lang`              | `"en"`     | 画面と通知の言語（`"en"` または `"ja"`）。日付には設定した `timeZone` を使う。                                                       |
| `dashboard.defaultTheme`      | `"system"` | 初期配色。 `"system"`、`"dark"`、`"light"` から選ぶ。                                                                                |
| `dashboard.links`             | `[]`       | 上部のバーに `{ "label": "...", "href": "/..." }` 形式でリンクを最大6件表示する。相対パスと認証情報を含まない HTTP(S) URL が使える。 |
| `dashboard.identityFile`      | 未設定     | 台帳を復号するダッシュボードの秘密鍵。                                                                                               |
| `dashboard.staleCollectHours` | `26`       | 収集を停止と判定するまでの時間。設定範囲は1〜2,160時間。                                                                             |

CLI ごとに1アカウントなら `sources.claude.account` または `sources.codex.account` に仮名を設定し、複数なら対応する `accounts` を使う。
Claude のステータスラインでは `tabane hook claude-statusline --account <label>` または環境変数 `TABANE_ACCOUNT` で仮名を指定する。
詳しくは[複数アカウントの設定](docs/OPERATIONS.ja.md#claude-と-codex-の複数アカウント)を参照する。

作業場所の表には最終収集時刻と収集元のビルドバージョンを表示する。今日の記録がまだ届いていない環境があれば、概要に注記が付く。公開された作業結果は機械をまたいでプロジェクトごとに表示する。

JavaScript を無効にしていても初期表示を閲覧できる。
画面は外部リソースを読み込まない。

## 定期実行

全機械で `tabane collect` を1時間ごとに実行する。
ダッシュボード機械では、HTML を更新する `tabane build` と通知を送る `tabane watch --once --ledger` を15分ごとに実行する。
WSL 内の AI CLI を対象にする場合は、tabane のインストールと定期実行の設定も WSL 内で行う。
設定手順とひな型は [運用ガイド](docs/OPERATIONS.ja.md) にある。

## 保存先

| 保存先                                                             | 設定                                                                                   | 補足                                                                                                                                                                           |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 同期フォルダ（Google ドライブ、OneDrive、Dropbox、Syncthing、NAS） | `{"type": "folder", "path": "~/synced-folder/tabane"}`                                 | tabane はファイルを書くだけで、転送はデスクトップの同期アプリが行う。tabane はクラウドの認証情報を持たない。                                                                   |
| git（GitHub、GitLab、自前のサーバー）                              | `{"type": "git", "path": "~/tabane-ledger", "branch": "main"}`                         | 非公開のリポジトリと、機械ごとの deploy key を使う。コミットの作者は `tabane-<env>@users.noreply.invalid` になる。                                                             |
| rclone                                                             | `{"type": "rclone", "path": "~/.local/state/tabane/staging", "remote": "dash:tabane"}` | 同期アプリの無いサーバー向け。Tailscale のような閉じたネットワーク越しに、ダッシュボードの機械へ sftp で送る形を勧める。受け側の鍵は、sftp だけ、1つのフォルダだけに制限する。 |

SFTP の受け側で直接ファイルを読む場合は `folder` を使う。クラウドからダウンロードする場合は、ダッシュボード側にも `rclone` と同じ接続先を設定する。

## 目標と警告

払っている分を使い切りつつ、上限に当たらないようにすることを目標にする。

- **定額の枠**（Claude の5時間と週、Codex の枠）：使用率、枠の中でのペース、リセット時の見込み、今のペースで使い残す量を示す。
- **従量課金**（OpenRouter など）：利用者が決めた月の予算に対する使用額を示す。
- `tabane status` は手元の上限使用率をアカウントごとに表示する。
  期限内の枠の新しい観測値が警告の閾値に達すると、終了コード 2 を返す。
  `--ledger` を付けると、同期せずに手元の台帳の当月・前月分を合算する。
- `tabane watch` は既定で15分間隔で点検し、`--once` を付けると1回で終了する。
  各アカウントの枠について、リセット周期ごとに通知先ごとに注意と警告をそれぞれ最大1回送る。
  同じ実行で両方の閾値に初めて達した場合は、警告だけを送る。
  `--ledger` を付けると、共有台帳にある全機械の枠に加え、収集が止まった機械も通知する。

```json
{
  "goals": { "cautionPercent": 70, "warnPercent": 90, "monthlyBudgetUsd": { "openrouter": 30 } },
  "notify": { "desktop": true, "webhookUrlFile": "~/.config/tabane/webhook" }
}
```

`goals.cautionPercent` は `goals.warnPercent` より小さくする。
Webhook の URL は権限 600 のファイルに保存し、設定にはファイルのパスを書く。
Slack Bot には `chat:write` スコープを付け、投稿先のチャンネルへ招待する。

| 目標と通知の設定項目        | 既定値  | 内容                                                                                                                                                  |
| --------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `goals.cautionPercent`      | `70`    | 「注意（caution）」通知を送る上限使用率（%）。                                                                                                        |
| `goals.warnPercent`         | `90`    | 「警告（critical）」通知を送る上限使用率（%）。`tabane status` が終了コード 2 を返す閾値。                                                            |
| `notify.agmsg`              | 未設定  | 使用枠の通知を agmsg に送る。`team`、`from`、`to` を指定し、必要に応じて `sendScript` を指定する。                                                    |
| `notify.herdr`              | 未設定  | 使用枠の通知を herdr に表示する。`true` を指定するか、`bin` に絶対パスを指定する。                                                                    |
| `notify.desktop`            | `false` | デスクトップ通知を送る（macOS は `osascript`、Linux は `notify-send`）。                                                                              |
| `notify.webhookUrlFile`     | 未設定  | HTTPS の Incoming Webhook URL（Slack と Discord 互換）を収めた権限 600 のファイル。                                                                   |
| `notify.slack.botTokenFile` | 未設定  | `chat.postMessage` 用の Slack Bot トークン（`chat:write` 権限）を収めた権限 600 のファイル。                                                          |
| `notify.slack.botTokenEnv`  | 未設定  | `chat.postMessage` 用の Slack Bot トークン（`chat:write` 権限）を入れる環境変数名。                                                                   |
| `notify.slack.channel`      | 未設定  | 投稿先。80文字以内で、`C`、`G`、`D` のいずれかに6文字以上の英大文字または数字が続く ID、または `#` に1文字以上の英小文字、数字、`_`、`-` が続く名前。 |

### herdr の作業場所別の使用量（実験的）

`sources.herdr.enabled` を `true` にすると、Claude と Codex の使用量を herdr の作業場所ごとに日別で集計し、暗号化台帳に記録する。
既定は無効。実行ファイルを指定する場合は、`sources.herdr.bin` に絶対パスを書く。
[設定と保存期間](docs/OPERATIONS.ja.md#herdr-の作業場所別の使用量実験的)を参照。

### ステータスライン

`tabane hook install all` で Claude Code、Antigravity CLI（agy）、Codex のステータスラインを設定する。
3つの CLI とも、既存設定が同じなら書き込みを行わない。置き換えるには `--force` が必要。置き換える前に権限 `0600` のバックアップを設定ファイルと同じ場所に作り、UTC の時刻を含む保存先を表示する。
個別に設定するには `claude`、`agy`、`codex` のいずれかを指定する。
Claude Code と agy には `tabane hook claude-statusline --rich`（agy では `agy-statusline --rich`）を書き込む。Claude Code の設定は、`CLAUDE_CONFIG_DIR` があれば `$CLAUDE_CONFIG_DIR/settings.json` に書く。
`--print` やオプション無しにしたい場合は、書き込まれたコマンドをあとで編集する。
Codex には、`~/.codex/config.toml`（`CODEX_HOME` があれば `$CODEX_HOME/config.toml`）の `tui.status_line` に Codex 組み込みの表示項目を設定する。
Codex の枠はセッションログから読む。
`--dry-run` で設定の変更内容を確認できる。
tabane の実行ファイル名やパスを指定するには `--command <bin>` を使う。既定値は `tabane`。

Claude Code と agy で `--rich` を付けると、コンテキスト、使用量、セッションの統計を2行で表示する。
`NO_COLOR` を設定すると ANSI カラーを無効にできる。
`--print` では枠の使用率だけを表示する。
どちらのオプションも指定しなければ、何も表示せずに残量を保存する。

ステータスラインから台帳に入るのは、枠の使用率とリセット時刻だけ。
表示用の履歴は権限 `0600` のローカルファイルに保存する。

## 読み取り対象を足す

### 宣言型の定義（コードを書かない）

ツールが使用量を書き出す場所と、数値の入った項目を JSON で書く。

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
tabane source test my-tool.json   # 手元のファイルに当てて確かめる
```

確かめたら、設定の `customSources` にファイルを足す。
定義はコードを実行しないので、人と共有しても安全である。
形式は `jsonl`、`json`（配列の場所を `records` で指す）、`csv`（項目名は列の見出し）の3つに対応する。
エディタ向けの JSON Schema は [`schemas/source.schema.json`](schemas/source.schema.json) にある。

### プラグイン

既定のエクスポートが `{ id, read(ctx) }` の ES モジュールを、設定の `plugins` に絶対パスで書く。
プラグインは利用者の権限で動くので、中身を読んで確かめたものだけを入れる。
共有の保存先の中に置かれたプラグインと定義は、tabane が読み込みを拒否する。

### OpenRouter

OpenRouter は設定で有効にする。
次の設定では `credits` モードで有効になる。

```json
{ "sources": { "openrouter": { "mode": "credits" } } }
```

- `credits`（既定）：通常の API キー（`OPENROUTER_API_KEY`）で `GET /api/v1/key` を呼び、日ごとの使用額を記録する。
- `activity`：`GET /api/v1/activity` で、日ごと、モデルごとのトークン数を取る。**管理用キー**（`OPENROUTER_MANAGEMENT_KEY`）が要る。管理用キーはキーの作成と削除までできるので、ダッシュボードの機械だけで使う。

OpenRouter は activity を UTC の日単位で報告する。
`sources.openrouter.activityDay` で、その日を台帳のどの日付に記録するかを選ぶ。
`credits` モードには影響しない。

- `"utc-noon"`（既定）：その日の 12:00 UTC が、台帳のタイムゾーンで属する日付に記録する。UTC-12 から UTC+11 では報告日と同じ日付になり、UTC+12 以東では翌日になる。`Pacific/Auckland` では、12月31日として報告された支出が1月1日に入る。
- `"reported"`：どのタイムゾーンでも、OpenRouter が報告した日付に記録する。

```json
{ "sources": { "openrouter": { "mode": "activity", "activityDay": "reported" } } }
```

できるだけ、最初の `tabane collect` の前に値を決める。
既存の台帳で値を切り替えても、記録済みの分は移動しない。
tabane は、再集計する14日間より前の日を書き換えない。
この期間内でも、再集計でその日の記録が出ない場合と、合計が保存済みの値より小さい場合は、保存済みの OpenRouter の記録を残す。
そのため、旧日付の記録が残ることがある。切り替えの前後では、同じ支出が2つの日付に入ることも、どちらにも入らないこともある。
台帳を共有する機械では、同じ値を使う。

キーを別の環境変数から読むには、`sources.openrouter.keyEnv` にその変数名を書く。
`sources.openrouter.keyFile` には、キーを収めた権限 600 のファイルを指定できる。
このファイルは、環境変数が未設定か空のときだけ読む。

## コマンド

| コマンド                                                                                                                                                                                                               | 内容                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tabane init --env <name> --storage <folder\|git\|rclone> --path <dir> [--remote <name:path>] [--branch <b>] [--dashboard-key <age1...>] [--time-zone <IANA>] [--account <source=label> ...] [--source-config <file>]` | この機械の鍵と設定を作る。`--account` で読み取り対象ごとにアカウント名を1つ付け、`--source-config` で名前付きプロファイルを含む `sources` の JSON を取り込む                                                                                                                               |
| `tabane collect [--backfill] [--no-publish] [--reencrypt] [--json]`                                                                                                                                                    | ログを読み、この機械の月ファイルを書いて送る（宛先の鍵を変えたあとは `--reencrypt` で全月を暗号化し直す）                                                                                                                                                                                  |
| `tabane preview`                                                                                                                                                                                                       | 台帳に反映する予定の変更を JSON で表示する                                                                                                                                                                                                                                                 |
| `tabane status [--ledger] [--json]`                                                                                                                                                                                    | 手元の上限の枠をアカウントごとに表示する。同じ CLI と枠に複数のアカウントがあるときは、テキスト出力で `account 1/2` のように番号を付ける。JSON には `account` と `accounts` が含まれる。警告の閾値に達すると終了コード 2 を、閾値に達していなくても読み取りに失敗した対象があれば 1 を返す |
| `tabane watch [--once] [--ledger] [--interval <minutes>]`                                                                                                                                                              | 注意と警告の閾値で通知する。`--ledger` では全機械の台帳を点検し、収集停止も通知する                                                                                                                                                                                                        |
| `tabane serve [--port <n>]`                                                                                                                                                                                            | 127.0.0.1 でダッシュボードを表示する                                                                                                                                                                                                                                                       |
| `tabane build [-o, --output <file>] [--json]`                                                                                                                                                                          | ダッシュボードを1ファイルの HTML にする。`--json` では出力先と問題点を JSON で表示する                                                                                                                                                                                                     |
| `tabane source test <definition.json> [--days <n>]`                                                                                                                                                                    | 宣言型の定義を試す                                                                                                                                                                                                                                                                         |
| `tabane hook <claude-statusline\|agy-statusline> [--account <label>] [--print\|--rich]`                                                                                                                                | Claude Code または agy の残量を、指定があればアカウント名を付けて保存し、オプションに応じて表示する                                                                                                                                                                                        |
| `tabane hook install <claude\|agy\|codex\|all> [--dry-run] [--force] [--command <bin>]`                                                                                                                                | 指定した CLI のステータスラインを設定する                                                                                                                                                                                                                                                  |
| `tabane doctor`                                                                                                                                                                                                        | 設定、鍵、通知用の秘密ファイル、保存先、読み取り対象を点検する                                                                                                                                                                                                                             |

## プライバシーとセキュリティ

- 通信先は、設定した保存先、有効にした読み取り対象の API、設定した通知先である。
  利用統計は送らない。
- 鍵、設定、出力のファイルは権限 600 で作る。ほかの利用者が読める鍵ファイルと Webhook のファイルは、読み込みを拒否する。
- 暗号化が有効な場合、平文の月ファイルは読み飛ばし、ファイル名を警告に表示する。信頼できる平文の履歴を移行するには、収集前に一時的に `encryption.allowPlaintextMigration` を `true` にし、暗号化できたら設定を削除する。
- ダッシュボードは外部のものを何も読み込まず、保存先から来た値はすべて無害化して表示する。
  ローカルのサーバーは、127.0.0.1 と localhost からの接続のうち、起動時に表示した乱数のトークンを含むものにだけ応える。

tabane が**守らない**もの：

- 共有の保存先に書き込める人は信頼する前提にしている。その人は、どのマシンの名前でも台帳を足したり差し替えたりできる。ダッシュボードを作る時にメモリを使い切らせることもできる（tabane にコードを実行させることはできない）。
- `tabane build` が書き出す HTML は復号済みの平文である。人に見られない場所に置く。

脆弱性の報告方法は [SECURITY.md](SECURITY.md)、脅威と対策の一覧は [docs/threat-model.md](docs/threat-model.md) にある。

## ドキュメント

- [運用ガイド](docs/OPERATIONS.ja.md)（[English](docs/OPERATIONS.md)）：定期実行、機械の追加、認証付き公開、通知設定、更新と切り戻し、トラブルシューティング
- [ダッシュボードの見方](docs/DASHBOARD.ja.md)（[English](docs/DASHBOARD.md)）：各セクションの説明、色とペース目盛り、あえて表示しない項目
- [アーキテクチャ](docs/ARCHITECTURE.md)：層構成、台帳形式、暗号化モデル
- [脅威モデル](docs/threat-model.md)：保護対象、プライバシー設計、脅威と対策
- 定期実行のひな型：
  - systemd：[tabane-collect.service](examples/systemd/tabane-collect.service)、[tabane-collect.timer](examples/systemd/tabane-collect.timer)、[tabane-build.service](examples/systemd/tabane-build.service)、[tabane-build.timer](examples/systemd/tabane-build.timer)、[tabane-watch.service](examples/systemd/tabane-watch.service)、[tabane-watch.timer](examples/systemd/tabane-watch.timer)
  - cron：[crontab.example](examples/cron/crontab.example)
  - launchd：[tabane-collect.plist](examples/launchd/tabane-collect.plist)
  - Windows タスクスケジューラ：[register-tabane-collect.ps1](examples/windows/register-tabane-collect.ps1)

## 関連するツール

[ccusage](https://github.com/ccusage/ccusage) と [tokscale](https://github.com/junhoyeo/tokscale) は、1台の機械の中で、tabane よりはるかに多くの CLI を読める。
tabane は、利用者の保存先を通して複数の機械をまとめること、暗号化、消えない履歴、上限の枠の目標に絞っている。
これらのツールと併用してかまわない。

## 開発

```sh
pnpm install
pnpm check   # 型検査、lint、整形検査、生成済みスキーマの検査、テスト
pnpm build   # dist/tabane.mjs
```

[CONTRIBUTING.md](CONTRIBUTING.md) を参照。

## ライセンス

[MIT](LICENSE)
