/**
 * Design tokens: the single source of truth for colour, type, spacing, radius, shadow and motion.
 * docs/design-tokens.md lists the same values for other boards that copy this look.
 */
export const THEME_TOKENS = {
  light: {
    '--bg': '#f6f7f9',
    '--surface': '#ffffff',
    '--surface-2': '#f3f4f6',
    '--surface-3': '#eceef2',
    '--border': '#e4e6eb',
    '--border-strong': '#cfd4dc',
    '--text': '#0e1116',
    '--muted': '#4f5663',
    '--faint': '#646b78',
    '--accent': '#0e1116',
    '--accent-text': '#ffffff',
    '--focus': '#2563eb',
    '--ok': '#15803d',
    '--warn': '#b45309',
    '--crit': '#c81e1e',
    '--track': '#e9ebef',
    '--grid': '#eceef2',
    '--h0': '#eef0f4',
    '--h1': '#d9e0ec',
    '--h2': '#aebdd8',
    '--h3': '#5872a6',
    '--h4': '#2c4680',
    '--shadow-card': '0 1px 2px rgba(15, 23, 42, .05), 0 1px 1px rgba(15, 23, 42, .02)',
    '--shadow-lift': '0 24px 48px -16px rgba(15, 23, 42, .30), 0 6px 14px -4px rgba(15, 23, 42, .10)',
  },
  dark: {
    '--bg': '#0b0c0f',
    '--surface': '#131519',
    '--surface-2': '#1a1d22',
    '--surface-3': '#22262c',
    '--border': '#262a31',
    '--border-strong': '#3a3f48',
    '--text': '#ececf0',
    '--muted': '#a3a9b4',
    '--faint': '#848b98',
    '--accent': '#ececf0',
    '--accent-text': '#0b0c0f',
    '--focus': '#6b9bff',
    '--ok': '#34c76f',
    '--warn': '#f2a93b',
    '--crit': '#f26b6b',
    '--track': '#23272e',
    '--grid': '#1f232a',
    '--h0': '#1a1e25',
    '--h1': '#233046',
    '--h2': '#2f4a73',
    '--h3': '#6a8bc4',
    '--h4': '#a9c1ec',
    '--shadow-card': '0 0 0 0 transparent',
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
  '--text-2xl': '28px',
  '--space-1': '4px',
  '--space-2': '8px',
  '--space-3': '12px',
  '--space-4': '16px',
  '--space-5': '24px',
  '--space-6': '32px',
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
  font: var(--text-base)/1.5 var(--font-sans); -webkit-font-smoothing: antialiased;
}
.num, td.n, .big, .remaining, time { font-variant-numeric: tabular-nums; }
.size-badge { font-family: var(--font-mono); }
a { color: inherit; text-underline-offset: 3px; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
button { font: inherit; }

/* Top bar */
.topbar {
  position: sticky; top: 0; z-index: 20; border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--bg) 82%, transparent); backdrop-filter: saturate(1.4) blur(14px);
}
.bar-in, main, footer { max-width: 1240px; margin: 0 auto; }
.bar-in { padding: 10px 24px; display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; }
.brand { display: flex; align-items: center; flex-wrap: wrap; gap: 2px 12px; margin-right: auto; min-width: 0; }
.brand h1 { display: flex; align-items: center; gap: 8px; font-size: 17px; font-weight: 650; letter-spacing: -.02em; margin: 0; }
.brand-mark { width: 22px; height: 22px; flex: none; }
.brand time { color: var(--faint); font-size: var(--text-xs); padding: 2px 8px; border: 1px solid var(--border); border-radius: var(--radius-pill); background: var(--surface); }
.topbar nav, .provider-filter { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
.topbar nav a, .provider-filter button {
  display: inline-flex; align-items: center; min-height: 32px; padding: 4px 11px; border-radius: var(--radius-pill);
  color: var(--muted); border: 1px solid var(--border); background: var(--surface); text-decoration: none;
  font-size: var(--text-sm); cursor: pointer;
}
.bar-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.seg {
  display: inline-flex; flex-wrap: wrap; gap: 2px; background: var(--surface-2); border: 1px solid var(--border);
  border-radius: var(--radius-md); padding: 2px; min-width: 0;
}
.seg button {
  border: 0; background: transparent; color: var(--muted); cursor: pointer; font-size: var(--text-sm); font-weight: 500;
  min-height: 30px; padding: 4px 11px; border-radius: var(--radius-sm);
  transition: background var(--duration) var(--ease), color var(--duration) var(--ease);
}
.seg button[aria-pressed="true"], .provider-filter button[aria-pressed="true"] {
  background: var(--accent); color: var(--accent-text); border-color: var(--accent);
}
.icon-btn, .text-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 36px; flex: none;
  border: 1px solid var(--border); background: var(--surface); color: var(--muted); border-radius: var(--radius-md); cursor: pointer;
}
.icon-btn { width: 36px; }
.text-btn { padding: 0 12px; font-size: var(--text-sm); }
.text-btn:disabled { opacity: .45; cursor: default; }
.seg button:not([aria-pressed="true"]):hover, .icon-btn:hover, .text-btn:enabled:hover,
.topbar nav a:hover, .provider-filter button:not([aria-pressed="true"]):hover { color: var(--text); background: var(--surface-3); }

/* Page and panels */
main { padding: var(--space-5) 24px var(--space-6); display: grid; gap: var(--space-4); grid-template-columns: minmax(0, 1fr); }
.panels { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: var(--space-4); align-items: start; }
.panel, .panel-placeholder { grid-column: span var(--span, 12); min-width: 0; position: relative; }
.panel-head { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; min-height: 32px; margin-bottom: var(--space-3); }
.panel-head h2 { margin: 0 auto 0 0; }
h2 { font-size: var(--text-md); font-weight: 600; letter-spacing: .005em; margin: 0 0 var(--space-3); color: var(--text); }
section, .scroll-x { min-width: 0; max-width: 100%; }
.card {
  background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg);
  padding: var(--space-4) 18px; box-shadow: var(--shadow-card); min-width: 0;
}
.grid, .kpis { display: grid; gap: var(--space-3); }
.grid { grid-template-columns: repeat(auto-fit, minmax(min(272px, 100%), 1fr)); }
.kpis { grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr)); }
.grip {
  display: inline-grid; place-items: center; width: 28px; height: 28px; flex: none; margin-inline-end: -6px;
  border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--faint);
  cursor: grab; touch-action: none; opacity: .7;
}
.grip:hover, .grip:focus-visible, .panel:hover > .panel-head > .grip { opacity: 1; color: var(--text); background: var(--surface-3); }
.resize {
  position: absolute; top: 50%; right: -11px; width: 14px; height: 44px; transform: translateY(-50%);
  display: grid; place-items: center; border-radius: var(--radius-pill); cursor: ew-resize; touch-action: none;
  opacity: 0; transition: opacity var(--duration) var(--ease); z-index: 2;
}
.resize::before { content: ""; width: 4px; height: 28px; border-radius: var(--radius-pill); background: var(--border-strong); }
.panel:hover > .resize, .resize:focus-visible, .panel.resizing > .resize { opacity: 1; }
.resize:hover::before, .resize:focus-visible::before, .panel.resizing > .resize::before { background: var(--focus); }
.size-badge {
  position: absolute; top: 50%; right: 10px; transform: translateY(-50%); z-index: 3; white-space: nowrap; padding: 3px 8px; border-radius: var(--radius-sm);
  background: var(--accent); color: var(--accent-text); font-size: var(--text-xs); pointer-events: none;
}
.panel-placeholder {
  border: 1.5px dashed var(--border-strong); border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--surface-2) 60%, transparent);
}
.panel.lifted {
  position: fixed; z-index: 60; margin: 0; cursor: grabbing; border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lift); transform-origin: 50% 30%; will-change: transform;
}
.panel.lifted:not(.card) { background: var(--bg); box-shadow: 0 0 0 10px var(--bg), var(--shadow-lift); }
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
  display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; padding: 10px 14px 10px 12px;
  background: color-mix(in srgb, var(--warn) 9%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--warn) 30%, var(--border)); border-radius: var(--radius-md);
}
#attention strong { display: inline-flex; align-items: center; gap: 8px; color: var(--warn); font-size: var(--text-md); }
#attention strong::before {
  content: "!"; display: inline-grid; place-items: center; width: 18px; height: 18px; border-radius: 50%;
  background: var(--warn); color: var(--surface); font: 700 12px/1 var(--font-sans);
}
#attention span, #attention a { font-size: var(--text-md); }
#attention a { margin-inline-start: auto; }
#problems { border-color: color-mix(in srgb, var(--crit) 32%, var(--border)); }
#problems h2 { color: var(--crit); }
#problems ul { margin: 0; padding-inline-start: 18px; display: grid; gap: 6px; font-size: var(--text-md); }
.empty {
  display: grid; place-items: center; min-height: 88px; margin: 0; padding: var(--space-4);
  border: 1px dashed var(--border-strong); border-radius: var(--radius-md); color: var(--faint); font-size: var(--text-md);
}
.grid > .empty { grid-column: 1 / -1; }

/* Limit tiles */
.provider-filter { margin: calc(-1 * var(--space-1)) 0 var(--space-3); }
.lim-card { display: flex; flex-direction: column; }
.limit-head, .limit-usage, .short-usage { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
.limit-head { align-items: flex-start; margin-bottom: var(--space-3); }
.limit-head h3 { flex: 1 1 0; margin: 0; min-width: 0; overflow-wrap: anywhere; font-size: var(--text-base); font-weight: 600; }
.limit-provider { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: var(--text-sm); font-weight: 500; }
.limit-account { display: block; margin-top: 2px; font-size: var(--text-base); line-height: 1.4; }
.cli-chip, .env-dot { display: inline-block; flex-shrink: 0; }
.cli-chip { width: 8px; height: 8px; border-radius: 2px; }
.env-dot { width: 7px; height: 7px; border-radius: 50%; }
.badge {
  display: inline-flex; align-items: center; gap: 5px; font-size: var(--text-xs); font-weight: 500; line-height: 1.6;
  padding: 0 8px; border-radius: var(--radius-pill); border: 1px solid var(--border); color: var(--muted); background: var(--surface-2);
}
.badge.status { margin-inline-start: auto; }
.badge.ok { --state: var(--ok); }
.badge.warn, .badge.stale { --state: var(--warn); }
.badge.crit { --state: var(--crit); }
.badge:is(.ok, .warn, .stale, .crit) {
  color: var(--state); border-color: color-mix(in srgb, var(--state) 30%, var(--border));
  background: color-mix(in srgb, var(--state) 9%, var(--surface));
}
.badge:is(.ok, .warn, .stale, .crit)::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--state); }
.limit-window { color: var(--faint); font-size: var(--text-xs); font-weight: 500; letter-spacing: .04em; text-transform: uppercase; }
.used, .limit-meta, .lim-src, .note, .sub { color: var(--muted); font-size: var(--text-sm); }
.remaining { font-size: clamp(22px, 2.1vw, 28px); font-weight: 600; line-height: 1.2; letter-spacing: -.03em; }
.track { position: relative; height: 6px; background: var(--track); border-radius: var(--radius-pill); margin: 10px 0 8px; }
.fill { position: absolute; inset: 0 auto 0 0; border-radius: inherit; background: var(--ok); }
.fill.warn { background: var(--warn); }
.fill.crit { background: var(--crit); }
.pace { position: absolute; top: -4px; width: 2px; height: 14px; transform: translateX(-50%); background: var(--text); opacity: .7; border-radius: 1px; }
.limit-meta { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 3px 8px; }
.warn-text { color: var(--warn); }
.short-gauge { background: var(--surface-2); border: 1px solid var(--border); border-radius: var(--radius-md); padding: 8px 10px; margin-top: var(--space-3); }
.short-account { color: var(--text); font-weight: 600; overflow-wrap: anywhere; }
.short-gauge .remaining { font-size: var(--text-md); letter-spacing: normal; color: var(--text); }
.short-gauge .track { height: 4px; margin: 6px 0 0; }
.lim-src { display: grid; gap: 4px; margin-top: auto; padding-top: var(--space-3); border-top: 1px solid var(--border); }
.lim-card > :nth-last-child(2):not(.limit-head) { margin-bottom: var(--space-3); }
.envs { display: flex; flex-wrap: wrap; gap: 2px 10px; }
.envs > span, .env-label { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.env-label { white-space: nowrap; }
.lim-card .note { margin-top: 3px; }

/* KPIs and charts */
.kpi-label, .delta { font-size: var(--text-sm); color: var(--muted); }
.kpi-label { font-weight: 500; }
.kpi-row { display: flex; align-items: flex-end; justify-content: space-between; gap: 8px; margin-top: 6px; }
.big { font-size: var(--text-2xl); font-weight: 600; letter-spacing: -.035em; line-height: 1.1; }
.delta { margin-top: 8px; }
.sub { color: var(--faint); }
.spark { width: 92px; height: 32px; flex: none; color: var(--muted); }
.chart-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-bottom: var(--space-2); }
.legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: var(--text-sm); color: var(--muted); list-style: none; padding: 0; margin: 0 0 var(--space-2); }
.legend i { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 6px; vertical-align: 0; }
.chart svg { display: block; }
.chart [data-tip] { cursor: pointer; }
.chart [data-tip]:focus-visible { outline-offset: 1px; }
.chart svg text { fill: var(--faint); font-size: 11px; font-family: inherit; font-variant-numeric: tabular-nums; }
.chart-readout {
  min-height: 30px; margin: var(--space-2) 0 0; padding: 6px 10px; border-radius: var(--radius-sm);
  white-space: pre-line; color: var(--muted); background: var(--surface-2); font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}
.chart-readout:empty { display: none; }
.scroll-x { overflow-x: auto; }
#bars, #cycles { margin-top: var(--space-1); }
#bars svg { min-width: 660px; }
#cycles svg { min-width: 420px; }
table { width: 100%; border-collapse: separate; border-spacing: 3px; font-size: var(--text-sm); }
.matrix-table { min-width: 680px; }
.matrix-table time + .badge { margin-inline-start: 6px; }
th { color: var(--faint); font-weight: 500; text-align: left; padding: 4px 8px; white-space: nowrap; font-size: var(--text-xs); }
tbody th { color: var(--text); font-size: var(--text-sm); }
td.n { text-align: right; padding: 7px 9px; border-radius: var(--radius-sm); white-space: nowrap; }
td.t { white-space: nowrap; padding: 7px 8px; color: var(--muted); }
td[colspan] { padding: var(--space-5); text-align: center; color: var(--faint); border: 1px dashed var(--border-strong); border-radius: var(--radius-md); }
.share { display: flex; gap: 2px; height: 10px; border-radius: var(--radius-pill); overflow: hidden; background: var(--track); margin: 6px 0 var(--space-4); }
.share span { height: 100%; }
.share-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 7px; font-size: var(--text-md); }
.share-list li { display: grid; grid-template-columns: 12px minmax(0,1fr) auto auto; gap: 8px; align-items: center; }
.share-list .num { font-variant-numeric: tabular-nums; }
.share-list .pct { color: var(--faint); width: 3.8em; text-align: right; }
.cal-meta { display: flex; gap: 8px 24px; flex-wrap: wrap; font-size: var(--text-sm); color: var(--muted); margin-top: var(--space-3); }
.cal-meta b { color: var(--text); font-size: var(--text-lg); font-weight: 600; }
footer { color: var(--faint); font-size: var(--text-sm); text-align: center; padding: 0 24px var(--space-5); }
footer p { margin: 4px 0; }

@media (max-width: 860px) {
  .panel, .panel-placeholder { grid-column: 1 / -1; }
  .resize { display: none; }
}
@media (max-width: 640px) {
  .bar-in, main { padding-inline: 12px; }
  .bar-in { gap: 8px 10px; }
  .topbar nav { order: 1; flex-basis: 100%; flex-wrap: nowrap; overflow-x: auto; padding: 4px; }
  .topbar nav a { flex: 0 0 auto; max-width: 100%; }
  .bar-controls { flex-basis: 100%; flex-wrap: nowrap; }
  .bar-controls .seg { flex: 1 1 auto; }
  .seg button { flex: 1 1 auto; }
  .icon-btn, .text-btn { height: 40px; }
  .text-btn { width: 40px; padding: 0; }
  .text-btn span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .icon-btn { width: 40px; }
  .seg button, .topbar nav a, .provider-filter button { min-height: 38px; }
  main { gap: 14px; padding-top: 14px; }
  .panels { gap: 14px; }
  .card { padding: 12px 14px; }
  .grip { width: 36px; height: 36px; }
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
`;
