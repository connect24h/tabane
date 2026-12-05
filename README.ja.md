# tabane

**複数の機械で使う AI CLI のトークン使用量を、手持ちの保存先を通して、暗号化した1冊の台帳に束ねる。**

[English](README.md)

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
  日付、モデル名、トークン数、費用、上限の使用率だけを残す。
  プロンプト、ファイルのパス、プロジェクト名、ホスト名、アカウント ID は残さない。
  `tabane preview` で、残す中身をそのまま確かめられる。

読み取れる対象は、Claude Code、Codex CLI、Antigravity CLI（agy）、Grok Build CLI、OpenRouter である。
これ以外のツールも、[宣言型の定義](#読み取り対象を足す)かローカルのプラグインで足せる。

## 仕組み

```
laptop      ─ tabane collect ─┐
workstation ─ tabane collect ─┼─► data/<機械>/<YYYY-MM>.json.age ─► tabane serve / tabane build
server      ─ tabane collect ─┘   (git, 同期フォルダ, rclone)        (ダッシュボードの鍵で復号)
```

各機械は自分のフォルダにだけ書くので、機械どうしで書き込みが衝突しない。
詳しくは [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) と [docs/threat-model.md](docs/threat-model.md) にある。

## インストール

Node.js 22.5 以上が要る。

```sh
npm install -g tabane
```

## 使い始める

### 1. ダッシュボードを見る機械

最初に保存先を用意する。
手元に clone した非公開の git リポジトリ、Google ドライブや OneDrive や Dropbox の中のフォルダ、ほかの機械が rclone で送り込むローカルのフォルダのいずれかを使う。

```sh
tabane init --env laptop --storage folder --path ~/GoogleDrive/tabane
```

この機械の鍵、**ダッシュボードの鍵**、設定ファイル `~/.config/tabane/config.json` ができる。
ダッシュボードの公開鍵（`age1...`）が表示されるので、ほかの機械の設定に使う。

`--env` には、ホスト名ではなく仮名（「laptop」「work-1」など）を付ける。
環境名は保存先で見える。

### 2. ほかの機械

```sh
tabane init --env server --storage git --path ~/tabane-ledger --dashboard-key age1...
```

### 3. 集める

```sh
tabane preview     # 残す中身を平文の JSON で表示する（何も書かない）
tabane collect     # ログを読み、暗号化した月ファイルを書き、push か転送をする
```

初回は、CLI が残しているログの全期間を読む。
2回目からは、直近14日を数え直す。

### 4. 見る

```sh
tabane serve                 # http://127.0.0.1:7420/?token=... を表示する（その URL を開く）
tabane build -o report.html  # 1ファイルの HTML
```

| ダッシュボード設定項目        | 既定値 | 内容                                                                               |
| ----------------------------- | ------ | ---------------------------------------------------------------------------------- |
| `dashboard.lang`              | `"en"` | 画面と通知の表示言語（`"en"` または `"ja"`）。日付は台帳の `timeZone` を使う。     |
| `dashboard.identityFile`      | 未設定 | 全機械の月ファイルを復号するダッシュボードの秘密鍵。                               |
| `dashboard.staleCollectHours` | `26`   | 収集が途絶えてからダッシュボードで機械を「停止」とし「問題」欄へ載せるまでの時間。 |

## 毎日動かす

**Linux（systemd のユーザー単位）**

`~/.config/systemd/user/tabane-collect.service`:

```ini
[Unit]
Description=Collect AI CLI token usage with tabane

[Service]
Type=oneshot
ExecStart=/usr/bin/env tabane collect
```

`~/.config/systemd/user/tabane-collect.timer`:

```ini
[Timer]
OnCalendar=*-*-* 23:50:00
Persistent=true

[Install]
WantedBy=timers.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now tabane-collect.timer
loginctl enable-linger "$USER"   # ログインしていない間も動かす
```

**macOS（launchd）**

`ProgramArguments` に `tabane collect`、`StartCalendarInterval` に 23:50 を指定した LaunchAgent を置く。
スリープ中に逃した実行は、復帰したときに動く。

**Windows（タスクスケジューラ）**

```powershell
$action = New-ScheduledTaskAction -Execute "tabane.cmd" -Argument "collect"
$trigger = New-ScheduledTaskTrigger -Daily -At 23:50
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable
Register-ScheduledTask -TaskName "tabane-collect" -Action $action -Trigger $trigger -Settings $settings
```

WSL の中で AI CLI を使っている場合は、tabane も WSL の中に入れて予約する。

## 保存先

| 保存先                                                             | 設定                                                                                   | 補足                                                                                                                                                                           |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 同期フォルダ（Google ドライブ、OneDrive、Dropbox、Syncthing、NAS） | `{"type": "folder", "path": "~/GoogleDrive/tabane"}`                                   | tabane はファイルを書くだけで、転送はデスクトップの同期アプリが行う。tabane はクラウドの認証情報を持たない。                                                                   |
| git（GitHub、GitLab、自前のサーバー）                              | `{"type": "git", "path": "~/tabane-ledger", "branch": "main"}`                         | 非公開のリポジトリと、機械ごとの deploy key を使う。コミットの作者は `tabane-<env>@users.noreply.invalid` になる。                                                             |
| rclone                                                             | `{"type": "rclone", "path": "~/.local/state/tabane/staging", "remote": "dash:tabane"}` | 同期アプリの無いサーバー向け。Tailscale のような閉じたネットワーク越しに、ダッシュボードの機械へ sftp で送る形を勧める。受け側の鍵は、sftp だけ、1つのフォルダだけに制限する。 |

rclone を使う構成では、ダッシュボードの機械は、ほかの機械が送り込むフォルダを `folder` の保存先として指定する。

## 目標と警告

払っている分を使い切りつつ、上限に当たらないようにすることを目標にする。

- **定額の枠**（Claude の5時間と週、Codex の枠）：使用率、枠の中でのペース、リセット時の見込み、今のペースで使い残す量を示す。
- **従量課金**（OpenRouter など）：利用者が決めた月の予算に対する使用額を示す。
- **90% で警告する**（`goals.warnPercent` で変えられる）。
  - `tabane status` は今の枠を表示し、閾値以上なら終了コード 2 を返す。ステータスラインやスクリプトから反応できる。
  - `tabane watch` は15分ごとに確かめ（タイマーから `tabane watch --once` でもよい）、枠の1周期につき1回、デスクトップ通知か Webhook（Slack と Discord の形式）で知らせる。

```json
{
  "goals": { "warnPercent": 90, "monthlyBudgetUsd": { "openrouter": 30 } },
  "notify": { "desktop": true, "webhookUrlFile": "~/.config/tabane/webhook" }
}
```

Webhook の URL は秘密として扱う。
設定ファイルには書かず、権限 600 のファイルに置く。

| 目標と通知の設定項目        | 既定値  | 内容                                                                                         |
| --------------------------- | ------- | -------------------------------------------------------------------------------------------- |
| `goals.cautionPercent`      | `70`    | 「注意（caution）」通知を送る上限使用率（%）。                                               |
| `goals.warnPercent`         | `90`    | 「警告（critical）」通知を送る上限使用率（%）。`tabane status` が終了コード 2 を返す閾値。   |
| `notify.desktop`            | `false` | デスクトップ通知を送る（macOS は `osascript`、Linux は `notify-send`）。                     |
| `notify.webhookUrlFile`     | 未設定  | HTTPS の Incoming Webhook URL（Slack と Discord 互換）を収めた権限 600 のファイル。          |
| `notify.slack.botTokenFile` | 未設定  | `chat.postMessage` 用の Slack Bot トークン（`chat:write` 権限）を収めた権限 600 のファイル。 |
| `notify.slack.botTokenEnv`  | 未設定  | `chat.postMessage` 用の Slack Bot トークン（`chat:write` 権限）を入れる環境変数名。          |
| `notify.slack.channel`      | 未設定  | `chat.postMessage` の投稿先 Slack チャンネル（Bot をチャンネルへ招待しておく）。             |

### Claude Code の上限

Claude Code は、ステータスラインのコマンドに上限の値を渡している。
tabane にその値を残させるには、次のように設定する。

```json
{ "statusLine": { "type": "command", "command": "tabane hook claude-statusline --print" } }
```

残すのは使用率とリセット時刻だけで、ステータスラインの入力のほかの部分（作業フォルダ、セッション ID）は捨てる。
`--print` を付けなければ何も表示しないので、既存のステータスラインのスクリプトにつなげて使える。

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

```json
{ "sources": { "openrouter": { "mode": "credits" } } }
```

- `credits`（既定）：通常の API キー（`OPENROUTER_API_KEY`）で `GET /api/v1/key` を呼び、日ごとの使用額を記録する。
- `activity`：`GET /api/v1/activity` で、日ごと、モデルごとのトークン数を取る。**管理用キー**（`OPENROUTER_MANAGEMENT_KEY`）が要る。管理用キーはキーの作成と削除までできるので、ダッシュボードの機械だけで使う。

## コマンド

| コマンド                                                   | 内容                                                                                                      |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `tabane init`                                              | この機械の鍵と設定を作る                                                                                  |
| `tabane collect [--backfill] [--no-publish] [--reencrypt]` | ログを読み、この機械の月ファイルを書いて送る（宛先の鍵を変えたあとは `--reencrypt` で全月を暗号化し直す） |
| `tabane preview`                                           | `collect` が残す中身を、書き込まずに表示する                                                              |
| `tabane status [--json]`                                   | 今の上限の枠を表示する。警告の閾値以上なら終了コード 2                                                    |
| `tabane watch [--once] [--interval <分>]`                  | 警告の閾値で通知する                                                                                      |
| `tabane serve [--port <番号>]`                             | 127.0.0.1 でダッシュボードを表示する                                                                      |
| `tabane build [-o <ファイル>]`                             | ダッシュボードを1ファイルの HTML にする                                                                   |
| `tabane source test <ファイル>`                            | 宣言型の定義を試す                                                                                        |
| `tabane hook claude-statusline [--print]`                  | ステータスラインから Claude Code の上限を残す                                                             |
| `tabane doctor`                                            | 設定、鍵、保存先、読み取り対象を点検する                                                                  |

## プライバシーとセキュリティ

- 利用者が設定した保存先と API 以外には、何も送らない。利用統計も送らない。
- 鍵、設定、出力のファイルは権限 600 で作る。ほかの利用者が読める鍵ファイルと Webhook のファイルは、読み込みを拒否する。
- ダッシュボードは外部のものを何も読み込まず、保存先から来た値はすべて無害化して表示する。
  ローカルのサーバーは、127.0.0.1 と localhost からの接続のうち、起動時に表示した乱数のトークンを含むものにだけ応える。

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
pnpm check   # 型検査、lint、整形、テスト
pnpm build   # dist/tabane.mjs
```

[CONTRIBUTING.md](CONTRIBUTING.md) を参照。

## ライセンス

[MIT](LICENSE)
