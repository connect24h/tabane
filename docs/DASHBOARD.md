# Dashboard guide

Run `tabane serve` to view the dashboard locally or `tabane build` to save it as one HTML file.
Node.js aggregates the ledger before rendering. Opening the page requires no external stylesheets, fonts or scripts.

The interface language follows `dashboard.lang` (`"en"` or `"ja"`). Dates and day boundaries use `timeZone` from the dashboard host's config.

## Dashboard controls

The top bar shows when the page was generated, the ledger time zone, and the date range. Choose 7, 30, 90 days, or one year to update **Work locations**, the KPI cards, the token chart, and **Model share**. Use **Group by** in the token chart to switch between work location, CLI, and model.

- `dashboard.defaultTheme` sets the initial theme to `"system"` (the default), `"dark"`, or `"light"`. The theme button switches between light and dark for the current view.
- `dashboard.links` adds up to six links to the top bar. Each entry has a `label` of 1–40 characters and an `href` of 1–256 characters. Use a path starting with `/`, `./`, or `../`, or an HTTP(S) URL without user info or credential-like query names. Whitespace, control characters, backslashes, and a leading `//` are rejected. Links are loaded only when followed.

Settings are kept for the current view. Reloading restores 30 days grouped by work location, the configured theme, and all providers. The initial view is available with JavaScript disabled.

### Panel layout

Each panel can be moved and resized. The layout is kept only in this browser; nothing is sent to the server or written to the ledger or the config.

- **Move**: drag a panel by its grip (the dotted button at the top right of the panel). A dashed outline stays at the original place and a blue line shows where the panel will go. Releasing outside the panels returns it to its place. Touch works the same way.
- **Resize**: on screens wider than 860px, drag the bar on a panel's right edge to set its width from its minimum to 12 columns. The width is shown while you drag.
- **Keyboard**: focus a grip, press Space or Enter to pick the panel up, move it with the arrow keys (Home and End jump to the ends), and press Space to drop it or Escape to cancel. Focus a resize bar and use the arrow keys to change the width. Screen readers announce each step.
- **Reset layout** in the top bar restores the default order and widths.

The order and widths are saved in `localStorage` under `tabane.layout.v1`. Saved values are checked when the page loads: unknown panels, duplicates and out-of-range widths are ignored, and an unreadable value falls back to the default layout. The page still works when storage is unavailable. The browser keeps one layout per address, so `tabane serve` on a new port starts from the default layout. Motion is reduced when the system asks for reduced motion.

## Account limits

A card shows the remaining quota alongside the used percentage. When tabane can match the weekly and five-hour windows, it shows the weekly gauge first and the five-hour gauge below it. Unmatched windows get their own cards. The provider filter narrows the cards when multiple providers or accounts are present. The banner above the cards appears when an active account crosses a quota threshold, collection stops, or storage reports a problem.

### Account labels and shared locations

Set `sources.claude.account` or `sources.codex.account` for one account per collector, or use the corresponding `accounts` list for multiple profiles. Run Claude's status-line hook with `tabane hook claude-statusline --account <label>` or set `TABANE_ACCOUNT` for the hook process. Use the same pseudonym wherever a provider account is shared. Collectors send the pseudonym to the dashboard through the encrypted ledger. See [multi-account setup](OPERATIONS.md#multiple-claude-or-codex-accounts).

`accountAliases` maps an environment and source to a confirmed account name. For example, `"accountAliases": { "laptop": { "claude": "primary" }, "desktop": { "claude": "primary" } }` identifies both collectors' unlabelled Claude quotas as `primary`. The dashboard applies this to existing observations when it renders. Add the same entry to each collector's config to include the account name in new ledger observations. Reports that already carry a name keep it. Use this setting when the unlabelled observations for a given environment and source all belong to that account.

For a named account, tabane uses the freshest observation from each environment and prefers live cycles. The newest eligible observation sets the reset time, location and age. The displayed usage is the largest reported percentage among those latest observations with reset times within five minutes of it. When the newest reading has no reset time, its usage is shown directly.

For readings without a label, tabane tracks active cycles per work location. It compares the latest readings within the same CLI and window, using reset times within five minutes and compatible usage to infer shared accounts. The heading names the reporting locations and adds a number when it needs to distinguish multiple accounts. When an identical reset time and nearby usage identify one named candidate, the heading labels it as a candidate. Each account keeps its own quota and history. The card footer shows the primary observation's location and age.

### Bar colours and pace marker

Each tile contains a horizontal progress bar (`0%` to `100%`) with two visual cues.

- **Fill colour** follows the configured goals on rate-limit and monthly budget tiles.
  - **Green** (`OK`): usage is below the caution threshold (default `70%`, `goals.cautionPercent`).
  - **Amber** (`Warning` / caution): usage is at or above the caution threshold and below `goals.warnPercent`.
  - **Red** (`Critical`): usage is at or above `goals.warnPercent` (default `90%`).
- **Vertical pace marker**: a thin line at the elapsed share of the window when the usage was observed. For budget tiles, it shows the elapsed share of the month when the dashboard was generated. If the fill extends past the marker, usage is running ahead of an even pace. If the fill stays to its left, quota may go unused.

### Projections and status badges

- **Projection**: when the observation was taken at least 5% into the window and the window length and reset time are known, the tile estimates usage at reset from the current pace (`Projected <n>%`).
  - If projected usage exceeds `100%`, the projection turns amber and indicates that the quota may run out before reset.
  - If projected usage is below `100%`, it shows `On pace to leave <n>% unused`.
- **`Stale` badge**: shown when the latest observation is older than 6 hours.
- **`Reset` badge**: shown when the window's `resetsAt` timestamp has passed; the card shows `100% left` and `0% used`.
- **`Unknown`**: shown when no environment has reported a numeric usage percentage (`The CLI has not reported a value`).

### Monthly budget tiles

Sources listed in `goals.monthlyBudgetUsd` (for example OpenRouter) appear alongside rate-limit tiles. Each budget card leads with the amount left and displays total spend across all environments for the current calendar month (`$spent / $budget`), percentage used, the same fill colour thresholds and elapsed-month pace marker, and projected end-of-month percentage.

## Work locations

A matrix table with one row per environment (`env`) found in the ledger:

- **Environment**: environment pseudonym and its assigned colour dot.
- **Per-CLI columns**: token totals for each source during the selected date range. Non-zero cells use a 4-step heatmap background scaled to the largest cell in the table; zero appears as `–`.
- **Total**: sum of tokens for that environment in the selected range.
- **Last day used**: relative date (`Today`, `Yesterday`, or `<n> d ago`) of the environment's most recent recorded activity across all history.
- **Limit observation**: relative age of the latest rate-limit observation from that environment, marked with a `Stale` badge if older than 6 hours.
- **Last collection**: the latest `lastCollectedAt` heartbeat, or the latest `updatedAt` if the environment has no heartbeat. The column shows the time in `timeZone` and the collector build version, using `Unknown` for older records without a version. It adds a `stopped` badge when the collection age exceeds `dashboard.staleCollectHours` (default 26, range 1–2,160 hours).

## herdr workspace usage

When the ledger contains workspace totals, this experimental card shows the selected range's Claude
and Codex tokens by workspace label. Only matched sessions contribute to these figures, so the card
can show less usage than the all-environment totals.

## KPI cards

Four summary cards for the selected date range, each showing the current value, a daily sparkline (up to the last 30 days of the selected range), and a percentage delta against the immediately preceding period of equal length (`vs. previous <range>: ▲/▼ <n>%`, or `No previous-period comparison` when the previous period is zero or unavailable):

- **Tokens**: sum of all token counts (`input + cachedInput + cacheWrite + output`).
- **API-equivalent cost**: sum of estimated USD costs for records with known pricing. As noted in the footer, this is an estimate from public API prices and differs from actual subscription charges.
- **Active environments**: `<active> / <total>` environments that recorded tokens, events, or spend during the selected range.
- **Cache ratio**: `cachedInput / (input + cachedInput + cacheWrite)` expressed as a percentage. Cache writes count as input, so sources that report them are not overstated.

A note below the cards lists environments whose last collection was before today in `timeZone` and marks today’s totals as partial.

## Stacked bars

Shows token volume over time as stacked vertical bars:

- **Resolution**: daily bars (`Daily tokens`) for `7d`, `30d`, and `90d`; 52 weekly bars (`Weekly tokens`) for `1y` (365 days), where the oldest bucket spans 8 days so every day of the year is included.
- **Grouping**:
  - **Environment**: sorted alphabetically with stable palette colours.
  - **CLI**: ordered as Claude, Codex, Gemini (agy), Grok, OpenRouter, then custom sources alphabetically, using fixed colours per built-in CLI.
  - **Model**: shows the top 6 models in the selected range and groups the rest into `Other`. Model colours are deterministic tints derived from their CLI's base colour.
- **Chart readout**: hover, focus, or tap a bar to see the date (or week span), total tokens, and each non-zero series in that bucket.

## Weekly-window history

Plots up to the last 12 weekly (`7d`) reset cycles per account. For named accounts, each cycle uses the largest of the latest non-null readings from each environment. For inferred accounts, it uses the largest observation in the cycle. A zero-usage past cycle is omitted if a later reset was reported before that cycle’s reset. Each account has a distinct shade of its CLI colour.

- Completed cycles are drawn as solid bars; the current in-progress cycle is translucent (`opacity: 0.55`) and labelled `In progress`.
- Horizontal grid lines mark `0%`, `50%`, and `100%` (dashed).
- Hover, focus, or tap a bar to see the account label, reset timestamp, cycle status (`In progress` or `Completed`), and maximum percentage reached.

This chart shows up to 12 weekly cycles regardless of the header date range selector.

## Model share

Displays a horizontal proportion bar and a ranked list for the selected date range:

- Lists the top 8 models by total tokens, grouping any remaining models into `Other`.
- Each row shows the model's colour chip, model name, token total, and percentage share.

## Activity calendar

A 53-week heatmap (`Days used (1 year)`) ending on local today in the configured `timeZone`:

- **Grid**: columns are weeks, rows are days of the week (Sunday through Saturday, with Mon / Wed / Fri labelled).
- **Intensity**: level `0` for unused days; levels `1` to `4` assigned by quartiles (25th, 50th, 75th percentiles) of all positive-usage days in the 53-week span.
- **Summary counters**: **Days used**, **Current streak** (consecutive active days ending today), and **Longest streak**.
- Hover, focus, or tap a cell to see the date and token total (or `No data`). The charts also provide native tooltips.

## Task results by project

Each project card shows totals across environments grouped by reporting period, the six counts per environment, generation times, staleness and each snapshot’s day span. The 20 most recent tasks are ordered newest first and labelled by environment. Projects with no counts or tasks are listed together on one line.

## Problems

The **Problems** card appears at the bottom of the page only when there is at least one issue to report. Problems never prevent the rest of the dashboard from rendering.

Items listed here include:

- **Stopped environments** show as `{env}: no collection for {hours} h (last {at})`. The elapsed hours are rounded down and the last collection time uses `YYYY-MM-DD HH:mm` in `timeZone`.
- **Profiles without quota readings**: when multiple profiles are configured for a source, lists each profile with no quota observation in the ledger so you can check its sign-in.
- **Unreadable month files**: files that failed age decryption, JSON/schema parsing, size checks, or path verification.
- **Duplicate plaintext files**: stray `<YYYY-MM>.json` files ignored because an encrypted `<YYYY-MM>.json.age` file exists for the same month.
- **Safety cap notices**: skipped environment folders beyond `100`, months beyond `240` per environment, or month files beyond `64 MiB` read in total for one page. Every environment's newest month is read first, so the oldest history is dropped first; the notice names the first skipped environment and month.

## What the dashboard deliberately does not show

tabane does not display **per-session data** or identifying metadata:

- No individual conversation or session breakdowns, and no session IDs.
- No prompts, responses, tool outputs or paths from session logs. Workspace labels can appear when herdr aggregation was enabled on a collector.
- No real host names, OS user names, or provider account identifiers.

The ledger and the rendered HTML can reveal activity patterns, tool choices, and costs. The ledger fields are listed in the [architecture guide](ARCHITECTURE.md#ledger-format). If you need per-session inspection on a single environment, run a local log viewer such as `ccusage` or `tokscale` alongside tabane.
