# Operations

## Recommended schedule

Collect usage in each environment. Run the dashboard build and notifications on the host that holds the dashboard key.

| Role              | Command                        | Interval         | Purpose                                                                               |
| ----------------- | ------------------------------ | ---------------- | ------------------------------------------------------------------------------------- |
| Every environment | `tabane collect`               | Hourly           | Read local CLI logs, update this environment's month files, and publish               |
| Dashboard host    | `tabane build -o <path>`       | Every 15 minutes | Sync all environments' files and render the static HTML dashboard                     |
| Dashboard host    | `tabane watch --once --ledger` | Every 15 minutes | Check account windows and monthly budgets; alert on thresholds or stopped collections |

Ready-to-edit scheduler templates are in [examples/systemd/tabane-collect.service](../examples/systemd/tabane-collect.service), [examples/cron/crontab.example](../examples/cron/crontab.example), [examples/launchd/tabane-collect.plist](../examples/launchd/tabane-collect.plist), and [examples/windows/register-tabane-collect.ps1](../examples/windows/register-tabane-collect.ps1).

### Why `collect` and `build` run on separate schedules

`tabane collect` and `tabane build` do different work:

- `tabane collect` reads local AI CLI logs, merges the last 14 days into this environment's encrypted month files, and publishes changes (a git commit and push, or an rclone upload).
- `tabane build` syncs the local storage copy, decrypts the month files with the dashboard key, and renders one HTML file. It reads usage from the ledger.

Running `build` every 15 minutes lets the dashboard pick up pushes from other environments quickly without scanning local logs or creating unnecessary writes on the dashboard host.

Within the recount window, if some logs for a day disappear and new usage on that day brings the recounted total for the source back up to or above the recorded total, `collect` replaces the total and undercounts by the missing usage.
The ledger stores daily usage totals, so detecting this case requires records for individual log files.

### Changing the collection time zone

For an existing `env`, `collect` keeps using the time zone from its latest month that records one, so retained logs stay on the same days even across a month boundary. When the configured `timeZone` differs, each run reports one warning, also available in `collect --json` under `problems`. An `env` with no saved time zone uses the configuration.

### Heartbeat in idle environments

`tabane collect` records `lastCollectedAt` whenever it writes the current month. On idle runs, it writes a heartbeat if that month has no file yet or its last collection timestamp is more than `collect.heartbeatHours` old. The default is 12 hours and the accepted range is 0–2,160 hours; `0` writes a heartbeat on every successful run. For older files without `lastCollectedAt`, the collector uses `updatedAt` to decide when a heartbeat is due.

A run counts as successful when at least one source is read, so a heartbeat can be written even if other sources fail. A run with no enabled sources also writes one, provided every configured source loaded. When no source is read at all (every enabled source fails, or a configured source cannot be loaded and no readable source remains), the run skips the idle heartbeat. That applies only when the run has no other write planned for the current month: a run that rewrites it anyway, such as `--reencrypt` or the migration of a plaintext file to encryption, updates `lastCollectedAt` even though every source failed.

An environment is marked stopped when more than `dashboard.staleCollectHours` have elapsed since its latest heartbeat. The default is 26 hours and the accepted range is 1–2,160 hours. If none of an environment's files has a heartbeat, the dashboard uses the latest `updatedAt`. See [the dashboard guide](DASHBOARD.md#problems) for the exact display.

#### Choosing the heartbeat interval and the stopped threshold

`collect.heartbeatHours` is read on each collector and `dashboard.staleCollectHours` on the dashboard host. On an idle but healthy environment, the timestamp the dashboard sees can be as old as the sum of:

1. **Heartbeat interval**: `collect.heartbeatHours` on the collector.
2. **Collection schedule**: one `tabane collect` interval, because the first run after the heartbeat interval has elapsed writes the heartbeat.
3. **Sync delay**: storage propagation plus one `tabane build` or `tabane watch --once --ledger` interval on the dashboard host.

Set `dashboard.staleCollectHours` above that sum, and add at least one more collection interval so a single late or missed run does not raise an alert:

```text
dashboard.staleCollectHours > collect.heartbeatHours + collection interval + sync delay + margin
```

Examples with a 15-minute sync delay and a margin of one collection interval:

- `collect.heartbeatHours: 12` (default), hourly collection: 12 + 1 + 0.25 + 1 = 14.25, so use 15 hours or more. The default of 26 also tolerates longer gaps.
- `collect.heartbeatHours: 1`, hourly collection: 1 + 1 + 0.25 + 1 = 3.25, so use 4 hours or more.
- `collect.heartbeatHours: 0`, hourly collection: 0 + 1 + 0.25 + 1 = 2.25, so use 3 hours or more.
- `collect.heartbeatHours: 0`, collection every 15 minutes: 0 + 0.25 + 0.25 + 0.25 = 0.75, so the minimum of 1 hour works.

With the default 12-hour heartbeat, a threshold below about 14 hours marks idle environments stopped even though they collect successfully. To use a shorter threshold, lower `collect.heartbeatHours` on every collector first. Each heartbeat rewrites the current month file, and with git storage it adds a commit and a push, so a shorter interval increases storage writes in idle environments.

### Overlapping runs

Runs that would write the same files at the same time take turns by holding a lock file:

- **Git storage**: operations lock `.git/tabane.lock` in the clone.
- **Folder and rclone storage**: a `tabane collect` that writes the ledger holds a lock from before it syncs and reads the ledger until it has finished writing and publishing. Rclone downloads for the dashboard (`tabane build`, the initial sync of `tabane serve`, and `tabane watch --ledger`) and the publishing of work results take the same lock.
- **Notification state**: `tabane watch` locks `watch-state.json.lock` in the state directory while it sends notifications and updates `watch-state.json`, so overlapping checks do not send the same notification twice.

For folder and rclone storage, the lock covers one physical storage directory (`storage.path`) in one environment. Different paths to the same directory share a lock. It does not coordinate separate environments, even when they sync the same folder or use the same rclone remote.

Folder and rclone runs take two lock files, both named after the storage directory's device and inode numbers:

1. One in `storage-locks` under the state directory (by default `~/.local/state/tabane` on Linux and macOS, `%LOCALAPPDATA%\tabane` on Windows). Use the same state directory for manual and scheduled runs, and for containers that share the storage directory.
2. One in the temporary location that older versions use, so that they also wait: `/tmp/tabane-locks-<uid>` on POSIX systems, or `tabane-locks` under the OS temporary directory where no user ID is available, as on Windows. On POSIX systems, tabane skips this second lock if the path exists but is not a private directory owned by the user.

A run waits up to 10 minutes for each lock, then fails with a timeout error.

A run can take over an existing lock only when the lock is more than 30 minutes old and its owner is gone. The owner counts as gone if the process with the recorded PID has exited, or if the lock started more than one minute before the host's estimated boot time. The one-minute margin allows for clock adjustments. This recovers locks after a reboot even if another process has reused the PID. A container restart alone can still leave a lock blocked by a reused PID.

Because the wait is shorter than the takeover age, a run that starts soon after a crash can time out even though the crashed process has exited. Later runs can take over the lock once it is more than 30 minutes old.

### How fast changes appear

End-to-end delay from using an AI CLI in one environment to seeing it on the dashboard is the sum of three steps:

1. **Collection**: up to 1 hour until the hourly `tabane collect` runs on that environment (or immediately if you run `tabane collect` manually).
2. **Storage propagation**: immediate for git push and rclone copy; a few seconds to a few minutes for a desktop sync folder client (Google Drive, OneDrive, Dropbox, Syncthing).
3. **Rendering**: up to 15 minutes until `tabane build` runs on the dashboard host. `tabane build` pulls from git or rclone before rendering.

If you use `tabane serve` instead of `tabane build`, `tabane serve` pulls storage once at startup and re-reads local files on each browser reload. With a synced folder, reloading the page shows newly synced files right away. With git or rclone, run a pull or restart `tabane serve` to fetch remote updates.

### Publishing task results

On each environment that runs `tabane-work`, run this command after `tabane collect` in the same scheduled job:

```sh
tabane-work results --json | tabane work-results publish
```

Enable encryption before publishing. To omit recent task titles, use `tabane-work results --json --counts-only`. Both formats include project IDs. The command replaces `work/<env>.json.age`
in the shared ledger using the same recipients as the month files. Use `--file <path>` to read a
saved JSON result instead of stdin. The dashboard groups the latest snapshots by project,
shows the original day span for each environment and marks snapshots stale after 26 hours.

## Adding another environment

You need the dashboard host's public key (`age1...`). It was printed when you ran `tabane init` on the dashboard host, and it is also stored in the header comment of `dashboard.key` and in `encryption.recipients` in the dashboard host's `config.json`.

1. Install tabane in the new environment with Node.js 22.13+ (22.x) or 23.4+. Follow the [Git installation steps](../README.md#install), or install a verified package archive built from the same revision.

2. Prepare the shared storage in the new environment:
   - **git**: clone the private ledger repository locally and configure a deploy key (or SSH key) for this environment. `tabane init` does not create this directory.
   - **folder**: verify the synced folder is present locally. If the tabane folder inside it is missing, `tabane init` creates it with mode 700; it never creates the synced folder itself.
   - **rclone**: configure the rclone remote (for example, an SFTP remote restricted to one directory over a private network). `tabane init` creates the local staging directory.

   tabane runs git and rclone with only the environment variables they need: `PATH`, `HOME`, user and locale (`USER`, `LOGNAME`, `LANG`, `LC_*`, `TZ`), temporary and XDG folders, the ssh agent and askpass helpers (`SSH_AUTH_SOCK`, `SSH_ASKPASS`, `GIT_SSH`, `GIT_SSH_COMMAND`, `GIT_ASKPASS`, `GIT_TERMINAL_PROMPT`), git config locations and entries (`GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, `GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>`, `GIT_CONFIG_VALUE_<n>`), `RCLONE_*`, proxy and CA settings, and the Windows system variables. Other variables, such as API keys or a `GH_TOKEN` read by a credential helper, are not passed: use an ssh key, the credential helper's own store, `RCLONE_*` variables or the rclone config file.

3. Initialize tabane with a pseudonym for `--env` and the dashboard's public key:

   ```sh
   tabane init --env workstation --storage git --path ~/tabane-ledger --dashboard-key age1... --time-zone UTC
   ```

   Use a pseudonym (such as `laptop`, `workstation`, or `server-1`), not a real host name: the `--env` name appears in storage folder paths. Set the same IANA `--time-zone` in every environment that shares a ledger so daily boundaries match.

4. Verify configuration, permissions, storage, and local sources:

   ```sh
   tabane doctor
   tabane preview
   ```

5. Run the first collection. Because this environment has no ledger history yet, the first run reads all logs your AI CLIs still retain:

   ```sh
   tabane collect
   ```

6. If you use Claude Code in this environment and want rate-limit windows recorded, add the status-line hook to Claude Code's settings:

   ```json
   { "statusLine": { "type": "command", "command": "tabane hook claude-statusline --print" } }
   ```

7. Enable the hourly `tabane collect` timer or scheduled task using one of the templates in `examples/`.

## Register account labels at setup

Verify the account signed into each CLI and choose a pseudonym for it. Use the same pseudonym for the same account on every collector. A terminal `tabane init` prompts for Claude, Codex and Gemini (`agy`). Press Enter for an unused source. For scripts and additional sources, repeat `--account <source=label>`.

```sh
tabane init --env workstation --storage folder --path ~/ledger \
  --account claude=personal --account codex=personal --account agy=work-gemini
tabane status --json
tabane collect
```

`status` shows names on the available local quotas. The first collection records those names in the encrypted ledger for the dashboard. Collection warns about quotas whose names still need to be set.

## Multiple Claude or Codex accounts

Set `sources.claude.account` or `sources.codex.account` to a pseudonym if that collector reads one account for the CLI. For multiple accounts on one collector, use an `accounts` array in place of `account`. Give each profile a unique `name` and point `dir` at its Claude projects or Codex sessions directory so token logs stay distinct.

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

Set each Claude profile's status-line command to `tabane hook claude-statusline --account primary` or the matching profile name. You can alternatively set `TABANE_ACCOUNT` in that profile's environment. The flag takes precedence. A profile can also set `snapshot` to read a dedicated Claude status-line snapshot. Reuse the same pseudonym on collectors that read the same account for a given CLI.

To register profiles at setup, save the contents of `sources` as a JSON object and pass it to `tabane init --source-config sources.json`. Run `tabane status --json` on the collector to check the individual profile names.

### Gemini profiles

For multiple Gemini accounts, define `agy.accounts` in the same sources file. Each profile has a `name` and can set `dir` or `snapshot` to its dedicated Antigravity directory or quota snapshot. When using `agy.accounts`, put these paths on the profiles. The parent `agy.dir` and `agy.snapshot` cannot be combined with `agy.accounts`. If profiles share the status-line snapshot, run `tabane hook agy-statusline --account <name>` in each profile so its readings carry their own names. A shared log or snapshot without account names cannot identify the profiles.

## File locations

### Config and state

| Files                                                            | Linux and macOS                                                            | Windows                 | Override            |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------- | ------------------- |
| `config.json`, `machine.key`, `dashboard.key`                    | `~/.config/tabane`, or `$XDG_CONFIG_HOME/tabane` when that is absolute     | `%APPDATA%\tabane`      | `TABANE_CONFIG_DIR` |
| Status-line snapshots, watch state and OpenRouter credit history | `~/.local/state/tabane`, or `$XDG_STATE_HOME/tabane` when that is absolute | `%LOCALAPPDATA%\tabane` | `TABANE_STATE_DIR`  |

`TABANE_CONFIG_DIR` and `TABANE_STATE_DIR` must be absolute paths or start with `~/`. If you set them, set them in the scheduler's environment too (systemd unit, launchd job, Task Scheduler), or scheduled runs read a different config.

### Source logs

| Source                | Default folder                                                                                    | Config key       |
| --------------------- | ------------------------------------------------------------------------------------------------- | ---------------- |
| Claude Code           | `$CLAUDE_CONFIG_DIR/projects` when set, else `~/.config/claude/projects` and `~/.claude/projects` | `sources.claude` |
| Codex CLI             | `$CODEX_HOME/sessions` when set, else `~/.codex/sessions`                                         | `sources.codex`  |
| Antigravity CLI (agy) | `~/.gemini/antigravity-cli`                                                                       | `sources.agy`    |
| Grok Build CLI        | `~/.grok/sessions`                                                                                | `sources.grok`   |

These four sources are enabled by default. Set a source to `false` (or `{ "enabled": false }`) to skip it, and set its `dir` to read another folder; `dir` replaces the default, including the environment variable. For a Codex folder named `sessions`, tabane also reads the `archived_sessions` folder next to it. tabane reads `CLAUDE_CONFIG_DIR` and `CODEX_HOME` from its own environment, so a scheduled run needs them as well; setting `dir` avoids that. OpenRouter and herdr workspace usage stay off until you enable them.

```json
{ "sources": { "grok": false, "codex": { "dir": "~/work/codex-home/sessions" } } }
```

## Serving the dashboard behind authentication

Set `dashboard.defaultTheme` to `"dark"` or `"light"` to match surrounding pages, or use the default `"system"`. Use `dashboard.links` for up to six related pages, for example `[{ "label": "Overview", "href": "/overview" }]`. The dashboard keeps all account cards visible on initial load, and shows the attention banner when any active quota, collector, or storage issue needs review.

`tabane build -o <path>` creates a single self-contained HTML file that makes no external network requests. To view it from another device, serve that static file through a web server with HTTPS and authentication, and disable caching so stale reports are not retained by browsers or proxies.

### File permissions

`tabane build` always writes its output atomically with mode `600` (readable only by your user). Do not run tabane as `root` and do not relax permissions on your tabane config or key directory.

Instead, build to a private path and copy the rendered HTML into the web server's document root with `install` so the web server user or group can read only the published copy:

```sh
tabane build -o /path/to/private/tabane-report.html
install -m 640 -g web-group /path/to/private/tabane-report.html /path/to/web-root/index.html
```

- Keep `/path/to/private/tabane-report.html` mode `600`.
- Replace `web-group` with your web server's group (for example `nginx`, `apache`, or `caddy`), and make sure the user running `tabane build` is a member of that group or owns `/path/to/web-root`. If you cannot set the group, restrict `/path/to/web-root` to the web server and use `-m 644`.
- [examples/systemd/tabane-build.service](../examples/systemd/tabane-build.service) includes a commented `ExecStartPost` line for this `install` step.

Always serve Basic Auth over HTTPS (or over an encrypted private network such as a VPN). Plain HTTP sends credentials on every request.

### Apache

Use `htpasswd -cB` to create a password file outside the web root, such as `/path/to/private/apache.htpasswd`.

```apache
<VirtualHost *:443>
    ServerName dashboard.example.invalid
    DocumentRoot /path/to/web-root

    # Configure TLS certificates here (SSLEngine on, SSLCertificateFile, SSLCertificateKeyFile)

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

Enable `mod_headers` (`a2enmod headers`) if it is not already active.

### nginx

Use `htpasswd -cB` to create a password file outside the web root, such as `/path/to/private/nginx.htpasswd`.

```nginx
server {
    listen 443 ssl;
    server_name dashboard.example.invalid;

    # Configure ssl_certificate and ssl_certificate_key here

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

Generate a bcrypt hash with `caddy hash-password`. Replace `example-viewer` and `<bcrypt-hash>` with the account name and hash.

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

## Notifications

`tabane watch` checks rate-limit windows and sends alerts at two thresholds:

- **Caution** (`goals.cautionPercent`, default `70`): early notice that a window is approaching its limit.
- **Critical** (`goals.warnPercent`, default `90`): warning that the window is close to exhaustion.

Set `goals.cautionPercent` below `goals.warnPercent`. Each notification channel sends each level at most once per account window per reset cycle. If both thresholds are first reached in the same check, the channel sends only critical. The watcher checks current windows with fresh numeric usage. For a window without a reset timestamp, it uses the observation date in the configured `timeZone` as the cycle key.

The watcher records successful deliveries in `watch-state.json` in tabane's state directory. The defaults are `~/.local/state/tabane` on Linux and macOS and `%LOCALAPPDATA%\tabane` on Windows. On Linux and macOS, an absolute `XDG_STATE_HOME` changes the base directory. `TABANE_STATE_DIR` overrides the entire path. Notification language follows `dashboard.lang` (`"en"` or `"ja"`). For a stopped collection the file also keeps, under `observed`, when the announcing check was taken; a check that started earlier and finished later does not clear the notification.

### Ledger and local checks

- **`tabane watch --ledger`** syncs shared storage and reads all environments' month files. It uses `dashboard.identityFile` for the encrypted ledger and checks shared rate limits per inferred account. It also alerts once per environment when the environment exceeds `dashboard.staleCollectHours` without collecting. After the environment collects again, a subsequent stoppage can trigger a new alert. For each source in `goals.monthlyBudgetUsd`, it sends one critical alert per notification channel per calendar month (in the configured `timeZone`) once spend across all environments reaches `goals.warnPercent` of the budget. Budgets have no caution alert, and the alert is not repeated in the same month even if spend drops below the threshold and reaches it again. Run this on the dashboard host, typically with `tabane watch --once --ledger` every 15 minutes.
- **`tabane watch`** checks the accounts reported by this environment's local CLI sources. Use it for a single-environment setup or workstation desktop notifications. It does not check monthly budgets.

Without `--once`, the watcher stays resident. When a check fails on storage, such as a sync that cannot reach the remote or a lock that times out, it prints the error and a warning to stderr and checks again after the normal interval. Other errors, and invalid configuration or options at startup, end the command with exit code 1. With `--once`, every failed check exits with code 1 so the scheduler can report it.

With `--once`, the command also exits with code 1 when at least one notification could not be delivered, for example because a webhook URL or Slack token was revoked, even if other channels received it. Each failure is printed to stderr as a `Warning:` line. Failed deliveries are not recorded, so the next run retries them on the channels that failed. Warnings about reading sources or ledger files do not change the exit code on their own. Without `--once`, a failed delivery prints the same warning and the watcher keeps running.

### Incoming webhook (Slack or Discord)

1. Save the HTTPS webhook URL in a separate mode-600 file outside shared storage:

   ```sh
   umask 077
   touch ~/.config/tabane/webhook
   chmod 600 ~/.config/tabane/webhook
   ```

   Save the URL as the only line in the file using a local editor.

2. Point `notify.webhookUrlFile` at that file in `~/.config/tabane/config.json`:

   ```json
   {
     "goals": { "cautionPercent": 70, "warnPercent": 90 },
     "notify": {
       "webhookUrlFile": "~/.config/tabane/webhook"
     }
   }
   ```

tabane posts JSON containing both `text` (Slack-compatible) and `content` (Discord-compatible). Files readable by group or others are refused on POSIX systems.

### Slack bot (`chat.postMessage`)

Use a Slack bot token when you prefer app-scoped posting over incoming webhooks.

1. In your Slack app settings, add the **`chat:write`** bot token scope and install the app to your workspace.
2. Invite the bot to the target channel. Set `notify.slack.channel` to an ID beginning with `C`, `G`, or `D` followed by at least six uppercase ASCII letters or digits, or a name beginning with `#` followed by one or more lowercase ASCII letters, digits, underscores, or hyphens. Both forms have an 80-character limit.
3. Provide the bot token either in a mode-600 file or in an environment variable:

   - **File (`notify.slack.botTokenFile`)**:

     ```sh
     umask 077
     touch ~/.config/tabane/slack-bot-token
     chmod 600 ~/.config/tabane/slack-bot-token
     ```

     Save the bot token as the only line in the file using a local editor.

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

   - **Environment variable (`notify.slack.botTokenEnv`)**:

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

     Pass the variable named in `botTokenEnv` through your service manager's private environment file (mode 600). Set exactly one of `botTokenEnv` and `botTokenFile`.

### Desktop notifications

Set `"desktop": true` under `notify` in `config.json`:

```json
{
  "notify": { "desktop": true }
}
```

- **macOS**: uses `osascript` (`display notification`).
- **Linux**: uses `notify-send` (requires a desktop notification daemon and a session bus such as `DBUS_SESSION_BUS_ADDRESS`).
- **Windows**: desktop notifications are not supported; use a webhook or Slack bot instead.

### agmsg notifications

Set `"notify": { "agmsg": { "team": "team-a", "from": "tabane", "to": "worker-1" } }` in `config.json`.
Each name must start with an ASCII letter or digit and may contain up to 63 more ASCII letters,
digits, periods, underscores or hyphens. The channel is off when the setting is omitted.

tabane calls the agmsg send script with Bash to deliver quota alerts. The script defaults to
`~/.agents/skills/agmsg/scripts/send.sh`. Set `notify.agmsg.sendScript` to an absolute path or a path
starting with `~/` to use a different installation. Collection-stop alerts stay on the existing channels.

### herdr notifications

Set `"notify": { "herdr": true }` in `config.json` to show quota alerts in herdr with the request
sound. By default, tabane finds `herdr` on the command search path. Set `notify.herdr` to an object
with an absolute `bin` path to choose a different binary. Collection-stop alerts stay on the existing
channels. Omit this setting to leave the channel off.

## herdr workspace usage (experimental)

On a collector with ledger encryption enabled, add this to the `sources` object in `config.json`.

```json
{ "herdr": { "enabled": true } }
```

tabane uses `herdr` on the command search path. An optional `bin` field selects an absolute executable
path. `collect` and the Claude and Antigravity status-line hooks sample `herdr api snapshot` with a
one-second timeout. A failed sample leaves the previous local cache available. The mode-600
`herdr-workspaces.json` state file holds up to 5,000 mappings usable for 90 days after their last
observation. tabane keeps this file outside ledger sync.

Claude and Codex logs with a known native session ID contribute to the workspace card. All logs still
contribute to the regular totals. During a recount, the latest known workspace label applies to the
session. Labels are stripped of control characters and UUIDs and limited to 50 characters. Identical
labels are grouped together in the dashboard. Workspace totals are written to encrypted month
files and omitted from `tabane preview` and plaintext month files.

## Upgrading and rollback

### Upgrading

1. Build the intended Git revision following the [installation steps](../README.md#install) and install its archive in each environment:

   ```sh
   npm install -g ./tabane.tgz
   ```

2. Verify the configuration and local sources:

   ```sh
   tabane doctor
   tabane preview
   ```

3. Run a collection and rebuild the dashboard on the dashboard host:

   ```sh
   tabane collect
   tabane build -o /path/to/private/tabane-report.html
   ```

Ledger files use a versioned JSON schema (`version: 1`). Existing history is preserved across upgrades.

### Rollback

1. Reinstall the archive from the previous known-good Git revision:

   ```sh
   npm install -g ./tabane-previous.tgz
   ```

2. Check `tabane doctor`. Because `config.json` uses strict schema validation, remove any configuration keys that were introduced in the newer release and are unknown to the older version.
3. Re-run `tabane collect` and `tabane build`. If you use git storage and want to inspect prior ledger states, the repository's commit history retains earlier month snapshots.

## Troubleshooting

### Run `tabane doctor` first

```sh
tabane doctor
```

`tabane doctor` checks five things in order and prints `ok`, `warn`, or `fail` for each:

1. **Config**: loads and validates `config.json` against the strict schema.
2. **Keys**: checks that `encryption.identityFile` and `dashboard.identityFile` (when set) are regular files readable only by your user (`chmod 600` or `400` on POSIX).
3. **Notification secrets**: when `notify.webhookUrlFile` or `notify.slack.botTokenFile` is set, warns if the file is missing or accessible by group or others. These files only affect `tabane watch`, so the result is a warning.
4. **Storage**: verifies `storage.path` exists, is a directory, and is writable.
5. **Sources**: runs a local status read across enabled sources other than OpenRouter and reports per-source failures as warnings. For agy it also warns how many of the conversation databases changed in the last 24 hours could not be read (locked, damaged or an unknown schema). `tabane collect` prints the same warning for the period it recounts. When OpenRouter is enabled, `doctor` checks only its key and does not call the API: it warns if the key is missing, malformed or in a file accessible by group or others. As in `tabane collect`, the environment variable (`keyEnv`, or the default for the mode) takes precedence over `keyFile`. An `ok` for the key does not mean that OpenRouter accepts it.

`tabane doctor` and `tabane status` read the last 24 hours of local logs. If a reader discards invalid usage records, for example because of bad timestamps, `tabane doctor` replaces the `ok  sources` line with a warning showing only the source ID and count. `tabane status --json` reports counts by source ID in `droppedEvents` (`{}` if none). These counts leave quota checks, plain `status` output and exit codes unchanged.

Exit code is `0` when config, keys, and storage pass (even if a notification secret or an optional source warns), and `1` on any `fail`.

`tabane status` exits with `2` when a window with a fresh reading reaches `goals.warnPercent`, otherwise with `1` when a source cannot be read. Other commands exit with `1` on an error. Set `TABANE_DEBUG=1` to print the stack trace after an error message.

### Check quota across environments

Run `tabane status --ledger --json` to combine local quota with the current and previous ledger months already on disk. It leaves out readings older than 24 hours and windows that have reset since a reading more than six hours old. The command skips OpenRouter, performs no storage sync or writes, and includes ledger read failures in `failures` while still returning local windows. If the dashboard reports a profile without quota readings, check that profile’s sign-in on the collector.

### An environment is shown as stopped

Look for the `stopped` badge in **Last collection** in the **Work locations** table and `{env}: no collection for {hours} h (last {at})` under **Problems**. Both appear once the latest collection is older than `dashboard.staleCollectHours` (26 hours by default).

The same column shows the collector build version. The summary can report partial totals before the stopped badge appears when collections for the current day are still missing.

Start with the affected environment's scheduler.

1. **Scheduler state**:
   - Linux systemd: `systemctl --user list-timers tabane-collect.timer` and `journalctl --user -u tabane-collect.service -n 50`.
   - Linux headless servers: confirm `loginctl enable-linger "$USER"` is enabled so user timers run while logged out.
   - macOS launchd: `launchctl list | grep tabane`.
   - Windows: check Task Scheduler's Last Run Result for the `tabane-collect` task.
2. **Power or network state**: if the environment was shut down or offline, run `tabane collect` and rebuild the dashboard after the new collection timestamp reaches shared storage.
3. **Manual run**: run `tabane collect` interactively to see storage push errors, SSH key issues, or missing `PATH` entries (common when Node.js is installed via a version manager that systemd or cron does not load).
4. **Threshold tuning**: if you only start the host occasionally, raise `dashboard.staleCollectHours` in the dashboard host's `config.json`. If an idle environment that collects successfully is marked stopped, the threshold is too short for its `collect.heartbeatHours`; see [choosing the heartbeat interval and the stopped threshold](#choosing-the-heartbeat-interval-and-the-stopped-threshold).

### Nothing appears after a push

1. Confirm `tabane collect` reported `Published: yes` (for git or rclone) and check that `data/<env>/<YYYY-MM>.json.age` exists in the remote repository or synced folder.
2. Verify `storage.branch` matches on both the collector and the dashboard host (default `main`).
3. Wait for the next 15-minute `tabane build`, or run `tabane build` manually. If you use `tabane serve`, pull the git repo or restart `tabane serve` and reload the browser.
4. Check the **Problems** section at the bottom of the dashboard. Files that fail decryption, schema parsing, or path verification are omitted from charts and listed there.
5. If usage appears under an adjacent day, check that `timeZone` in `config.json` matches across all environments.

### Decrypt failures

When a month file cannot be decrypted, `tabane build` omits that month and lists an error under **Problems**; `tabane collect` refuses to overwrite its own unreadable month file so recorded history is not lost.

Common causes and fixes:

1. **Missing or wrong `dashboard.identityFile`**: on the dashboard host, confirm `dashboard.identityFile` points to the private key whose public key (`age1...`) is listed in `encryption.recipients` on every collector.
2. **Key permissions too open**: on POSIX systems, tabane refuses key files accessible by group or others. Run `chmod 600 ~/.config/tabane/*.key`.
3. **Collector used the wrong recipient**: fix `encryption.recipients` in that environment's `config.json` to include the dashboard's public key, then re-encrypt all of its months using its own local key:

   ```sh
   tabane collect --reencrypt
   ```

4. **Mixed plaintext and encrypted files**: if both `<YYYY-MM>.json` and `<YYYY-MM>.json.age` exist for the same month, tabane prefers the encrypted file and reports the ignored plaintext duplicate under **Problems**. When `tabane collect` rewrites that month as encrypted, it removes the stray plaintext copy.
