/** Responsive styles shared by light and dark system themes. */
export const DASHBOARD_STYLES = `
:root { color-scheme: light dark; --bg:#f4f6fa; --surface:#fff; --text:#17263b; --muted:#526279; --line:#d3dbe7; --accent:#2556bc; --warn:#805000; --warn-bg:#fff3d4; --stale:#9b3040; }
@media (prefers-color-scheme: dark) {
  :root { --bg:#101722; --surface:#1a2534; --text:#edf2fa; --muted:#bac7d9; --line:#40506a; --accent:#adc9ff; --warn:#ffe0a0; --warn-bg:#443414; --stale:#ffaeb9; }
}
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:15px/1.6 system-ui,sans-serif; }
main { max-width:1120px; margin:auto; padding:32px 20px 64px; min-width:0; }
h1,h2,h3,p { margin:0 0 12px; }
h1 { font-size:clamp(28px,6vw,42px); line-height:1.2; }
h2 { font-size:21px; }
h3 { font-size:17px; }
header { margin-bottom:28px; }
section { margin-top:28px; min-width:0; }
.muted,footer { color:var(--muted); }
.cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr)); gap:14px; }
.card,.panel { background:var(--surface); border:1px solid var(--line); border-radius:12px; padding:18px; min-width:0; }
.card h3,.freshness li,.legend li,td,th,.problems li { overflow-wrap:anywhere; }
.metric { font-size:28px; font-weight:700; }
.status { font-weight:600; }
.warning,.banner { color:var(--warn); background:var(--warn-bg); border-color:var(--warn); }
.banner { border:1px solid; border-radius:10px; padding:14px 18px; margin:20px 0; }
.stale { color:var(--stale); }
dl { margin:0; } dt { color:var(--muted); } dd { margin:0 0 8px; }
button { font:inherit; padding:7px 13px; background:var(--surface); border:1px solid var(--line); border-radius:7px; color:var(--text); cursor:pointer; }
button[aria-pressed="true"] { color:var(--accent); border-color:var(--accent); font-weight:700; }
button:focus-visible { outline:3px solid var(--accent); outline-offset:3px; }
.toggle { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:16px; }
svg { display:block; width:100%; height:auto; } svg text { fill:var(--muted); font-size:13px; }
.axis { fill:none; stroke:var(--line); }
.legend { display:flex; flex-wrap:wrap; gap:8px 20px; list-style:none; padding:0; margin:12px 0 0; }
.legend li { display:flex; align-items:center; gap:7px; min-width:0; }
.swatch { display:inline-block; width:12px; height:12px; flex-shrink:0; border-radius:3px; }
.table-scroll { max-width:100%; overflow-x:auto; }
table { width:100%; border-collapse:collapse; text-align:left; font-variant-numeric:tabular-nums; }
th,td { padding:10px 12px; border-bottom:1px solid var(--line); }
caption { text-align:left; color:var(--muted); margin-bottom:8px; }
.usage-table { min-width:780px; }
.freshness { list-style:none; margin:0; padding:0; }
.freshness li { padding:8px 0; border-bottom:1px solid var(--line); }
.problems { padding-left:20px; }
footer { margin-top:30px; overflow-wrap:anywhere; }
[hidden] { display:none !important; }
@media (max-width:480px) { main { padding:24px 14px 40px; } .card,.panel { padding:14px; } }
`;
