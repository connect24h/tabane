# tabane

tabane shows token usage and remaining quota across your development environments.
If you use one account on a laptop and a development VM, you can compare usage by environment and see how much quota the account has left.

[日本語](README.ja.md) · [Storage setup and sample dashboard](docs/SETUP.md) · [Share task counts and Stratum session metrics](docs/STRATUM.md)

For task management, [install all three tools](https://github.com/connect24h/tabane-work/blob/main/docs/STRATUM.md) and [register each existing checkout](https://github.com/connect24h/tabane-work/blob/main/docs/PROJECTS.md) where you work on it.
`tabane collect` tracks usage. tabane-work keeps the project registry and task counts.

![Claude and Codex quotas, work locations and daily tokens for two sample environments](docs/images/dashboard.png)

Each environment collects usage from local logs and writes monthly files to a private Git repository, a synced folder or an rclone remote.
You don't need a tabane account or a dedicated server.
If Claude Code deletes older conversations, the daily totals already in the ledger remain available.

The ledger records dates, models, token counts, costs and quota percentages.
Optional herdr aggregation adds workspace labels.
The collector omits prompts, log paths, host names and provider account IDs.
Run `tabane preview` to inspect pending changes as JSON.

By default, tabane encrypts files with [age](https://age-encryption.org) using the dashboard's public key.
The storage provider can still see environment names, months and file sizes.

Version 0.7 (`0.7.0-beta.1`) is a public beta. The ledger format may change before 1.0. See [CHANGELOG.md](CHANGELOG.md).

## Supported tools

To add a tool missing from the table, use a [declarative source definition](#add-your-own-sources) or a local plugin.

| CLI                   | Token counts                                   | Cost                                              | Quota used (%)                                                                       |
| --------------------- | ---------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Claude Code           | Input, output, cache reads and writes          | Estimate at API prices for known models           | 5-hour and weekly windows from the status line                                       |
| Codex CLI             | Input, output, cache reads and writes          | Unavailable                                       | Windows reported in session logs (e.g. 5-hour and weekly)                            |
| Antigravity CLI (agy) | Estimated input, output and cache reads        | Unavailable                                       | Separate Gemini and Claude/GPT (3p) windows, or 100% for an active quota hit in logs |
| Grok Build CLI        | Input, output, cache reads and writes          | Unavailable                                       | Unavailable                                                                          |
| OpenRouter            | Input, output and cache reads in activity mode | Actual spend reported by OpenRouter in both modes | API key spending limit in credits mode, if set                                       |

The CLI sources are on by default and read each CLI's standard log folder (Claude Code and Codex honour `CLAUDE_CONFIG_DIR` and `CODEX_HOME`).
Set `sources.<cli>` to `false` to turn one off, or `sources.<cli>.dir` to read another folder. See [file locations](docs/OPERATIONS.md#file-locations).

## How it works

```
laptop      ─ tabane collect ─┐
workstation ─ tabane collect ─┼─► data/<environment>/<YYYY-MM>.json.age ─► tabane serve / tabane build
server      ─ tabane collect ─┘   (git · synced folder · rclone)        (decrypts with the dashboard key)
```

Give each environment a unique name so it writes to its own folder. Details are in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/threat-model.md](docs/threat-model.md).

## Install

Requires Node.js 22.13 or later in the 22.x series, 23.4 or later in the 23.x series, or Node.js 24 and newer. To build from Git, install pnpm 10 and npm.

```sh
git clone https://github.com/connect24h/tabane.git
cd tabane
pnpm install --frozen-lockfile
pnpm pack --out ./tabane.tgz
npm install -g ./tabane.tgz
tabane --version
```

The installed archive contains the CLI and its bundled dependencies. It works outside the source checkout.
Use tabane by itself for collection and dashboards, or add [tabane-work](https://github.com/connect24h/tabane-work) for local tasks and quota-aware workers.

## Quick start

[Choose storage and see three environments on one dashboard](docs/SETUP.md) · GitHub / Google Drive / OneDrive

### 1. Set up the dashboard

This example uses a folder that syncs across your environments.
Set up the sync client first and replace `~/synced-folder` with its local path.

```sh
tabane init --env laptop --storage folder --path ~/synced-folder/tabane --time-zone UTC
```

`init` creates a local key, the **dashboard key** and the configuration file (`~/.config/tabane/config.json` by default on Linux and macOS, `%APPDATA%\tabane\config.json` on Windows; `TABANE_CONFIG_DIR` selects another directory). It prints the
dashboard's public key (`age1...`); the other environments need it. If the storage folder is missing but its parent exists, `init` creates it with mode 700.

Use a pseudonym for `--env` ("laptop", "work-1"), not a host name: env names are visible in storage.

### 2. Add the other environments

Point each environment at its local copy of the same shared folder and supply the dashboard public key.
Set the same time zone in all environments to align day boundaries.

```sh
tabane init --env workstation --storage folder --path ~/synced-folder/tabane --dashboard-key age1... --time-zone UTC
```

In a terminal, `tabane init` asks for Claude, Codex and Gemini (`agy`) account labels. In scripts, use `--account claude=personal --account agy=work-gemini`. Reuse the same label in environments that share an account. Use `--source-config` to name profiles individually. [Account setup](docs/OPERATIONS.md#register-account-labels-at-setup)

### 3. Collect

```sh
tabane preview     # print planned ledger changes as JSON
tabane collect     # read logs and write encrypted month files
```

The first run reads everything your CLIs still keep. After usage history exists, later runs recount the last 14 days. `--backfill` reads all retained logs again.

`tabane preview` skips storage sync and ledger writes. If OpenRouter `credits` mode is enabled,
reading that source still updates its local credits state.

In idle environments, `collect.heartbeatHours` (default `12`, range 0–2,160 hours) sets how long a successful collect waits before refreshing its collection timestamp. See [choosing the heartbeat interval and the stopped threshold](docs/OPERATIONS.md#choosing-the-heartbeat-interval-and-the-stopped-threshold).

### 4. Open the dashboard

```sh
tabane serve                 # open the localhost URL printed by the command
tabane build -o report.html  # one self-contained HTML file
```

The dashboard starts with 30 days grouped by work location. Account cards show remaining and used quota together, pair weekly and five-hour windows when they belong to the same account, and can be filtered by CLI. An attention banner summarizes active limit alerts, stopped collection, and storage problems. Hover, focus, or tap a chart item for details.

| Dashboard config field        | Default    | Description                                                                                                                       |
| ----------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `dashboard.lang`              | `"en"`     | Dashboard and notification language (`"en"` or `"ja"`). Dates use the configured `timeZone`.                                      |
| `dashboard.defaultTheme`      | `"system"` | Initial theme, `"system"`, `"dark"`, or `"light"`.                                                                                |
| `dashboard.links`             | `[]`       | Up to six `{ "label": "...", "href": "/..." }` links in the top bar. Accepts relative paths and HTTP(S) URLs without credentials. |
| `dashboard.identityFile`      | unset      | Private dashboard key used to decrypt the ledger.                                                                                 |
| `dashboard.staleCollectHours` | `26`       | Hours until a collector is marked stopped. Range 1–2,160 hours.                                                                   |

Use `sources.claude.account` and `sources.codex.account` to label one account per collector, or their `accounts` lists for multiple profiles. Set Claude's label with `tabane hook claude-statusline --account <label>` or `TABANE_ACCOUNT`. See [multi-account setup](docs/OPERATIONS.md#multiple-claude-or-codex-accounts).

Work locations show the collector build beside the last collection. The summary flags partial totals when an environment has yet to collect today. Published task results appear by project across environments.

The default view works with JavaScript disabled. The page loads no external resources.

## Schedule regular runs

Run `tabane collect` hourly in every environment. On the dashboard host, run `tabane build` to refresh
the HTML and `tabane watch --once --ledger` to send notifications, both every 15 minutes. If you use
the AI CLIs inside WSL, install and schedule tabane inside WSL. See the [operations guide](docs/OPERATIONS.md) for scheduler templates.

## Storage

| Storage                                                         | Config                                                                                 | Notes                                                                                                                                                                           |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Synced folder (Google Drive, OneDrive, Dropbox, Syncthing, NAS) | `{"type": "folder", "path": "~/synced-folder/tabane"}`                                 | tabane only writes files; the desktop client syncs them. tabane never holds cloud credentials.                                                                                  |
| Git (GitHub, GitLab, self-hosted)                               | `{"type": "git", "path": "~/tabane-ledger", "branch": "main"}`                         | Use a private repository and a deploy key per environment. Commits are made as `tabane-<env>@users.noreply.invalid`.                                                            |
| rclone                                                          | `{"type": "rclone", "path": "~/.local/state/tabane/staging", "remote": "dash:tabane"}` | For servers without a sync client. We recommend an sftp remote to the dashboard host over a private network such as Tailscale, with a key restricted to sftp and to one folder. |

Use `folder` on an SFTP destination that reads the files locally. For cloud downloads, use `rclone` on the dashboard host with the same remote folder.

## Goals and warnings

Use the projected usage at reset to decide whether to start more work or wait for the next quota window.

- **Subscription windows** (Claude 5h / 7d, Codex windows): used %, the pace within the window, the usage
  projected at reset, and how much would go unused at the current pace.
- **Pay-as-you-go** (OpenRouter, ...): spend against a monthly budget you set.
- `tabane status` prints local windows by account and exits with code 2 when an active window
  with a fresh reading reaches the warning threshold. Add `--ledger` to merge the current and previous
  months already on disk without syncing storage.
- `tabane watch` checks every 15 minutes by default. Use `--once` for a single check from a timer.
  Each notification channel sends caution and critical alerts at most once per account window
  per reset cycle. If both thresholds are first reached in the same check, it sends only critical.
  With `--ledger`, it checks all environments in shared storage and also alerts when an environment stops collecting.

```json
{
  "goals": { "cautionPercent": 70, "warnPercent": 90, "monthlyBudgetUsd": { "openrouter": 30 } },
  "notify": { "desktop": true, "webhookUrlFile": "~/.config/tabane/webhook" }
}
```

Set `goals.cautionPercent` below `goals.warnPercent`. Keep the webhook URL in a mode-600 file and
put its path in the config. The Slack bot needs the `chat:write` scope and must be a member of
the target channel.

| Goals and notification config field | Default | Description                                                                                                                                                                                                                         |
| ----------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `goals.cautionPercent`              | `70`    | Rate-limit usage percentage for `"caution"` notifications.                                                                                                                                                                          |
| `goals.warnPercent`                 | `90`    | Rate-limit usage percentage for `"critical"` notifications and `tabane status` exit code 2.                                                                                                                                         |
| `notify.agmsg`                      | unset   | Send quota alerts to an agmsg team with `team`, `from`, `to` and optional `sendScript`.                                                                                                                                             |
| `notify.herdr`                      | unset   | Show quota alerts in herdr. Set to `true` or supply an absolute `bin` path.                                                                                                                                                         |
| `notify.desktop`                    | `false` | Send local desktop notifications (`osascript` on macOS, `notify-send` on Linux).                                                                                                                                                    |
| `notify.webhookUrlFile`             | unset   | Mode-600 file holding an HTTPS incoming webhook URL (Slack- or Discord-compatible).                                                                                                                                                 |
| `notify.slack.botTokenFile`         | unset   | Mode-600 file holding a Slack bot token (`chat:write` scope) for `chat.postMessage`.                                                                                                                                                |
| `notify.slack.botTokenEnv`          | unset   | Environment variable name holding a Slack bot token (`chat:write` scope) for `chat.postMessage`.                                                                                                                                    |
| `notify.slack.channel`              | unset   | Target channel, up to 80 characters. Use an ID beginning with `C`, `G`, or `D` followed by at least six uppercase ASCII letters or digits, or `#` followed by one or more lowercase ASCII letters, digits, underscores, or hyphens. |

### herdr workspace usage (experimental)

Set `sources.herdr.enabled` to `true` to record daily Claude and Codex usage by herdr workspace
in the encrypted ledger. The default is off. `sources.herdr.bin` accepts an absolute path to the
binary. [Setup and retention](docs/OPERATIONS.md#herdr-workspace-usage-experimental).

### Status lines

Run `tabane hook install all` to set up Claude Code, Antigravity CLI (agy), and Codex.
For all three clients, matching settings are left intact. Replacing an existing status line requires `--force`. The installer first saves a mode-`0600` copy alongside the settings file and prints the timestamped backup path.
Pass `claude`, `agy`, or `codex` to configure one client.
For Claude Code and agy, the installer writes `tabane hook claude-statusline --rich` (or `agy-statusline --rich`); Claude Code's settings go to `$CLAUDE_CONFIG_DIR/settings.json` when `CLAUDE_CONFIG_DIR` is set. Edit the command afterwards to use `--print` or no flag.
For Codex, it sets Codex's built-in `tui.status_line` fields in `~/.codex/config.toml` (or `$CODEX_HOME/config.toml` when set); Codex windows come from its session logs.
Use `--dry-run` to preview the settings changes and `--command <bin>` to specify a tabane executable other than `tabane`.

For Claude Code and agy, `--rich` shows context, usage, and session statistics on two lines.
Set `NO_COLOR` to disable ANSI colors.
`--print` shows only rate-limit percentages.
With neither flag, the hook saves the snapshot silently.

The hook supplies only rate-limit percentages and reset times to the ledger.
Rich display history stays in private local state files with mode `0600`.

## Add your own sources

### Declarative definitions (no code)

Describe where a tool writes usage records and which fields hold the numbers:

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
tabane source test my-tool.json   # try it against your files
```

Then list the file in `customSources`. Definitions do not execute code. Check for private paths before sharing a definition. Supported formats include
`jsonl`, `json` (with `records` pointing at the array) and `csv` (fields are column headers). A JSON Schema
for editors is in [`schemas/source.schema.json`](schemas/source.schema.json).

ISO times without `Z` or an offset, such as `2026-12-02T10:00:00`, are read in the ledger's `timeZone`, whatever
the collector process's own zone is. A date alone means the start of that day.

### Plugins

An ES module whose default export is `{ id, read(ctx) }`, listed by absolute path in `plugins`. A plugin
runs with your user's rights: install only plugins you have read. tabane refuses plugins and definitions
stored inside the shared storage folder.

### OpenRouter

OpenRouter is opt-in. This configuration enables it in `credits` mode.

```json
{ "sources": { "openrouter": { "mode": "credits" } } }
```

- `credits` (default): daily spend from `GET /api/v1/key` with a normal API key (`OPENROUTER_API_KEY`).
- `activity`: daily tokens per model from `GET /api/v1/activity`. This needs a **management key**
  (`OPENROUTER_MANAGEMENT_KEY`), which can create and delete keys — enable it on the dashboard host
  only.

OpenRouter reports activity per UTC day. `sources.openrouter.activityDay` chooses the ledger date of such a
day; it has no effect in `credits` mode.

- `"utc-noon"` (default): the date on which that day's 12:00 UTC falls in the ledger's time zone. This is
  the reported date from UTC-12 to UTC+11 and the next date in UTC+12 and later, so in `Pacific/Auckland`
  spend reported for 31 December is recorded under 1 January.
- `"reported"`: the date OpenRouter reported, in every time zone.

```json
{ "sources": { "openrouter": { "mode": "activity", "activityDay": "reported" } } }
```

Choose the value before the first `tabane collect` where you can. Changing it on an existing ledger does
not move what is already recorded: tabane never rewrites days older than the 14-day recount window, and
inside the window it keeps a day's stored OpenRouter record when the recount has nothing for that day or a
smaller total. Records under the old dates can therefore remain, and around the change the same spend can
be recorded under two dates or under neither. Machines that share a ledger should use the same value.

`sources.openrouter.keyEnv` names a different environment variable for the key. `sources.openrouter.keyFile`
points at a mode-600 file holding the key; it is read only when the environment variable is unset or empty.

## Commands

| Command                                                                                                                                                                                                                |                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tabane init --env <name> --storage <folder\|git\|rclone> --path <dir> [--remote <name:path>] [--branch <b>] [--dashboard-key <age1...>] [--time-zone <IANA>] [--account <source=label> ...] [--source-config <file>]` | Create keys and config for this environment. `--account` names one account per source; `--source-config` imports a JSON `sources` object with named profiles                                                                                                                                    |
| `tabane collect [--backfill] [--no-publish] [--reencrypt] [--json]`                                                                                                                                                    | Read logs, write and publish this environment's months (`--reencrypt` after changing recipients)                                                                                                                                                                                                |
| `tabane preview`                                                                                                                                                                                                       | Print planned ledger changes as JSON without writing month files                                                                                                                                                                                                                                |
| `tabane status [--ledger] [--json]`                                                                                                                                                                                    | Show local rate-limit windows by account. Text output numbers multiple accounts for the same CLI window as `account 1/2` and so on. JSON includes `account` and `accounts` fields. Exit with code 2 at the warning threshold, otherwise 1 when a source or requested ledger file cannot be read |
| `tabane watch [--once] [--ledger] [--interval <minutes>]`                                                                                                                                                              | Notify at caution and critical thresholds. With `--ledger`, check all environments and alert on stopped collections                                                                                                                                                                             |
| `tabane serve [--port <n>]`                                                                                                                                                                                            | Dashboard on 127.0.0.1                                                                                                                                                                                                                                                                          |
| `tabane build [-o, --output <file>] [--json]`                                                                                                                                                                          | Dashboard as one HTML file. `--json` prints the output path and problems as JSON                                                                                                                                                                                                                |
| `tabane source test <definition.json> [--days <n>]`                                                                                                                                                                    | Try a declarative source definition                                                                                                                                                                                                                                                             |
| `tabane hook <claude-statusline\|agy-statusline> [--account <label>] [--print\|--rich]`                                                                                                                                | Save Claude Code or agy rate limits under an optional account label and optionally show them in the terminal                                                                                                                                                                                    |
| `tabane hook install <claude\|agy\|codex\|all> [--dry-run] [--force] [--command <bin>]`                                                                                                                                | Configure status lines for the selected clients                                                                                                                                                                                                                                                 |
| `tabane doctor`                                                                                                                                                                                                        | Check config, keys, notification secret files, storage and sources                                                                                                                                                                                                                              |

## Privacy and security

- tabane contacts configured storage, enabled source APIs, and configured notification destinations. It sends no telemetry.
- Keys, config and output files are created with mode 600; key and webhook files that other users can
  read are refused.
- When encryption is enabled, tabane skips plaintext month files and warns by filename. To migrate trusted plaintext history, temporarily set `encryption.allowPlaintextMigration` to `true` before collecting and remove the setting once the files are encrypted.
- The dashboard loads nothing external and escapes every value from storage. The local server only
  answers 127.0.0.1 / localhost requests that carry the random token it printed at start.

Restrict write access to the ledger. Anyone with write access can add or replace files under any environment name. They can also exhaust memory during a dashboard build.

The HTML file written by `tabane build` contains decrypted data. Keep it private.

See [SECURITY.md](SECURITY.md) to report a vulnerability, and [docs/threat-model.md](docs/threat-model.md).

## Documentation

- [Operations guide](docs/OPERATIONS.md) ([日本語](docs/OPERATIONS.ja.md)) — scheduling, adding environments, authenticated web hosting, notifications, upgrades, and troubleshooting
- [Dashboard guide](docs/DASHBOARD.md) ([日本語](docs/DASHBOARD.ja.md)) — sections, limit colours, pace markers, and what is omitted
- [Architecture](docs/ARCHITECTURE.md) — layers, ledger format, and encryption model
- [Threat model](docs/threat-model.md) — assets, privacy guarantees, and mitigations
- Scheduler examples:
  - systemd: [tabane-collect.service](examples/systemd/tabane-collect.service), [tabane-collect.timer](examples/systemd/tabane-collect.timer), [tabane-build.service](examples/systemd/tabane-build.service), [tabane-build.timer](examples/systemd/tabane-build.timer), [tabane-watch.service](examples/systemd/tabane-watch.service), [tabane-watch.timer](examples/systemd/tabane-watch.timer)
  - cron: [crontab.example](examples/cron/crontab.example)
  - launchd: [tabane-collect.plist](examples/launchd/tabane-collect.plist)
  - Windows Task Scheduler: [register-tabane-collect.ps1](examples/windows/register-tabane-collect.ps1)

## Related tools

For a session breakdown on a single host, use [ccusage](https://github.com/ccusage/ccusage) or [tokscale](https://github.com/junhoyeo/tokscale) alongside tabane.
Both support more CLIs than tabane.

## Development

```sh
pnpm install
pnpm check   # typecheck, lint, format check, generated schema verification, tests
pnpm build   # dist/tabane.mjs
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
