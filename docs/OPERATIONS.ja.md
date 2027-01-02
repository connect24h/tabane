# 運用ガイド

## 推奨スケジュール

各環境で使用量を収集します。
ダッシュボードを表示する環境では、ほかの環境から届いた記録を取り込んで画面を更新し、必要に応じて通知を送ります。

| 役割             | コマンド                       | 間隔  | 目的                                                                     |
| ---------------- | ------------------------------ | ----- | ------------------------------------------------------------------------ |
| すべての環境     | `tabane collect`               | 1時間 | 手元の CLI ログを読み、この環境の月ファイルを更新して送る                |
| ダッシュボード側 | `tabane build -o <出力先>`     | 15分  | すべての環境のファイルを取り込み、静的 HTML を生成する                   |
| ダッシュボード側 | `tabane watch --once --ledger` | 15分  | 全アカウントの枠と月の予算を点検し、使用率の閾値到達や収集停止を通知する |

そのまま編集して使える定期実行のひな型を [examples/systemd/tabane-collect.service](../examples/systemd/tabane-collect.service)、[examples/cron/crontab.example](../examples/cron/crontab.example)、[examples/launchd/tabane-collect.plist](../examples/launchd/tabane-collect.plist)、[examples/windows/register-tabane-collect.ps1](../examples/windows/register-tabane-collect.ps1) に置いています。

### `collect` と `build` を別スケジュールにする理由

`tabane collect` と `tabane build` では、処理の対象と副作用が異なります。

- `tabane collect` は手元の AI CLI ログを読み、直近14日分をこの環境の暗号化月ファイルへ反映して保存先へ送ります（git なら commit と push、rclone なら転送）。
- `tabane build` は保存先からすべての環境の月ファイルを同期し、ダッシュボードの鍵で復号して1ファイルの HTML を出力します。

収集を1時間ごと、画面の更新を15分ごとにすると、手元のログを読み直す回数を増やさずに、ほかの環境の更新を15分間隔で確認できます。

再集計の対象期間内で、ある日のログの一部が消えたあと、同じ日の新たな使用量でそのソースの合計が記録済みの値以上になると、`collect` は記録を置き換え、消えたログの分だけ少なく集計します。
台帳には日別の合計を保存しているため、このケースを見分けるにはログファイル単位の記録が必要になります。

### 収集のタイムゾーンを変更した場合

既存の `env` では、月をまたいでも同じログが同じ日に入るように、`collect` はタイムゾーンが記録された最新の月ファイルの設定を使い続けます。
設定の `timeZone` と異なる場合、実行ごとに警告を1件表示します。
`collect --json` では `problems` に表示します。
タイムゾーンの記録がない `env` では設定値を使います。

### 使用量に変化がない環境でのハートビート

`tabane collect` は当月ファイルを書き込むたびに、最終収集時刻 `lastCollectedAt` を記録します。
使用量に変化がない場合も、当月ファイルがまだないか、最終収集から `collect.heartbeatHours` を超えていれば、当月ファイルに収集処理の稼働を示す**ハートビート**を記録します。
既定値は12時間で、0〜2,160時間を指定できます。
`0` を指定すると、収集に成功するたびに記録します。
`lastCollectedAt` がない旧形式の当月ファイルでは、`updatedAt` を基準に書き込み時期を判断します。

一部のソースが失敗しても、ほかのソースを1つでも読めれば収集は成功として扱い、ハートビートを記録できます。
有効なソースが1つもない場合も、設定したソースをすべて読み込めていれば記録します。
読めたソースが1つもない場合（有効なソースがすべて失敗した場合と、設定したソースを読み込めず、読めるソースが残らない場合）は、使用量に変化がない時のハートビートを記録しません。
この抑止が働くのは、その実行で当月ファイルにほかの書き込み予定がない場合に限ります。
`--reencrypt` や平文ファイルの暗号化移行などで当月ファイルを書き換える実行では、ソースがすべて失敗していても `lastCollectedAt` を更新します。

ダッシュボードは、最新のハートビートから `dashboard.staleCollectHours` を超えた環境を停止と判定します。
既定値は26時間で、1〜2,160時間を指定できます。
ある環境のどの月ファイルにもハートビートがない場合は、最新の `updatedAt` を使います。
表示位置と文言は[ダッシュボードの見方](DASHBOARD.ja.md#問題)を参照します。

#### ハートビート間隔と停止判定の閾値の決め方

`collect.heartbeatHours` は各環境の設定から、`dashboard.staleCollectHours` はダッシュボード側の設定から読みます。
使用量が変わらない間は、収集が正常に続いていても最終収集時刻が更新されないことがあります。
停止を判定する閾値には、次の3つの時間の合計よりも大きな値を指定してください。

1. **ハートビート間隔**：収集元の環境の `collect.heartbeatHours`。
2. **収集周期**：`tabane collect` の実行間隔1回分。
   指定した時間が経過した後、最初の収集時にハートビートを記録するためです。
3. **同期遅延**：保存先の同期にかかる時間と、ダッシュボード側の `tabane build` または `tabane watch --once --ledger` の実行間隔1回分。

`dashboard.staleCollectHours` はこの合計より大きくします。
実行が1回遅れたり抜けたりしても通知が出ないよう、収集周期1回分以上の余裕を加えます。

```text
dashboard.staleCollectHours > collect.heartbeatHours + 収集周期 + 同期遅延 + 余裕
```

同期遅延を15分、余裕を収集周期1回分とした場合の例を示します。

- `collect.heartbeatHours: 12`（既定）、収集が1時間ごと：12 + 1 + 0.25 + 1 = 14.25 なので、15時間以上にします。
  既定の26時間なら、さらに長い中断も許容します。
- `collect.heartbeatHours: 1`、収集が1時間ごと：1 + 1 + 0.25 + 1 = 3.25 なので、4時間以上にします。
- `collect.heartbeatHours: 0`、収集が1時間ごと：0 + 1 + 0.25 + 1 = 2.25 なので、3時間以上にします。
- `collect.heartbeatHours: 0`、収集が15分ごと：0 + 0.25 + 0.25 + 0.25 = 0.75 なので、下限の1時間を指定できます。

既定の12時間のままでは、閾値を約14時間より短くすると、収集に成功している使用量に変化がない環境も停止と判定されます。
閾値を短くする場合は、先に収集するすべての環境で `collect.heartbeatHours` を短くします。
ハートビートを記録するたびに当月ファイルを書き換え、git 保存先では commit と push が1回増えるため、間隔を短くすると使用量に変化がない環境からの書き込みが増えます。

### 実行が重なった場合

同じファイルへ同時に書き込む可能性がある処理は、ロックファイルを使って1つずつ順に実行します。

- **git 保存先**：clone 内の `.git/tabane.lock` で処理を排他します。
- **フォルダ保存先と rclone 保存先**：台帳へ書き込む `tabane collect` は、同期と台帳の読み取りを始める前から、書き込みと送信が終わるまでロックを保持します。
  ダッシュボード用の rclone のダウンロード（`tabane build`、`tabane serve` の起動時の同期、`tabane watch --ledger`）と作業結果の送信も、同じロックを使います。
- **通知状態**：`tabane watch` は、通知を送って `watch-state.json` を更新する間、状態ディレクトリの `watch-state.json.lock` を使います。
  点検が重なっても、同じ通知を二重に送りません。

フォルダ保存先と rclone 保存先のロックは、同じ環境内の保存先ディレクトリ（`storage.path`）を対象とします。
同じディレクトリを指す別々のパスは、1つのロックを共有します。
同じフォルダを同期している場合や同じ rclone のリモートを使う場合でも、ほかの環境からの同時書き込みは防げません。

フォルダ保存先と rclone 保存先では、次の2か所のロックファイルを使います。
どちらのファイル名も、保存先ディレクトリのデバイス番号と inode 番号から決まります。

1. 状態ディレクトリ（既定は Linux と macOS では `~/.local/state/tabane`、Windows では `%LOCALAPPDATA%\tabane`）の `storage-locks`。
   手動実行と定期実行、保存先ディレクトリを共有するコンテナでは、同じ状態ディレクトリを使います。
2. 旧版が使う一時的な場所。
   旧版の実行も待たせるために使います。
   POSIX 環境では `/tmp/tabane-locks-<uid>`、Windows のようにユーザー ID を取得できない環境では OS の一時ディレクトリにある `tabane-locks` です。
   POSIX 環境では、このパスが存在していても、利用者本人が所有する非公開のディレクトリでなければ、2つ目のロックを省きます。

それぞれのロックが空くまで最長10分待ち、空かなければタイムアウトのエラーで失敗します。

既存のロックを引き継ぐのは、作成から30分を超え、かつ所有者がもう存在しない場合に限ります。
記録された PID のプロセスが終了している場合、または作成時刻がホストの推定起動時刻より1分を超えて前の場合に、所有者が存在しないとみなします。
時計の補正による誤判定を避けるため、起動時刻の判定に1分の余裕を設けています。
ホストの再起動後に別のプロセスが同じ PID を使っていても、再起動前のロックを回収できます。
コンテナだけを再起動した場合は、PID の再利用でロックが残ることがあります。

待ち時間は引き継ぎに必要な経過時間より短いため、異常終了の直後に始めた実行は、元のプロセスが終了していてもタイムアウトすることがあります。
ロックの作成から30分を超えれば、以降の実行がロックを引き継げます。

### 変更が画面に反映されるまでの時間

AI CLI を使ってから画面に使用量が反映されるまでには、収集、同期、画面の更新にかかる時間を見込んでください。

1. **収集**：1時間ごとの `tabane collect` が動くまで最大1時間（手動で `tabane collect` を実行すれば即時）。
2. **保存先の同期**：git の push や rclone の転送はほぼ即時、同期フォルダ（Google Drive、OneDrive、Dropbox、Syncthing）は同期アプリの同期間隔による数秒から数分。
3. **描画**：ダッシュボード側の `tabane build` が動くまで最大15分。
   `tabane build` は描画前に git や rclone から最新を取り込みます。

`tabane build` の代わりに `tabane serve` を使う場合、`tabane serve` は起動時に1回だけ保存先を同期し、以降はブラウザーを再読み込みするたびにローカルのファイルを読み直します。
同期フォルダ構成なら再読み込みだけで反映されますが、git や rclone 構成では手元へ取り込み直すか `tabane serve` を再起動する必要があります。

### 作業結果を台帳に送る

`tabane-work` を動かす環境ごとに、定期実行ジョブの `tabane collect` の直後などに次のコマンドを実行します。

```sh
tabane-work results --json | tabane work-results publish
```

事前に tabane の暗号化を有効にしてください。
タスク名を共有したくない場合は `tabane-work results --json --counts-only` を使います。
プロジェクト ID はどちらの形式にも含まれます。
コマンドは月ファイルと同じ受信者向けに結果を暗号化し、共有台帳の `work/<env>.json.age` を置き換えます。
保存済みの JSON を使う場合は `--file <path>` を指定します。
ダッシュボードは環境ごとの最新結果をプロジェクト単位でまとめます。
各環境の集計期間を示し、生成から26時間を超えた結果には「古い」と表示します。

## ほかの環境を追加する

新しい環境には、ダッシュボードの公開鍵（`age1...`）を渡します。
公開鍵はダッシュボード側で `tabane init` を実行したときに表示され、`dashboard.key` のコメント行やダッシュボード側の `config.json` にある `encryption.recipients` からも確認できます。

1. 新しい環境に Node.js 22.13 以降の 22 系、または 23.4 以降を用意し、[Git からのインストール手順](../README.ja.md#インストール)に従います。

2. 共有の保存先を用意します。
   - **git**：非公開の台帳リポジトリを clone し、この環境用の deploy key（または SSH 鍵）を設定します。
     `tabane init` はこのディレクトリを作りません。
   - **folder**：同期フォルダがこの環境に同期されていることを確認します。
     同期フォルダの中の tabane 用フォルダがなければ、`tabane init` が権限 700 で作ります。
     同期フォルダそのものは作りません。
   - **rclone**：rclone の接続先を設定します（閉じたネットワーク越しに1フォルダへ制限した SFTP 接続を勧めます）。
     手元の一時保存用ディレクトリは `tabane init` が作ります。

   tabane は git と rclone に、動作に要る環境変数だけを渡します。
   渡すのは `PATH`、`HOME`、利用者とロケール（`USER`、`LOGNAME`、`LANG`、`LC_*`、`TZ`）、一時フォルダと XDG のフォルダ、ssh エージェントとパスワード入力の補助（`SSH_AUTH_SOCK`、`SSH_ASKPASS`、`GIT_SSH`、`GIT_SSH_COMMAND`、`GIT_ASKPASS`、`GIT_TERMINAL_PROMPT`）、git 設定の場所と項目（`GIT_CONFIG_GLOBAL`、`GIT_CONFIG_SYSTEM`、`GIT_CONFIG_NOSYSTEM`、`GIT_CONFIG_COUNT`、`GIT_CONFIG_KEY_<n>`、`GIT_CONFIG_VALUE_<n>`）、`RCLONE_*`、プロキシと CA 証明書の設定、Windows のシステム変数です。
   API キーや、認証ヘルパーが読む `GH_TOKEN` などの他の変数は渡しません。
   認証には ssh 鍵、認証ヘルパー自身の保存先、`RCLONE_*` の環境変数、rclone の設定ファイルを使います。

3. `--env` に仮名、`--dashboard-key` にダッシュボードの公開鍵を指定して初期化します。

   ```sh
   tabane init --env workstation --storage git --path ~/tabane-ledger --dashboard-key age1... --time-zone UTC
   ```

   `--env` には実ホスト名ではなく仮名（「laptop」「workstation」「server-1」など）を使います。
   環境名は保存先のフォルダ名として見えるためです。
   同じ台帳を共有する環境では、日付の区切りがずれないよう `--time-zone` に同じ IANA タイムゾーンを指定します。

4. 設定、鍵の権限、保存先、読み取り対象を点検します。

   ```sh
   tabane doctor
   tabane preview
   ```

5. 初回の収集を実行します。
   履歴がまだない環境では、初回のみ各 CLI が保持している全期間のログを読み込みます。

   ```sh
   tabane collect
   ```

6. Claude Code を使う環境で利用枠を記録したい場合は、Claude Code の設定へステータスラインのフックを足します。

   ```json
   { "statusLine": { "type": "command", "command": "tabane hook claude-statusline --print" } }
   ```

7. `examples/` のひな型を使って、1時間ごとの `tabane collect` を定期実行へ登録します。

## 初期設定でアカウント名を登録する

CLI ごとにログイン中のアカウントを確認して仮名を決めます。
同じアカウントを複数の環境で使うときは、仮名をそろえます。
対話端末で `tabane init` を実行すると、Claude、Codex、Gemini（`agy`）の名前を入力できます。
使わない CLI は Enter で飛ばせます。
スクリプトやほかの CLI には、収集元ごとに `--account <source=label>` を指定します。

```sh
tabane init --env workstation --storage folder --path ~/ledger \
  --account claude=personal --account codex=personal --account agy=work-gemini
tabane status --json
tabane collect
```

`status` で、その環境が観測した枠とアカウント名を確認できます。
初回収集から仮名が暗号化台帳に入り、ダッシュボードに反映されます。
名前が付いていない枠がある場合は収集時に警告が出ます。

## Claude と Codex の複数アカウント

1つの環境で CLI ごとに1アカウントを収集する場合は、`sources.claude.account` または `sources.codex.account` に仮名を設定します。
複数アカウントを収集する場合は、`account` の代わりに `accounts` を設定します。
各項目に異なる `name` を付け、`dir` にそれぞれの Claude の projects ディレクトリまたは Codex の sessions ディレクトリを指定します。

```json
{
  "sources": {
    "claude": {
      "accounts": [
        { "name": "primary", "dir": "~/profiles/primary/projects" },
        { "name": "secondary", "dir": "~/profiles/secondary/projects" }
      ]
    },
    "codex": {
      "accounts": [
        { "name": "primary", "dir": "~/profiles/primary/sessions" },
        { "name": "secondary", "dir": "~/profiles/secondary/sessions" }
      ]
    }
  }
}
```

Claude のステータスラインでは `tabane hook claude-statusline --account primary` のように、設定に対応する仮名を指定します。
プロファイルの環境変数 `TABANE_ACCOUNT` でも設定できます。
両方を指定した場合はフラグが優先されます。
Claude のプロファイルでは `snapshot` に専用のスナップショットを指定することもできます。
同じ CLI アカウントを複数の環境で収集するときは、同じ仮名を使います。

初期セットアップでプロファイルを登録するには、例の `sources` の中身を `sources.json` に保存し、`tabane init` に `--source-config sources.json` を付けます。
収集元の環境で `tabane status --json` を実行し、プロファイルごとの名前を確認します。

### Gemini の複数プロファイル

Gemini の複数アカウントは、同じ `sources.json` の `agy.accounts` に定義します。
各プロファイルに `name` を付け、専用の Antigravity ディレクトリを `dir` に、専用の残量スナップショットを `snapshot` に指定できます。
`agy.accounts` を使う場合は、各プロファイルにパスを設定します。
親の `agy.dir` と `agy.snapshot` は併用できません。
ステータスラインの保存先を共有する場合は、プロファイルごとに `tabane hook agy-statusline --account <name>` で名前を記録します。
共有のログやスナップショットに名前がない場合は、プロファイルを特定できません。

## ファイルの場所

### 設定と状態ファイル

| ファイル                                                            | Linux と macOS                                                                      | Windows                 | 指定する環境変数    |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------- | ------------------- |
| `config.json`、`machine.key`、`dashboard.key`                       | `~/.config/tabane`（`XDG_CONFIG_HOME` が絶対パスなら `$XDG_CONFIG_HOME/tabane`）    | `%APPDATA%\tabane`      | `TABANE_CONFIG_DIR` |
| ステータスラインの保存データ、通知の記録、OpenRouter の使用額の履歴 | `~/.local/state/tabane`（`XDG_STATE_HOME` が絶対パスなら `$XDG_STATE_HOME/tabane`） | `%LOCALAPPDATA%\tabane` | `TABANE_STATE_DIR`  |

`TABANE_CONFIG_DIR` と `TABANE_STATE_DIR` には、絶対パスか `~/` で始まるパスを指定します。
これらを設定する場合は、定期実行の環境（systemd のユニット、launchd のジョブ、タスクスケジューラ）にも同じ値を設定します。
設定しないと、定期実行が別の設定ファイルを読みます。

### 読み取り対象のログ

| 読み取り対象           | 既定のフォルダ                                                                                                           | 設定キー         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| Claude Code            | `CLAUDE_CONFIG_DIR` があれば `$CLAUDE_CONFIG_DIR/projects`、なければ `~/.config/claude/projects` と `~/.claude/projects` | `sources.claude` |
| Codex CLI              | `CODEX_HOME` があれば `$CODEX_HOME/sessions`、なければ `~/.codex/sessions`                                               | `sources.codex`  |
| Antigravity CLI（agy） | `~/.gemini/antigravity-cli`                                                                                              | `sources.agy`    |
| Grok Build CLI         | `~/.grok/sessions`                                                                                                       | `sources.grok`   |

この4つの読み取り対象は既定で有効です。
読み取らない対象は `false`（または `{ "enabled": false }`）にし、別のフォルダを読むには `dir` を指定します。
`dir` を指定すると、環境変数による指定も含めて既定のフォルダを置き換えます。
Codex のフォルダ名が `sessions` の場合は、隣にある `archived_sessions` フォルダも読みます。
tabane は `CLAUDE_CONFIG_DIR` と `CODEX_HOME` を自分の環境変数から読むので、定期実行にも同じ環境変数が必要です。
`dir` を設定すれば、定期実行の環境変数に頼らずに済みます。
OpenRouter と herdr の作業場所別の使用量は、有効にするまで読み取りません。

```json
{ "sources": { "grok": false, "codex": { "dir": "~/work/codex-home/sessions" } } }
```

## 認証付きでダッシュボード HTML を公開する

周辺のページに配色を合わせる場合は、`dashboard.defaultTheme` に `"dark"` または `"light"` を指定できます。
既定値は `"system"` です。
関連ページへの導線は `dashboard.links` に `[{ "label": "概要", "href": "/overview" }]` のように最大6件指定します。
初期表示ではすべてのアカウントを表示し、上限に近い枠や収集の停止、ストレージの問題があれば画面上部に件数を表示します。

`tabane build -o <出力先>` が生成する HTML は外部通信を一切行わない1ファイル構成です。
別の端末から閲覧する場合は、HTTPS と認証を備えた Web サーバーで静的配信し、ブラウザーやプロキシへ古い画面が残らないよう `Cache-Control: no-store` を返します。

### ファイル権限の扱い

`tabane build` は、出力ファイルを権限 `600`（所有者のみ読み書き可）で原子的に書き出します。
tabane は一般ユーザーで実行してください。
`root` での実行は避け、設定フォルダや鍵のアクセス権限は変更しないでください。

そこで、`tabane build` の出力先は自分専用のパス（権限 `600` のまま）に保ち、Web サーバーの公開ディレクトリへは `install` コマンドで複製します。

```sh
tabane build -o /path/to/private/tabane-report.html
install -m 640 -g web-group /path/to/private/tabane-report.html /path/to/web-root/index.html
```

- `/path/to/private/tabane-report.html` は権限 `600` のまま維持します。
- `web-group` は利用する Web サーバーのグループ（`nginx`、`apache`、`caddy` など）に置き換え、`tabane build` を実行する利用者がそのグループへ所属するか `/path/to/web-root` を所有するようにしておきます。
  グループ指定が難しい場合は、公開ディレクトリ側のアクセスを Web サーバーに絞ったうえで `-m 644` を使います。
- [examples/systemd/tabane-build.service](../examples/systemd/tabane-build.service) に、この `install` 手順をコメント付きの `ExecStartPost` として載せています。

Basic 認証は毎回のリクエストに認証情報を載せるため、必ず HTTPS 上か VPN のような暗号化された閉域網の中で使います。

### Apache

Web ルートの外にパスワードファイル（例：`/path/to/private/apache.htpasswd`、`htpasswd -cB` で作成）を置きます。

```apache
<VirtualHost *:443>
    ServerName dashboard.example.invalid
    DocumentRoot /path/to/web-root

    # ここに TLS 証明書の設定（SSLEngine on、SSLCertificateFile、SSLCertificateKeyFile）を書く

    <Directory /path/to/web-root>
        Options -Indexes
        AllowOverride None
        AuthType Basic
        AuthName "tabane"
        AuthUserFile /path/to/private/apache.htpasswd
        Require valid-user
        Header always set Cache-Control "no-store"
    </Directory>
</VirtualHost>
```

`mod_headers` が無効な場合は `a2enmod headers` で有効にします。

### nginx

Web ルートの外にパスワードファイル（例：`/path/to/private/nginx.htpasswd`、`htpasswd -cB` で作成）を置きます。

```nginx
server {
    listen 443 ssl;
    server_name dashboard.example.invalid;

    # ここに ssl_certificate と ssl_certificate_key を書く

    root /path/to/web-root;
    index index.html;

    location / {
        auth_basic "tabane";
        auth_basic_user_file /path/to/private/nginx.htpasswd;
        add_header Cache-Control "no-store" always;
        try_files $uri $uri/ =404;
    }
}
```

### Caddy

`caddy hash-password` で bcrypt ハッシュを生成します。
`example-viewer` と `<bcrypt-hash>` を、使うアカウント名と生成したハッシュに置き換えます。

```caddyfile
dashboard.example.invalid {
    root * /path/to/web-root
    basic_auth {
        example-viewer <bcrypt-hash>
    }
    header Cache-Control "no-store"
    file_server
}
```

## 通知の設定

`tabane watch` は利用枠を監視し、2段階の閾値で通知を送ります。

- **注意（caution）**：`goals.cautionPercent`（既定は `70`）に達したときに送ります。
- **警告（critical）**：`goals.warnPercent`（既定は `90`）に達したときに送ります。

`goals.cautionPercent` は `goals.warnPercent` より小さくします。
各アカウントの枠について、リセット周期ごとに通知先ごとに注意と警告をそれぞれ最大1回送ります。
同じ実行で両方の閾値に初めて達した場合は、警告だけを送ります。
通知の対象は、新しい有効な使用率がある枠です。
リセット時刻が不明な枠では、設定した `timeZone` での観測日を周期の識別に使います。

成功した通知は、状態ディレクトリの `watch-state.json` に記録します。
停止の通知には、通知した観測の時刻も `observed` に残します。
それより前に始まって遅れて終わった観測では、通知の記録を消しません。
既定のディレクトリは Linux と macOS では `~/.local/state/tabane`、Windows では `%LOCALAPPDATA%\tabane` です。
Linux と macOS で `XDG_STATE_HOME` に絶対パスを指定すると、その配下の `tabane` を使います。
`TABANE_STATE_DIR` で状態ディレクトリ全体を指定できます。
通知文の言語は `dashboard.lang`（`"en"` または `"ja"`）に従います。

### 台帳と手元の枠の点検

- **`tabane watch --ledger`** は共有の保存先を同期し、すべての環境の月ファイルを読みます。
  暗号化した台帳では `dashboard.identityFile` の鍵を使い、推定した共有アカウントごとに利用枠を点検します。
  `dashboard.staleCollectHours` を超えて収集が途絶えた環境は、停止ごとに1回通知します。
  収集が再開した後に再び停止すると、改めて通知します。
  `goals.monthlyBudgetUsd` に設定した読み取り対象は、すべての環境の支出の合計が予算の `goals.warnPercent` に達すると警告を送ります。
  この警告は、通知先ごとに暦月（設定した `timeZone` で数える）あたり1回だけ送ります。
  予算には注意の通知がありません。
  支出がいったん閾値を下回って再び達しても、同じ月には再送しません。
  通常はダッシュボード側で `tabane watch --once --ledger` を15分ごとに実行します。
- **`tabane watch`** は、この環境の CLI が報告した枠をアカウントごとに点検します。
  1つの環境で運用する場合や、手元の端末でデスクトップ通知を受け取る場合に使います。
  月の予算は点検しません。

`--once` を付けない場合、`tabane watch` は常駐します。
同期先に届かない、ロックの待ち時間が切れたなど、保存先に関する失敗で点検が失敗した場合は、エラーと警告を標準エラー出力に表示し、通常の間隔を空けて次の点検を行います。
それ以外のエラーと、起動時の設定やオプションの不備では、終了コード1で終了します。
`--once` を付けた場合は、点検が失敗すると必ず終了コード1で終了するため、スケジューラ側で失敗を検知できます。

`--once` を付けた場合は、Webhook の URL や Slack のトークンの失効などで1件でも通知を送れなかったときも、終了コード1で終了します。
ほかの通知先に届いていても同じです。
失敗の内容は、標準エラー出力に `Warning:` の行で表示します。
送れなかった通知は送信済みとして記録しないため、次回の実行で、失敗した通知先にだけ再送します。
読み取り対象や台帳ファイルの読み取りに関する警告だけでは、終了コードは変わりません。
`--once` を付けない場合は、通知の送信に失敗しても同じ警告を表示して常駐を続けます。

### Incoming Webhook（Slack と Discord）

1. HTTPS の Webhook URL を、共有の保存先の外に用意した権限 `600` の専用ファイルへ保存します。

   ```sh
   umask 077
   touch ~/.config/tabane/webhook
   chmod 600 ~/.config/tabane/webhook
   ```

   ローカルのエディタで、そのファイルに URL を1行で保存します。

2. `~/.config/tabane/config.json` の `notify.webhookUrlFile` にそのファイルを指定します。

   ```json
   {
     "goals": { "cautionPercent": 70, "warnPercent": 90 },
     "notify": {
       "webhookUrlFile": "~/.config/tabane/webhook"
     }
   }
   ```

送信本文は `text`（Slack 互換）と `content`（Discord 互換）の両方を含む JSON になります。
POSIX 環境では、グループや他者が読める権限のファイルは読み込みを拒否します。

### Slack Bot（`chat.postMessage`）

Incoming Webhook の代わりに Slack アプリの Bot トークンを使う構成にも対応します。

1. Slack アプリの設定で Bot Token Scope に **`chat:write`** を追加し、ワークスペースへインストールします。
2. 通知先のチャンネルへ Bot を招待します。
   `notify.slack.channel` には、`C`、`G`、`D` のいずれかに英大文字または数字が6文字以上続く ID か、`#` に英小文字、数字、`_`、`-` が1文字以上続く名前を指定します。
   どちらも80文字以内とします。
3. Bot トークンを権限 `600` のファイルか環境変数で渡します。

   - **ファイル指定（`notify.slack.botTokenFile`）**：

     ```sh
     umask 077
     touch ~/.config/tabane/slack-bot-token
     chmod 600 ~/.config/tabane/slack-bot-token
     ```

     ローカルのエディタで、そのファイルに Bot トークンを1行で保存します。

     ```json
     {
       "notify": {
         "slack": {
           "botTokenFile": "~/.config/tabane/slack-bot-token",
           "channel": "CEXAMPLE01"
         }
       }
     }
     ```

   - **環境変数指定（`notify.slack.botTokenEnv`）**：

     ```json
     {
       "notify": {
         "slack": {
           "botTokenEnv": "TABANE_SLACK_BOT_TOKEN",
           "channel": "CEXAMPLE01"
         }
       }
     }
     ```

     `botTokenEnv` に指定した名前の環境変数を、サービスマネージャーの権限 `600` の環境ファイル経由で渡します。
     `botTokenEnv` と `botTokenFile` は、どちらか一方を設定します。

### デスクトップ通知

`config.json` の `notify` で `"desktop": true` を指定します。

```json
{
  "notify": { "desktop": true }
}
```

- **macOS**：`osascript` の `display notification` を使います。
- **Linux**：`notify-send` を使います（通知デーモンと `DBUS_SESSION_BUS_ADDRESS` などのセッションバスが必要です）。
- **Windows**：デスクトップ通知には対応していないため、Webhook か Slack Bot を使います。

### agmsg への通知

`config.json` に `"notify": { "agmsg": { "team": "team-a", "from": "tabane", "to": "worker-1" } }` を設定します。
各名前は半角英数字で始め、半角英数字、ピリオド、アンダースコア、ハイフンを使って64文字以内で指定します。
設定を省くと無効になります。

tabane は Bash で agmsg の送信スクリプトを実行し、利用枠の通知を送ります。
既定のスクリプトは `~/.agents/skills/agmsg/scripts/send.sh` です。
別の場所にあるスクリプトを使うには、`notify.agmsg.sendScript` に絶対パスか `~/` で始まるパスを指定します。
収集停止の通知は従来の経路で送ります。

### herdr への通知

`config.json` に `"notify": { "herdr": true }` を設定すると、herdr に利用枠の通知が表示され、リクエスト音が鳴ります。
既定ではコマンドの検索パスから `herdr` を探します。
別の実行ファイルを使うには、`notify.herdr` をオブジェクトにして `bin` に絶対パスを指定します。
収集停止の通知は従来の経路で送ります。
設定を省くと無効になります。

## herdr の作業場所別の使用量（実験的）

台帳の暗号化を有効にした収集元で、`config.json` の `sources` に次の設定を追加します。

```json
{ "herdr": { "enabled": true } }
```

tabane はコマンドの検索パスから `herdr` を探します。
別の実行ファイルを使う場合は、`bin` に絶対パスを指定します。
`collect` と Claude や Antigravity のステータスラインフックは、`herdr api snapshot` を1秒のタイムアウトで実行します。
取得に失敗した場合は、保存済みの対応表を使います。
権限 600 のローカル状態ファイル `herdr-workspaces.json` は、最終観測から90日以内の対応を最大5,000件保持します。
このファイルは台帳の同期対象外です。

セッション ID を照合できた Claude と Codex のログを作業場所ごとに集計します。
通常の合計にはすべてのログを含めます。
再集計では、そのセッションについて最後に観測した作業場所の名前を使います。
名前から制御文字と UUID を除き、50文字まで記録します。
ダッシュボードでは同じ名前を合算します。
作業場所別の集計は暗号化した月ファイルに保存します。
`tabane preview` と平文の月ファイルでは、この項目を省きます。

## 更新と切り戻し

### 更新手順

1. [インストール手順](../README.ja.md#インストール)に沿って更新する Git リビジョンをビルドし、各環境にそのアーカイブを入れます。

   ```sh
   npm install -g ./tabane.tgz
   ```

2. 設定とローカルの読み取り対象を点検します。

   ```sh
   tabane doctor
   tabane preview
   ```

3. 収集を実行し、ダッシュボード側で HTML を作り直します。

   ```sh
   tabane collect
   tabane build -o /path/to/private/tabane-report.html
   ```

台帳ファイルはバージョン付きの JSON スキーマ（`version: 1`）で保存されるため、更新しても既存履歴はそのまま残ります。

### 切り戻し手順

1. 動作を確認済みの Git リビジョンから作ったアーカイブを入れ直します。

   ```sh
   npm install -g ./tabane-previous.tgz
   ```

2. `tabane doctor` を実行します。
   `config.json` は厳格なスキーマ検証を行うため、新しいバージョンで追加した未対応の設定キーが残っている場合は取り除きます。
3. `tabane collect` と `tabane build` を再実行します。
   git 保存先を使っている場合、過去の月ファイルの状態はリポジトリの commit 履歴にも残っています。

## トラブルシューティング

### まず `tabane doctor` を実行する

```sh
tabane doctor
```

`tabane doctor` は次の5項目を順に検査し、`ok`、`warn`、`fail` のいずれかを表示します。

1. **設定**：`config.json` を読み込み、スキーマ違反がないか確認します。
2. **鍵**：`encryption.identityFile` と（設定されていれば）`dashboard.identityFile` が通常ファイルであり、POSIX 環境では所有者以外の権限が付いていないか（`chmod 600` または `400`）確認します。
3. **通知用の秘密ファイル**：`notify.webhookUrlFile` または `notify.slack.botTokenFile` が設定されていれば、ファイルがない場合とグループや他人がアクセスできる場合に警告します。
   影響するのは `tabane watch` だけなので、`fail` ではなく `warn` にします。
4. **保存先**：`storage.path` が存在するディレクトリで書き込み可能か確認します。
5. **読み取り対象**：OpenRouter を除く有効な読み取り対象を試し、個別の失敗を警告として表示します。
   agy では、過去24時間に更新された会話データベースのうち読み取れなかったもの（ロック中、破損、未知のスキーマ）の件数も警告します。
   `tabane collect` も、再集計する期間について同じ警告を表示します。
   OpenRouter が有効なら、API を呼び出さずに鍵だけを点検し、鍵がない場合、形式が正しくない場合、鍵ファイルにグループや他人がアクセスできる場合に警告します。
   `tabane collect` と同じく、環境変数（`keyEnv`、未設定ならモードごとの既定の変数）を `keyFile` より優先します。
   鍵が `ok` でも、OpenRouter がその鍵を受け付けるとは限りません。

過去24時間分のローカルログを読み取る際に、時刻が不正な利用レコードなどを破棄すると、`tabane doctor` は読み取り対象の `ok` 行の代わりに、ソース ID と破棄件数だけを警告します。
`tabane status --json` の `droppedEvents` はソース ID ごとの破棄件数を示し、破棄がなければ `{}` になります。
破棄件数は利用枠の判定、通常の `status` の出力、両コマンドの終了コードに影響しません。

設定、鍵、保存先がすべて通れば終了コード `0`（通知用の秘密ファイルや読み取り対象の警告だけなら `0`）、1つでも `fail` があれば `1` を返します。

`tabane status` は、新しい観測値のある枠が `goals.warnPercent` に達すると終了コード `2` を返します。
閾値に達していなくても、読み取りに失敗した対象があれば `1` を返します。
ほかのコマンドは、エラーで終わると `1` を返します。
エラーメッセージのあとにスタックトレースを表示するには、`TABANE_DEBUG=1` を設定します。

### 複数の環境で利用枠を確認する

`tabane status --ledger --json` は、手元で観測した利用枠を、ディスクにある台帳の当月分と前月分と合わせて表示します。
24時間より前の観測と、6時間より前に観測してリセット済みの枠は出しません。
OpenRouter は対象外で、保存先の同期や書き込みは行いません。
台帳の読み取りに失敗しても手元の枠を返し、失敗の詳細は `failures` に入ります。
ダッシュボードに利用枠の記録がないプロファイルが表示されたら、収集元でそのプロファイルのサインインを確認します。

### 環境が「停止」と表示される

最終収集から `dashboard.staleCollectHours`（既定26時間）を超えると、作業場所表の「最終収集」列に「停止」バッジが付きます。
ページ末尾の「問題」欄には `{env}: {hours}時間 collect されていません（最終 {at}）` と表示します。

同じ列で収集元のビルドバージョンを確認できます。
今日の収集が届いていなければ、「停止」の閾値に達する前でも概要に注記が付きます。

対象の環境で次を順に確認します。

1. **定期実行の状態**：
   - Linux（systemd）：`systemctl --user list-timers tabane-collect.timer` と `journalctl --user -u tabane-collect.service -n 50` を確認します。
   - 常駐サーバーの Linux：ログアウト中もユーザータイマーが動くよう `loginctl enable-linger "$USER"` が有効か確認します。
   - macOS（launchd）：`launchctl list | grep tabane` を確認します。
   - Windows：タスクスケジューラで `tabane-collect` の前回実行結果を確認します。
2. **電源や通信の状態**：スリープ中やオフラインの間に収集が途絶えた場合は、`tabane collect` を実行します。
   新しい収集時刻が共有の保存先に届いてからダッシュボードを再生成します。
3. **手動実行での確認**：端末から `tabane collect` を実行し、git の push 失敗、SSH 鍵の認証エラー、systemd や cron の `PATH` 不足（バージョン管理ツールで入れた Node.js が見つからない場合など）が出ていないか調べます。
4. **閾値の調整**：普段から26時間以上電源を切る環境があるなら、ダッシュボード側の `config.json` で `dashboard.staleCollectHours` を大きくします。
   収集に成功している使用量に変化がない環境が停止と表示される場合は、閾値がその環境の `collect.heartbeatHours` に対して短すぎます。
   [ハートビート間隔と停止判定の閾値の決め方](#ハートビート間隔と停止判定の閾値の決め方) を参照します。

### push したのに画面へ何も出ない

1. 収集元の環境で `tabane collect` が `Published: yes` を返しているか確認し、リモートリポジトリや同期フォルダに `data/<env>/<YYYY-MM>.json.age` が存在するか確認します。
2. 収集元とダッシュボード側の `storage.branch`（既定 `main`）が一致しているか確認します。
3. 15分ごとの `tabane build` を待つか、手動で `tabane build` を実行します。
   `tabane serve` を使っている場合は、git pull を行うか `tabane serve` を再起動してからブラウザーを再読み込みします。
4. ダッシュボード下部の「問題」欄を確認します。
   復号失敗、スキーマ不正、パス不整合のあるファイルは集計から除かれ、ここへ表示されます。
5. 使用量が前後の日にずれて表示される場合は、すべての環境の `config.json` で `timeZone` が揃っているか確認します。

### 復号に失敗する

月ファイルを復号できない場合、`tabane build` はその月を飛ばして「問題」欄へ記録し、残りの月の描画を続けます。
一方 `tabane collect` は、既存の履歴を失わないため、自分の月ファイルが復号できない時点で書き込みを止めます。

主な原因と対処は次のとおりです。

1. **`dashboard.identityFile` の未設定や不一致**：ダッシュボード側の `dashboard.identityFile` が、各収集元の `encryption.recipients` に設定した公開鍵（`age1...`）と対になる秘密鍵を指しているか確認します。
2. **鍵ファイルの権限過多**：POSIX 環境では、グループや他者が読める鍵ファイルは拒否されます。
   `chmod 600 ~/.config/tabane/*.key` で修正します。
3. **収集元が誤った公開鍵に向けて暗号化した**：その環境の `config.json` で `encryption.recipients` を正しいダッシュボード公開鍵へ直したうえで、その環境の鍵で復号し全月を再暗号化します。

   ```sh
   tabane collect --reencrypt
   ```

4. **平文と暗号化ファイルの混在**：同じ月に `<YYYY-MM>.json` と `<YYYY-MM>.json.age` の両方がある場合、tabane は暗号化ファイルを優先し、無視した平文ファイルを「問題」欄へ報告します。
   `tabane collect` がその月を暗号化して書き直すときに、重複する平文ファイルを削除します。
