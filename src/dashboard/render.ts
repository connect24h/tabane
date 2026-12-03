import type { BudgetStatus } from '../core/goals/budgets.ts';
import type { WindowStatus } from '../core/goals/windows.ts';
import { renderChart } from './charts.ts';
import { escapeHtml, formatDate, formatNumber, formatUsd } from './format.ts';
import type { DashboardInput } from './input.ts';
import { CONTENT_SECURITY_POLICY } from './policy.ts';
import { DASHBOARD_STYLES } from './styles.ts';
import { TOGGLE_SCRIPT } from './toggle.ts';
import { buildDashboardView } from './view.ts';
import type { DashboardView, UsageTotals } from './view.ts';

/** Display text for each status; colour alone never carries the meaning. */
const LEVEL_LABELS: Readonly<Record<'ok' | 'warning' | 'reset' | 'stale', string>> = {
  ok: 'OK',
  warning: 'Warning',
  reset: 'Reset',
  stale: 'Stale',
};

function percent(value: number | null): string {
  return value === null ? 'Unknown' : `${formatNumber(value)}%`;
}

function windowCard(window: WindowStatus, timeZone: string): string {
  const unused =
    window.unusedPercent !== null && window.unusedPercent > 0
      ? `<p>on pace to leave ${percent(window.unusedPercent)} unused</p>`
      : '';
  return `<article class="card ${window.level}"><h3>${escapeHtml(window.source)} · ${escapeHtml(window.window)}</h3>
    <p class="metric">${percent(window.usedPercent)} used</p><p class="status">${LEVEL_LABELS[window.level]}</p>
    <p>Projected at reset: ${percent(window.projectedPercent)}</p>${unused}
    <dl><dt>Reset time</dt><dd>${escapeHtml(formatDate(window.resetsAt, timeZone))}</dd>
    <dt>Observed time</dt><dd>${escapeHtml(formatDate(window.observedAt, timeZone))}</dd></dl></article>`;
}

function budgetCard(budget: BudgetStatus): string {
  return `<article class="card ${budget.level}"><h3>${escapeHtml(budget.source)} · Monthly budget</h3>
    <p class="metric">${percent(budget.usedPercent)} used</p><p class="status">${LEVEL_LABELS[budget.level]}</p>
    <p>${formatUsd(budget.spentUsd)} of ${formatUsd(budget.budgetUsd)}</p>
    <p>Projected at month end: ${percent(budget.projectedPercent)}</p></article>`;
}

function totalsCells(totals: UsageTotals): string {
  return `<td>${formatNumber(totals.tokens)}</td><td>${formatNumber(totals.events)}</td><td>${formatUsd(totals.costUsd)}</td>`;
}

function usageTable(view: DashboardView): string {
  const rows = view.rows
    .map(
      (row) => `<tr><th scope="row">${escapeHtml(row.env)}</th><td>${escapeHtml(row.source)}</td>
    ${totalsCells(row.thisMonth)}${totalsCells(row.last30Days)}</tr>`,
    )
    .join('');
  return `<section aria-labelledby="usage-heading"><h2 id="usage-heading">Usage by environment and source</h2>
    <div class="panel table-scroll" role="region" aria-label="Usage table" tabindex="0"><table class="usage-table">
    <caption>Known costs only; unpriced records are excluded. Periods include today.</caption>
    <thead><tr><th scope="col" rowspan="2">Environment</th><th scope="col" rowspan="2">Source</th>
    <th scope="colgroup" colspan="3">This month</th><th scope="colgroup" colspan="3">Last 30 days</th></tr>
    <tr><th scope="col">Tokens</th><th scope="col">Events</th><th scope="col">Cost (USD)</th>
    <th scope="col">Tokens</th><th scope="col">Events</th><th scope="col">Cost (USD)</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="8">No usage data</td></tr>'}</tbody></table></div></section>`;
}

function freshnessList(view: DashboardView, timeZone: string): string {
  const items = view.freshness
    .map(
      (env) => `<li class="${env.stale ? 'stale' : ''}"><strong>${escapeHtml(env.env)}</strong>
    — Last updated ${escapeHtml(formatDate(env.updatedAt, timeZone))} · ${env.stale ? 'stale (over 2 days)' : 'fresh'}</li>`,
    )
    .join('');
  return `<section aria-labelledby="freshness-heading"><h2 id="freshness-heading">Environment freshness</h2>
    <ul class="freshness">${items || '<li>No environments yet</li>'}</ul></section>`;
}

function modelsTable(view: DashboardView): string {
  const rows = view.topModels
    .map(({ model, tokens }) => `<tr><th scope="row">${escapeHtml(model)}</th><td>${formatNumber(tokens)}</td></tr>`)
    .join('');
  return `<section aria-labelledby="models-heading"><h2 id="models-heading">Top models this month</h2>
    <div class="panel table-scroll" role="region" aria-label="Model usage table" tabindex="0"><table>
    <thead><tr><th scope="col">Model</th><th scope="col">Tokens</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="2">No model usage this month</td></tr>'}</tbody></table></div></section>`;
}

function chartSection(view: DashboardView): string {
  return `<section aria-labelledby="chart-heading"><h2 id="chart-heading">Token history</h2><div class="panel">
    <div class="toggle" role="group" aria-label="Chart period">
    <button type="button" data-chart="daily" aria-pressed="true" aria-controls="daily-chart">90 days</button>
    <button type="button" data-chart="monthly" aria-pressed="false" aria-controls="monthly-chart">12 months</button></div>
    <p class="muted">All token categories combined. Each coloured segment is labelled with its environment and token count.</p>
    <div id="daily-chart">${renderChart(view.daily, 'Daily tokens by environment, last 90 days')}</div>
    <div id="monthly-chart" hidden>${renderChart(view.monthly, 'Monthly tokens by environment, last 12 months')}</div>
    </div></section>`;
}

/** Renders one offline HTML document; ledger strings never enter executable script or CSS. */
export function renderDashboard(input: DashboardInput): string {
  const view = buildDashboardView(input);
  const warning =
    input.windows.some((window) => window.level === 'warning') ||
    input.budgets.some((budget) => budget.level === 'warning');
  const cards = [
    ...input.windows.map((window) => windowCard(window, input.timeZone)),
    ...input.budgets.map(budgetCard),
  ].join('');
  const problems = input.problems.map((problem) => `<li>${escapeHtml(problem)}</li>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY}"><title>tabane · AI usage dashboard</title>
    <style>${DASHBOARD_STYLES}</style></head><body><main>
    <header><p class="muted">tabane / AI usage</p><h1>Your usage, together.</h1><p class="muted">Generated ${escapeHtml(formatDate(input.generatedAt, input.timeZone))} · ${escapeHtml(input.timeZone)}</p></header>
    ${warning ? `<div class="banner" role="alert">Usage warning: a window or budget has reached the ${percent(input.warnPercent)} warning threshold.</div>` : ''}
    <section aria-labelledby="goals-heading"><h2 id="goals-heading">Goals and limits</h2><div class="cards">${cards || '<p class="muted">No goal observations or budgets available.</p>'}
    <article class="card"><h3>Claude API-equivalent cost this month</h3><p class="metric">${formatUsd(view.claudeCostUsd)}</p><p class="muted">Known API-price estimates; actual subscription charges may differ.</p></article></div></section>
    ${chartSection(view)}${usageTable(view)}${modelsTable(view)}${freshnessList(view, input.timeZone)}
    <section aria-labelledby="problems-heading"><h2 id="problems-heading">Problems</h2>${problems ? `<ul class="problems">${problems}</ul>` : '<p class="muted">No problems reported.</p>'}</section>
    <footer>All dates use ${escapeHtml(input.timeZone)}. This page loads nothing from the network.</footer>
    </main><script>${TOGGLE_SCRIPT}</script></body></html>`;
}
