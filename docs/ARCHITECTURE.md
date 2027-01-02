# Architecture

Each environment writes its own monthly usage files to shared storage.
The dashboard reads and decrypts those files locally, so there is no central tabane server.

```
env A ─────── tabane collect ─┐                         ┌─ tabane serve / build
env B ─────── tabane collect ─┼─► data/<env>/<YYYY-MM>.json.age ─┤   (decrypts with the
env C ─────── tabane collect ─┘   (git · sync folder · rclone)   └─  dashboard key)
```

## Principles

1. **Functional core, imperative shell.** Everything that decides something (aggregation,
   merging, pacing, alerts) is a pure function in `src/core`. Code that touches files, processes,
   the network or the clock lives outside it and stays thin.
2. **Parse, don't validate.** Every input from outside the process — log files, ledger files from
   shared storage, config, API responses, plugin output — is parsed by a schema at the boundary
   into a domain type. Code past the boundary trusts its types and never re-checks.
3. **Immutable data.** Domain types are `readonly`. Functions return new values instead of
   changing their arguments.
4. **Explicit dependencies.** The clock, environment variables, file system roots and `fetch` are
   passed in. Nothing in `core` or `app` reads globals, so tests need no mocks of Node itself.
5. **Privacy by construction.** The ledger type has allow-listed fields for dates, source ids,
   model names, token counts, costs and limit observations. The opt-in herdr integration adds
   workspace labels and token totals to encrypted months. Native session IDs stay in local
   state. `tabane preview` shows planned month changes as plaintext, omitting workspace totals.
6. **One environment writes one folder.** Assign a distinct `env` to each environment to keep writes in
   separate folders under `data/`.
7. **Least privilege for secrets.** age identities and webhook URLs come from private files.
   Slack and OpenRouter credentials may also come from named environment variables.

## Layers

```
src/
├── core/        Pure domain logic. Imports no other layer and no Node built-ins; zod is its only package.
│   ├── ledger/    month schema, aggregation, merge, canonical serialization
│   ├── goals/     window pace, projections, budget and alert evaluation
│   └── time.ts    calendar days in an IANA time zone
├── io/          Shared Node helpers: private file writes, secret reads, paths and directory walks; imports only core
├── sources/     One folder per usage source, all implementing the same Source interface.
│   ├── claude/  codex/  agy/  grok/  openrouter/
│   ├── declarative/   user-defined JSON source definitions (no code execution)
│   └── plugin.ts      loading local code plugins
├── storage/     Store interface and the folder, git and rclone backends; month file I/O
├── crypto/      age encryption
├── config/      config schema, file locations, loading
├── app/         Use cases that wire the pieces: init, collect, preview, dashboard, status, watch, hook
├── dashboard/   HTML rendering (no external assets) and the local HTTP server
└── cli/         Argument parsing (node:util parseArgs), output formatting, exit codes
```

Allowed imports point downward only:

```
cli ──► app ──► sources · storage · crypto · config · dashboard ──► io ──► core
```

`io` imports only `core` and Node built-ins. Sources, storage, crypto, config, dashboard and app may
use `io` and `core` directly. Shared input rules live in `core/rules.ts`; shared fetch types live in
`core/http.ts`. The storage layer owns the `StorageConfig` type.

`core` must not import any other layer, `cli` imports only `app` and `core`, and nothing imports
`cli`. A test (`test/layers.test.ts`) enforces these rules by parsing every source file with the
TypeScript compiler and checking each static, dynamic and `require` import.
The app layer uses the bundled TOML parser to validate updates to Codex settings before writing.

## The Source interface

Built-in sources, declarative definitions and code plugins all produce the same thing:

```ts
interface Source {
  readonly id: Id;
  read(ctx: SourceContext): Promise<SourceReading>;
}

interface SourceContext {
  readonly since: Date; // read records at or after this instant
  readonly now: Date;
  readonly signal: AbortSignal;
}

interface SourceReading {
  readonly events: readonly UsageEvent[];
  readonly limits?: LimitSnapshot;
  readonly droppedEvents?: number; // invalid usage records discarded and counted by the reader
  readonly unreadableDatabases?: number; // databases whose usage may be missing from events
  readonly unreadableFiles?: number; // declarative files whose usage may be missing from events
}
```

Adding a built-in source means adding a folder under `sources/` with the reader, synthetic fixtures
and tests, a switch in the config schema, and one entry in `app/sources.ts`, which builds the
enabled sources. `read()` may throw; the collector
turns each result into a `SourceOutcome` value, reports failures and continues with the other
sources, so one broken CLI never stops the daily run or erases its own history. When only some of a
source's databases fail, the reading keeps the usable events and counts the failed databases in
`unreadableDatabases`. `collect` and `doctor` show that count without file names, paths or SQLite messages.

OpenRouter counts each invalid activity row once in `droppedEvents`, including rows with an invalid
model, usage amount or date. Declarative readers discard the entire record if any mapped token count or
cost is invalid, even when other amounts are valid. Readers treat missing fields, nulls and blank strings
as absent. Records with a valid timestamp before `since` count only as `skipped.before-since`, even
if an amount is invalid. Of the remaining records, each record with one or more invalid amounts adds
one to `droppedEvents`, even if the timestamp is also invalid. Valid, nonzero usage with an invalid
timestamp also adds one. `source test` reports these counts separately as `skipped.invalid-usage`
and `skipped.no-time`, respectively.

Declarative readers keep usable events and count each oversized file, read error, invalid JSON document
or JSON document missing its record array once in `unreadableFiles`. A pattern that matches more than 10,000
files modified within the recount window adds one, however many files were left out. Files that disappear during the scan
and malformed JSONL lines (including an incomplete tail) do not contribute to this count. The separate
`source test` statistics still count individual parse errors. `collect`, `preview` and `doctor` warn with
the source ID and count only. `collect --json` and `status --json` expose `unreadableFiles` by source ID.

## Data flow of `tabane collect`

1. Load and parse the config.
2. When publication is enabled, call `store.sync(env)` to pull the git clone or copy this environment's folder with rclone. The folder backend relies on the external sync client.
3. Read this environment's existing months and decrypt them with the environment's own key.
4. Read all enabled sources since the start of the recount window (the last 14 days; on the first
   run, everything the logs still hold). With `sources.herdr.enabled`, also refresh the local
   session-to-workspace cache from the herdr 0.9 snapshot. The status-line hooks refresh the same
   cache. An atomic file replace and a local snapshot lock protect concurrent updates.
5. In `core`, aggregate events into days, merge them into existing months and add a collection timestamp and the injected build version to current-month writes. A writing run also plans an idle heartbeat if the current-month file is missing or its last collection is more than `collect.heartbeatHours` (12 by default) old.
6. Write the changed months atomically. With encryption enabled, encrypt to the configured recipients and the environment's own key.
7. When publication is enabled, call `store.publish(env)` to commit and push with git or upload with rclone.

Step 5 is pure. The other steps handle input, storage and encryption. A writing collection holds a
lock from before sync and ledger reads until local writes and publication finish. Git keeps its lock in
the clone's `.git` directory. Folder and rclone lock the same physical storage directory through a file
in `storage-locks` under Tabane's local state directory. Use the same state directory across interactive
and scheduled runs and across containers that share the ledger. During the upgrade, the backends also
take the legacy temporary-directory lock when its directory is usable by the old version. This coordinates
with older collections and rclone dashboard downloads that share that temporary directory. Work snapshot
publication and rclone dashboard downloads hold the storage lock too.

Storage locks and the `watch-state.json.lock` file protecting notification updates share a 10-minute
wait limit. A lock older than 30 minutes is eligible for takeover if its PID is gone or its `startedAt`
precedes the host's estimated boot time (wall clock minus OS uptime) by more than one minute. This
margin allows for clock adjustments. The boot check handles PID reuse across host reboots and can
miss PID reuse after a container-only restart.

## Ledger format

Each month file holds one JSON document. It is stored as `data/<env>/<YYYY-MM>.json.age` with encryption enabled or `data/<env>/<YYYY-MM>.json` with encryption disabled.

```json
{
  "version": 1,
  "env": "laptop",
  "month": "2026-12",
  "timeZone": "Europe/Berlin",
  "updatedAt": "2026-12-03T22:50:00.000Z",
  "lastCollectedAt": "2026-12-03T22:50:00.000Z",
  "collectorVersion": "0.7.0+abcdef0",
  "days": {
    "2026-12-03": {
      "claude": {
        "claude-opus-5-5": {
          "input": 1200,
          "cachedInput": 98000,
          "cacheWrite": 4000,
          "output": 5100,
          "events": 42,
          "costUsd": 0.61
        }
      }
    }
  },
  "limits": {
    "2026-12-03": {
      "claude": [
        {
          "name": "7d",
          "usedPercent": 63,
          "resetsAt": "2026-12-07T00:00:00.000Z",
          "observedAt": "2026-12-03T22:41:00.000Z"
        }
      ]
    }
  }
}
```

- Replacement is per source and per day. Inside the recount window, a source's value for a day is
  replaced when the recount reports that day; a day it no longer reports keeps its recorded value,
  because CLIs delete logs (sometimes within two weeks). Older days keep their values and only gain
  sources that had none, so history survives after a CLI deletes its logs.
- `timeZone`, `lastCollectedAt`, `collectorVersion`, and `workspaces` are optional for compatibility with earlier collectors.
  The collector version comes from `scripts/build.mjs`, which appends the short Git commit to the package version when available.
  `costUsd`, `usedPercent` and `resetsAt` can be `null` when unknown.
- `workspaces` maps a day to workspace labels, then source IDs and total token counts. It is a
  subset of `days`. A recount replaces a day/source's workspace breakdown when it reports mapped
  usage. Older days only gain a breakdown for sources without one. Plaintext writes and preview
  omit this field.
- Keys are sorted on write, so identical content produces identical bytes.
- Files read from storage are untrusted: size-limited, schema-parsed, and rejected when `env` or
  `month` does not match the path.

## Encryption

- age with X25519 keys, compatible with the `age` command-line tool.
- With encryption enabled, tabane skips plaintext month files and names them in warnings, leaving a month that exists only in plaintext untouched. Set `encryption.allowPlaintextMigration` to `true` before collecting to read and encrypt trusted legacy months, then remove the setting after migration.
- Each environment encrypts to two recipients: the dashboard key and its own key. The dashboard reads
  everything; an environment can read only its own files, which it needs to merge new days.
- A stolen local key exposes that environment's own usage and nothing else. A stolen storage
  account exposes only env names, months and file sizes.

## Dashboard

`core/goals/accounts.ts` evaluates named accounts and infers shared accounts for unlabelled readings.
Named accounts use each environment’s latest observation and prefer live readings when available.
The newest eligible reading sets the reset cycle and freshness. Its cycle uses the largest eligible
percentage within five minutes of the reset, or the newest reading’s own usage when its reset is unknown.
Weekly history uses the last non-null reading per environment for named accounts. It drops superseded
zero-usage cycles before keeping up to twelve cycles.

`status --ledger` uses the dashboard’s bounded local month reader for the current and previous months
and evaluates local and stored readings together. `watch --ledger` uses the dashboard snapshot for
usage alerts and collection health. The app keeps dashboard-only missing-profile diagnostics outside
the storage problems used by watch to report failures and compact notification state.

`dashboard/view.ts` computes local-day ranges of 7, 30, 90 and 365 days, their previous periods,
KPI sparklines, chart breakdowns, work locations, model shares and a 53-week activity calendar. Yearly
charts use 52 buckets; the oldest bucket includes eight days so no day of the 365-day range is lost.
The locations matrix shows collector versions alongside collection times, and the summary flags partial
current-day totals. Work snapshots are grouped by project ID during rendering and retain their per-environment
counts and spans. All aggregation happens in TypeScript. `dashboard.lang` selects the English or Japanese label table,
independently of the ledger's calendar time zone.

The renderer emits a complete default view (30 days, grouped by environment), including static
account and budget tiles, weekly history, calendar and problem diagnostics. It also embeds precomputed
numbers and display trees in an `application/json` block, escaping HTML delimiters and Unicode line
separators. One fixed, hash-authorized script switches selections with element creation and text
nodes; it performs no ledger aggregation, network requests or persistence. The CSP meta tag omits
`frame-ancestors`, which remains enforced by the local server's HTTP policy. Theme tokens follow the
system colour scheme with an optional, non-persistent `data-theme` override.
