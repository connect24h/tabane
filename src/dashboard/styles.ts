/**
 * Design tokens: the single source of truth for colour, type, spacing, radius, shadow and motion.
 * docs/design-tokens.md lists the same values for other boards that copy this look.
 */
export const THEME_TOKENS = {
  light: {
    '--bg': '#f3f4f6',
    '--surface': '#ffffff',
    '--surface-2': '#f5f6f8',
    '--surface-3': '#ebedf0',
    '--border': '#e3e5e9',
    '--border-strong': '#cdd2da',
    '--text': '#0e1116',
    '--muted': '#4f5663',
    '--faint': '#646b78',
    '--accent': '#0e1116',
    '--accent-text': '#ffffff',
    '--control-track': '#e7e9ed',
    '--control-selected': '#ffffff',
    '--focus': '#2563eb',
    '--ok': '#15803d',
    '--warn': '#b45309',
    '--crit': '#c81e1e',
    '--track': '#eceef2',
    '--grid': '#f0f1f4',
    '--axis': '#d9dde3',
    '--h0': '#eef0f4',
    '--h1': '#d9e0ec',
    '--h2': '#aebdd8',
    '--h3': '#5872a6',
    '--h4': '#2c4680',
    '--series-1': '#3378b7',
    '--series-2': '#b17a0d',
    '--series-3': '#934273',
    '--series-4': '#2f998f',
    '--series-5': '#5e6b0b',
    '--series-6': '#6655a0',
    '--series-7': '#a85b5c',
    '--series-8': '#5e7988',
    '--shadow-card':
      '0 0 0 1px rgba(15, 23, 42, .035), 0 1px 2px rgba(15, 23, 42, .05), 0 4px 12px -6px rgba(15, 23, 42, .06)',
    '--shadow-control': '0 1px 2px rgba(15, 23, 42, .10), 0 0 0 1px rgba(15, 23, 42, .04)',
    '--shadow-lift': '0 24px 48px -16px rgba(15, 23, 42, .30), 0 6px 14px -4px rgba(15, 23, 42, .10)',
  },
  dark: {
    '--bg': '#09090b',
    '--surface': '#141518',
    '--surface-2': '#1a1c20',
    '--surface-3': '#22252a',
    '--border': '#23262b',
    '--border-strong': '#3a3f48',
    '--text': '#ececf0',
    '--muted': '#a3a9b4',
    '--faint': '#848b98',
    '--accent': '#ececf0',
    '--accent-text': '#0b0c0f',
    '--control-track': '#18191d',
    '--control-selected': '#2a2d33',
    '--focus': '#6b9bff',
    '--ok': '#34c76f',
    '--warn': '#f2a93b',
    '--crit': '#f26b6b',
    '--track': '#24272d',
    '--grid': '#1c1e23',
    '--axis': '#2e3238',
    '--h0': '#1c2027',
    '--h1': '#233046',
    '--h2': '#2f4a73',
    '--h3': '#6a8bc4',
    '--h4': '#a9c1ec',
    '--series-1': '#4085c4',
    '--series-2': '#d5972c',
    '--series-3': '#c06b9d',
    '--series-4': '#5bbeb4',
    '--series-5': '#899939',
    '--series-6': '#9787d7',
    '--series-7': '#cf7e7e',
    '--series-8': '#6c8897',
    '--shadow-card': 'inset 0 1px 0 rgba(255, 255, 255, .035), 0 0 0 1px rgba(255, 255, 255, .03)',
    '--shadow-control': 'inset 0 1px 0 rgba(255, 255, 255, .06), 0 1px 2px rgba(0, 0, 0, .5)',
    '--shadow-lift': '0 28px 56px -12px rgba(0, 0, 0, .75), 0 0 0 1px rgba(255, 255, 255, .06)',
  },
} as const;
/** Theme-independent tokens. */
export const SHARED_TOKENS = {
  '--font-sans':
    'ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", sans-serif',
  '--font-mono': 'ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", Menlo, Consolas, monospace',
  '--text-xs': '11px',
  '--text-sm': '12px',
  '--text-md': '13px',
  '--text-base': '14px',
  '--text-lg': '16px',
  '--text-xl': '20px',
  '--text-2xl': '30px',
  '--weight-regular': '400',
  '--weight-medium': '500',
  '--weight-strong': '600',
  '--weight-display': '650',
  '--space-1': '4px',
  '--space-2': '8px',
  '--space-3': '16px',
  '--space-4': '24px',
  '--space-5': '32px',
  '--radius-sm': '6px',
  '--radius-md': '8px',
  '--radius-lg': '12px',
  '--radius-pill': '999px',
  '--ease': 'cubic-bezier(.2, .7, .2, 1)',
  '--duration': '200ms',
} as const;

const declarations = (tokens: Readonly<Record<string, string>>): string =>
  Object.entries(tokens)
    .map(([name, value]) => `${name}: ${value};`)
    .join(' ');
const DARK = `${declarations(THEME_TOKENS.dark)} color-scheme: dark;`;

/** Self-contained dashboard theme and responsive layout. */
export const DASHBOARD_STYLES = `
:root { ${declarations(SHARED_TOKENS)} ${declarations(THEME_TOKENS.light)} color-scheme: light; }
@media (prefers-color-scheme: dark) { :root:not([data-theme]) { ${DARK} } }
:root[data-theme="dark"] { ${DARK} }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html { scroll-padding-top: 96px; }
html, body { margin: 0; }
body {
  background: var(--bg); color: var(--text); overflow-wrap: anywhere;
  font: var(--text-base)/1.5 var(--font-sans); -webkit-font-smoothing: antialiased; text-rendering: optimizeLegibility;
}
.num, td.n, .big, .remaining, time, .used, .legend, .chart-readout, .share-list { font-variant-numeric: tabular-nums; }
.size-badge { font-family: var(--font-mono); }
a { color: inherit; text-underline-offset: 3px; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
button { font: inherit; }

/* Top bar */
.topbar {
  position: sticky; top: 0; z-index: 20; box-shadow: 0 1px 0 var(--border);
  background: color-mix(in srgb, var(--bg) 84%, transparent); backdrop-filter: saturate(1.4) blur(14px);
}
.bar-in, main, footer { max-width: 1248px; margin: 0 auto; }
.bar-in { padding: var(--space-2) var(--space-4); min-height: 56px; display: flex; flex-wrap: wrap; gap: var(--space-2) var(--space-3); align-items: center; }
.brand { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-1) var(--space-2); margin-right: auto; min-width: 0; }
.brand h1 { display: flex; align-items: center; gap: var(--space-2); font-size: var(--text-lg); font-weight: var(--weight-display); letter-spacing: -.02em; margin: 0 var(--space-2) 0 0; }
.brand-mark { width: 24px; height: 24px; flex: none; }
.brand time { color: var(--faint); font-size: var(--text-sm); }
.topbar nav, .provider-filter { display: flex; flex-wrap: wrap; gap: var(--space-1); min-width: 0; }
.topbar nav a, .provider-filter button {
  display: inline-flex; align-items: center; min-height: 32px; padding: 0 12px; border-radius: var(--radius-md);
  color: var(--muted); border: 0; background: transparent; text-decoration: none;
  font-size: var(--text-sm); font-weight: var(--weight-medium); cursor: pointer;
}
.bar-controls { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.seg {
  display: inline-flex; flex-wrap: wrap; gap: 2px; background: var(--control-track);
  border-radius: var(--radius-md); padding: 2px; min-width: 0;
}
.seg button {
  border: 0; background: transparent; color: var(--muted); cursor: pointer; font-size: var(--text-sm); font-weight: var(--weight-medium);
  min-height: 28px; padding: 0 12px; border-radius: var(--radius-sm);
  transition: background var(--duration) var(--ease), color var(--duration) var(--ease);
}
.seg button[aria-pressed="true"], .provider-filter button[aria-pressed="true"] {
  background: var(--control-selected); color: var(--text); box-shadow: var(--shadow-control); font-weight: var(--weight-strong);
}
.icon-btn, .text-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px; flex: none;
  border: 0; background: transparent; color: var(--muted); border-radius: var(--radius-md); cursor: pointer;
}
.icon-btn { width: 32px; }
.text-btn { padding: 0 12px; font-size: var(--text-sm); font-weight: var(--weight-medium); }
.text-btn:disabled { opacity: .4; cursor: default; }
.seg button:not([aria-pressed="true"]):hover, .icon-btn:hover, .text-btn:enabled:hover,
.topbar nav a:hover, .provider-filter button:not([aria-pressed="true"]):hover { color: var(--text); background: var(--surface-3); }

/* Page and panels */
main { padding: var(--space-4) var(--space-4) var(--space-5); display: grid; gap: var(--space-3); grid-template-columns: minmax(0, 1fr); }
.panels { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: var(--space-3); align-items: start; }
.panel, .panel-placeholder { grid-column: span var(--span, 12); min-width: 0; position: relative; }
.panel-head { display: flex; align-items: center; gap: var(--space-2) var(--space-3); flex-wrap: wrap; min-height: 32px; margin-bottom: var(--space-3); }
.panel-bare > .panel-head { margin-bottom: var(--space-2); }
.panel-head h2 { margin: 0 auto 0 0; }
h2 { font-size: var(--text-base); font-weight: var(--weight-strong); letter-spacing: -.01em; margin: 0 0 var(--space-3); color: var(--text); }
section, .scroll-x { min-width: 0; max-width: 100%; }
.card {
  background: var(--surface); border: 0; border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-4) var(--space-4); box-shadow: var(--shadow-card); min-width: 0;
}
.grid, .kpis { display: grid; gap: var(--space-3); align-items: start; }
.grid { grid-template-columns: repeat(auto-fill, minmax(min(264px, 100%), 1fr)); }
.kpis { grid-template-columns: repeat(auto-fit, minmax(min(216px, 100%), 1fr)); }
.kpis > .card { padding: var(--space-3) var(--space-3) var(--space-3) var(--space-4); }
.grip {
  display: inline-grid; place-items: center; width: 32px; height: 32px; flex: none; margin-inline-end: -8px;
  border: 0; border-radius: var(--radius-md); background: transparent; color: var(--faint);
  cursor: grab; touch-action: none; opacity: .55;
}
.grip:hover, .grip:focus-visible, .panel:hover > .panel-head > .grip { opacity: 1; color: var(--text); background: var(--surface-3); }
.resize {
  position: absolute; top: 50%; right: -12px; width: 16px; height: 48px; transform: translateY(-50%);
  display: grid; place-items: center; border-radius: var(--radius-pill); cursor: ew-resize; touch-action: none;
  opacity: 0; transition: opacity var(--duration) var(--ease); z-index: 2;
}
.resize::before { content: ""; width: 4px; height: 32px; border-radius: var(--radius-pill); background: var(--border-strong); }
.panel:hover > .resize, .resize:focus-visible, .panel.resizing > .resize { opacity: 1; }
.resize:hover::before, .resize:focus-visible::before, .panel.resizing > .resize::before { background: var(--focus); }
.size-badge {
  position: absolute; top: 50%; right: 16px; transform: translateY(-50%); z-index: 3; white-space: nowrap;
  padding: var(--space-1) var(--space-2); border-radius: var(--radius-sm);
  background: var(--accent); color: var(--accent-text); font-size: var(--text-xs); pointer-events: none;
}
.panel-placeholder {
  border: 1.5px dashed var(--border-strong); border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--surface-3) 50%, transparent);
}
.panel.lifted {
  position: fixed; z-index: 60; margin: 0; cursor: grabbing; border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lift); transform-origin: 50% 30%; will-change: transform;
}
.panel.lifted:not(.card) { background: var(--bg); box-shadow: 0 0 0 12px var(--bg), var(--shadow-lift); }
.panel.returning { transition: transform var(--duration) var(--ease), box-shadow var(--duration) var(--ease); }
.panel.settling { transition: transform var(--duration) var(--ease); }
.panel.kbd-lifted { outline: 2px solid var(--focus); outline-offset: 6px; border-radius: var(--radius-lg); }
.drop-line {
  position: fixed; z-index: 70; border-radius: var(--radius-pill); background: var(--focus); pointer-events: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--focus) 22%, transparent);
}
body.dragging { cursor: grabbing; user-select: none; -webkit-user-select: none; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

/* Attention and problems */
#attention {
  display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1) var(--space-3); padding: 12px var(--space-3);
  background: color-mix(in srgb, var(--warn) 10%, var(--surface)); border-radius: var(--radius-lg);
}
#attention strong { display: inline-flex; align-items: center; gap: var(--space-2); color: var(--warn); font-size: var(--text-md); }
#attention strong::before {
  content: "!"; display: inline-grid; place-items: center; width: 18px; height: 18px; border-radius: 50%;
  background: var(--warn); color: var(--surface); font: 700 12px/1 var(--font-sans);
}
#attention span, #attention a { font-size: var(--text-md); }
#attention a { margin-inline-start: auto; }
#problems { box-shadow: inset 3px 0 0 var(--crit), var(--shadow-card); }
#problems h2 { color: var(--crit); }
#problems ul { margin: 0; padding-inline-start: 18px; display: grid; gap: var(--space-2); font-size: var(--text-md); }
.empty {
  display: grid; place-items: center; min-height: 96px; margin: 0; padding: var(--space-3);
  border: 1px dashed var(--border-strong); border-radius: var(--radius-md); color: var(--faint); font-size: var(--text-md);
}
.grid > .empty { grid-column: 1 / -1; }

/* Limit tiles */
.provider-filter { margin: 0 0 var(--space-3) -4px; }
.lim-card { display: flex; flex-direction: column; padding: var(--space-3); }
.limit-head, .limit-usage, .short-usage { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--space-1) var(--space-2); }
.limit-head { align-items: flex-start; flex-wrap: nowrap; margin-bottom: var(--space-3); }
.limit-head h3 { flex: 1 1 0; margin: 0; min-width: 0; font-size: var(--text-base); font-weight: var(--weight-strong); }
.limit-provider { display: flex; align-items: center; gap: 6px; color: var(--faint); font-size: var(--text-sm); font-weight: var(--weight-medium); line-height: 20px; }
.limit-account {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden;
  margin-top: 2px; font-size: var(--text-base); line-height: 20px; letter-spacing: -.005em; border-radius: var(--radius-sm);
}
.limit-head h3:focus-visible .limit-account, .limit-head h3:hover .limit-account { -webkit-line-clamp: unset; line-clamp: none; }
.limit-head h3:focus-visible { outline-offset: 4px; border-radius: var(--radius-sm); }
.cli-chip, .env-dot { display: inline-block; flex-shrink: 0; }
.cli-chip { width: 8px; height: 8px; border-radius: 2px; }
.env-dot { width: 7px; height: 7px; border-radius: 50%; }
.badge {
  display: inline-flex; align-items: center; gap: 6px; flex: none; font-size: var(--text-xs); font-weight: var(--weight-medium); line-height: 20px;
  padding: 0 var(--space-2); border-radius: var(--radius-pill); border: 0; color: var(--muted); background: var(--surface-3); white-space: nowrap;
}
.badge.status { margin-inline-start: auto; }
.badge.ok { --state: var(--ok); }
.badge.warn, .badge.stale { --state: var(--warn); }
.badge.crit { --state: var(--crit); }
.badge:is(.ok, .warn, .stale, .crit) { color: var(--state); background: color-mix(in srgb, var(--state) 12%, transparent); }
.badge:is(.ok, .warn, .stale, .crit)::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--state); }
.limit-window { color: var(--faint); font-size: var(--text-xs); font-weight: var(--weight-medium); letter-spacing: .06em; text-transform: uppercase; }
.limit-meta, .lim-src, .note { color: var(--muted); font-size: var(--text-sm); }
.used, .sub, .note { color: var(--faint); font-size: var(--text-sm); }
.limit-usage { margin-top: 2px; }
.remaining { font-size: clamp(24px, 2.2vw, 30px); font-weight: var(--weight-display); line-height: 1.15; letter-spacing: -.035em; }
.track { position: relative; height: 6px; background: var(--track); border-radius: var(--radius-pill); margin: var(--space-2) 0; }
.fill { position: absolute; inset: 0 auto 0 0; border-radius: inherit; background: var(--ok); }
.fill.warn { background: var(--warn); }
.fill.crit { background: var(--crit); }
.pace { position: absolute; top: -4px; width: 2px; height: 14px; transform: translateX(-50%); background: var(--text); opacity: .65; border-radius: 1px; }
.limit-meta { display: flex; justify-content: space-between; flex-wrap: wrap; gap: var(--space-1) var(--space-2); }
.warn-text { color: var(--warn); }
.short-gauge { background: var(--surface-2); border-radius: var(--radius-md); padding: var(--space-2) 12px; margin-top: var(--space-3); }
.short-usage b { font-weight: var(--weight-strong); font-size: var(--text-sm); }
.short-account {
  flex: 1 1 100%; order: -1; color: var(--muted); font-size: var(--text-sm); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.short-gauge .short-usage { flex: 1 1 100%; min-width: 0; flex-wrap: wrap; }
.short-gauge .remaining { font-size: var(--text-md); font-weight: var(--weight-strong); letter-spacing: normal; color: var(--text); }
.short-gauge .track { height: 4px; margin: var(--space-2) 0 0; }
.lim-src { display: grid; gap: var(--space-1); margin-top: var(--space-3); color: var(--faint); }
.envs { display: flex; flex-wrap: wrap; gap: 2px 12px; color: var(--muted); }
.envs > span, .env-label { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.env-label { white-space: nowrap; }
.lim-card .note { margin-top: var(--space-1); }

/* KPIs and charts */
.kpi-label { font-size: var(--text-sm); color: var(--muted); font-weight: var(--weight-medium); }
.kpi-row { display: flex; align-items: flex-end; justify-content: space-between; gap: var(--space-2); margin-top: var(--space-2); }
.big { font-size: var(--text-2xl); font-weight: var(--weight-display); letter-spacing: -.04em; line-height: 1.05; }
.delta { margin-top: var(--space-2); font-size: var(--text-sm); color: var(--faint); }
.sub { margin-top: 2px; font-size: var(--text-xs); }
.spark { width: 96px; height: 32px; flex: none; }
.legend { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-3); font-size: var(--text-sm); color: var(--muted); list-style: none; padding: 0; margin: 0 0 var(--space-3); }
.legend li { display: inline-flex; align-items: center; }
.legend i { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 6px; }
.chart svg { display: block; }
.chart [data-tip] { cursor: pointer; }
.chart [data-tip]:focus-visible { outline-offset: 1px; }
.chart svg text { fill: var(--faint); font-size: 11px; font-family: inherit; font-variant-numeric: tabular-nums; }
.chart-readout {
  min-height: 32px; margin: var(--space-2) 0 0; padding: 6px 12px; border-radius: var(--radius-md);
  white-space: pre-line; color: var(--muted); background: var(--surface-2); font-size: var(--text-sm);
}
.chart-readout:empty { display: none; }
.scroll-x { overflow-x: auto; }
#bars svg { min-width: 660px; }
#cycles svg { min-width: 420px; }
#cal svg { min-width: 640px; }
#cal svg text { font-size: 8px; }
table { width: 100%; border-collapse: separate; border-spacing: 3px; font-size: var(--text-sm); }
.matrix-table { min-width: 680px; margin: -3px; width: calc(100% + 6px); }
.matrix-table time + .badge { margin-inline-start: 6px; }
.work-results-grid { display: grid; gap: var(--space-3); grid-template-columns: repeat(auto-fit, minmax(min(450px, 100%), 1fr)); align-items: start; }
.work-results-grid h3, .work-project h4 { margin: 0; overflow-wrap: anywhere; }
.work-meta { display: flex; flex-wrap: wrap; align-items: center; column-gap: var(--space-3); row-gap: var(--space-1); }
.work-project { margin-top: var(--space-3); }
.work-project th, .work-project td.n { text-align: start; }
.work-recent { list-style: none; padding: 0; margin: var(--space-2) 0 0; font-size: var(--text-sm); }
.work-recent li { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: baseline; gap: var(--space-1) var(--space-2); padding-block: var(--space-1); overflow-wrap: anywhere; }
.work-recent time { grid-column: 2; color: var(--muted); }
th { color: var(--faint); font-weight: var(--weight-medium); text-align: left; padding: var(--space-1) var(--space-2); white-space: nowrap; font-size: var(--text-xs); }
tbody th { color: var(--text); font-size: var(--text-sm); }
td.n { text-align: right; padding: var(--space-2); border-radius: var(--radius-sm); white-space: nowrap; }
td.t { white-space: nowrap; padding: var(--space-2); color: var(--muted); }
td[colspan] { padding: var(--space-4); text-align: center; color: var(--faint); border: 1px dashed var(--border-strong); border-radius: var(--radius-md); }
.share { display: flex; gap: 2px; height: 8px; border-radius: var(--radius-pill); overflow: hidden; background: var(--track); margin: var(--space-1) 0 var(--space-3); }
.share span { height: 100%; }
.share-list { list-style: none; padding: 0; margin: 0; display: grid; gap: var(--space-2); font-size: var(--text-md); }
.share-list li { display: grid; grid-template-columns: 12px minmax(0,1fr) auto auto; gap: var(--space-2); align-items: center; }
.share-list .pct { color: var(--faint); width: 3.8em; text-align: right; }
.cal-meta { display: flex; gap: var(--space-2) var(--space-4); flex-wrap: wrap; font-size: var(--text-sm); color: var(--faint); margin-top: var(--space-3); }
.cal-meta b { color: var(--text); font-size: var(--text-xl); font-weight: var(--weight-display); letter-spacing: -.02em; }
footer { color: var(--faint); font-size: var(--text-sm); text-align: center; padding: 0 var(--space-4) var(--space-4); }
footer p { margin: var(--space-1) 0; }

@media (max-width: 860px) {
  .panel, .panel-placeholder { grid-column: 1 / -1; }
  .resize { display: none; }
}
@media (max-width: 640px) {
  .bar-in, main { padding-inline: var(--space-3); }
  .topbar nav { order: 1; flex-basis: 100%; flex-wrap: nowrap; overflow-x: auto; padding: var(--space-1); }
  .topbar nav a { flex: 0 0 auto; max-width: 100%; }
  .bar-controls { flex-basis: 100%; flex-wrap: nowrap; }
  .bar-controls .seg { flex: 1 1 auto; }
  .seg button { flex: 1 1 auto; }
  .icon-btn, .text-btn { height: 40px; }
  .icon-btn { width: 40px; }
  .text-btn { width: 40px; padding: 0; }
  .text-btn span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .seg button, .topbar nav a, .provider-filter button { min-height: 36px; }
  main { gap: var(--space-3); padding-top: var(--space-3); }
  .card, .lim-card { padding: var(--space-3); }
  .grip { width: 40px; height: 40px; }
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
`;
