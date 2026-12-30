# 運用ガイド

複数の機械で tabane を継続運用するための手順をまとめる。
定期実行の設計、機械の追加、認証付きでのダッシュボード公開、通知設定、更新と切り戻し、障害対応を扱う。

## 推奨スケジュール

機械の役割に応じて、定期実行の間隔を分ける。

| 役割               | コマンド                       | 間隔  | 目的                                                                     |
| ------------------ | ------------------------------ | ----- | ------------------------------------------------------------------------ |
| すべての機械       | `tabane collect`               | 1時間 | 手元の CLI ログを読み、この機械の月ファイルを更新して送る                |
| ダッシュボード機械 | `tabane build -o <出力先>`     | 15分  | 全機械のファイルを取り込み、静的 HTML を生成する                         |
| ダッシュボード機械 | `tabane watch --once --ledger` | 15分  | 全アカウントの枠と月の予算を点検し、使用率の閾値到達や収集停止を通知する |

そのまま編集して使える定期実行のひな型を [examples/systemd/tabane-collect.service](../examples/systemd/tabane-collect.service)、[examples/cron/crontab.example](../examples/cron/crontab.example)、[examples/launchd/tabane-collect.plist](../examples/launchd/tabane-collect.plist)、[examples/windows/register-tabane-collect.ps1](../examples/windows/register-tabane-collect.ps1) に置いている。

### `collect` と `build` を別スケジュールにする理由

`tabane collect` と `tabane build` では、処理の対象と副作用が異なる。

- `tabane collect` は手元の AI CLI ログを読み、直近14日分をこの機械の暗号化月ファイルへ反映し、保存先へ送る（git なら commit と push、rclone なら転送）。
- `tabane build` は保存先から全機械の月ファイルを同期し、ダッシュボードの鍵で復号して1ファイルの HTML を出力する。

両者を分けることで、ダッシュボード機械の手元ログを15分ごとに走査したり不要な commit を増やしたりせず、ほかの機械が送った更新だけを15分間隔で画面へ反映できる。

再集計の対象期間内で、ある日のログの一部が消えたあと、同じ日の新たな使用量でそのソースの合計が記録済みの値以上になると、`collect` は記録を置き換え、消えたログの分だけ少なく集計する。
台帳には日別の合計を保存しているため、このケースを見分けるにはログファイル単位の記録が必要になる。

### 収集のタイムゾーンを変更した場合

既存の `env` では、月をまたいでも同じログが同じ日に入るように、`collect` はタイムゾーンが記録された最新の月ファイルの設定を使い続ける。設定の `timeZone` と異なる場合、実行ごとに警告を1件出す（`collect --json` では `problems` に表示する）。タイムゾーンの記録がない `env` では設定値を使う。

### 未使用の機械でのハートビート

`tabane collect` は当月ファイルを書き込むたびに、最終収集時刻 `lastCollectedAt` を記録する。
使用量に変化がない場合も、当月ファイルがまだないか、最終収集から `collect.heartbeatHours` を超えていれば、当月ファイルに収集処理の稼働を示す**ハートビート**を記録する。
既定値は12時間で、0〜2,160時間を指定できる。`0` を指定すると、収集に成功するたびに記録する。
`lastCollectedAt` がない旧形式の当月ファイルでは、`updatedAt` を基準に書き込み時期を判断する。

一部のソースが失敗しても、ほかのソースを1つでも読めれば収集は成功として扱い、ハートビートを記録できる。
有効なソースが1つもない場合も、設定したソースをすべて読み込めていれば記録する。
読めたソースが1つもない場合（有効なソースがすべて失敗した場合と、設定したソースを読み込めず、読めるソースが残らない場合）は、使用量に変化がない時のハートビートを記録しない。
この抑止が働くのは、その実行で当月ファイルにほかの書き込み予定がない場合に限る。
`--reencrypt` や平文ファイルの暗号化移行などで当月ファイルを書き換える実行では、ソースがすべて失敗していても `lastCollectedAt` を更新する。

ダッシュボードは、最新のハートビートから `dashboard.staleCollectHours` を超えた機械を停止と判定する。
既定値は26時間で、1〜2,160時間を指定できる。
ある機械のどの月ファイルにもハートビートがない場合は、最新の `updatedAt` を使う。
表示位置と文言は [ダッシュボードの見方](DASHBOARD.ja.md#問題) を参照する。

#### ハートビート間隔と停止判定の閾値の決め方

`collect.heartbeatHours` は収集する各機械の設定から、`dashboard.staleCollectHours` はダッシュボード機械の設定から読む。
使用量に変化がなく正常に動いている機械でも、ダッシュボードから見た最終収集時刻は、最大で次の合計だけ古くなる。

1. **ハートビート間隔**：収集する機械の `collect.heartbeatHours`。
2. **収集周期**：`tabane collect` の実行間隔1回分。ハートビート間隔を過ぎた後、最初の実行で記録するため。
3. **同期遅延**：保存先の同期にかかる時間と、ダッシュボード機械の `tabane build` または `tabane watch --once --ledger` の実行間隔1回分。

`dashboard.staleCollectHours` はこの合計より大きくする。
実行が1回遅れたり抜けたりしても通知が出ないよう、収集周期1回分以上の余裕を加える。

```text
dashboard.staleCollectHours > collect.heartbeatHours + 収集周期 + 同期遅延 + 余裕
```

同期遅延を15分、余裕を収集周期1回分とした場合の例を示す。

- `collect.heartbeatHours: 12`（既定）、収集が1時間ごと：12 + 1 + 0.25 + 1 = 14.25 なので、15時間以上にする。既定の26時間なら、さらに長い中断も許容する。
- `collect.heartbeatHours: 1`、収集が1時間ごと：1 + 1 + 0.25 + 1 = 3.25 なので、4時間以上にする。
- `collect.heartbeatHours: 0`、収集が1時間ごと：0 + 1 + 0.25 + 1 = 2.25 なので、3時間以上にする。
- `collect.heartbeatHours: 0`、収集が15分ごと：0 + 0.25 + 0.25 + 0.25 = 0.75 なので、下限の1時間を指定できる。

既定の12時間のままでは、閾値を約14時間より短くすると、収集に成功している未使用の機械も停止と判定される。
閾値を短くする場合は、先に収集するすべての機械で `collect.heartbeatHours` を短くする。
ハートビートを記録するたびに当月ファイルを書き換え、git 保存先では commit と push が1回増えるため、間隔を短くすると未使用の機械からの書き込みが増える。

### 実行が重なった場合

同じファイルへ同時に書き込む可能性がある処理は、ロックファイルを使って1つずつ順に実行する。

- **git 保存先**：clone 内の `.git/tabane.lock` で処理を排他する。
- **フォルダ保存先と rclone 保存先**：台帳へ書き込む `tabane collect` は、同期と台帳の読み取りを始める前から、書き込みと送信が終わるまでロックを保持する。ダッシュボード用の rclone のダウンロード（`tabane build`、`tabane serve` の起動時の同期、`tabane watch --ledger`）と作業結果の送信も、同じロックを使う。
- **通知状態**：`tabane watch` は、通知を送って `watch-state.json` を更新する間、状態ディレクトリの `watch-state.json.lock` を使う。点検が重なっても、同じ通知を二重に送らない。

フォルダ保存先と rclone 保存先のロックは、1台の機械にある1つの物理的な保存先ディレクトリ（`storage.path`）を対象とする。
同じディレクトリを指す別々のパスは、1つのロックを共有する。
同じフォルダを同期している場合や同じ rclone のリモートを使う場合でも、別の機械との間では排他しない。

フォルダ保存先と rclone 保存先では、次の2か所のロックファイルを使う。
どちらのファイル名も、保存先ディレクトリのデバイス番号と inode 番号から決まる。

1. 状態ディレクトリ（既定は Linux と macOS では `~/.local/state/tabane`、Windows では `%LOCALAPPDATA%\tabane`）の `storage-locks`。手動実行と定期実行、保存先ディレクトリを共有するコンテナでは、同じ状態ディレクトリを使う。
2. 旧版が使う一時的な場所。旧版の実行も待たせるために使う。POSIX 環境では `/tmp/tabane-locks-<uid>`、Windows のようにユーザー ID を取得できない環境では OS の一時ディレクトリにある `tabane-locks` である。POSIX 環境では、このパスが存在していても、利用者本人が所有する非公開のディレクトリでなければ、2つ目のロックを省く。

それぞれのロックが空くまで最長10分待ち、空かなければタイムアウトのエラーで失敗する。

既存のロックを引き継ぐのは、作成から30分を超え、かつ所有者がもう存在しない場合に限る。
記録された PID のプロセスが終了している場合、または作成時刻がホストの推定起動時刻より1分を超えて前の場合に、所有者が存在しないとみなす。
時計の補正による誤判定を避けるため、起動時刻の判定に1分の余裕を設けている。
ホストの再起動後に別のプロセスが同じ PID を使っていても、再起動前のロックを回収できる。
コンテナだけを再起動した場合は、PID の再利用でロックが残ることがある。

待ち時間は引き継ぎに必要な経過時間より短いため、異常終了の直後に始めた実行は、元のプロセスが終了していてもタイムアウトすることがある。
ロックの作成から30分を超えれば、以降の実行がロックを引き継げる。

### 変更が画面に反映されるまでの時間

ある機械で AI CLI を使ってからダッシュボードに現れるまでの遅延は、次の3段階の合計になる。

1. **収集**：1時間ごとの `tabane collect` が動くまで最大1時間（手動で `tabane collect` を実行すれば即時）。
2. **保存先の同期**：git の push や rclone の転送はほぼ即時、同期フォルダ（Google ドライブ、OneDrive、Dropbox、Syncthing）は同期アプリの同期間隔による数秒から数分。
3. **描画**：ダッシュボード機械の `tabane build` が動くまで最大15分。
   `tabane build` は描画前に git や rclone から最新を取り込む。

`tabane build` の代わりに `tabane serve` を使う場合、`tabane serve` は起動時に1回だけ保存先を同期し、以降はブラウザを再読み込みするたびにローカルのファイルを読み直す。
同期フォルダ構成なら再読み込みだけで反映されるが、git や rclone 構成では手元へ取り込み直すか `tabane serve` を再起動する必要がある。

### 作業結果を台帳に送る

`tabane-work` を動かす機械ごとに、定期実行ジョブの `tabane collect` の直後などに次のコマンドを実行する。

```sh
tabane-work results --json | tabane work-results publish
```

tabane の暗号化を有効にしておく。コマンドは月ファイルと同じ受信者向けに結果を暗号化し、共有台帳の `work/<env>.json.age` を置き換える。
保存済みの JSON を使う場合は `--file <path>` を指定する。
ダッシュボードは環境ごとの最新結果をプロジェクト単位でまとめる。各環境の集計期間を示し、生成から26時間を超えた結果には「古い」と表示する。

## 2台目以降の機械を追加する

追加先の機械には、ダッシュボード機械の公開鍵（`age1...`）を渡す。
この公開鍵はダッシュボード機械で `tabane init` を実行したときに表示され、`dashboard.key` のコメント行やダッシュボード機械の `config.json` にある `encryption.recipients` からも確認できる。

1. 新しい機械に Node.js 22.13 以降の 22 系、または 23.4 以降を用意し、[Gitからのインストール手順](../README.ja.md#インストール)に従う。

2. 共有の保存先を用意する。
   - **git**：非公開の台帳リポジトリを clone し、この機械用の deploy key（または SSH 鍵）を設定する。`tabane init` はこのディレクトリを作らない。
   - **folder**：同期フォルダがこの機械に同期されていることを確かめる。同期フォルダの中の tabane 用フォルダが無ければ、`tabane init` が権限 700 で作る。同期フォルダそのものは作らない。
   - **rclone**：rclone の接続先を設定する（閉じたネットワーク越しに1フォルダへ制限した SFTP 接続を勧める）。手元の一時保存用ディレクトリは `tabane init` が作る。

   tabane は git と rclone に、動作に要る環境変数だけを渡す。
   渡すのは `PATH`、`HOME`、利用者とロケール（`USER`、`LOGNAME`、`LANG`、`LC_*`、`TZ`）、一時フォルダと XDG のフォルダ、ssh エージェントとパスワード入力の補助（`SSH_AUTH_SOCK`、`SSH_ASKPASS`、`GIT_SSH`、`GIT_SSH_COMMAND`、`GIT_ASKPASS`、`GIT_TERMINAL_PROMPT`）、git 設定の場所と項目（`GIT_CONFIG_GLOBAL`、`GIT_CONFIG_SYSTEM`、`GIT_CONFIG_NOSYSTEM`、`GIT_CONFIG_COUNT`、`GIT_CONFIG_KEY_<n>`、`GIT_CONFIG_VALUE_<n>`）、`RCLONE_*`、プロキシと CA 証明書の設定、Windows のシステム変数である。
   API キーや、認証ヘルパーが読む `GH_TOKEN` などの他の変数は渡さない。
   認証には ssh 鍵、認証ヘルパー自身の保存先、`RCLONE_*` の環境変数、rclone の設定ファイルを使う。

3. `--env` に仮名、`--dashboard-key` にダッシュボードの公開鍵を指定して初期化する。

   ```sh
   tabane init --env workstation --storage git --path ~/tabane-ledger --dashboard-key age1... --time-zone UTC
   ```

   `--env` には実ホスト名ではなく仮名（「laptop」「workstation」「server-1」など）を使う。
   環境名は保存先のフォルダ名として見えるためである。
   同じ台帳を共有する機械では、日付の区切りがずれないよう `--time-zone` に同じ IANA タイムゾーンを指定する。

4. 設定、鍵の権限、保存先、読み取り対象を点検する。

   ```sh
   tabane doctor
   tabane preview
   ```

5. 初回の収集を実行する。
   履歴がまだ無い機械では、初回のみ各 CLI が保持している全期間のログを読み込む。

   ```sh
   tabane collect
   ```

6. Claude Code を使う機械で上限の枠を記録したい場合は、Claude Code の設定へステータスラインのフックを足す。

   ```json
   { "statusLine": { "type": "command", "command": "tabane hook claude-statusline --print" } }
   ```

7. `examples/` のひな型を使って、1時間ごとの `tabane collect` を定期実行へ登録する。

## 初期設定でアカウント名を登録する

CLIごとにログイン中のアカウントを確認して仮名を決める。
同じアカウントを複数の機械で使うときは、仮名をそろえる。
対話端末で `tabane init` を実行すると、Claude、Codex、Gemini（`agy`）の名前を入力できる。
使わないCLIはEnterで飛ばせる。
スクリプトやほかのCLIには、収集元ごとに `--account <source=label>` を指定する。

```sh
tabane init --env workstation --storage folder --path ~/ledger \
  --account claude=personal --account codex=personal --account agy=work-gemini
tabane status --json
tabane collect
```

`status` で、その機械が観測した枠とアカウント名を確認できる。
初回収集から仮名が暗号化台帳に入り、ダッシュボードに反映される。
名前が付いていない枠がある場合は収集時に警告が出る。

## Claude と Codex の複数アカウント

1台で CLI ごとに1アカウントを収集する場合は、`sources.claude.account` または `sources.codex.account` に仮名を設定する。
複数アカウントを収集する場合は、`account` の代わりに `accounts` を設定する。
各項目に異なる `name` を付け、`dir` にそれぞれの Claude の projects ディレクトリまたは Codex の sessions ディレクトリを指定する。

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

Claude のステータスラインでは `tabane hook claude-statusline --account primary` のように、設定に対応する仮名を指定する。
プロファイルの環境変数 `TABANE_ACCOUNT` でも設定できる。
両方を指定した場合はフラグが優先される。
Claude のプロファイルでは `snapshot` に専用のスナップショットを指定することもできる。
同じ CLI アカウントを複数の機械で収集するときは、同じ仮名を使う。

初期セットアップでプロファイルを登録するには、例の `sources` の中身を `sources.json` に保存し、`tabane init` に `--source-config sources.json` を付ける。
収集する機械で `tabane status --json` を実行し、プロファイルごとの名前を確認する。

### Geminiの複数プロファイル

Geminiの複数アカウントは、同じ `sources.json` の `agy.accounts` に定義する。
各プロファイルに `name` を付け、専用のAntigravityディレクトリを `dir` に、専用の残量スナップショットを `snapshot` に指定できる。
`agy.accounts` を使う場合は、各プロファイルにパスを設定する。親の `agy.dir` と `agy.snapshot` は併用できない。
ステータスラインの保存先を共有する場合は、プロファイルごとに `tabane hook agy-statusline --account <name>` で名前を記録する。
共有のログやスナップショットに名前がない場合は、プロファイルを特定できない。

## ファイルの場所

### 設定と状態ファイル

| ファイル                                                            | Linux と macOS                                                                      | Windows                 | 指定する環境変数    |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----------------------- | ------------------- |
| `config.json`、`machine.key`、`dashboard.key`                       | `~/.config/tabane`（`XDG_CONFIG_HOME` が絶対パスなら `$XDG_CONFIG_HOME/tabane`）    | `%APPDATA%\tabane`      | `TABANE_CONFIG_DIR` |
| ステータスラインの保存データ、通知の記録、OpenRouter の使用額の履歴 | `~/.local/state/tabane`（`XDG_STATE_HOME` が絶対パスなら `$XDG_STATE_HOME/tabane`） | `%LOCALAPPDATA%\tabane` | `TABANE_STATE_DIR`  |

`TABANE_CONFIG_DIR` と `TABANE_STATE_DIR` には、絶対パスか `~/` で始まるパスを指定する。
これらを設定する場合は、定期実行の環境（systemd のユニット、launchd のジョブ、タスクスケジューラ）にも同じ値を設定する。
設定しないと、定期実行が別の設定ファイルを読む。

### 読み取り対象のログ

| 読み取り対象           | 既定のフォルダ                                                                                                           | 設定キー         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------- |
| Claude Code            | `CLAUDE_CONFIG_DIR` があれば `$CLAUDE_CONFIG_DIR/projects`、無ければ `~/.config/claude/projects` と `~/.claude/projects` | `sources.claude` |
| Codex CLI              | `CODEX_HOME` があれば `$CODEX_HOME/sessions`、無ければ `~/.codex/sessions`                                               | `sources.codex`  |
| Antigravity CLI（agy） | `~/.gemini/antigravity-cli`                                                                                              | `sources.agy`    |
| Grok Build CLI         | `~/.grok/sessions`                                                                                                       | `sources.grok`   |

この4つの読み取り対象は既定で有効である。
読み取らない対象は `false`（または `{ "enabled": false }`）にし、別のフォルダを読むには `dir` を指定する。
`dir` を指定すると、環境変数による指定も含めて既定のフォルダを置き換える。
Codex のフォルダ名が `sessions` の場合は、隣にある `archived_sessions` フォルダも読む。
tabane は `CLAUDE_CONFIG_DIR` と `CODEX_HOME` を自分の環境変数から読むので、定期実行にも同じ環境変数が要る。
`dir` を設定すれば、定期実行の環境変数に頼らずに済む。
OpenRouter と herdr の作業場所別の使用量は、有効にするまで読み取らない。

```json
{ "sources": { "grok": false, "codex": { "dir": "~/work/codex-home/sessions" } } }
```

## 認証付きでダッシュボード HTML を公開する

周辺のページに配色を合わせる場合は、`dashboard.defaultTheme` に `"dark"` または `"light"` を指定できる。
既定値は `"system"` である。
関連ページへの導線は `dashboard.links` に `[{ "label": "概要", "href": "/overview" }]` のように最大6件指定する。
初期表示ではすべてのアカウントを表示し、上限に近い枠や収集の停止、ストレージの問題があれば画面上部に件数を表示する。

`tabane build -o <出力先>` が生成する HTML は外部通信を一切行わない1ファイル構成である。
別の端末から閲覧する場合は、HTTPS と認証を備えた Web サーバーで静的配信し、ブラウザやプロキシへ古い画面が残らないよう `Cache-Control: no-store` を返す。

### ファイル権限の扱い

`tabane build` は、出力ファイルを権限 `600`（所有者のみ読み書き可）で原子的に書き出す。
tabane を `root` で動かしたり、設定フォルダや鍵の権限を緩めたりするわけにはいかない。

そこで、`tabane build` の出力先は自分専用のパス（権限 `600` のまま）に保ち、Web サーバーの公開ディレクトリへは `install` コマンドで複製する。

```sh
tabane build -o /path/to/private/tabane-report.html
install -m 640 -g web-group /path/to/private/tabane-report.html /path/to/web-root/index.html
```

- `/path/to/private/tabane-report.html` は権限 `600` のまま維持する。
- `web-group` は利用する Web サーバーのグループ（`nginx`、`apache`、`caddy` など）に置き換え、`tabane build` を実行する利用者がそのグループへ所属するか `/path/to/web-root` を所有するようにしておく。
  グループ指定が難しい場合は、公開ディレクトリ側のアクセスを Web サーバーに絞ったうえで `-m 644` を使う。
- [examples/systemd/tabane-build.service](../examples/systemd/tabane-build.service) に、この `install` 手順をコメント付きの `ExecStartPost` として載せている。

Basic 認証は毎回のリクエストに認証情報を載せるため、必ず HTTPS 上か VPN のような暗号化された閉域網の中で使う。

### Apache

Web ルートの外にパスワードファイル（例：`/path/to/private/apache.htpasswd`、`htpasswd -cB` で作成）を置く。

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

`mod_headers` が無効な場合は `a2enmod headers` で有効にする。

### nginx

Web ルートの外にパスワードファイル（例：`/path/to/private/nginx.htpasswd`、`htpasswd -cB` で作成）を置く。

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

`caddy hash-password` で bcrypt ハッシュを生成する。
`example-viewer` と `<bcrypt-hash>` を、使うアカウント名と生成したハッシュに置き換える。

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

`tabane watch` は上限の枠を監視し、2段階の閾値で通知を送る。

- **注意（caution）**：`goals.cautionPercent`（既定は `70`）に達したときに送る。
- **警告（critical）**：`goals.warnPercent`（既定は `90`）に達したときに送る。

`goals.cautionPercent` は `goals.warnPercent` より小さくする。
各アカウントの枠について、リセット周期ごとに通知先ごとに注意と警告をそれぞれ最大1回送る。
同じ実行で両方の閾値に初めて達した場合は、警告だけを送る。
通知の対象は、新しい有効な使用率がある枠である。
リセット時刻が不明な枠では、設定した `timeZone` での観測日を周期の識別に使う。

成功した通知は、状態ディレクトリの `watch-state.json` に記録する。
停止の通知には、通知した観測の時刻も `observed` に残す。それより前に始まって遅れて終わった観測では、通知の記録を消さない。
既定のディレクトリは Linux と macOS では `~/.local/state/tabane`、Windows では `%LOCALAPPDATA%\tabane` である。
Linux と macOS で `XDG_STATE_HOME` に絶対パスを指定すると、その配下の `tabane` を使う。
`TABANE_STATE_DIR` で状態ディレクトリ全体を指定できる。
通知文の言語は `dashboard.lang`（`"en"` または `"ja"`）に従う。

### 台帳と手元の枠の点検

- **`tabane watch --ledger`** は共有の保存先を同期し、全機械の月ファイルを読む。
  暗号化した台帳では `dashboard.identityFile` の鍵を使い、推定した共有アカウントごとに上限の枠を点検する。
  `dashboard.staleCollectHours` を超えて収集が途絶えた機械は、停止ごとに1回通知する。
  収集が再開した後に再び停止すると、改めて通知する。
  `goals.monthlyBudgetUsd` に設定した読み取り対象は、全機械の支出の合計が予算の `goals.warnPercent` に達すると警告を送る。
  この警告は、通知先ごとに暦月（設定した `timeZone` で数える）あたり1回だけ送る。
  予算には注意の通知がない。支出がいったん閾値を下回って再び達しても、同じ月には再送しない。
  通常はダッシュボード機械で `tabane watch --once --ledger` を15分ごとに実行する。
- **`tabane watch`** は、この機械の CLI が報告した枠をアカウントごとに点検する。
  1台で運用する場合や、手元の端末でデスクトップ通知を受け取る場合に使う。
  月の予算は点検しない。

`--once` を付けない場合、`tabane watch` は常駐する。
同期先に届かない、ロックの待ち時間が切れたなど、保存先に関する失敗で点検が失敗した場合は、エラーと警告を標準エラー出力に表示し、通常の間隔を空けて次の点検を行う。
それ以外のエラーと、起動時の設定やオプションの不備では、終了コード1で終了する。
`--once` を付けた場合は、点検が失敗すると必ず終了コード1で終了するため、スケジューラ側で失敗を検知できる。

### Incoming Webhook（Slack と Discord）

1. HTTPS の Webhook URL を、共有の保存先の外に用意した権限 `600` の専用ファイルへ保存する。

   ```sh
   umask 077
   touch ~/.config/tabane/webhook
   chmod 600 ~/.config/tabane/webhook
   ```

   ローカルのエディタで、そのファイルに URL を1行で保存する。

2. `~/.config/tabane/config.json` の `notify.webhookUrlFile` にそのファイルを指定する。

   ```json
   {
     "goals": { "cautionPercent": 70, "warnPercent": 90 },
     "notify": {
       "webhookUrlFile": "~/.config/tabane/webhook"
     }
   }
   ```

送信本文は `text`（Slack 互換）と `content`（Discord 互換）の両方を含む JSON になる。
POSIX 環境では、グループや他者が読める権限のファイルは読み込みを拒否する。

### Slack Bot（`chat.postMessage`）

Incoming Webhook の代わりに Slack アプリの Bot トークンを使う構成にも対応する。

1. Slack アプリの設定で Bot Token Scope に **`chat:write`** を追加し、ワークスペースへインストールする。
2. 通知先のチャンネルへ Bot を招待する。
   `notify.slack.channel` には、`C`、`G`、`D` のいずれかに英大文字または数字が6文字以上続く ID か、`#` に英小文字、数字、`_`、`-` が1文字以上続く名前を指定する。
   どちらも80文字以内とする。
3. Bot トークンを権限 `600` のファイルか環境変数で渡す。

   - **ファイル指定（`notify.slack.botTokenFile`）**：

     ```sh
     umask 077
     touch ~/.config/tabane/slack-bot-token
     chmod 600 ~/.config/tabane/slack-bot-token
     ```

     ローカルのエディタで、そのファイルに Bot トークンを1行で保存する。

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

     `botTokenEnv` に指定した名前の環境変数を、サービスマネージャーの権限 `600` の環境ファイル経由で渡す。
     `botTokenEnv` と `botTokenFile` は、どちらか一方を設定する。

### デスクトップ通知

`config.json` の `notify` で `"desktop": true` を指定する。

```json
{
  "notify": { "desktop": true }
}
```

- **macOS**：`osascript` の `display notification` を使う。
- **Linux**：`notify-send` を使う（通知デーモンと `DBUS_SESSION_BUS_ADDRESS` などのセッションバスが必要）。
- **Windows**：デスクトップ通知には対応していないため、Webhook か Slack Bot を使う。

### agmsg への通知

`config.json` に `"notify": { "agmsg": { "team": "team-a", "from": "tabane", "to": "worker-1" } }` を設定します。
各名前は半角英数字で始め、半角英数字、ピリオド、アンダースコア、ハイフンを使って64文字以内で指定します。設定を省くと無効になります。

tabane は Bash で agmsg の送信スクリプトを実行し、使用枠の通知を送ります。既定のスクリプトは
`~/.agents/skills/agmsg/scripts/send.sh` です。別の場所にあるスクリプトを使うには、
`notify.agmsg.sendScript` に絶対パスか `~/` で始まるパスを指定します。収集停止の通知は従来の経路で送ります。

### herdr への通知

`config.json` に `"notify": { "herdr": true }` を設定すると、herdr に使用枠の通知が表示され、
リクエスト音が鳴ります。既定ではコマンドの検索パスから `herdr` を探します。
別の実行ファイルを使うには、`notify.herdr` をオブジェクトにして `bin` に絶対パスを指定します。
収集停止の通知は従来の経路で送ります。設定を省くと無効になります。

## herdr の作業場所別の使用量（実験的）

台帳の暗号化を有効にした収集元で、`config.json` の `sources` に次の設定を追加する。

```json
{ "herdr": { "enabled": true } }
```

tabane はコマンドの検索パスから `herdr` を探す。別の実行ファイルを使う場合は、`bin` に絶対パスを指定する。
`collect` と Claude・Antigravity のステータスラインフックは、`herdr api snapshot` を1秒のタイムアウトで実行する。
取得に失敗した場合は、保存済みの対応表を使う。権限 600 のローカル状態ファイル `herdr-workspaces.json` は、最終観測から90日以内の対応を最大5,000件保持する。このファイルは台帳の同期対象外となる。

セッション ID を照合できた Claude と Codex のログを作業場所ごとに集計する。通常の合計にはすべてのログを含める。
再集計では、そのセッションについて最後に観測した作業場所の名前を使う。名前から制御文字と UUID を除き、50文字まで記録する。ダッシュボードでは同じ名前を合算する。
作業場所別の集計は暗号化した月ファイルに保存する。`tabane preview` と平文の月ファイルでは、この項目を省く。

## 更新と切り戻し

### 更新手順

1. [インストール手順](../README.ja.md#インストール)に沿って更新するGitリビジョンをビルドし、各機械にそのアーカイブを入れる。

   ```sh
   npm install -g ./tabane.tgz
   ```

2. 設定とローカルの読み取り対象を点検する。

   ```sh
   tabane doctor
   tabane preview
   ```

3. 収集を実行し、ダッシュボード機械で HTML を作り直す。

   ```sh
   tabane collect
   tabane build -o /path/to/private/tabane-report.html
   ```

台帳ファイルはバージョン付きの JSON スキーマ（`version: 1`）で保存されるため、更新しても既存履歴はそのまま残る。

### 切り戻し手順

1. 動作を確認済みのGitリビジョンから作ったアーカイブを入れ直す。

   ```sh
   npm install -g ./tabane-previous.tgz
   ```

2. `tabane doctor` を実行する。
   `config.json` は厳格なスキーマ検証を行うため、新しいバージョンで追加した未対応の設定キーが残っている場合は取り除く。
3. `tabane collect` と `tabane build` を再実行する。
   git 保存先を使っている場合、過去の月ファイルの状態はリポジトリの commit 履歴にも残っている。

## トラブルシューティング

### まず `tabane doctor` を実行する

```sh
tabane doctor
```

`tabane doctor` は次の5項目を順に検査し、`ok`、`warn`、`fail` のいずれかを表示する。

1. **設定**：`config.json` を読み込み、スキーマ違反が無いか確かめる。
2. **鍵**：`encryption.identityFile` と（設定されていれば）`dashboard.identityFile` が通常ファイルであり、POSIX 環境では所有者以外の権限が付いていないか（`chmod 600` または `400`）確かめる。
3. **通知用の秘密ファイル**：`notify.webhookUrlFile` または `notify.slack.botTokenFile` が設定されていれば、ファイルが無い場合とグループや他人がアクセスできる場合に警告する。影響するのは `tabane watch` だけなので、`fail` ではなく `warn` にする。
4. **保存先**：`storage.path` が存在するディレクトリで書き込み可能か確かめる。
5. **読み取り対象**：OpenRouter を除く有効な読み取り対象を試し、個別の失敗を警告として表示する。agy では、過去24時間に更新された会話データベースのうち読み取れなかったもの（ロック中、破損、未知のスキーマ）の件数も警告する。`tabane collect` も、再集計する期間について同じ警告を表示する。OpenRouter が有効なら、API を呼び出さずに鍵だけを点検し、鍵が無い場合、形式が正しくない場合、鍵ファイルにグループや他人がアクセスできる場合に警告する。`tabane collect` と同じく、環境変数（`keyEnv`、未設定ならモードごとの既定の変数）を `keyFile` より優先する。鍵が `ok` でも、OpenRouter がその鍵を受け付けるとは限らない。

設定、鍵、保存先がすべて通れば終了コード `0`（通知用の秘密ファイルや読み取り対象の警告だけなら `0`）、1つでも `fail` があれば `1` を返す。

`tabane status` は、新しい観測値のある枠が `goals.warnPercent` に達すると終了コード `2` を返す。
閾値に達していなくても、読み取りに失敗した対象があれば `1` を返す。
ほかのコマンドは、エラーで終わると `1` を返す。
エラーメッセージのあとにスタックトレースを表示するには、`TABANE_DEBUG=1` を設定する。

### 機械をまたいで使用枠を確認する

`tabane status --ledger --json` は、手元で観測した使用枠を、ディスクにある台帳の当月・前月分と合わせて表示する。24時間より前の観測と、6時間より前に観測してリセット済みの枠は出さない。OpenRouter は対象外で、ストレージの同期や書き込みは行わない。台帳の読み取りに失敗しても手元の枠を返し、失敗の詳細は `failures` に入る。ダッシュボードに使用枠の記録がないプロファイルが表示されたら、収集元でそのプロファイルのサインインを確認する。

### 機械が「停止」と表示される

最終収集から `dashboard.staleCollectHours`（既定26時間）を超えると、作業場所表の「最終収集」列に「停止」バッジが付く。
ページ末尾の「問題」欄には `{env}: {hours}時間 collect されていません（最終 {at}）` と表示する。

同じ列で収集元のビルドバージョンを確認できる。今日の収集が届いていなければ、「停止」の閾値に達する前でも概要に注記が付く。

対象の機械で次を順に確かめる。

1. **定期実行の状態**：
   - Linux（systemd）：`systemctl --user list-timers tabane-collect.timer` と `journalctl --user -u tabane-collect.service -n 50` を確認する。
   - 常駐サーバーの Linux：ログアウト中もユーザータイマーが動くよう `loginctl enable-linger "$USER"` が有効か確かめる。
   - macOS（launchd）：`launchctl list | grep tabane` を確認する。
   - Windows：タスクスケジューラで `tabane-collect` の前回実行結果を確認する。
2. **電源や通信の状態**：スリープ中やオフラインの間に収集が途絶えた場合は、`tabane collect` を実行する。
   新しい収集時刻が共有の保存先に届いてからダッシュボードを再生成する。
3. **手動実行での確認**：端末から `tabane collect` を実行し、git の push 失敗、SSH 鍵の認証エラー、systemd や cron の `PATH` 不足（バージョン管理ツールで入れた Node.js が見つからない場合など）が出ていないか調べる。
4. **閾値の調整**：普段から26時間以上電源を切る機械があるなら、ダッシュボード機械の `config.json` で `dashboard.staleCollectHours` を大きくする。
   収集に成功している未使用の機械が停止と表示される場合は、閾値がその機械の `collect.heartbeatHours` に対して短い。[ハートビート間隔と停止判定の閾値の決め方](#ハートビート間隔と停止判定の閾値の決め方) を参照する。

### push したのに画面へ何も出ない

1. 収集元の機械で `tabane collect` が `Published: yes` を返しているか確認し、リモートリポジトリや同期フォルダに `data/<env>/<YYYY-MM>.json.age` が存在するか確かめる。
2. 収集元とダッシュボード機械の `storage.branch`（既定 `main`）が一致しているか確認する。
3. 15分ごとの `tabane build` を待つか、手動で `tabane build` を実行する。
   `tabane serve` を使っている場合は、git pull を行うか `tabane serve` を再起動してからブラウザを再読み込みする。
4. ダッシュボード下部の「問題」欄を確認する。
   復号失敗、スキーマ不正、パス不整合のあるファイルは集計から除かれ、ここへ表示される。
5. 使用量が前後の日にずれて表示される場合は、全機械の `config.json` で `timeZone` が揃っているか確認する。

### 復号に失敗する

月ファイルを復号できない場合、`tabane build` はその月を飛ばして「問題」欄へ記録し、残りの月の描画を続ける。
一方 `tabane collect` は、既存の履歴を失わないため、自分の月ファイルが復号できない時点で書き込みを止める。

主な原因と対処は次のとおりである。

1. **`dashboard.identityFile` の未設定や不一致**：ダッシュボード機械の `dashboard.identityFile` が、各収集機械の `encryption.recipients` に設定した公開鍵（`age1...`）と対になる秘密鍵を指しているか確認する。
2. **鍵ファイルの権限過多**：POSIX 環境では、グループや他者が読める鍵ファイルは拒否される。
   `chmod 600 ~/.config/tabane/*.key` で修正する。
3. **収集機械が誤った公開鍵に向けて暗号化した**：その機械の `config.json` で `encryption.recipients` を正しいダッシュボード公開鍵へ直したうえで、機械自身の鍵で復号し全月を再暗号化する。

   ```sh
   tabane collect --reencrypt
   ```

4. **平文と暗号化ファイルの混在**：同じ月に `<YYYY-MM>.json` と `<YYYY-MM>.json.age` の両方がある場合、tabane は暗号化ファイルを優先し、無視した平文ファイルを「問題」欄へ報告する。
   `tabane collect` がその月を暗号化して書き直すときに、重複する平文ファイルを削除する。
