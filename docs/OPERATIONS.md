# Operations

This guide covers day-to-day operation of tabane across multiple machines: scheduling, adding machines, serving the HTML report behind authentication, notifications, upgrades, and troubleshooting.

## Recommended schedule

Run two different schedules depending on each machine's role:

| Role              | Command                        | Interval         | Purpose                                                             |
| ----------------- | ------------------------------ | ---------------- | ------------------------------------------------------------------- |
| Every machine     | `tabane collect`               | Every 1 hour     | Read local CLI logs, update this machine's month files, and publish |
| Dashboard machine | `tabane build -o <path>`       | Every 15 minutes | Sync all machines' files and render the static HTML dashboard       |
| Dashboard machine | `tabane watch --once --ledger` | Every 15 minutes | Check rate-limit windows across all accounts and send alerts if due |

Ready-to-edit scheduler templates are in [examples/systemd/tabane-collect.service](../examples/systemd/tabane-collect.service), [examples/cron/crontab.example](../examples/cron/crontab.example), [examples/launchd/tabane-collect.plist](../examples/launchd/tabane-collect.plist), and [examples/windows/register-tabane-collect.ps1](../examples/windows/register-tabane-collect.ps1).

### Why `collect` and `build` run on separate schedules

`tabane collect` and `tabane build` do different work:

- `tabane collect` reads local AI CLI logs, merges the last 14 days into this machine's encrypted month files, and publishes changes (a git commit and push, or an rclone upload).
- `tabane build` does not read local CLI logs and never writes to the ledger. It pulls the latest files from storage, decrypts every machine's months with the dashboard key, and renders one HTML file.

Running `build` every 15 minutes lets the dashboard pick up pushes from other machines quickly without scanning local logs or creating unnecessary writes on the dashboard machine.

### Heartbeat on idle machines

When a machine has no new token usage, `tabane collect` still records a `lastCollectedAt` timestamp in the machine's current month file at most once every 12 hours. This proves the collector is still alive without producing hourly empty commits.

If a machine does not record a collection for `dashboard.staleCollectHours` (default `26` hours), the dashboard marks that machine as stopped and lists it under **Problems**.

### How fast changes appear

End-to-end delay from using an AI CLI on one machine to seeing it on the dashboard is the sum of three steps:

1. **Collection**: up to 1 hour until the hourly `tabane collect` runs on that machine (or immediately if you run `tabane collect` manually).
2. **Storage propagation**: immediate for git push and rclone copy; a few seconds to a few minutes for a desktop sync folder client (Google Drive, OneDrive, Dropbox, Syncthing).
3. **Rendering**: up to 15 minutes until `tabane build` runs on the dashboard machine. `tabane build` pulls from git or rclone before rendering.

If you use `tabane serve` instead of `tabane build`, `tabane serve` pulls storage once at startup and re-reads local files on each browser reload. With a synced folder, reloading the page shows newly synced files right away. With git or rclone, run a pull or restart `tabane serve` to fetch remote updates.

## Adding another machine

You need the dashboard machine's public key (`age1...`). It was printed when you ran `tabane init` on the dashboard machine, and it is also stored in the header comment of `dashboard.key` and in `encryption.recipients` in the dashboard machine's `config.json`.

1. Install tabane on the new machine (Node.js 22.5 or later):

   ```sh
   npm install -g tabane
   ```

2. Prepare the shared storage on the new machine:
   - **git**: clone the private ledger repository locally and configure a deploy key (or SSH key) for this machine.
   - **folder**: verify the synced folder is present locally.
   - **rclone**: configure the rclone remote (for example, an SFTP remote restricted to one directory over a private network).

3. Initialize tabane with a pseudonym for `--env` and the dashboard's public key:

   ```sh
   tabane init --env workstation --storage git --path ~/tabane-ledger --dashboard-key age1... --time-zone UTC
   ```

   Use a pseudonym (such as `laptop`, `workstation`, or `server-1`), not a real host name: the `--env` name appears in storage folder paths. Set the same IANA `--time-zone` on every machine that shares a ledger so daily boundaries match.

4. Verify configuration, permissions, storage, and local sources:

   ```sh
   tabane doctor
   tabane preview
   ```

5. Run the first collection. Because this machine has no ledger history yet, the first run reads all logs your AI CLIs still retain:

   ```sh
   tabane collect
   ```

6. If you use Claude Code on this machine and want rate-limit windows recorded, add the status-line hook to Claude Code's settings:

   ```json
   { "statusLine": { "type": "command", "command": "tabane hook claude-statusline --print" } }
   ```

7. Enable the hourly `tabane collect` timer or scheduled task using one of the templates in `examples/`.

## Serving the dashboard behind authentication

`tabane build -o <path>` creates a single self-contained HTML file that makes no external network requests. To view it from another device, serve that static file through a web server with HTTPS and authentication, and disable caching so stale reports are not retained by browsers or proxies.

### File permissions

`tabane build` always writes its output atomically with mode `600` (readable only by your user). Do not run tabane as `root` and do not relax permissions on your tabane config or key directory.

Instead, build to a private path and copy the rendered HTML into the web server's document root with `install` so the web server user or group can read only the published copy:

```sh
tabane build -o /path/to/private/tabane-report.html
install -m 640 -g www-data /path/to/private/tabane-report.html /var/www/tabane/index.html
```

- Keep `/path/to/private/tabane-report.html` mode `600`.
- Replace `www-data` with your web server's group (for example `nginx`, `apache`, or `caddy`), and make sure the user running `tabane build` is a member of that group or owns `/var/www/tabane`. If you cannot set the group, restrict `/var/www/tabane` to the web server and use `-m 644`.
- [examples/systemd/tabane-build.service](../examples/systemd/tabane-build.service) includes a commented `ExecStartPost` line for this `install` step.

Always serve Basic Auth over HTTPS (or over an encrypted private network such as a VPN). Plain HTTP sends credentials on every request.

### Apache

Create a password file outside the web root (for example `/etc/apache2/tabane.htpasswd` with `htpasswd -cB`):

```apache
<VirtualHost *:443>
    ServerName dashboard.example.invalid
    DocumentRoot /var/www/tabane

    # Configure TLS certificates here (SSLEngine on, SSLCertificateFile, SSLCertificateKeyFile)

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

Enable `mod_headers` (`a2enmod headers`) if it is not already active.

### nginx

Create a password file outside the web root (for example `/etc/nginx/tabane.htpasswd` with `htpasswd -cB`):

```nginx
server {
    listen 443 ssl;
    server_name dashboard.example.invalid;

    # Configure ssl_certificate and ssl_certificate_key here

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

Generate a bcrypt hash with `caddy hash-password`:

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

## Notifications

`tabane watch` checks rate-limit windows and sends alerts at two thresholds:

- **Caution** (`goals.cautionPercent`, default `70`): early notice that a window is approaching its limit.
- **Critical** (`goals.warnPercent`, default `90`): warning that the window is close to exhaustion.

Each channel notifies at most once per alert level per reset cycle. Sent alert keys are stored in `watch-state.json` inside tabane's state directory (`~/.local/state/tabane` on Linux and macOS, `%LOCALAPPDATA%\tabane` on Windows, or `TABANE_STATE_DIR`). Notification message language follows `dashboard.lang` (`"en"` or `"ja"`).

### Ledger mode vs. local mode

- **`tabane watch --ledger`** (recommended on the dashboard machine, typically `tabane watch --once --ledger` every 15 minutes): reads all machines' encrypted months using `dashboard.identityFile`, infers shared accounts across machines, and checks each account's windows once. Because it needs the dashboard key, run it only on the dashboard machine.
- **`tabane watch`** (without `--ledger`): reads only this machine's local CLI sources and checks each account on this machine. Use this on a single-machine setup or if you want local desktop notifications on a workstation.

### Incoming webhook (Slack or Discord)

1. Save the HTTPS webhook URL in a mode-600 file outside your config and storage directories:

   ```sh
   umask 077
   printf '%s\n' 'https://hooks.example.invalid/services/REPLACE/WITH/TOKEN' > ~/.config/tabane/webhook
   chmod 600 ~/.config/tabane/webhook
   ```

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
2. Invite the bot user to the target channel (`/invite @your-bot`).
3. Provide the bot token either in a mode-600 file or in an environment variable:

   - **File (`notify.slack.botTokenFile`)**:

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

   - **Environment variable (`notify.slack.botTokenEnv`)**:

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

     Pass `TABANE_SLACK_BOT_TOKEN` through your service manager's private environment file (mode 600) rather than embedding it in unit files or `config.json`.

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

## Upgrading and rollback

### Upgrading

1. Install the newer release on each machine:

   ```sh
   npm install -g tabane@latest
   ```

2. Verify the configuration and local sources:

   ```sh
   tabane doctor
   tabane preview
   ```

3. Run a collection and rebuild the dashboard on the dashboard machine:

   ```sh
   tabane collect
   tabane build -o /path/to/private/tabane-report.html
   ```

Ledger files use a versioned JSON schema (`version: 1`). Existing history is preserved across upgrades.

### Rollback

1. Reinstall the previous known-good version:

   ```sh
   npm install -g tabane@<previous-version>
   ```

2. Check `tabane doctor`. Because `config.json` uses strict schema validation, remove any configuration keys that were introduced in the newer release and are unknown to the older version.
3. Re-run `tabane collect` and `tabane build`. If you use git storage and want to inspect prior ledger states, the repository's commit history retains earlier month snapshots.

## Troubleshooting

### Run `tabane doctor` first

```sh
tabane doctor
```

`tabane doctor` checks four things in order and prints `ok`, `warn`, or `fail` for each:

1. **Config**: loads and validates `config.json` against the strict schema.
2. **Keys**: checks that `encryption.identityFile` and `dashboard.identityFile` (when set) are regular files readable only by your user (`chmod 600` or `400` on POSIX).
3. **Storage**: verifies `storage.path` exists, is a directory, and is writable.
4. **Sources**: runs a local status read across enabled sources and reports per-source failures as warnings.

Exit code is `0` when config, keys, and storage pass (even if an optional source warns), and `1` on any `fail`.

### A machine is shown as stopped

The dashboard marks a machine as stopped and lists it under **Problems** when its latest `lastCollectedAt` heartbeat is older than `dashboard.staleCollectHours` (default `26` hours).

Check on the affected machine:

1. **Scheduler state**:
   - Linux systemd: `systemctl --user list-timers tabane-collect.timer` and `journalctl --user -u tabane-collect.service -n 50`.
   - Linux headless servers: confirm `loginctl enable-linger "$USER"` is enabled so user timers run while logged out.
   - macOS launchd: `launchctl list | grep tabane`.
   - Windows: check Task Scheduler's Last Run Result for the `tabane-collect` task.
2. **Power or network state**: if the machine was shut down or offline for more than 26 hours, the warning clears after the next successful `tabane collect` and dashboard rebuild.
3. **Manual run**: run `tabane collect` interactively to see storage push errors, SSH key issues, or missing `PATH` entries (common when Node.js is installed via a version manager that systemd or cron does not load).
4. **Threshold tuning**: if a machine is intentionally powered on less often, raise `dashboard.staleCollectHours` in the dashboard machine's `config.json`.

### Nothing appears after a push

1. Confirm `tabane collect` reported `Published: yes` (for git or rclone) and check that `data/<env>/<YYYY-MM>.json.age` exists in the remote repository or synced folder.
2. Verify `storage.branch` matches on both the collecting machine and the dashboard machine (default `main`).
3. Wait for the next 15-minute `tabane build`, or run `tabane build` manually. If you use `tabane serve`, pull the git repo or restart `tabane serve` and reload the browser.
4. Check the **Problems** section at the bottom of the dashboard. Files that fail decryption, schema parsing, or path verification are omitted from charts and listed there.
5. If usage appears under an adjacent day, check that `timeZone` in `config.json` matches across all machines.

### Decrypt failures

When a month file cannot be decrypted, `tabane build` omits that month and lists an error under **Problems**; `tabane collect` refuses to overwrite its own unreadable month file so recorded history is not lost.

Common causes and fixes:

1. **Missing or wrong `dashboard.identityFile`**: on the dashboard machine, confirm `dashboard.identityFile` points to the private key whose public key (`age1...`) is listed in `encryption.recipients` on every collecting machine.
2. **Key permissions too open**: on POSIX systems, tabane refuses key files accessible by group or others. Run `chmod 600 ~/.config/tabane/*.key`.
3. **Collecting machine used the wrong recipient**: fix `encryption.recipients` in that machine's `config.json` to include the dashboard's public key, then re-encrypt all of its months using its own machine key:

   ```sh
   tabane collect --reencrypt
   ```

4. **Mixed plaintext and encrypted files**: if both `<YYYY-MM>.json` and `<YYYY-MM>.json.age` exist for the same month, tabane prefers the encrypted file and reports the ignored plaintext duplicate under **Problems**. Running `tabane collect` on that machine cleans up the stray plaintext copy.
