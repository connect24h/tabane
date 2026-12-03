import { escapeHtml, formatNumber } from './format.ts';
import type { ChartPeriod } from './view.ts';

const GOLDEN_ANGLE = 137.5;
const INITIAL_HUE = 215;
const PLOT = { left: 64, width: 820, bottom: 250, height: 220 };
const DAILY_BUCKET_COUNT = 90;
const DAILY_LABEL_INTERVAL = 15;
const MONTHLY_LABEL_INTERVAL = 2;

function color(index: number): string {
  return `hsl(${(index * GOLDEN_ANGLE + INITIAL_HUE) % 360} 65% 48%)`;
}

function chartBar(bucket: ChartPeriod, index: number, count: number, max: number): string {
  const step = PLOT.width / count;
  const x = PLOT.left + index * step;
  let y = PLOT.bottom;
  return bucket.envs
    .map(({ env, tokens }, envIndex) => {
      const height = (tokens / max) * PLOT.height;
      y -= height;
      return `<rect x="${x}" y="${y}" width="${Math.max(1, step - 2)}" height="${height}" fill="${color(envIndex)}"><title>${escapeHtml(`${bucket.period}: ${env}, ${formatNumber(tokens)} tokens`)}</title></rect>`;
    })
    .join('');
}

/** Inline stacked bars, with accessible per-period values and a labelled environment legend. */
export function renderChart(periods: readonly ChartPeriod[], label: string): string {
  const max = Math.max(1, ...periods.map((bucket) => bucket.envs.reduce((sum, env) => sum + env.tokens, 0)));
  const bars = periods.map((bucket, index) => chartBar(bucket, index, periods.length, max)).join('');
  const labels = periods
    .filter(
      (_, index) =>
        index % (periods.length === DAILY_BUCKET_COUNT ? DAILY_LABEL_INTERVAL : MONTHLY_LABEL_INTERVAL) === 0 ||
        index === periods.length - 1,
    )
    .map((bucket) => {
      const x = PLOT.left + (periods.indexOf(bucket) * PLOT.width) / periods.length;
      return `<text x="${x}" y="275" text-anchor="middle">${escapeHtml(bucket.period)}</text>`;
    })
    .join('');
  const legend = (periods[0]?.envs ?? [])
    .map(
      ({ env }, index) =>
        `<li><span class="swatch" style="background:${color(index)}" aria-hidden="true"></span>${escapeHtml(env)}</li>`,
    )
    .join('');
  return `<svg viewBox="0 0 940 300" role="img" aria-label="${escapeHtml(label)}">
    <title>${escapeHtml(label)}</title><desc>Stacked token totals by environment. Each bar has a text label with its date, environment and token count.</desc>
    <text x="4" y="35">${formatNumber(max)}</text><text x="42" y="250">0</text>
    <path d="M60 25V250H890" class="axis"/>${bars}${labels}</svg>
    <ul class="legend" aria-label="Chart environments">${legend || '<li>No usage data</li>'}</ul>`;
}
