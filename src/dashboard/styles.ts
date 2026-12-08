const DARK = `
  --bg: #09090b; --surface: #111116; --surface-2: #18181f; --border: #27272a;
  --text: #f4f4f5; --muted: #a1a1aa; --faint: #71717a; --accent: #6366f1;
  --ok: #22c55e; --warn: #f59e0b; --crit: #ef4444; --track: #1f1f28; --grid: #20202a;
  --h0: #1f1f28; --h1: #282653; --h2: #3d388e; --h3: #554cc2; --h4: #8785fb;
  --shadow: none; color-scheme: dark;
`;

/** Self-contained dashboard theme and responsive layout. */
export const DASHBOARD_STYLES = `
:root {
  --bg: #f6f7f9; --surface: #ffffff; --surface-2: #f4f4f6; --border: #e4e4e7;
  --text: #18181b; --muted: #52525b; --faint: #71717a; --accent: #4f46e5;
  --ok: #15803d; --warn: #b45309; --crit: #dc2626; --track: #e8eaef; --grid: #e8eaef;
  --h0: #e8eaef; --h1: #e1e2fd; --h2: #c6c8fb; --h3: #6561dd; --h4: #4f46e5;
  --shadow: 0 2px 6px rgba(24,24,27,.035); color-scheme: light;
}
@media (prefers-color-scheme: dark) { :root:not([data-theme]) {${DARK}} }
:root[data-theme="dark"] {${DARK}}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html { scroll-padding-top: 190px; }
html, body { margin: 0; }
body {
  background: var(--bg); color: var(--text); overflow-wrap: anywhere;
  font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif;
  -webkit-font-smoothing: antialiased;
}
.num, td.n, .big { font-variant-numeric: tabular-nums; }
a { color: inherit; text-underline-offset: 3px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.topbar {
  position: sticky; top: 0; z-index: 5; background: color-mix(in srgb, var(--bg) 86%, transparent);
  backdrop-filter: blur(12px); border-bottom: 1px solid var(--border);
}
.bar-in, main, footer { max-width: 1200px; margin: 0 auto; }
.bar-in { padding: 10px 20px; display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; }
.brand { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 12px; margin-right: auto; min-width: 0; }
.brand h1 { font-size: 20px; letter-spacing: -.035em; margin: 0; }
.brand time { color: var(--muted); font-size: 12px; }
.topbar nav, .provider-filter { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
.topbar a, .provider-filter button {
  display: inline-flex; align-items: center; min-height: 36px; padding: 5px 11px; border-radius: 999px;
  color: var(--muted); border: 1px solid var(--border); background: var(--surface); text-decoration: none;
  font: inherit; font-size: 12px;
}
.bar-controls { display: flex; align-items: center; gap: 8px; }
.seg {
  display: inline-flex; flex-wrap: wrap; background: var(--bg); border: 1px solid var(--border);
  border-radius: 9px; padding: 2px; min-width: 0;
}
.seg button, .icon-btn {
  font: inherit; font-size: 12px; color: var(--muted); cursor: pointer;
}
.seg button { border: 0; background: transparent; min-height: 34px; padding: 4px 10px; border-radius: 6px; }
.provider-filter button { cursor: pointer; }
.seg button[aria-pressed="true"], .provider-filter button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--accent) 15%, var(--surface)); color: var(--text);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 38%, transparent);
}
.icon-btn {
  display: inline-grid; place-items: center; width: 40px; height: 40px; flex: none;
  border: 1px solid var(--border); background: var(--surface); border-radius: 8px;
}
.topbar a:hover, .icon-btn:hover, button:hover { color: var(--text); }
main { padding: 22px 20px 28px; display: grid; gap: 20px; grid-template-columns: minmax(0, 1fr); }
h2 { font-size: 15px; font-weight: 650; margin: 0 0 10px; }
section, .scroll-x { min-width: 0; max-width: 100%; }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; padding: 16px; box-shadow: var(--shadow); min-width: 0; }
.grid, .kpis, .two { display: grid; gap: 12px; }
.grid { grid-template-columns: repeat(auto-fit, minmax(min(272px, 100%), 1fr)); }
.kpis { grid-template-columns: repeat(auto-fit, minmax(min(230px, 100%), 1fr)); }
.two { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); }
#attention {
  display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 14px; padding: 10px 14px;
  background: color-mix(in srgb, var(--warn) 10%, var(--surface)); border: 1px solid
    color-mix(in srgb, var(--warn) 30%, var(--border)); border-radius: 10px;
}
#attention strong { color: var(--warn); }
#attention span, #attention a { font-size: 13px; }
#attention a { margin-inline-start: auto; }

.provider-filter { margin-bottom: 10px; }
.lim-card { display: flex; flex-direction: column; }
.limit-head, .limit-usage, .short-usage { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
.limit-head { align-items: flex-start; margin-bottom: 12px; }
.limit-head h3 { flex: 1 1 0; margin: 0; min-width: 0; overflow-wrap: anywhere; }
.limit-provider { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 12px; }
.limit-account { display: block; margin-top: 3px; font-size: 16px; }
.cli-chip, .env-dot { display: inline-block; flex-shrink: 0; }
.cli-chip { width: 9px; height: 9px; border-radius: 3px; }
.env-dot { width: 7px; height: 7px; border-radius: 50%; }
.badge { font-size: 11px; padding: 2px 7px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); }
.badge.status { margin-inline-start: auto; }
.badge.ok { --state: var(--ok); }
.badge.warn, .badge.stale { --state: var(--warn); }
.badge.crit { --state: var(--crit); }
.badge:is(.ok, .warn, .stale, .crit) {
  color: var(--state); border-color: color-mix(in srgb, var(--state) 34%, var(--border));
  background: color-mix(in srgb, var(--state) 10%, transparent);
}
.limit-window, .used, .limit-meta, .lim-src, .note, .sub { color: var(--muted); font-size: 12px; }
.remaining { font-size: clamp(22px, 2.2vw, 30px); font-weight: 700; line-height: 1.2; letter-spacing: -.035em; }
.track { position: relative; height: 7px; background: var(--track); border-radius: 999px; margin: 10px 0 7px; }
.fill { position: absolute; inset: 0 auto 0 0; border-radius: inherit; background: var(--ok); }
.fill.warn { background: var(--warn); }
.fill.crit { background: var(--crit); }
.pace { position: absolute; top: -3px; width: 2px; height: 13px; transform: translateX(-50%); background: var(--text); opacity: .65; border-radius: 1px; }
.limit-meta { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 3px 8px; }
.warn-text { color: var(--warn); }
.short-gauge { background: var(--surface-2); border-radius: 8px; padding: 8px 10px; margin-top: 12px; }
.short-account { color: var(--text); font-weight: 600; overflow-wrap: anywhere; }
.short-gauge .remaining { font-size: 13px; letter-spacing: normal; color: var(--text); }
.short-gauge .track { height: 4px; margin: 6px 0 0; }
.lim-src { display: grid; gap: 4px; margin-top: auto; padding-top: 12px; }
.envs { display: flex; flex-wrap: wrap; gap: 2px 9px; }
.envs > span, .env-label { display: inline-flex; align-items: baseline; gap: 5px; min-width: 0; }
.env-label { gap: 6px; white-space: nowrap; }
.lim-card .note { margin-top: 3px; }

.kpi-label, .delta { font-size: 12px; color: var(--muted); }
.kpi-row { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; margin-top: 4px; }
.big { font-size: 28px; font-weight: 650; letter-spacing: -.02em; line-height: 1.1; }
.delta { margin-top: 6px; }
.spark { width: 86px; height: 32px; flex: none; }
.chart-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
.chart-head h2 { margin: 0; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; color: var(--muted); list-style: none; padding: 0; margin: 0; }
.legend i { display: inline-block; width: 9px; height: 9px; border-radius: 2px; margin-right: 5px; vertical-align: -1px; }
.chart svg { display: block; }
.chart [data-tip] { cursor: pointer; }
.chart [data-tip]:focus-visible { outline-offset: 1px; }
.chart svg text { fill: var(--muted); font-size: 11px; font-family: inherit; }
.chart-readout {
  min-height: 30px; margin: 8px 0 0; padding: 6px 9px; border-radius: 7px;
  white-space: pre-line; color: var(--muted); background: var(--surface-2); font-size: 12px;
}
.chart-readout:empty { display: none; }
.scroll-x { overflow-x: auto; }
#bars, #cycles { margin-top: 4px; }
#bars svg { min-width: 660px; }
table { width: 100%; border-collapse: separate; border-spacing: 3px; font-size: 12px; }
.matrix-table { min-width: 680px; }
.matrix-table time + .badge { margin-inline-start: 6px; }
th { color: var(--muted); font-weight: 500; text-align: left; padding: 4px 6px; white-space: nowrap; }
td.n { text-align: right; padding: 8px; border-radius: 6px; white-space: nowrap; }
td.t { white-space: nowrap; padding: 8px; color: var(--muted); }
.share { display: flex; height: 12px; border-radius: 999px; overflow: hidden; background: var(--track); margin: 6px 0 12px; }
.share span { height: 100%; }
.share-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 6px; font-size: 13px; }
.share-list li { display: grid; grid-template-columns: 12px minmax(0,1fr) auto auto; gap: 8px; align-items: center; }
.share-list .pct { color: var(--muted); width: 3.5em; text-align: right; }
.cal-meta { display: flex; gap: 8px 20px; flex-wrap: wrap; font-size: 12px; color: var(--muted); margin-top: 8px; }
.cal-meta b { color: var(--text); font-size: 14px; }
footer { color: var(--muted); font-size: 12px; text-align: center; padding: 0 20px 24px; }
footer p { margin: 4px 0; }

@media (max-width: 860px) { .two { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 640px) {
  .bar-in, main { padding-inline: 12px; }
  .bar-in { gap: 6px 10px; }
  .topbar nav { order: 1; flex-basis: 100%; flex-wrap: nowrap; overflow-x: auto; padding: 4px; }
  .topbar nav a { flex: 0 0 auto; max-width: 100%; }
  .icon-btn { width: 44px; height: 44px; }
  .seg button, .topbar a, .provider-filter button { min-height: 40px; }
  main { gap: 14px; padding-top: 14px; }
  .card { padding: 12px; }
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
`;
