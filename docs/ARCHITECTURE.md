# Architecture

tabane collects AI CLI token usage on each of your machines, stores it as small encrypted
month files in storage you already own, and renders one dashboard from all of them. There is no
tabane server.

```
machine A ─ tabane collect ─┐                         ┌─ tabane serve / build
machine B ─ tabane collect ─┼─► data/<env>/<YYYY-MM>.json.age ─┤   (decrypts with the
machine C ─ tabane collect ─┘   (git · sync folder · rclone)   └─  dashboard key)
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
5. **Privacy by construction.** The ledger type has only allow-listed fields: dates, source ids,
   model names, token counts, costs and limit observations. Prompts, paths, project names, host
   names and account ids have no field to go into. `tabane preview` prints exactly what would leave
   the machine.
6. **One machine writes one folder.** A machine writes only `data/<env>/`. No file is ever written
   by two machines, so sync clients and git never see conflicts.
7. **Least privilege for secrets.** Keys and webhook URLs come from environment variables or files
   with mode 600. They never appear in the ledger, logs or error messages.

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
├── crypto/      age encryption (the only runtime dependency besides the schema library)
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
}
```

Adding a built-in source means adding a folder under `sources/` with the reader, synthetic fixtures
and tests, a switch in the config schema, and one entry in `app/sources.ts`, which builds the
enabled sources. `read()` may throw; the collector
turns each result into a `SourceOutcome` value, reports failures and continues with the other
sources, so one broken CLI never stops the daily run or erases its own history.

## Data flow of `tabane collect`

1. Load and parse the config.
2. `store.sync(env)`: pull this machine's folder (git pull, rclone copy; nothing for a sync folder).
3. Read this machine's existing months and decrypt them with the machine's own key.
4. Read all enabled sources since the start of the recount window (the last 14 days; on the first
   run, everything the logs still hold).
5. `core`: aggregate events into days, merge into existing months, find the changed months.
6. Encrypt the changed months to the dashboard key and the machine key; write them atomically.
7. `store.publish(env)`: commit and push, or rclone copy.

Step 5 is pure; steps 1–4, 6 and 7 are the shell.

## Ledger format

`data/<env>/<YYYY-MM>.json.age` contains one JSON document:

```json
{
  "version": 1,
  "env": "laptop",
  "month": "2026-12",
  "timeZone": "Europe/Berlin",
  "updatedAt": "2026-12-03T22:50:00.000Z",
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
- `timeZone` is optional (files from earlier collectors lack it); `costUsd`, `usedPercent` and
  `resetsAt` may be `null` when unknown.
- Keys are sorted on write, so identical content produces identical bytes.
- Files read from storage are untrusted: size-limited, schema-parsed, and rejected when `env` or
  `month` does not match the path.

## Encryption

- age with X25519 keys, compatible with the `age` command-line tool.
- Each machine encrypts to two recipients: the dashboard key and its own key. The dashboard reads
  everything; a machine can read only its own files, which it needs to merge new days.
- A stolen machine key exposes that machine's own usage and nothing else. A stolen storage
  account exposes only env names, months and file sizes.

## Dashboard

`core/goals/accounts.ts` first selects each environment's latest observation per source/window,
then infers shared accounts from non-expired reset times within five minutes. It retains the newest
observation, its location and the participating locations; no account identifiers are stored. Null
usage is displayed only when no environment has a value. Six-hour freshness and up to twelve weekly
cycle maxima are evaluated using an explicitly supplied time. The existing status/watch window
selection is unchanged.

`dashboard/view.ts` computes local-day ranges of 7, 30, 90 and 365 days, their previous periods,
KPI sparklines, chart breakdowns, work locations, model shares and a 53-week activity calendar. Yearly
charts use 52 buckets; the oldest bucket includes eight days so no day of the 365-day range is lost.
All aggregation happens in TypeScript. `dashboard.lang` selects the English or Japanese label table,
independently of the ledger's calendar time zone.

The renderer emits a complete default view (30 days, grouped by environment), including static
account and budget tiles, weekly history, calendar and problem diagnostics. It also embeds precomputed
numbers and display trees in an `application/json` block, escaping HTML delimiters and Unicode line
separators. One fixed, hash-authorized script switches selections with element creation and text
nodes; it performs no ledger aggregation, network requests or persistence. The CSP meta tag omits
`frame-ancestors`, which remains enforced by the local server's HTTP policy. Theme tokens follow the
system colour scheme with an optional, non-persistent `data-theme` override.

## Decisions

Larger decisions are recorded as ADRs in `docs/adr/`.
