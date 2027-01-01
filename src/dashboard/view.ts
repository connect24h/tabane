import {
  workspaceSourceSchema,
  type ModelDay,
  type WorkspaceDays,
  type WorkspaceSource,
} from '../core/ledger/schema.ts';
import { ACCOUNT_STALE_MS } from '../core/goals/accounts.ts';
import { addDays, dayIn } from '../core/time.ts';
import { totalTokens } from '../core/usage.ts';
import { compareSources } from './colors.ts';
import type { DashboardInput } from './input.ts';
import type {
  BarChart,
  Bucket,
  CalendarView,
  DashboardView,
  Group,
  Metric,
  ModelShare,
  RangeDays,
  RangeView,
  Series,
  WorkLocation,
} from './types.ts';

interface Entry {
  readonly env: string;
  readonly source: string;
  readonly model: string;
  readonly day: string;
  readonly usage: ModelDay;
}
interface Summary {
  readonly tokens: number;
  readonly costUsd: number | null;
  readonly activeEnvs: number;
  readonly cacheRatio: number | null;
}
interface Context {
  readonly today: string;
  readonly entries: readonly Entry[];
  readonly envs: readonly string[];
  readonly sources: readonly string[];
  readonly observations: ReadonlyMap<string, string>;
  readonly now: number;
  readonly daily: ReadonlyMap<string, Summary>;
  readonly workspaceDays: readonly WorkspaceDays[];
}

const active = (entry: Entry): boolean =>
  totalTokens(entry.usage) > 0 || entry.usage.events > 0 || (entry.usage.costUsd ?? 0) > 0;

function entriesOf(input: DashboardInput, today: string): readonly Entry[] {
  return input.months.flatMap((month) =>
    Object.entries(month.days)
      .filter(([day]) => day <= today)
      .flatMap(([day, sources]) =>
        Object.entries(sources).flatMap(([source, models]) =>
          Object.entries(models).map(([model, usage]) => ({ env: month.env, source, model, day, usage })),
        ),
      ),
  );
}

function summarize(entries: readonly Entry[]): Summary {
  let tokens = 0,
    input = 0,
    cached = 0,
    written = 0;
  let costUsd: number | null = null;
  const envs = new Set<string>();
  for (const entry of entries) {
    tokens += totalTokens(entry.usage);
    input += entry.usage.input;
    cached += entry.usage.cachedInput;
    written += entry.usage.cacheWrite;
    if (entry.usage.costUsd !== null) costUsd = (costUsd ?? 0) + entry.usage.costUsd;
    if (active(entry)) envs.add(entry.env);
  }
  return {
    tokens,
    costUsd,
    activeEnvs: envs.size,
    cacheRatio: input + cached + written > 0 ? cached / (input + cached + written) : null,
  };
}

function contextOf(input: DashboardInput): Context {
  const today = dayIn(new Date(input.generatedAt), input.timeZone);
  const now = Date.parse(input.generatedAt);
  const entries = entriesOf(input, today);
  const observations = new Map<string, string>();
  const sources = new Set(entries.map((entry) => entry.source));
  for (const month of input.months)
    for (const bySource of Object.values(month.limits)) {
      for (const [source, limits] of Object.entries(bySource)) {
        sources.add(source);
        for (const limit of limits) {
          const previous = observations.get(month.env);
          if (
            Date.parse(limit.observedAt) <= now &&
            (previous === undefined || Date.parse(limit.observedAt) > Date.parse(previous))
          )
            observations.set(month.env, limit.observedAt);
        }
      }
    }
  const byDay = new Map<string, Entry[]>();
  for (const entry of entries) {
    const rows = byDay.get(entry.day);
    if (rows === undefined) byDay.set(entry.day, [entry]);
    else rows.push(entry);
  }
  return {
    today,
    entries,
    now,
    observations,
    envs: [...new Set(input.months.map((month) => month.env))].sort(),
    sources: [...sources].sort(compareSources),
    daily: new Map([...byDay].map(([day, rows]) => [day, summarize(rows)])),
    workspaceDays: input.months.flatMap(({ workspaces }) => (workspaces === undefined ? [] : [workspaces])),
  };
}

function metric(key: keyof Summary, current: Summary, previous: Summary, series: readonly Summary[]): Metric {
  const value = current[key],
    old = previous[key];
  return {
    value,
    previous: old,
    deltaPercent: value === null || old === null || old === 0 ? null : ((value - old) / old) * 100,
    series: series.map((day) => day[key]),
  };
}

function bucketsFor(today: string, days: RangeDays): readonly Bucket[] {
  const start = addDays(today, 1 - days);
  const count = days === 365 ? 52 : days;
  // The oldest yearly bucket contains eight days so all 365 days fit in 52 buckets.
  return Array.from({ length: count }, (_, i) => ({
    start: days === 365 ? (i === 0 ? start : addDays(today, -(count - 1 - i) * 7 - 6)) : addDays(start, i),
    end: days === 365 ? addDays(today, -(count - 1 - i) * 7) : addDays(start, i),
    total: 0,
  }));
}

function chart(entries: readonly Entry[], today: string, days: RangeDays, group: Group): BarChart {
  const buckets = bucketsFor(today, days);
  const dayIndex = new Map<string, number>();
  buckets.forEach((bucket, index) => {
    for (let day = bucket.start; day <= bucket.end; day = addDays(day, 1)) dayIndex.set(day, index);
  });
  const totals = buckets.map(() => 0);
  const series = new Map<string, number[]>();
  for (const entry of entries) {
    const index = dayIndex.get(entry.day);
    if (index === undefined) continue;
    const values = series.get(entry[group]) ?? buckets.map(() => 0);
    const tokens = totalTokens(entry.usage);
    values[index] = (values[index] ?? 0) + tokens;
    totals[index] = (totals[index] ?? 0) + tokens;
    series.set(entry[group], values);
  }
  const all: Series[] = [...series].map(([name, values]) => ({
    name,
    values,
    other: false,
    tokens: values.reduce((a, b) => a + b, 0),
  }));
  const ordered = all.sort((a, b) =>
    group === 'model'
      ? b.tokens - a.tokens || a.name.localeCompare(b.name)
      : group === 'source'
        ? compareSources(a.name, b.name)
        : a.name.localeCompare(b.name),
  );
  const visible =
    group === 'model' && ordered.length > 6
      ? [
          ...ordered.slice(0, 6),
          {
            name: 'other',
            other: true,
            tokens: ordered.slice(6).reduce((sum, item) => sum + item.tokens, 0),
            values: buckets.map((_, i) => ordered.slice(6).reduce((sum, item) => sum + (item.values[i] ?? 0), 0)),
          },
        ]
      : ordered;
  return { buckets: buckets.map((bucket, i) => ({ ...bucket, total: totals[i] ?? 0 })), series: visible };
}

function modelShare(entries: readonly Entry[]): readonly ModelShare[] {
  const totals = new Map<string, number>();
  for (const entry of entries) totals.set(entry.model, (totals.get(entry.model) ?? 0) + totalTokens(entry.usage));
  const all = [...totals]
    .map(([model, tokens]) => ({ model, tokens, other: false }))
    .filter((item) => item.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model));
  const total = all.reduce((sum, item) => sum + item.tokens, 0);
  const visible =
    all.length > 8
      ? [
          ...all.slice(0, 8),
          { model: 'other', other: true, tokens: all.slice(8).reduce((sum, item) => sum + item.tokens, 0) },
        ]
      : all;
  return visible.map((item) => ({ ...item, percent: (item.tokens / total) * 100 }));
}

function locations(ctx: Context, entries: readonly Entry[]): readonly WorkLocation[] {
  return ctx.envs.map((env) => {
    const rows = entries.filter((entry) => entry.env === env);
    const last =
      ctx.entries
        .filter((entry) => entry.env === env && active(entry))
        .map((entry) => entry.day)
        .sort()
        .at(-1) ?? null;
    const observedAt = ctx.observations.get(env) ?? null;
    return {
      env,
      tokens: rows.reduce((sum, entry) => sum + totalTokens(entry.usage), 0),
      sources: ctx.sources.map((source) => ({
        source,
        tokens: rows
          .filter((entry) => entry.source === source)
          .reduce((sum, entry) => sum + totalTokens(entry.usage), 0),
      })),
      lastUsedDay: last,
      observedAt,
      stale: observedAt === null || ctx.now - Date.parse(observedAt) > ACCOUNT_STALE_MS,
    };
  });
}

function workspaces(
  months: readonly WorkspaceDays[],
  start: string,
  end: string,
): NonNullable<RangeView['workspaces']> {
  const totals = new Map<string, Partial<Record<WorkspaceSource, number>>>();
  for (const month of months) {
    for (const [day, workspaces] of Object.entries(month)) {
      if (day < start || day > end) continue;
      for (const [label, sources] of Object.entries(workspaces)) {
        const accumulated = totals.get(label) ?? {};
        for (const source of workspaceSourceSchema.options) {
          const tokens = sources[source];
          if (tokens !== undefined) accumulated[source] = (accumulated[source] ?? 0) + tokens;
        }
        totals.set(label, accumulated);
      }
    }
  }
  return [...totals]
    .map(([label, sources]) => ({ label, sources, tokens: (sources.claude ?? 0) + (sources.codex ?? 0) }))
    .sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label));
}

function rangeView(ctx: Context, days: RangeDays): RangeView {
  const start = addDays(ctx.today, 1 - days),
    previousStart = addDays(start, -days);
  const current = ctx.entries.filter((entry) => entry.day >= start);
  const previous = ctx.entries.filter((entry) => entry.day >= previousStart && entry.day < start);
  const currentSummary = summarize(current),
    previousSummary = summarize(previous);
  const series = Array.from(
    { length: Math.min(days, 30) },
    (_, i) => ctx.daily.get(addDays(ctx.today, i + 1 - Math.min(days, 30))) ?? summarize([]),
  );
  return {
    days,
    start,
    end: ctx.today,
    totalEnvs: ctx.envs.length,
    kpis: {
      tokens: metric('tokens', currentSummary, previousSummary, series),
      costUsd: metric('costUsd', currentSummary, previousSummary, series),
      activeEnvs: metric('activeEnvs', currentSummary, previousSummary, series),
      cacheRatio: metric('cacheRatio', currentSummary, previousSummary, series),
    },
    charts: {
      env: chart(current, ctx.today, days, 'env'),
      source: chart(current, ctx.today, days, 'source'),
      model: chart(current, ctx.today, days, 'model'),
    },
    locations: locations(ctx, current),
    ...(ctx.workspaceDays.length === 0 ? {} : { workspaces: workspaces(ctx.workspaceDays, start, ctx.today) }),
    sources: ctx.sources,
    modelShare: modelShare(current),
  };
}

function calendar(ctx: Context): CalendarView {
  const weekday = new Date(`${ctx.today}T00:00:00Z`).getUTCDay();
  const start = addDays(ctx.today, -(52 * 7 + weekday));
  const days = Array.from({ length: 52 * 7 + weekday + 1 }, (_, i) => {
    const day = addDays(start, i);
    const summary = ctx.daily.get(day);
    // Spend-only sources record zero tokens, so activity follows the same rule as the active-environment count.
    return { day, tokens: summary?.tokens ?? 0, active: (summary?.activeEnvs ?? 0) > 0 };
  });
  const positive = days
    .map((day) => day.tokens)
    .filter((value) => value > 0)
    .sort((a, b) => a - b);
  const cuts = [0.25, 0.5, 0.75].map((q) => positive[Math.floor(q * (positive.length - 1))] ?? 0);
  let run = 0,
    longestStreak = 0;
  for (const day of days) {
    run = day.active ? run + 1 : 0;
    longestStreak = Math.max(run, longestStreak);
  }
  return {
    start,
    days: days.map((day) => ({
      ...day,
      level: day.tokens > 0 ? 1 + cuts.filter((cut) => day.tokens > cut).length : day.active ? 1 : 0,
    })),
    daysUsed: days.filter((day) => day.active).length,
    currentStreak: run,
    longestStreak,
  };
}

/** Computes all range selections and the calendar without consulting or mutating external state. */
export function buildDashboardView(input: DashboardInput): DashboardView {
  const ctx = contextOf(input);
  return {
    today: ctx.today,
    ranges: { 7: rangeView(ctx, 7), 30: rangeView(ctx, 30), 90: rangeView(ctx, 90), 365: rangeView(ctx, 365) },
    calendar: calendar(ctx),
  };
}
