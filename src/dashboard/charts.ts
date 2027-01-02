import type { AccountWindow } from '../core/goals/accounts.ts';
import { accountColor, compareSources, compareWindows } from './colors.ts';
import { formatNumber } from './format.ts';
import { accountLabel, dateLabel, messages, sourceLabel, windowLabel } from './i18n.ts';
import type { Lang } from './i18n.ts';
import { h } from './nodes.ts';
import type { ViewNode } from './nodes.ts';
import type { BarChart, CalendarView, Group } from './types.ts';

// The native tooltip also supplies the live readout, so each detail string is stored once.
const tip = { 'data-tip': '', tabindex: 0 };
const coord = (value: number): number => Math.round(value * 100) / 100;
const tenth = (value: number): number => Math.round(value * 10) / 10;

/** A compact sparkline of the supplied daily KPI values. */
export function sparkline(values: readonly (number | null)[], title: string): ViewNode {
  const max = Math.max(1, ...values.filter((value) => value !== null));
  const segments: { x: number; y: number }[][] = [];
  let segment: { x: number; y: number }[] = [];
  for (const [i, value] of values.entries()) {
    if (value === null) {
      segment = [];
      continue;
    }
    if (segment.length === 0) segments.push(segment);
    const x = coord((i / Math.max(1, values.length - 1)) * 96);
    segment.push({ x, y: coord(30 - (value / max) * 28) });
  }
  return h('svg', { class: 'spark', viewBox: '0 0 96 32', role: 'img', 'aria-label': title }, [
    h('title', {}, title),
    ...segments.flatMap((points) => {
      const first = points[0];
      const last = points.at(-1);
      if (!first || !last) return [];
      if (points.length === 1) return [h('circle', { cx: first.x, cy: first.y, r: 1.5, fill: 'var(--accent)' })];
      const line = points.map(({ x, y }) => `${x},${y}`).join(' ');
      return [
        h('polyline', { points: `${first.x},32 ${line} ${last.x},32`, fill: 'var(--accent)', opacity: 0.06 }),
        h('polyline', {
          points: line,
          fill: 'none',
          stroke: 'var(--accent)',
          'stroke-width': 1.5,
          'stroke-linejoin': 'round',
        }),
      ];
    }),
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
  // Each series shares one path, while a separate hit area keeps each bucket interactive.
  const paths = chart.series.map(() => '');
  const hitAreas: ViewNode[] = [];
  for (let grid = 0; grid <= 4; grid++) {
    const y = height - (grid / 4) * height;
    nodes.push(
      h('line', { x1: pad, x2: width, y1: y, y2: y, stroke: grid === 0 ? 'var(--axis)' : 'var(--grid)' }),
      h('text', { x: pad - 6, y: y + 4, 'text-anchor': 'end' }, formatNumber((max * grid) / 4)),
    );
  }
  chart.buckets.forEach((bucket, i) => {
    let y = height;
    const x = coord(pad + i * step + step * 0.15);
    const barWidth = Math.max(1, step * 0.7);
    const top = chart.series.findLastIndex((series) => (series.values[i] ?? 0) > 0);
    const values = chart.series.flatMap((series, index) => {
      const amount = series.values[i] ?? 0;
      if (amount === 0) return [];
      const barHeight = (amount / max) * height;
      y -= barHeight;
      const segment = Math.max(0.5, barHeight - 0.6);
      // The top segment of each stack gets 2px rounded corners; one decimal keeps the embedded data small.
      const r = index === top ? Math.min(2, barWidth / 2, segment) : 0;
      const cap = r === 2 ? 'q0-2 2-2' : `q0 ${tenth(-r)} ${tenth(r)} ${tenth(-r)}`;
      const capEnd = r === 2 ? 'q2 0 2 2' : `q${tenth(r)} 0 ${tenth(r)} ${tenth(r)}`;
      paths[index] =
        `${paths[index] ?? ''}M${tenth(x)} ${tenth(y + r)}` +
        (r > 0 ? `${cap}h${tenth(barWidth - 2 * r)}${capEnd}` : `h${tenth(barWidth)}`) +
        `v${tenth(segment - r)}H${tenth(x)}z`;
      const name = series.other
        ? t.other
        : options.group === 'source'
          ? sourceLabel(series.name, options.lang)
          : series.name;
      return [`${name}: ${formatNumber(amount)}`];
    });
    const title = [
      bucket.start === bucket.end ? bucket.end : `${bucket.start} – ${bucket.end}`,
      `${t.total}: ${formatNumber(bucket.total)}`,
      ...values,
    ].join('\n');
    hitAreas.push(
      h('g', tip, [
        h('title', {}, title),
        h('rect', { x: tenth(pad + i * step), y: 0, width: tenth(step), height, fill: 'transparent' }),
      ]),
    );
    if (i % Math.ceil(chart.buckets.length / 6) === 0 || i === chart.buckets.length - 1)
      nodes.push(
        h(
          'text',
          { x: coord(Math.min(width - 32, pad + i * step + step / 2)), y: height + 18, 'text-anchor': 'middle' },
          bucket.end.slice(5),
        ),
      );
  });
  const bars = chart.series.flatMap((series, index) =>
    paths[index] ? [h('path', { d: paths[index], fill: series.other ? '#98a2b3' : options.color(series.name) })] : [],
  );
  return h(
    'svg',
    { viewBox: `0 -12 ${width} ${height + 34}`, width: '100%', role: 'group', 'aria-label': options.title },
    [h('title', {}, options.title), ...nodes, ...bars, ...hitAreas],
  );
}

const DEFAULT_HISTORY_WINDOW = '7d';

function historySeries(accounts: readonly AccountWindow[], lang: Lang) {
  const sources = accounts.map(({ source }) => source);
  const indices = new Map<string, number>();
  return accounts
    .filter(({ history }) => history.length > 0)
    .toSorted(
      (a, b) => compareSources(a.source, b.source) || a.account - b.account || compareWindows(a.window, b.window),
    )
    .map((account) => {
      const index = indices.get(account.source) ?? 0;
      indices.set(account.source, index + 1);
      // Only the standard weekly window goes unnamed, so a second weekly window of one account stays distinct.
      const suffix = account.window === DEFAULT_HISTORY_WINDOW ? '' : ` · ${windowLabel(account.window, lang)}`;
      const name = `${sourceLabel(account.source, lang)} · ${accountLabel(account, lang)}${suffix}`;
      return { account, name, color: accountColor(account.source, index, sources) };
    });
}

export function historyLegend(accounts: readonly AccountWindow[], lang: Lang): ViewNode {
  return h(
    'ul',
    { class: 'legend' },
    historySeries(accounts, lang).map(({ name, color }) =>
      h('li', {}, [h('i', { style: `background:${color}`, 'aria-hidden': 'true' }), h('span', {}, name)]),
    ),
  );
}

/** Weekly maximum usage for each account; current cycles remain visibly translucent. */
export function historyChart(accounts: readonly AccountWindow[], lang: Lang, timeZone: string): ViewNode {
  const t = messages(lang),
    series = historySeries(accounts, lang);
  if (series.length === 0) return h('p', { class: 'note empty' }, t.noData);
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
        stroke: percentage === 0 ? 'var(--axis)' : 'var(--grid)',
        'stroke-dasharray': percentage === 100 ? '3 3' : 'none',
      }),
      h('text', { x: pad - 6, y: y + 4, 'text-anchor': 'end' }, `${percentage}%`),
    );
  }
  series.forEach(({ account, name, color }, j) => {
    account.history.forEach((cycle, index) => {
      const column = index + 12 - account.history.length;
      const barWidth = (step * 0.7) / series.length;
      const title = `${name}\n${dateLabel(cycle.resetsAt, timeZone, lang)} · ${cycle.inProgress ? t.currentCycle : t.completedCycle}\n${t.maximum}: ${cycle.usedPercent}%`;
      nodes.push(
        h('g', tip, [
          h('title', {}, title),
          h('rect', {
            x: pad + column * step + step * 0.15 + j * barWidth,
            y: height - Math.max(2, (cycle.usedPercent / 100) * height),
            width: Math.max(1, barWidth - 2),
            height: Math.max(2, (cycle.usedPercent / 100) * height),
            rx: 1.5,
            fill: color,
            opacity: cycle.inProgress ? 0.55 : 1,
          }),
        ]),
      );
    });
  });
  const firstHistory = series[0]?.account.history ?? [];
  for (const [index, cycle] of firstHistory.entries()) {
    const column = index + 12 - firstHistory.length;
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
    { viewBox: `0 -12 ${width} ${height + 34}`, width: '100%', role: 'group', 'aria-label': t.weeklyHistory },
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
  const detail = (day: CalendarView['days'][number]): string =>
    day.tokens > 0 ? `${formatNumber(day.tokens)} ${t.tokens}` : day.active ? t.usedNoTokens : t.noData;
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
        { ...tip, x: 24 + column * 14, y: 18 + row * 14, width: 11, height: 11, rx: 2.5, fill: `var(--h${day.level})` },
        [h('title', {}, `${day.day}: ${detail(day)}`)],
      ),
    );
  });
  // Scales to the panel width; the stylesheet sets a minimum width and scrolls below it.
  return h('svg', { viewBox: '0 0 766 116', width: '100%', role: 'group', 'aria-label': t.calendar }, [
    h('title', {}, t.calendar),
    ...nodes,
  ]);
}
