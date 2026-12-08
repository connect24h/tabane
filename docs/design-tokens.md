# Dashboard design tokens

The dashboard's colours, type, spacing, radii, shadows and motion are defined once, as CSS custom properties in [`src/dashboard/styles.ts`](../src/dashboard/styles.ts) (`THEME_TOKENS` and `SHARED_TOKENS`). This page lists the same values so that other boards can copy the look. A test fails if this table and the source disagree.

## Theme selection

- Light values are declared on `:root`.
- Dark values apply when the system prefers dark and no theme is pinned (`@media (prefers-color-scheme: dark) { :root:not([data-theme]) }`), or when the theme is pinned with `<html data-theme="dark">`.
- `<html data-theme="light">` pins the light values. The theme button and `dashboard.defaultTheme` set this attribute.
- Both themes use the same variable names, so components never branch on the theme.

## Colour and elevation (theme dependent)

| Variable             | Light                                                                                                      | Dark                                                                          | Use                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `--bg`               | `#f3f4f6`                                                                                                  | `#09090b`                                                                     | Page background behind panels                                                          |
| `--surface`          | `#ffffff`                                                                                                  | `#141518`                                                                     | Card and control background                                                            |
| `--surface-2`        | `#f5f6f8`                                                                                                  | `#1a1c20`                                                                     | Inset areas: segmented control track, chart readout, short-window gauge                |
| `--surface-3`        | `#ebedf0`                                                                                                  | `#22252a`                                                                     | Hover background for buttons and grips                                                 |
| `--border`           | `#e3e5e9`                                                                                                  | `#23262b`                                                                     | Card, table and control borders (1px)                                                  |
| `--border-strong`    | `#cdd2da`                                                                                                  | `#3a3f48`                                                                     | Drop placeholder, empty states, resize grip                                            |
| `--text`             | `#0e1116`                                                                                                  | `#ececf0`                                                                     | Primary text and numbers                                                               |
| `--muted`            | `#4f5663`                                                                                                  | `#a3a9b4`                                                                     | Secondary text: labels, meta, legends                                                  |
| `--faint`            | `#646b78`                                                                                                  | `#848b98`                                                                     | Tertiary text: axis labels, table headers, footnotes (still at least 4.5:1 on surface) |
| `--accent`           | `#0e1116`                                                                                                  | `#ececf0`                                                                     | Selected control background (ink, not a hue, so series colours stay distinct)          |
| `--accent-text`      | `#ffffff`                                                                                                  | `#0b0c0f`                                                                     | Text on --accent                                                                       |
| `--control-track`    | `#e7e9ed`                                                                                                  | `#18191d`                                                                     | Track behind segmented controls                                                        |
| `--control-selected` | `#ffffff`                                                                                                  | `#2a2d33`                                                                     | Selected segment and provider filter (raised surface)                                  |
| `--focus`            | `#2563eb`                                                                                                  | `#6b9bff`                                                                     | Keyboard focus ring and drag insertion line                                            |
| `--ok`               | `#15803d`                                                                                                  | `#34c76f`                                                                     | Status: below the caution threshold                                                    |
| `--warn`             | `#b45309`                                                                                                  | `#f2a93b`                                                                     | Status: caution, stale, attention banner                                               |
| `--crit`             | `#c81e1e`                                                                                                  | `#f26b6b`                                                                     | Status: at or above the warning threshold, problems                                    |
| `--track`            | `#eceef2`                                                                                                  | `#24272d`                                                                     | Empty part of gauges and the model-share bar                                           |
| `--grid`             | `#f0f1f4`                                                                                                  | `#1c1e23`                                                                     | Chart grid lines                                                                       |
| `--axis`             | `#d9dde3`                                                                                                  | `#2e3238`                                                                     | Chart baseline                                                                         |
| `--h0`               | `#eef0f4`                                                                                                  | `#1c2027`                                                                     | Sequential scale 0: no usage (calendar, location table)                                |
| `--h1`               | `#d9e0ec`                                                                                                  | `#233046`                                                                     | Sequential scale 1                                                                     |
| `--h2`               | `#aebdd8`                                                                                                  | `#2f4a73`                                                                     | Sequential scale 2                                                                     |
| `--h3`               | `#5872a6`                                                                                                  | `#6a8bc4`                                                                     | Sequential scale 3 (text on it uses --surface)                                         |
| `--h4`               | `#2c4680`                                                                                                  | `#a9c1ec`                                                                     | Sequential scale 4: heaviest usage (text on it uses --surface)                         |
| `--shadow-card`      | `0 0 0 1px rgba(15, 23, 42, .035), 0 1px 2px rgba(15, 23, 42, .05), 0 4px 12px -6px rgba(15, 23, 42, .06)` | `inset 0 1px 0 rgba(255, 255, 255, .035), 0 0 0 1px rgba(255, 255, 255, .03)` | Resting card elevation: a faint ring and soft shadow instead of a border               |
| `--shadow-control`   | `0 1px 2px rgba(15, 23, 42, .10), 0 0 0 1px rgba(15, 23, 42, .04)`                                         | `inset 0 1px 0 rgba(255, 255, 255, .06), 0 1px 2px rgba(0, 0, 0, .5)`         | Raised selected segment                                                                |
| `--shadow-lift`      | `0 24px 48px -16px rgba(15, 23, 42, .30), 0 6px 14px -4px rgba(15, 23, 42, .10)`                           | `0 28px 56px -12px rgba(0, 0, 0, .75), 0 0 0 1px rgba(255, 255, 255, .06)`    | Panel picked up while dragging                                                         |

## Type, spacing, radius and motion (shared)

| Variable           | Value                                                                                                              | Use                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `--font-sans`      | `ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", sans-serif` | All text; numbers use font-variant-numeric: tabular-nums                   |
| `--font-mono`      | `ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", Menlo, Consolas, monospace`                           | Resize size readout                                                        |
| `--text-xs`        | `11px`                                                                                                             | Badges, table headers, window labels                                       |
| `--text-sm`        | `12px`                                                                                                             | Meta text, legends, controls                                               |
| `--text-md`        | `13px`                                                                                                             | Banners, model list, short-window values                                   |
| `--text-base`      | `14px`                                                                                                             | Body text, panel and tile titles                                           |
| `--text-lg`        | `16px`                                                                                                             | Brand name                                                                 |
| `--text-xl`        | `20px`                                                                                                             | Calendar counters                                                          |
| `--text-2xl`       | `30px`                                                                                                             | KPI values and remaining quota (quota scales down to 24px on narrow tiles) |
| `--weight-regular` | `400`                                                                                                              | Body text                                                                  |
| `--weight-medium`  | `500`                                                                                                              | Labels, controls, badges                                                   |
| `--weight-strong`  | `600`                                                                                                              | Panel and tile titles, selected controls                                   |
| `--weight-display` | `650`                                                                                                              | Large numbers: KPI values, remaining quota, calendar counters              |
| `--space-1`        | `4px`                                                                                                              | Micro gaps inside a line (half step)                                       |
| `--space-2`        | `8px`                                                                                                              | Inline gaps, small padding (8px grid)                                      |
| `--space-3`        | `16px`                                                                                                             | Gap between panels and tiles, card top padding                             |
| `--space-4`        | `24px`                                                                                                             | Card side padding, page padding                                            |
| `--space-5`        | `32px`                                                                                                             | Page bottom padding                                                        |
| `--radius-sm`      | `6px`                                                                                                              | Segment buttons, table cells                                               |
| `--radius-md`      | `8px`                                                                                                              | Buttons, banners, insets                                                   |
| `--radius-lg`      | `12px`                                                                                                             | Cards and panels                                                           |
| `--radius-pill`    | `999px`                                                                                                            | Badges, gauges, chips                                                      |
| `--ease`           | `cubic-bezier(.2, .7, .2, 1)`                                                                                      | Easing for hover, settle and return animations                             |
| `--duration`       | `200ms`                                                                                                            | Animation length (0 when prefers-reduced-motion: reduce)                   |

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
| Environments, in sorted order | `#3b88c9`, `#d4962a`, `#bf6a9c`, `#57b0c8`, `#8a9a3a`, `#9686d6`, `#d07f7f`, `#6b8796` |

The environment colours share a lightness of about 0.61 to 0.72 and a chroma of about 0.09 to 0.14 in OKLCH, except the eighth, a low-chroma slate. The first four stay distinguishable under simulated protanopia, deuteranopia and tritanopia (Machado 2009, minimum OKLab distance 0.07), and all have at least 4.8:1 contrast on the dark surface. Environment markers are round and CLI markers are square, so the two families are not mistaken for each other where they appear together.

Models take a lighter tint of their CLI's colour. Status colours (`--ok`, `--warn`, `--crit`) are reserved for state and are not used for series.

## Rules

- Cards have no border: they are separated from `--bg` by their lighter surface and `--shadow-card`. Only a dragged panel uses `--shadow-lift`.
- Spacing follows an 8px grid (`--space-2` to `--space-5`); `--space-1` is used only inside a line.
- All numbers use tabular figures. Fonts come from the system; nothing is downloaded.
- Selected controls rise as `--control-selected` with `--shadow-control` on `--control-track` instead of using a hue.
- Hierarchy: large numbers use `--text-2xl` at `--weight-display`; titles use `--text-base` at `--weight-strong`; supporting text uses `--text-sm` in `--faint`.
- Bars have 2px rounded tops, grid lines use `--grid` and the baseline `--axis`.
- Text on `--h3` and `--h4` uses `--surface`.
