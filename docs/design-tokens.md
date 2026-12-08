# Dashboard design tokens

The dashboard's colours, type, spacing, radii, shadows and motion are defined once, as CSS custom properties in [`src/dashboard/styles.ts`](../src/dashboard/styles.ts) (`THEME_TOKENS` and `SHARED_TOKENS`). This page lists the same values so that other boards can copy the look. A test fails if this table and the source disagree.

## Theme selection

- Light values are declared on `:root`.
- Dark values apply when the system prefers dark and no theme is pinned (`@media (prefers-color-scheme: dark) { :root:not([data-theme]) }`), or when the theme is pinned with `<html data-theme="dark">`.
- `<html data-theme="light">` pins the light values. The theme button and `dashboard.defaultTheme` set this attribute.
- Both themes use the same variable names, so components never branch on the theme.

## Colour and elevation (theme dependent)

| Variable          | Light                                                                            | Dark                                                                       | Use                                                                                    |
| ----------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `--bg`            | `#f6f7f9`                                                                        | `#0b0c0f`                                                                  | Page background behind panels                                                          |
| `--surface`       | `#ffffff`                                                                        | `#131519`                                                                  | Card and control background                                                            |
| `--surface-2`     | `#f3f4f6`                                                                        | `#1a1d22`                                                                  | Inset areas: segmented control track, chart readout, short-window gauge                |
| `--surface-3`     | `#eceef2`                                                                        | `#22262c`                                                                  | Hover background for buttons and grips                                                 |
| `--border`        | `#e4e6eb`                                                                        | `#262a31`                                                                  | Card, table and control borders (1px)                                                  |
| `--border-strong` | `#cfd4dc`                                                                        | `#3a3f48`                                                                  | Drop placeholder, empty states, resize grip                                            |
| `--text`          | `#0e1116`                                                                        | `#ececf0`                                                                  | Primary text and numbers                                                               |
| `--muted`         | `#4f5663`                                                                        | `#a3a9b4`                                                                  | Secondary text: labels, meta, legends                                                  |
| `--faint`         | `#646b78`                                                                        | `#848b98`                                                                  | Tertiary text: axis labels, table headers, footnotes (still at least 4.5:1 on surface) |
| `--accent`        | `#0e1116`                                                                        | `#ececf0`                                                                  | Selected control background (ink, not a hue, so series colours stay distinct)          |
| `--accent-text`   | `#ffffff`                                                                        | `#0b0c0f`                                                                  | Text on --accent                                                                       |
| `--focus`         | `#2563eb`                                                                        | `#6b9bff`                                                                  | Keyboard focus ring and drag insertion line                                            |
| `--ok`            | `#15803d`                                                                        | `#34c76f`                                                                  | Status: below the caution threshold                                                    |
| `--warn`          | `#b45309`                                                                        | `#f2a93b`                                                                  | Status: caution, stale, attention banner                                               |
| `--crit`          | `#c81e1e`                                                                        | `#f26b6b`                                                                  | Status: at or above the warning threshold, problems                                    |
| `--track`         | `#e9ebef`                                                                        | `#23272e`                                                                  | Empty part of gauges and the model-share bar                                           |
| `--grid`          | `#eceef2`                                                                        | `#1f232a`                                                                  | Chart grid lines                                                                       |
| `--h0`            | `#eef0f4`                                                                        | `#1a1e25`                                                                  | Sequential scale 0: no usage (calendar, location table)                                |
| `--h1`            | `#d9e0ec`                                                                        | `#233046`                                                                  | Sequential scale 1                                                                     |
| `--h2`            | `#aebdd8`                                                                        | `#2f4a73`                                                                  | Sequential scale 2                                                                     |
| `--h3`            | `#5872a6`                                                                        | `#6a8bc4`                                                                  | Sequential scale 3 (text on it uses --surface)                                         |
| `--h4`            | `#2c4680`                                                                        | `#a9c1ec`                                                                  | Sequential scale 4: heaviest usage (text on it uses --surface)                         |
| `--shadow-card`   | `0 1px 2px rgba(15, 23, 42, .05), 0 1px 1px rgba(15, 23, 42, .02)`               | `0 0 0 0 transparent`                                                      | Resting card elevation                                                                 |
| `--shadow-lift`   | `0 24px 48px -16px rgba(15, 23, 42, .30), 0 6px 14px -4px rgba(15, 23, 42, .10)` | `0 28px 56px -12px rgba(0, 0, 0, .75), 0 0 0 1px rgba(255, 255, 255, .06)` | Panel picked up while dragging                                                         |

## Type, spacing, radius and motion (shared)

| Variable        | Value                                                                                                              | Use                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| `--font-sans`   | `ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", sans-serif` | All text; numbers use font-variant-numeric: tabular-nums |
| `--font-mono`   | `ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", Menlo, Consolas, monospace`                           | Resize size readout                                      |
| `--text-xs`     | `11px`                                                                                                             | Badges, table headers, window labels                     |
| `--text-sm`     | `12px`                                                                                                             | Meta text, legends, controls                             |
| `--text-md`     | `13px`                                                                                                             | Panel titles, banners                                    |
| `--text-base`   | `14px`                                                                                                             | Body text, tile titles                                   |
| `--text-lg`     | `16px`                                                                                                             | Calendar counters                                        |
| `--text-xl`     | `20px`                                                                                                             | Reserved for large headings                              |
| `--text-2xl`    | `28px`                                                                                                             | KPI values                                               |
| `--space-1`     | `4px`                                                                                                              | Tight gaps                                               |
| `--space-2`     | `8px`                                                                                                              | Inline gaps                                              |
| `--space-3`     | `12px`                                                                                                             | Gaps inside a panel                                      |
| `--space-4`     | `16px`                                                                                                             | Gap between panels, card padding                         |
| `--space-5`     | `24px`                                                                                                             | Page top padding                                         |
| `--space-6`     | `32px`                                                                                                             | Page bottom padding                                      |
| `--radius-sm`   | `6px`                                                                                                              | Segment buttons, table cells                             |
| `--radius-md`   | `8px`                                                                                                              | Buttons, banners, insets                                 |
| `--radius-lg`   | `12px`                                                                                                             | Cards and panels                                         |
| `--radius-pill` | `999px`                                                                                                            | Badges, gauges, chips                                    |
| `--ease`        | `cubic-bezier(.2, .7, .2, 1)`                                                                                      | Easing for hover, settle and return animations           |
| `--duration`    | `200ms`                                                                                                            | Animation length (0 when prefers-reduced-motion: reduce) |

## Data colours

Series colours are not CSS variables because the server writes them into SVG and table markup. They live in [`src/dashboard/colors.ts`](../src/dashboard/colors.ts) and are the same in both themes:

| Series                        | Colour                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| Claude                        | `#d97757`                                                                              |
| Codex                         | `#10a37f`                                                                              |
| Gemini (agy)                  | `#3b82f6`                                                                              |
| Grok                          | `#737a86`                                                                              |
| OpenRouter                    | `#8b5cf6`                                                                              |
| Other                         | `#98a2b3`                                                                              |
| Environments, in sorted order | `#0ea5e9`, `#6366f1`, `#d946ef`, `#84cc16`, `#06b6d4`, `#f472b6`, `#a78bfa`, `#22c55e` |

Models take a lighter tint of their CLI's colour. Status colours (`--ok`, `--warn`, `--crit`) are reserved for state and are not used for series.

## Rules

- Cards use a 1px `--border` and `--shadow-card`; only a dragged panel uses `--shadow-lift`.
- All numbers use tabular figures. Fonts come from the system; nothing is downloaded.
- Selected controls invert to `--accent` / `--accent-text` instead of using a hue.
- Text on `--h3` and `--h4` uses `--surface`.
