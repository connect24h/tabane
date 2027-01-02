# Changelog

Release notes follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Current version: `0.7.0-beta.1` (public beta). The ledger format may still change before 1.0.

### Added

- Read and publish encrypted session metrics with work results. Add local Stratum totals to HTML reports with `build --trace-stdin`.

- Claude Opus 5.6 and Claude Sonnet 5.6 are in the API-equivalent price table, so their usage gets a cost
  estimate instead of none.
- `sources.openrouter.activityDay` chooses the ledger date of a day reported in OpenRouter `activity` mode.
  `"reported"` uses the reported date in every time zone; the default `"utc-noon"` keeps the current
  placement, which is the next date in UTC+12 and later. Changing it on an existing ledger can leave records
  under the old dates.
- `tabane watch --ledger` alerts once per notification channel per calendar month when a source in
  `goals.monthlyBudgetUsd` reaches `goals.warnPercent` of its budget.
- Dashboard: panels can be reordered by dragging their grip (mouse, pen or touch) or with the keyboard, and
  resized on wide screens. The layout is kept only in the browser's `localStorage` and can be reset from the
  top bar.
- `docs/design-tokens.md` lists the dashboard's colour, type, spacing, radius, shadow and motion tokens.
- `tabane doctor` warns when `notify.webhookUrlFile` or `notify.slack.botTokenFile` is missing or accessible
  by group or others.
- `tabane doctor` warns when OpenRouter is enabled and its key is missing, malformed or in a file accessible by
  group or others. It does not call the API, and the sources line now says that OpenRouter was not read.
- `tabane watch` notes on stderr when no notification channel is configured.
- `tabane status --ledger` combines local quota with the two most recent calendar months already on disk.
- Dashboard: show collector build versions, partial daily totals and configured profiles without quota readings.
- `collect.heartbeatHours` sets how long an idle `tabane collect` waits before refreshing its collection
  timestamp (default 12 hours), so a `dashboard.staleCollectHours` below 12 hours no longer marks idle
  environments that collect successfully as stopped.

### Changed

- `tabane watch --once` exits with code 1 when a notification could not be delivered, so a scheduler can report it.
  Previously it printed a warning and exited with code 0. Source-read warnings alone do not change the exit code.
- An expired window of unknown length, such as `quota` after a quota hit, is hidden once the same named account has a newer live window.
- Named accounts merge quota within the current reset cycle. Weekly history reflects per-environment corrections and omits superseded zero-usage cycles.
- Dashboard: task results are grouped by project, with totals and an environment breakdown.
- Dashboard: refreshed visual design with one token set for light and dark themes, a neutral ink accent,
  a blue-grey usage scale and clearer empty and attention states.
- Recounts preserve each recorded source and day's totals and workspace breakdown when the corresponding recount is missing or reports fewer tokens.

### Fixed

- `tabane hook claude-statusline` keeps an active 5-hour or weekly window that a later reading for the same
  account omits, with its original observation time. Previously the omitted window was erased from the snapshot.
- Declarative sources: ISO times without an offset, such as `2026-12-02T10:00:00`, are read in the ledger's
  `timeZone`. Previously they were read in the collector process's zone, so the same record could land on
  different days under cron and in a shell. A date alone is now the start of that day in the ledger's zone
  instead of midnight UTC.
- Declarative sources (`csv`): a quote in the middle of an unquoted field, such as `5" panel`, is kept as a
  character. Previously it merged the rest of the file into one field and that usage was left out without a
  warning. A file that ends inside a quoted field now keeps the rows before it and is reported as unreadable.
- Declarative sources: files older than the recount window no longer count towards the 10,000-file limit, which
  could silently leave out recent files. If more recent files than that match, the reading warns that some usage
  may be missing.
- Declarative sources: definitions and JSON or JSONL logs saved with a leading UTF-8 byte order mark are read
  like files without one. Previously the definition was refused, a JSON log lost all of its records and a JSONL
  log lost its first record.
- Declarative sources: `collect`, `preview` and `doctor` warn when files exceed the size limit, fail to
  open or read, or contain invalid JSON documents or missing record arrays. `collect --json` and
  `status --json` report the count per source in `unreadableFiles`.
- `tabane status --ledger` drops readings older than 24 hours before merging environments, so an outdated reading
  from another environment no longer raises the current usage or triggers a warning.
- agy: conversation databases that cannot be read (locked, damaged or an unknown schema) are counted, and
  `collect`, `preview` and `doctor` warn that usage may be missing instead of skipping them silently. Reads
  wait briefly for a lock, and `collect --json` and `status --json` gain `unreadableDatabases`.
- `tabane watch --ledger`: a check that started before an environment went stale and finished after the stop was
  announced no longer erases that notification, so the same stop is not announced again. `watch-state.json`
  gains an optional `observed` map with the time of the announcing observation.
- Folder and rclone storage: collections that write the ledger, and rclone dashboard downloads, now run one at
  a time per physical storage directory in one environment, so overlapping runs no longer overwrite each other's
  updates. Separate environments are not coordinated.
- `tabane watch`: overlapping checks in one environment lock `watch-state.json.lock` while sending notifications
  and updating the state, so they no longer send the same notification twice.
- Codex: sessions archived with `codex archive` are still counted. Previously they left the recount, so later
  usage on the same day could be missing from the ledger.
- `tabane init` creates a missing folder storage directory (mode 700, inside an existing parent) and the
  local rclone staging directory, so the next step, `tabane doctor`, no longer fails on the storage check.
- Requires Node.js 22.13 or later in 22.x, or 23.4 or later (the releases where `node:sqlite` needs no
  flag), and says so on start instead of failing with a module error.
- `dashboard.links` accepts HTTP(S) URLs; URLs with credentials, or with token, key, secret, signature or
  password parameters, are still rejected.
- Events with timestamps that cannot be represented, or that lie before 2000 or more than two days ahead,
  are discarded at the source and counted in the collect output, instead of stopping every source.
- agy usage is counted on the date of each step rather than the conversation's start date, so a
  conversation that spans days is no longer counted twice, and additions to old conversations are counted.
- Changing `timeZone` after data has been recorded no longer counts boundary days twice: an environment
  keeps the time zone of its recorded months, and collect warns about the difference.
- On Windows, the git storage lock treats `EPERM` and `EACCES` from a lock file being deleted as busy and
  retries.
- `tabane hook install codex` writes to `$CODEX_HOME/config.toml` when `CODEX_HOME` is set, matching the folder the Codex source reads.
- `hook install claude` writes to `$CLAUDE_CONFIG_DIR/settings.json` when `CLAUDE_CONFIG_DIR` is set, matching where Claude Code and the Claude source read from.
- The npm package includes `dist/THIRD_PARTY_NOTICES.md` with the licences of the bundled packages.

### Security

- Config loading rejects pasted GitHub fine-grained personal access tokens and Slack user tokens
  without including their values in the error message.
- `tabane hook install` no longer replaces an existing Claude Code, Codex or agy status line. It stops and
  explains, and `--force` first saves the original file as `<name>.tabane-backup-<UTC time>` (mode 0600).
- Git storage commits and pushes only `YYYY-MM.json` and `YYYY-MM.json.age` files, and warns about other
  tracked files in the ledger folder.
- With encryption on, plaintext month files in storage are skipped with a warning, so whoever can write to
  the storage cannot add numbers without the key. `encryption.allowPlaintextMigration: true` reads them
  while migrating, and collect and build warn while it is on and plaintext files are read.
- Declarative source path patterns are matched without exponential backtracking; a pattern with many
  wildcards could previously take minutes.
- `watch` sends at most 20 notifications per run and summarises the rest, and its state no longer grows
  without bound, so a forged ledger cannot flood a channel.
- One dashboard load (`build`, each `serve` reload, `watch`) reads at most 64 MiB of month files in total,
  every environment's newest month first, and lists the skipped months under Problems. Previously a storage writer
  could make one load read and decrypt close to 2 GiB.
- git and rclone run with an allow list of environment variables (paths, locale, ssh agent and askpass, git
  config, `RCLONE_*`, proxy and CA settings, Windows system variables) instead of the whole environment, so API
  keys and tokens such as `OPENROUTER_API_KEY` or Slack tokens no longer reach them. `GIT_DIR`, `GIT_WORK_TREE`
  and similar repository overrides are dropped as well. A credential helper that read a token such as
  `GH_TOKEN` from the environment must use its own store instead.
- Unexpected error messages (and `TABANE_DEBUG=1` stacks) are printed without terminal control characters,
  so text such as a crafted file name cannot inject escape sequences into the terminal.

## [0.7.0] - 2026-12-08

First public **beta** release. The ledger format may still change before 1.0.

### Added

- Sources: Claude Code, Codex CLI, Antigravity CLI (agy), Grok Build CLI and OpenRouter (opt-in,
  `credits` or `activity` mode). Token counts, costs and rate-limit usage are recorded where each source
  provides them.
- Custom sources: declarative source definitions (`jsonl`, `json`, `csv`) that never run code, tested
  with `tabane source test`, and local ES module plugins listed by absolute path. Plugins and
  definitions stored inside the shared storage folder are refused.
- Encrypted month ledgers: each environment writes `data/<env>/<YYYY-MM>.json.age`, encrypted with age to
  the dashboard's public key by default. Days already recorded stay in the ledger after a CLI deletes
  its logs.
- Storage backends: a git repository, a synced folder (Google Drive, OneDrive, Dropbox, Syncthing, a
  NAS) or an rclone remote. There is no tabane server and no account.
- Commands: `init`, `collect`, `preview` (planned ledger changes as JSON, without writing month files),
  `status`, `watch`, `serve`, `build`, `source test`, `hook` and `doctor`.
- Dashboard: `tabane build` writes one self-contained HTML file and `tabane serve` serves it on
  127.0.0.1 behind a random per-start token. It shows account quota cards, work locations, daily tokens
  and an attention banner, in English or Japanese, loads no external resources, and works with
  JavaScript disabled in its default view.
- Multiple accounts: account labels per CLI, registered during `tabane init` or in the config.
- Goals and warnings: caution and critical thresholds per rate-limit window, pace and projected unused
  quota, a monthly budget for pay-as-you-go sources, and exit code 2 from `tabane status` at the warning
  threshold.
- Status line hooks: `tabane hook install <claude|agy|codex|all>` configures Claude Code, agy and Codex
  (`--dry-run` previews the settings changes). The Claude Code and agy hooks save rate-limit snapshots
  and can show them in the terminal with `--print` or `--rich`.
- Notifications from `tabane watch`: desktop, HTTPS webhook (Slack- or Discord-compatible), Slack bot,
  agmsg and herdr. With `--ledger`, it checks all environments in shared storage and alerts when an environment
  stops collecting. Notifications are off by default.
- herdr workspace attribution (**experimental**, off by default): daily Claude and Codex usage by herdr
  workspace, written only to encrypted month files.

### Security

- Git storage stages and commits only month files (`YYYY-MM.json`, `YYYY-MM.json.age`) in the
  environment's own folder, so a key or other stray file placed there is no longer published.
- Model names that look like credentials or URLs (for example `sk-…`, `xai-…`, `gh*_…`, `xoxb-…`, `scheme://`)
  are stored as `unknown`.
- `tabane hook install` writes to the target of a symlinked settings file instead of replacing the
  link with a regular file.
- herdr notifications pass the title as the first argument after `show`, which herdr 0.9 requires.
