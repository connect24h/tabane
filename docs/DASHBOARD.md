# Dashboard guide

The tabane dashboard is a single self-contained HTML page rendered by `tabane build` or served locally by `tabane serve`. It loads no external stylesheets, fonts, or scripts, and all ledger aggregation runs in Node.js before HTML is written.

The interface language follows `dashboard.lang` (`"en"` or `"ja"`). Dates and day boundaries use `timeZone` from the dashboard machine's config.

## Header controls

The sticky top bar holds the generation metadata and view controls:

- **Generation stamp**: displays when the page was rendered and the IANA `timeZone` used for day boundaries (`Generated <at> · <zone>`).
- **Date range** (`7d`, `30d`, `90d`, `1y`): defaults to `30d`. Switching the range updates the **Work locations** table, **KPI cards**, **Stacked bars**, and **Model share**. It does not change **Account limits**, **Weekly-window history**, or the **1-year calendar**.
- **Group by** (`Environment`, `CLI`, `Model`): defaults to `Environment`. Changes how the stacked bar chart is segmented.
- **Theme toggle**: switches between light and dark themes. By default, the page follows the system colour scheme (`prefers-color-scheme`).

None of these selections are saved to cookies or `localStorage`; reloading returns to the default view (`30d`, `Environment`, system theme). The default view and all static sections also render cleanly with JavaScript disabled.

## Account limits

This section shows one tile per inferred subscription rate-limit window (such as Claude `5h` / `7d` or Codex windows) and one tile per configured pay-as-you-go monthly budget (`goals.monthlyBudgetUsd`).

### Shared-account inference

tabane never stores account IDs. Instead, it takes each machine's latest observation per CLI and window, and groups non-expired observations whose `resetsAt` timestamps fall within five minutes of each other. Those locations are treated as sharing one account:

- The tile shows the newest observation (`Observed in <env> · <ago>`) and lists all participating machines under **Used at**.
- When multiple accounts are detected for the same CLI and window, tiles are numbered (`account 1/2`, `account 2/2`).

### Bar colours and pace marker

Each tile contains a horizontal progress bar (`0%` to `100%`) with two visual cues.

- **Fill colour** follows the configured goals on rate-limit and monthly budget tiles.
  - **Green** (`OK`): usage is below the caution threshold (default `70%`, `goals.cautionPercent`).
  - **Amber** (`Warning` / caution): usage is at or above the caution threshold and below `goals.warnPercent`.
  - **Red** (`Critical`): usage is at or above `goals.warnPercent` (default `90%`).
- **Vertical pace marker**: a thin line at the elapsed share of the window when the usage was observed. For budget tiles, it shows the elapsed share of the month when the dashboard was generated. If the fill extends past the marker, usage is running ahead of an even pace. If the fill stays to its left, quota may go unused.

### Projections and status badges

- **Projection**: when the observation was taken at least 5% into the window and the window length and reset time are known, the tile estimates usage at reset from the current pace (`Projected <n>%`).
  - If projected usage exceeds `100%`, it shows amber text: `At this pace, the limit is reached before reset`.
  - If projected usage is below `100%`, it shows `On pace to leave <n>% unused`.
- **`Stale` badge**: shown when the latest observation is older than 6 hours.
- **`Reset` badge**: shown when the window's `resetsAt` timestamp has passed; usage is displayed as `0%`.
- **`Unknown`**: shown when no machine has reported a numeric usage percentage (`The CLI has not reported a value`).

### Monthly budget tiles

Sources listed in `goals.monthlyBudgetUsd` (for example OpenRouter) appear alongside rate-limit tiles. Each budget tile displays total spend across all machines for the current calendar month (`$spent / $budget`), percentage used, the same fill colour thresholds and elapsed-month pace marker, and projected end-of-month percentage.

## Work locations

A matrix table with one row per machine (`env`) found in the ledger:

- **Environment**: machine pseudonym and its assigned colour dot.
- **Per-CLI columns**: token totals for each source during the selected date range. Non-zero cells use a 4-step heatmap background scaled to the largest cell in the table; zero appears as `–`.
- **Total**: sum of tokens for that machine in the selected range.
- **Last day used**: relative date (`Today`, `Yesterday`, or `<n> d ago`) of the machine's most recent recorded activity across all history.
- **Limit observation**: relative age of the latest rate-limit observation from that machine, marked with a `Stale` badge if older than 6 hours.
- **Last collection**: the latest `lastCollectedAt` heartbeat, or the latest `updatedAt` if the machine has no heartbeat. The column shows the time in `timeZone` and adds a `stopped` badge when the collection age exceeds `dashboard.staleCollectHours` (default 26, range 1–2,160 hours).

## KPI cards

Four summary cards for the selected date range, each showing the current value, a daily sparkline (up to the last 30 days of the selected range), and a percentage delta against the immediately preceding period of equal length (`vs. previous <range>: ▲/▼ <n>%`, or `No previous-period comparison` when the previous period is zero or unavailable):

- **Tokens**: sum of all token counts (`input + cachedInput + cacheWrite + output`).
- **API-equivalent cost**: sum of estimated USD costs for records with known pricing. As noted in the footer, this is an estimate from public API prices and differs from actual subscription charges.
- **Active environments**: `<active> / <total>` machines that recorded tokens, events, or spend during the selected range.
- **Cache ratio**: `cachedInput / (input + cachedInput)` expressed as a percentage.

## Stacked bars

Shows token volume over time as stacked vertical bars:

- **Resolution**: daily bars (`Daily tokens`) for `7d`, `30d`, and `90d`; 52 weekly bars (`Weekly tokens`) for `1y` (365 days), where the oldest bucket spans 8 days so every day of the year is included.
- **Grouping**:
  - **Environment**: sorted alphabetically with stable palette colours.
  - **CLI**: ordered as Claude, Codex, Gemini (agy), Grok, OpenRouter, then custom sources alphabetically, using fixed colours per built-in CLI.
  - **Model**: shows the top 6 models in the selected range and groups the rest into `Other`. Model colours are deterministic tints derived from their CLI's base colour.
- **Tooltips**: hovering or inspecting a bar shows the date (or week span), total tokens, and each non-zero series in that bucket.

## Weekly-window history

Plots the maximum observed `usedPercent` for up to the last 12 weekly (`7d`) reset cycles per inferred account:

- Completed cycles are drawn as solid bars; the current in-progress cycle is translucent (`opacity: 0.55`) and labelled `In progress`.
- Horizontal grid lines mark `0%`, `50%`, and `100%` (dashed).
- Hovering a bar shows the account label, reset timestamp, cycle status (`In progress` or `Completed`), and maximum percentage reached.

This chart always shows the last 12 weekly cycles regardless of the header date range selector.

## Model share

Displays a horizontal proportion bar and a ranked list for the selected date range:

- Lists the top 8 models by total tokens, grouping any remaining models into `Other`.
- Each row shows the model's colour chip, model name, token total, and percentage share.

## Activity calendar

A 53-week heatmap (`Days used (1 year)`) ending on local today in the configured `timeZone`:

- **Grid**: columns are weeks, rows are days of the week (Sunday through Saturday, with Mon / Wed / Fri labelled).
- **Intensity**: level `0` for unused days; levels `1` to `4` assigned by quartiles (25th, 50th, 75th percentiles) of all positive-usage days in the 53-week span.
- **Summary counters**: **Days used**, **Current streak** (consecutive active days ending today), and **Longest streak**.
- Hovering any cell shows the date and token total (or `No data`).

## Problems

The **Problems** card appears at the bottom of the page only when there is at least one issue to report. Problems never prevent the rest of the dashboard from rendering.

Items listed here include:

- **Stopped machines** show as `{env}: no collection for {hours} h (last {at})`. The elapsed hours are rounded down and the last collection time uses `YYYY-MM-DD HH:mm` in `timeZone`.
- **Unreadable month files**: files that failed age decryption, JSON/schema parsing, size checks, or path verification.
- **Duplicate plaintext files**: stray `<YYYY-MM>.json` files ignored because an encrypted `<YYYY-MM>.json.age` file exists for the same month.
- **Safety cap notices**: skipped machine folders beyond `100` or months beyond `240` per machine.

## What the dashboard deliberately does not show

tabane does not display **per-session data** or identifying metadata:

- No individual conversation or session breakdowns, and no session IDs.
- No prompts, responses, tool outputs, file paths, working directories, or project/repository names.
- No real host names, OS user names, or provider account identifiers.

The ledger and the rendered HTML can reveal activity patterns, tool choices, and costs. The ledger fields are listed in the [architecture guide](ARCHITECTURE.md#ledger-format). If you need per-session inspection on a single machine, run a local log viewer such as `ccusage` or `tokscale` alongside tabane.
