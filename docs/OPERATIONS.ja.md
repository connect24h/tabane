# 運用ガイド

複数の機械で tabane を継続運用するための手順をまとめる。
定期実行の設計、機械の追加、認証付きでのダッシュボード公開、通知設定、更新と切り戻し、障害対応を扱う。

## 推奨スケジュール

機械の役割に応じて、定期実行の間隔を分ける。

| 役割               | コマンド                       | 間隔  | 目的                                                      |
| ------------------ | ------------------------------ | ----- | --------------------------------------------------------- |
| すべての機械       | `tabane collect`               | 1時間 | 手元の CLI ログを読み、この機械の月ファイルを更新して送る |
| ダッシュボード機械 | `tabane build -o <出力先>`     | 15分  | 全機械のファイルを取り込み、静的 HTML を生成する          |
| ダッシュボード機械 | `tabane watch --once --ledger` | 15分  | 全アカウントの上限の枠を点検し、必要なら通知する          |

そのまま編集して使える定期実行のひな型を [examples/systemd/tabane-collect.service](../examples/systemd/tabane-collect.service)、[examples/cron/crontab.example](../examples/cron/crontab.example)、[examples/launchd/tabane-collect.plist](../examples/launchd/tabane-collect.plist)、[examples/windows/register-tabane-collect.ps1](../examples/windows/register-tabane-collect.ps1) に置いている。

### `collect` と `build` を別スケジュールにする理由

`tabane collect` と `tabane build` では、処理の対象と副作用が異なる。

- `tabane collect` は手元の AI CLI ログを読み、直近14日分をこの機械の暗号化月ファイルへ反映し、保存先へ送る（git なら commit と push、rclone なら転送）。
- `tabane build` は手元の CLI ログを読まず、台帳への書き込みもしない。
  保存先から全機械のファイルを取り込み、ダッシュボードの鍵で復号して1ファイルの HTML を出力するだけである。

両者を分けることで、ダッシュボード機械の手元ログを15分ごとに走査したり不要な commit を増やしたりせず、ほかの機械が送った更新だけを15分間隔で画面へ反映できる。

### 未使用の機械でのハートビート

新しいトークン使用が無い状態でも、`tabane collect` は最大12時間に1回、その機械の当月ファイルへ `lastCollectedAt` を記録する。
この仕組みにより、1時間ごとの空 commit を増やさずに、収集処理が止まっていないことを台帳へ残せる。

ある機械の収集記録が `dashboard.staleCollectHours`（既定は26時間）を超えて途絶えると、ダッシュボードはその機械を「停止」と表示し、「問題」欄へ一覧する。

### 変更が画面に反映されるまでの時間

ある機械で AI CLI を使ってからダッシュボードに現れるまでの遅延は、次の3段階の合計になる。

1. **収集**：1時間ごとの `tabane collect` が動くまで最大1時間（手動で `tabane collect` を実行すれば即時）。
2. **保存先の同期**：git の push や rclone の転送はほぼ即時、同期フォルダ（Google ドライブ、OneDrive、Dropbox、Syncthing）は同期アプリの同期間隔による数秒から数分。
3. **描画**：ダッシュボード機械の `tabane build` が動くまで最大15分。
   `tabane build` は描画前に git や rclone から最新を取り込む。

`tabane build` の代わりに `tabane serve` を使う場合、`tabane serve` は起動時に1回だけ保存先を同期し、以降はブラウザを再読み込みするたびにローカルのファイルを読み直す。
同期フォルダ構成なら再読み込みだけで反映されるが、git や rclone 構成では手元へ取り込み直すか `tabane serve` を再起動する必要がある。

## 2台目以降の機械を追加する

追加先の機械には、ダッシュボード機械の公開鍵（`age1...`）を渡す。
この公開鍵はダッシュボード機械で `tabane init` を実行したときに表示され、`dashboard.key` のコメント行やダッシュボード機械の `config.json` にある `encryption.recipients` からも確認できる。

1. 新しい機械へ tabane を入れる（Node.js 22.5 以上が必要）。

   ```sh
   npm install -g tabane
   ```

2. 共有の保存先を用意する。
   - **git**：非公開の台帳リポジトリを clone し、この機械用の deploy key（または SSH 鍵）を設定する。
   - **folder**：同期フォルダがこの機械に同期されていることを確かめる。
   - **rclone**：rclone の接続先を設定する（閉じたネットワーク越しに1フォルダへ制限した SFTP 接続を勧める）。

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

## 認証付きでダッシュボード HTML を公開する

`tabane build -o <出力先>` が生成する HTML は外部通信を一切行わない1ファイル構成である。
別の端末から閲覧する場合は、HTTPS と認証を備えた Web サーバーで静的配信し、ブラウザやプロキシへ古い画面が残らないよう `Cache-Control: no-store` を返す。

### ファイル権限の扱い

`tabane build` は、出力ファイルを権限 `600`（所有者のみ読み書き可）で原子的に書き出す。
tabane を `root` で動かしたり、設定フォルダや鍵の権限を緩めたりするわけにはいかない。

そこで、`tabane build` の出力先は自分専用のパス（権限 `600` のまま）に保ち、Web サーバーの公開ディレクトリへは `install` コマンドで複製する。

```sh
tabane build -o /path/to/private/tabane-report.html
install -m 640 -g www-data /path/to/private/tabane-report.html /var/www/tabane/index.html
```

- `/path/to/private/tabane-report.html` は権限 `600` のまま維持する。
- `www-data` は利用する Web サーバーのグループ（`nginx`、`apache`、`caddy` など）に置き換え、`tabane build` を実行する利用者がそのグループへ所属するか `/var/www/tabane` を所有するようにしておく。
  グループ指定が難しい場合は、公開ディレクトリ側のアクセスを Web サーバーに絞ったうえで `-m 644` を使う。
- [examples/systemd/tabane-build.service](../examples/systemd/tabane-build.service) に、この `install` 手順をコメント付きの `ExecStartPost` として載せている。

Basic 認証は毎回のリクエストに認証情報を載せるため、必ず HTTPS 上か VPN のような暗号化された閉域網の中で使う。

### Apache

Web ルートの外にパスワードファイル（例：`/etc/apache2/tabane.htpasswd`、`htpasswd -cB` で作成）を置く。

```apache
<VirtualHost *:443>
    ServerName dashboard.example.invalid
    DocumentRoot /var/www/tabane

    # ここに TLS 証明書の設定（SSLEngine on、SSLCertificateFile、SSLCertificateKeyFile）を書く

    <Directory /var/www/tabane>
        Options -Indexes
        AllowOverride None
        AuthType Basic
        AuthName "tabane"
        AuthUserFile /etc/apache2/tabane.htpasswd
        Require valid-user
        Header always set Cache-Control "no-store"
    </Directory>
</VirtualHost>
```

`mod_headers` が無効な場合は `a2enmod headers` で有効にする。

### nginx

Web ルートの外にパスワードファイル（例：`/etc/nginx/tabane.htpasswd`、`htpasswd -cB` で作成）を置く。

```nginx
server {
    listen 443 ssl;
    server_name dashboard.example.invalid;

    # ここに ssl_certificate と ssl_certificate_key を書く

    root /var/www/tabane;
    index index.html;

    location / {
        auth_basic "tabane";
        auth_basic_user_file /etc/nginx/tabane.htpasswd;
        add_header Cache-Control "no-store" always;
        try_files $uri $uri/ =404;
    }
}
```

### Caddy

`caddy hash-password` で bcrypt ハッシュを生成して設定へ書く。

```caddyfile
dashboard.example.invalid {
    root * /var/www/tabane
    basic_auth {
        viewer $2a$14$REPLACE_WITH_BCRYPT_HASH
    }
    header Cache-Control "no-store"
    file_server
}
```

## 通知の設定

`tabane watch` は上限の枠を監視し、2段階の閾値で通知を送る。

- **注意（caution）**：`goals.cautionPercent`（既定は `70`）に達したときに送る。
- **警告（critical）**：`goals.warnPercent`（既定は `90`）に達したときに送る。

通知はチャンネルごとに、1つのリセット周期の各段階につき1回だけ送られる。
送信済みの記録は状態ディレクトリ（Linux と macOS では `~/.local/state/tabane`、Windows では `%LOCALAPPDATA%\tabane`、または `TABANE_STATE_DIR`）の `watch-state.json` に保存される。
通知文の言語は `dashboard.lang`（`"en"` または `"ja"`）に従う。

### `--ledger` の有無による違い

- **`tabane watch --ledger`**（ダッシュボード機械向け、通常は15分ごとに `tabane watch --once --ledger`）：`dashboard.identityFile` を使って全機械の暗号化月ファイルを読み、機械をまたいで共有されるアカウントごとに上限の枠を点検する。
  ダッシュボードの鍵が要るため、ダッシュボード機械だけで実行する。
- **`tabane watch`**（`--ledger` なし）：この機械のローカルな CLI ログだけを読み、この機械のアカウントごとに点検する。
  1台運用や、手元の端末でデスクトップ通知を受け取りたい場合に使う。

### Incoming Webhook（Slack と Discord）

1. HTTPS の Webhook URL を、設定ファイルや保存先とは別の権限 `600` ファイルへ保存する。

   ```sh
   umask 077
   printf '%s\n' 'https://hooks.example.invalid/services/REPLACE/WITH/TOKEN' > ~/.config/tabane/webhook
   chmod 600 ~/.config/tabane/webhook
   ```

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
2. 通知先のチャンネルへ Bot ユーザーを招待する（`/invite @your-bot`）。
3. Bot トークンを権限 `600` のファイルか環境変数で渡す。

   - **ファイル指定（`notify.slack.botTokenFile`）**：

     ```sh
     umask 077
     printf '%s\n' 'REPLACE_WITH_BOT_TOKEN' > ~/.config/tabane/slack-bot-token
     chmod 600 ~/.config/tabane/slack-bot-token
     ```

     ```json
     {
       "notify": {
         "slack": {
           "botTokenFile": "~/.config/tabane/slack-bot-token",
           "channel": "C0123456789"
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
           "channel": "C0123456789"
         }
       }
     }
     ```

     環境変数は systemd のユニットファイルや `config.json` に直書きせず、権限 `600` の環境ファイル経由で渡す。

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

## 更新と切り戻し

### 更新手順

1. 各機械で新しいバージョンを入れる。

   ```sh
   npm install -g tabane@latest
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

1. 動作していた以前のバージョンを入れ直す。

   ```sh
   npm install -g tabane@<previous-version>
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

`tabane doctor` は次の4項目を順に検査し、`ok`、`warn`、`fail` のいずれかを表示する。

1. **設定**：`config.json` を読み込み、スキーマ違反が無いか確かめる。
2. **鍵**：`encryption.identityFile` と（設定されていれば）`dashboard.identityFile` が通常ファイルであり、POSIX 環境では所有者以外の権限が付いていないか（`chmod 600` または `400`）確かめる。
3. **保存先**：`storage.path` が存在するディレクトリで書き込み可能か確かめる。
4. **読み取り対象**：有効なローカルの読み取り対象を試し、個別の失敗を警告として出す。

設定、鍵、保存先がすべて通れば終了コード `0`（読み取り対象の警告だけなら `0`）、1つでも `fail` があれば `1` を返す。

### 機械が「停止」と表示される

ある機械の最新 `lastCollectedAt` が `dashboard.staleCollectHours`（既定26時間）より古くなると、ダッシュボードはその機械を「停止」と表示し、「問題」欄へ載せる。

対象の機械で次を順に確かめる。

1. **定期実行の状態**：
   - Linux（systemd）：`systemctl --user list-timers tabane-collect.timer` と `journalctl --user -u tabane-collect.service -n 50` を確認する。
   - 常駐サーバーの Linux：ログアウト中もユーザータイマーが動くよう `loginctl enable-linger "$USER"` が有効か確かめる。
   - macOS（launchd）：`launchctl list | grep tabane` を確認する。
   - Windows：タスクスケジューラで `tabane-collect` の前回実行結果を確認する。
2. **電源や通信の状態**：26時間以上スリープやオフラインだった場合は、次に `tabane collect` が成功してダッシュボードが再生成されると表示が消える。
3. **手動実行での確認**：端末から `tabane collect` を実行し、git の push 失敗、SSH 鍵の認証エラー、systemd や cron の `PATH` 不足（バージョン管理ツールで入れた Node.js が見つからない場合など）が出ていないか調べる。
4. **閾値の調整**：普段から26時間以上電源を切る機械があるなら、ダッシュボード機械の `config.json` で `dashboard.staleCollectHours` を大きくする。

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
   対象の機械で `tabane collect` を実行すると不要な平文ファイルが整理される。
