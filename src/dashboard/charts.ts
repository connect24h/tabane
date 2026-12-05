import type { AccountWindow } from '../core/goals/accounts.ts';
import { compareSources, seriesColor } from './colors.ts';
import { formatNumber } from './format.ts';
import { dateLabel, label, messages, sourceLabel } from './i18n.ts';
import type { Lang } from './i18n.ts';
import { h } from './nodes.ts';
import type { ViewNode } from './nodes.ts';
import type { BarChart, CalendarView, Group } from './types.ts';

/** A compact sparkline of the supplied daily KPI values. */
export function sparkline(values: readonly (number | null)[], title: string): ViewNode {
  const max = Math.max(1, ...values.map((value) => value ?? 0));
  const points = values
    .map((value, i) => `${(i / Math.max(1, values.length - 1)) * 96},${30 - ((value ?? 0) / max) * 28}`)
    .join(' ');
  return h('svg', { class: 'spark', viewBox: '0 0 96 32', role: 'img', 'aria-label': title }, [
    h('title', {}, title),
    h('polyline', { points: `0,32 ${points} 96,32`, fill: 'var(--accent)', opacity: 0.12 }),
    h('polyline', { points, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 1.5, 'stroke-linejoin': 'round' }),
  ]);
}

/** A labelled, tooltip-accessible stacked token chart matching the approved prototype. */
export function barChart(
  chart: BarChart,
  options: {
    readonly lang: Lang;
    readonly group: Group;
    readonly color: (name: string) => string;
    readonly title: string;
  },
): ViewNode {
  const t = messages(options.lang),
    width = 1000,
    height = 220,
    pad = 52;
  const step = (width - pad) / chart.buckets.length;
  const max = Math.max(1, ...chart.buckets.map((bucket) => bucket.total));
  const nodes: ViewNode[] = [];
  for (let grid = 0; grid <= 4; grid++) {
    const y = height - (grid / 4) * height;
    nodes.push(
      h('line', { x1: pad, x2: width, y1: y, y2: y, stroke: 'var(--grid)' }),
      h('text', { x: pad - 6, y: y + 4, 'text-anchor': 'end' }, formatNumber((max * grid) / 4)),
    );
  }
  chart.buckets.forEach((bucket, i) => {
    let y = height;
    const parts = chart.series
      .filter((series) => (series.values[i] ?? 0) > 0)
      .map((series) => {
        const amount = series.values[i] ?? 0,
          barHeight = (amount / max) * height;
        y -= barHeight;
        const color = series.other ? '#98a2b3' : options.color(series.name);
        return h('rect', {
          x: pad + i * step + step * 0.15,
          y,
          width: Math.max(1, step * 0.7),
          height: Math.max(0.5, barHeight - 0.6),
          rx: 1.5,
          fill: color,
        });
      });
    const values = chart.series
      .filter((series) => (series.values[i] ?? 0) > 0)
      .map(
        (series) =>
          `${series.other ? t.other : options.group === 'source' ? sourceLabel(series.name, options.lang) : series.name}: ${formatNumber(series.values[i] ?? 0)}`,
      );
    const title = `${bucket.start === bucket.end ? bucket.end : `${bucket.start} – ${bucket.end}`}\n${t.total}: ${formatNumber(bucket.total)}\n${values.join('\n')}`;
    nodes.push(
      h('g', {}, [
        h('title', {}, title),
        h('rect', { x: pad + i * step, y: 0, width: step, height, fill: 'transparent' }),
        ...parts,
      ]),
    );
    if (i % Math.ceil(chart.buckets.length / 6) === 0 || i === chart.buckets.length - 1)
      nodes.push(
        h(
          'text',
          { x: Math.min(width - 32, pad + i * step + step / 2), y: height + 18, 'text-anchor': 'middle' },
          bucket.end.slice(5),
        ),
      );
  });
  return h(
    'svg',
    { viewBox: `0 -12 ${width} ${height + 34}`, width: '100%', role: 'img', 'aria-label': options.title },
    [h('title', {}, options.title), ...nodes],
  );
}

/** Weekly maximum usage for each inferred account; current cycles remain visibly translucent. */
export function historyChart(accounts: readonly AccountWindow[], lang: Lang, timeZone: string): ViewNode {
  const t = messages(lang),
    series = accounts
      .filter((account) => account.history.length > 0)
      .sort((a, b) => compareSources(a.source, b.source));
  if (series.length === 0) return h('p', { class: 'note' }, t.noData);
  const nodes: ViewNode[] = [];
  const width = 600,
    height = 160,
    pad = 40,
    step = (width - pad) / 12;
  for (const percentage of [0, 50, 100]) {
    const y = height - (percentage / 100) * height;
    nodes.push(
      h('line', {
        x1: pad,
        x2: width,
        y1: y,
        y2: y,
        stroke: 'var(--grid)',
        'stroke-dasharray': percentage === 100 ? '3 3' : 'none',
      }),
      h('text', { x: pad - 6, y: y + 4, 'text-anchor': 'end' }, `${percentage}%`),
    );
  }
  series.forEach((account, j) => {
    account.history.forEach((cycle, index) => {
      const column = index + 12 - account.history.length;
      const barWidth = (step * 0.7) / series.length;
      const name = `${sourceLabel(account.source, lang)} ${account.accounts > 1 ? label(t.account, { n: account.account, total: account.accounts }) : ''}`;
      const title = `${name}\n${dateLabel(cycle.resetsAt, timeZone, lang)} · ${cycle.inProgress ? t.currentCycle : t.completedCycle}\n${t.maximum}: ${cycle.usedPercent}%`;
      nodes.push(
        h('g', {}, [
          h('title', {}, title),
          h('rect', {
            x: pad + column * step + step * 0.15 + j * barWidth,
            y: height - (cycle.usedPercent / 100) * height,
            width: Math.max(1, barWidth - 2),
            height: (cycle.usedPercent / 100) * height,
            rx: 1.5,
            fill: seriesColor(
              account.source,
              series.map((item) => item.source),
              true,
            ),
            opacity: cycle.inProgress ? 0.55 : 1,
          }),
        ]),
      );
    });
  });
  for (const [index, cycle] of (series[0]?.history ?? []).entries()) {
    const column = index + 12 - (series[0]?.history.length ?? 0);
    if (column % 3 !== 0 && column !== 11) continue;
    const day = new Intl.DateTimeFormat(lang === 'ja' ? 'ja-JP' : 'en-GB', {
      timeZone,
      month: 'numeric',
      day: 'numeric',
    }).format(new Date(cycle.resetsAt));
    nodes.push(
      h(
        'text',
        {
          x: column === 11 ? width - 4 : pad + column * step + step / 2,
          y: height + 18,
          'text-anchor': column === 11 ? 'end' : 'middle',
        },
        cycle.inProgress ? t.currentCycle : day,
      ),
    );
  }
  return h(
    'svg',
    { viewBox: `0 -12 ${width} ${height + 34}`, width: '100%', role: 'img', 'aria-label': t.weeklyHistory },
    [h('title', {}, t.weeklyHistory), ...nodes],
  );
}

/** A static 53-week activity calendar with quartile colours and a text tooltip for each day. */
export function calendarChart(calendar: CalendarView, lang: Lang): ViewNode {
  const t = messages(lang),
    nodes: ViewNode[] = [];
  for (const [row, text] of [
    [1, t.weekdayMon],
    [3, t.weekdayWed],
    [5, t.weekdayFri],
  ] as const)
    nodes.push(h('text', { x: 0, y: 27 + row * 14 }, text));
  let lastMonth = '',
    lastLabelColumn = -9;
  calendar.days.forEach((day, index) => {
    const column = Math.floor(index / 7),
      row = index % 7,
      month = day.day.slice(0, 7);
    if (row === 0 && month !== lastMonth && column - lastLabelColumn >= 3) {
      const monthLabel = new Intl.DateTimeFormat(lang === 'ja' ? 'ja-JP' : 'en-GB', {
        timeZone: 'UTC',
        month: 'short',
      }).format(new Date(`${day.day}T00:00:00Z`));
      nodes.push(h('text', { x: 24 + column * 14, y: 10 }, monthLabel));
      lastMonth = month;
      lastLabelColumn = column;
    }
    nodes.push(
      h(
        'rect',
        { x: 24 + column * 14, y: 18 + row * 14, width: 11, height: 11, rx: 2.5, fill: `var(--h${day.level})` },
        [h('title', {}, `${day.day}: ${day.tokens > 0 ? `${formatNumber(day.tokens)} ${t.tokens}` : t.noData}`)],
      ),
    );
  });
  return h('svg', { width: 766, height: 116, role: 'img', 'aria-label': t.calendar }, [
    h('title', {}, t.calendar),
    ...nodes,
  ]);
}
