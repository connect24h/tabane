/** CSS tokens and layout from the approved dashboard prototype. */
export const DASHBOARD_STYLES = `
:root {
  --bg: #f4f5f7; --surface: #ffffff; --surface-2: #f8f9fb; --border: #e3e6ea;
  --text: #111827; --muted: #5f6b7a; --faint: #98a2b3; --accent: #4f46e5;
  --ok: #15803d; --warn: #b45309; --crit: #dc2626; --track: #edf0f3; --grid: #edf0f3;
  --c-claude: #d97757; --c-codex: #10a37f; --c-agy: #3b82f6; --c-grok: #737a86; --c-openrouter: #8b5cf6;
  --e1: #0ea5e9; --e2: #6366f1; --e3: #d946ef; --e4: #84cc16;
  --h0: #edf0f3; --h1: #d6dafe; --h2: #a9b1fb; --h3: #7c84f3; --h4: #4f46e5;
  --shadow: 0 1px 2px rgba(16,24,40,.04);
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #0b0d12; --surface: #12151b; --surface-2: #171b22; --border: #242a34;
    --text: #e6e8ec; --muted: #9aa4b2; --faint: #687282; --accent: #8b93ff;
    --ok: #4ade80; --warn: #fbbf24; --crit: #f87171; --track: #1e232c; --grid: #1c2129;
    --h0: #1a1f27; --h1: #262d5c; --h2: #39429a; --h3: #5a63d8; --h4: #9aa1ff;
    --shadow: none; color-scheme: dark;
  }
}
:root[data-theme="dark"] {
  --bg: #0b0d12; --surface: #12151b; --surface-2: #171b22; --border: #242a34;
  --text: #e6e8ec; --muted: #9aa4b2; --faint: #687282; --accent: #8b93ff;
  --ok: #4ade80; --warn: #fbbf24; --crit: #f87171; --track: #1e232c; --grid: #1c2129;
  --h0: #1a1f27; --h1: #262d5c; --h2: #39429a; --h3: #5a63d8; --h4: #9aa1ff;
  --shadow: none; color-scheme: dark;
}
* { box-sizing: border-box; }
html, body { margin: 0; }
body {
  background: var(--bg); color: var(--text);
  font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif;
  -webkit-font-smoothing: antialiased;
}
.num, td.n, .big { font-variant-numeric: tabular-nums; }
header {
  position: sticky; top: 0; z-index: 5; background: color-mix(in srgb, var(--bg) 88%, transparent);
  backdrop-filter: blur(8px); border-bottom: 1px solid var(--border);
}
.bar-in { max-width: 1200px; margin: 0 auto; padding: 10px 16px; display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; }
.brand { display: flex; align-items: baseline; gap: 10px; margin-right: auto; }
.brand b { font-size: 16px; letter-spacing: .02em; }
.brand span { color: var(--muted); font-size: 12px; }
.seg { display: inline-flex; background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 2px; }
.seg button { border: 0; background: transparent; color: var(--muted); font: inherit; font-size: 12px; padding: 4px 10px; border-radius: 6px; cursor: pointer; }
.seg button[aria-pressed="true"] { background: var(--surface-2); color: var(--text); box-shadow: inset 0 0 0 1px var(--border); }
.icon-btn { border: 1px solid var(--border); background: var(--surface); color: var(--muted); border-radius: 8px; width: 30px; height: 30px; cursor: pointer; font-size: 14px; }
main { max-width: 1200px; margin: 0 auto; padding: 20px 16px 48px; display: grid; gap: 20px; }
h2 { font-size: 13px; font-weight: 600; color: var(--muted); margin: 0 0 10px; letter-spacing: .02em; }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 16px; box-shadow: var(--shadow); min-width: 0; }
.grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
.kpis { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); }
.two { display: grid; gap: 12px; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); }
@media (max-width: 860px) { .two { grid-template-columns: minmax(0, 1fr); } }

/* environment cards */
.env-head { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.env-dot { width: 8px; height: 8px; border-radius: 50%; }
.env-label { display:inline-flex; align-items:center; gap:6px; white-space:nowrap; }
.env-name { font-weight: 600; }
.fresh { margin-left: auto; font-size: 12px; color: var(--muted); }
.badge { font-size: 11px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); }
.badge.stale { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 40%, transparent); background: color-mix(in srgb, var(--warn) 10%, transparent); }
.matrix-table time + .badge { margin-inline-start: 6px; }
.lim { display: grid; grid-template-columns: 1fr auto; gap: 2px 8px; padding: 10px 0; border-top: 1px solid var(--border); }
.lim:first-of-type { border-top: 0; padding-top: 0; }
.lim-label { display: flex; align-items: center; gap: 6px; font-size: 13px; }
.cli-chip { width: 10px; height: 10px; border-radius: 3px; }
.lim-pct { font-size: 18px; font-weight: 650; text-align: right; }
.lim-pct small { font-size: 12px; font-weight: 500; color: var(--muted); }
.track { grid-column: 1 / -1; position: relative; height: 6px; background: var(--track); border-radius: 999px; margin: 6px 0 4px; }
.fill { position: absolute; inset: 0 auto 0 0; border-radius: 999px; background: var(--ok); }
.fill.warn { background: var(--warn); } .fill.crit { background: var(--crit); }
.pace { position: absolute; top: -3px; width: 2px; height: 12px; background: var(--text); opacity: .55; border-radius: 1px; }
.lim-meta { grid-column: 1 / -1; display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--muted); flex-wrap: wrap; }
.lim-meta .ahead { color: var(--warn); }
.lim.unknown .lim-pct { color: var(--faint); }
.lim-card .lim { padding: 0; }
.lim-src { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border); font-size: 12px; color: var(--muted); }
.lim-src .envs { display: inline-flex; flex-wrap: wrap; gap: 4px 8px; }
.lim-src .envs span { display: inline-flex; align-items: center; gap: 4px; }
.lim-src .envs .env-dot { width: 6px; height: 6px; }
.note { font-size: 12px; color: var(--faint); }
.sub { display: block; font-size: 11px; color: var(--faint); }
td.t { white-space: nowrap; padding: 8px 8px; color: var(--muted); }

/* KPI */
.kpi-label { font-size: 12px; color: var(--muted); }
.kpi-row { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; margin-top: 4px; }
.big { font-size: 28px; font-weight: 650; letter-spacing: -.01em; line-height: 1.1; }
.delta { font-size: 12px; margin-top: 6px; color: var(--muted); }
.delta .up { color: var(--text); } .delta b { font-weight: 600; }
.spark { width: 96px; height: 32px; flex: none; }

/* charts */
.chart-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
.chart-head h2 { margin: 0; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; color: var(--muted); }
.legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 5px; vertical-align: -1px; }
svg text { fill: var(--faint); font-size: 11px; font-family: inherit; }
.scroll-x { overflow-x: auto; }
@media (max-width: 640px) { #bars svg { min-width: 600px; } }
.icon-btn { display: inline-grid; place-items: center; }
table { width: 100%; border-collapse: separate; border-spacing: 3px; font-size: 12px; }
th { color: var(--muted); font-weight: 500; text-align: left; padding: 4px 6px; }
td.n { text-align: right; padding: 8px 8px; border-radius: 6px; }
td.env { white-space: nowrap; padding-right: 10px; }
.share { display: flex; height: 14px; border-radius: 999px; overflow: hidden; background: var(--track); margin: 6px 0 12px; }
.share span { height: 100%; }
.share-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; font-size: 13px; }
.share-list li { display: grid; grid-template-columns: 12px 1fr auto auto; gap: 8px; align-items: center; }
.share-list .pct { color: var(--muted); width: 3.5em; text-align: right; }
.cal-meta { display: flex; gap: 20px; flex-wrap: wrap; font-size: 12px; color: var(--muted); margin-top: 8px; }
.cal-meta b { color: var(--text); font-size: 14px; }
footer { color: var(--faint); font-size: 12px; text-align: center; padding-bottom: 24px; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }

.brand h1 { font-size:16px; letter-spacing:.02em; margin:0; }
.grid { grid-template-columns:repeat(auto-fit,minmax(min(260px,100%),1fr)); }
.kpis { grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr)); }
main { min-width:0; }
section, .scroll-x { min-width:0; max-width:100%; }
.matrix-table { min-width:680px; }
button:focus-visible, [tabindex]:focus-visible { outline:2px solid var(--accent); outline-offset:3px; }
.envs span, .lim-label, .brand span, .note, .share-list li span, #problems li { overflow-wrap:anywhere; }
.share-list li { grid-template-columns:12px minmax(0,1fr) auto auto; }
.lim-label { min-width:0; } .cli-chip,.env-dot { display:inline-block; flex-shrink:0; }
.lim-card .lim { border:0; }
.legend { list-style:none; padding:0; margin:0; }
.warn-text { color:var(--warn); } .crit-text { color:var(--crit); }
.sr-only { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; border:0; }
footer p { margin:4px 0; }
`;
