import { barChart, sparkline } from './charts.ts';
import { workspaceSourceSchema } from '../core/ledger/schema.ts';
import { modelColors, seriesColor } from './colors.ts';
import { formatCollectionTime, formatNumber, formatUsd } from './format.ts';
import { ageLabel, dayLabel, label, messages, sourceLabel } from './i18n.ts';
import type { DashboardInput } from './input.ts';
import { h, nodeTuple } from './nodes.ts';
import type { ViewNode } from './nodes.ts';
import { RANGE_DAYS } from './types.ts';
import type { DashboardView, Group, Metric, RangeView } from './types.ts';

/** Preformatted range panels shared by static and client rendering. */
export interface RangePresentation {
  readonly matrix: ViewNode;
  readonly workspaces?: ViewNode;
  readonly kpis: ViewNode;
  readonly share: ViewNode;
  readonly charts: Readonly<Record<Group, { readonly bars: ViewNode; readonly legend: ViewNode }>>;
  readonly title: string;
}
/** Fixed client data for every supported selection; no ledger aggregation runs in the browser. */
export interface DashboardPresentation {
  readonly ranges: Readonly<Record<7 | 30 | 90 | 365, RangePresentation>>;
}
interface Context {
  readonly input: DashboardInput;
  readonly names: Readonly<Record<Group, readonly string[]>>;
  readonly modelColors: ReadonlyMap<string, string>;
  readonly collectionCells: ReadonlyMap<string, ViewNode>;
}

function kpiValue(key: keyof RangeView['kpis'], metric: Metric, range: RangeView, input: DashboardInput): string {
  if (metric.value === null) return messages(input.lang).unknown;
  if (key === 'costUsd') return formatUsd(metric.value);
  if (key === 'cacheRatio') return `${Number((metric.value * 100).toFixed(1))}%`;
  if (key === 'activeEnvs') return `${metric.value} / ${range.totalEnvs}`;
  return formatNumber(metric.value);
}

function kpiPanels(range: RangeView, input: DashboardInput): ViewNode {
  const t = messages(input.lang);
  const cards = (['tokens', 'costUsd', 'activeEnvs', 'cacheRatio'] as const).map((key) => {
    const metric = range.kpis[key];
    const delta =
      metric.deltaPercent === null
        ? t.noComparison
        : label(t.previous, {
            range: t[`range${range.days}`],
            delta: `${metric.deltaPercent >= 0 ? '▲' : '▼'} ${Math.abs(metric.deltaPercent).toFixed(0)}%`,
          });
    const note = key === 'cacheRatio' ? t.cacheNote : key === 'activeEnvs' ? t.activeNote : '';
    return h('article', { class: 'card' }, [
      h('div', { class: 'kpi-label' }, t[key]),
      h('div', { class: 'kpi-row' }, [
        h('div', { class: 'big' }, kpiValue(key, metric, range, input)),
        sparkline(metric.series, t[key]),
      ]),
      h('div', { class: 'delta' }, delta),
      ...(note ? [h('div', { class: 'sub' }, note)] : []),
    ]);
  });
  return h('div', { class: 'kpis' }, cards);
}

function matrix(range: RangeView, ctx: Context): ViewNode {
  const t = messages(ctx.input.lang);
  const max = Math.max(1, ...range.locations.flatMap((row) => row.sources.map((source) => source.tokens)));
  const header = h('tr', {}, [
    h('th', { scope: 'col' }, t.env),
    ...range.sources.map((source) => h('th', { scope: 'col', class: 'n' }, sourceLabel(source, ctx.input.lang))),
    h('th', { scope: 'col', class: 'n' }, t.total),
    h('th', { scope: 'col' }, t.lastUsed),
    h('th', { scope: 'col' }, t.observation),
    h('th', { scope: 'col' }, t.lastCollection),
  ]);
  const rows = range.locations.map((row) => {
    const values = row.sources.map(({ tokens }) => {
      const level = tokens > 0 ? Math.min(4, 1 + Math.floor((tokens / max) * 4)) : 0;
      return h(
        'td',
        { class: 'n', style: `background:var(--h${level});${level >= 3 ? 'color:var(--surface)' : ''}` },
        tokens > 0 ? formatNumber(tokens) : '–',
      );
    });
    const observation = [
      h('span', {}, ageLabel(row.observedAt, ctx.input.generatedAt, ctx.input.lang)),
      ...(row.stale && row.observedAt !== null ? [h('span', { class: 'badge stale' }, t.stale)] : []),
    ];
    return h('tr', {}, [
      h('th', { scope: 'row', class: 'env' }, [
        h('span', { class: 'env-label' }, [
          h('i', {
            class: 'env-dot',
            style: `background:${seriesColor(row.env, ctx.names.env)}`,
            'aria-hidden': 'true',
          }),
          h('span', {}, row.env),
        ]),
      ]),
      ...values,
      h('td', { class: 'n' }, [h('b', {}, formatNumber(row.tokens))]),
      h('td', { class: 't' }, dayLabel(row.lastUsedDay, range.end, ctx.input.lang)),
      h('td', { class: 't' }, observation),
      ctx.collectionCells.get(row.env) ?? h('td', { class: 't' }, t.unknown),
    ]);
  });
  return h('table', { class: 'matrix-table' }, [
    h('thead', {}, [header]),
    h('tbody', {}, rows.length > 0 ? rows : [h('tr', {}, [h('td', { colspan: range.sources.length + 5 }, t.noData)])]),
  ]);
}

function workspaceTable(rows: NonNullable<RangeView['workspaces']>, lang: DashboardInput['lang']): ViewNode {
  const t = messages(lang);
  if (rows.length === 0) return h('p', { class: 'note empty' }, t.noData);
  const sources = workspaceSourceSchema.options;
  return h('table', { class: 'matrix-table' }, [
    h('thead', {}, [
      h('tr', {}, [
        h('th', { scope: 'col' }, t.workspace),
        ...sources.map((source) => h('th', { scope: 'col', class: 'n' }, sourceLabel(source, lang))),
        h('th', { scope: 'col', class: 'n' }, t.total),
      ]),
    ]),
    h(
      'tbody',
      {},
      rows.map((row) =>
        h('tr', {}, [
          h('th', { scope: 'row' }, row.label),
          ...sources.map((source) =>
            h('td', { class: 'n' }, row.sources[source] === undefined ? '–' : formatNumber(row.sources[source])),
          ),
          h('td', { class: 'n' }, formatNumber(row.tokens)),
        ]),
      ),
    ),
  ]);
}

function collectionCells(input: DashboardInput): ReadonlyMap<string, ViewNode> {
  const t = messages(input.lang);
  return new Map(
    input.collection.map(({ env, lastCollectedAt, collectorVersion, stale }) => [
      env,
      h('td', { class: 't' }, [
        h('time', { datetime: lastCollectedAt }, formatCollectionTime(lastCollectedAt, input.timeZone)),
        ...(stale ? [h('span', { class: 'badge stale' }, t.collectionStopped)] : []),
        h('span', { title: t.collectorVersion }, ` (${collectorVersion ?? t.unknown})`),
      ]),
    ]),
  );
}

function share(range: RangeView, ctx: Context): ViewNode {
  const t = messages(ctx.input.lang);
  if (range.modelShare.length === 0) return h('p', { class: 'note empty' }, t.noData);
  const colors = range.modelShare.map((item) => (item.other ? '#98a2b3' : ctx.modelColors.get(item.model)));
  const segments = range.modelShare.map((item, i) =>
    h('span', {
      style: `width:${item.percent}%;background:${colors[i] ?? '#98a2b3'}`,
      title: `${item.other ? t.other : item.model}: ${item.percent.toFixed(1)}%`,
    }),
  );
  const rows = range.modelShare.map((item, i) =>
    h('li', {}, [
      h('i', { class: 'cli-chip', style: `background:${colors[i] ?? '#98a2b3'}`, 'aria-hidden': 'true' }),
      h('span', {}, item.other ? t.other : item.model),
      h('span', { class: 'num' }, formatNumber(item.tokens)),
      h('span', { class: 'pct num' }, `${item.percent.toFixed(1)}%`),
    ]),
  );
  return h('div', {}, [
    h('div', { class: 'share', role: 'img', 'aria-label': t.modelShare }, segments),
    h('ul', { class: 'share-list' }, rows),
  ]);
}

function chartPanels(range: RangeView, ctx: Context, group: Group) {
  const t = messages(ctx.input.lang),
    chart = range.charts[group];
  const color = (name: string): string =>
    (group === 'model' ? ctx.modelColors.get(name) : undefined) ??
    seriesColor(name, ctx.names[group], group === 'source');
  const legend = h(
    'ul',
    { class: 'legend', 'aria-label': t.group },
    chart.series.map((series) =>
      h('li', {}, [
        h('i', {
          style: `background:${series.other ? '#98a2b3' : color(series.name)}`,
          'aria-hidden': 'true',
        }),
        h(
          'span',
          {},
          series.other ? t.other : group === 'source' ? sourceLabel(series.name, ctx.input.lang) : series.name,
        ),
      ]),
    ),
  );
  return {
    legend,
    bars: barChart(chart, {
      lang: ctx.input.lang,
      color,
      group,
      title: range.days === 365 ? t.weeklyTokens : t.dailyTokens,
    }),
  };
}

function prepareRange(range: RangeView, ctx: Context): RangePresentation {
  return {
    matrix: matrix(range, ctx),
    ...(range.workspaces === undefined ? {} : { workspaces: workspaceTable(range.workspaces, ctx.input.lang) }),
    kpis: kpiPanels(range, ctx.input),
    share: share(range, ctx),
    charts: {
      env: chartPanels(range, ctx, 'env'),
      source: chartPanels(range, ctx, 'source'),
      model: chartPanels(range, ctx, 'model'),
    },
    title: range.days === 365 ? messages(ctx.input.lang).weeklyTokens : messages(ctx.input.lang).dailyTokens,
  };
}

/** Preformats labels and DOM trees for all ranges, using stable colours across selections. */
export function prepareDashboard(input: DashboardInput, view: DashboardView): DashboardPresentation {
  const models = input.months.flatMap((month) =>
    Object.values(month.days).flatMap((sources) =>
      Object.entries(sources).flatMap(([source, byModel]) => Object.keys(byModel).map((model) => ({ source, model }))),
    ),
  );
  const ctx: Context = {
    input,
    names: {
      env: input.months.map((month) => month.env),
      source: view.ranges[365].sources,
      model: models.map((entry) => entry.model),
    },
    modelColors: modelColors(models, view.ranges[365].sources),
    collectionCells: collectionCells(input),
  };
  return {
    ranges: {
      7: prepareRange(view.ranges[7], ctx),
      30: prepareRange(view.ranges[30], ctx),
      90: prepareRange(view.ranges[90], ctx),
      365: prepareRange(view.ranges[365], ctx),
    },
  };
}

/** Encodes the display trees for selection changes without exposing the aggregation model. */
export function dashboardPayload(data: DashboardPresentation) {
  return {
    ranges: Object.fromEntries(
      RANGE_DAYS.map((days) => {
        const { matrix, workspaces, kpis, share, charts, title } = data.ranges[days];
        return [
          days,
          {
            matrix: nodeTuple(matrix),
            ...(workspaces === undefined ? {} : { workspaces: nodeTuple(workspaces) }),
            kpis: nodeTuple(kpis),
            share: nodeTuple(share),
            charts: Object.fromEntries(
              Object.entries(charts).map(([group, chart]) => [
                group,
                { bars: nodeTuple(chart.bars), legend: nodeTuple(chart.legend) },
              ]),
            ),
            title,
          },
        ];
      }),
    ),
  };
}
