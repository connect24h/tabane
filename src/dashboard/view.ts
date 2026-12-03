import type { ModelDay } from '../core/ledger/schema.ts';
import { addDays, dayIn, monthOf } from '../core/time.ts';
import { totalTokens } from '../core/usage.ts';
import type { DashboardInput } from './input.ts';

/** Token, event and known-cost totals for one period; null cost means no price is known. */
export interface UsageTotals {
  readonly tokens: number;
  readonly events: number;
  readonly costUsd: number | null;
}

/** A calendar period with zero-filled token totals for every environment. */
export interface ChartPeriod {
  readonly period: string;
  readonly envs: readonly { readonly env: string; readonly tokens: number }[];
}

/** Comparable current-month and rolling-period usage for one environment and source. */
export interface UsageRow {
  readonly env: string;
  readonly source: string;
  readonly thisMonth: UsageTotals;
  readonly last30Days: UsageTotals;
}

/** The latest ledger write time for an environment, across all its months. */
export interface EnvFreshness {
  readonly env: string;
  readonly updatedAt: string;
  readonly stale: boolean;
}

/** Pure presentation data, with all periods ending on local today. */
export interface DashboardView {
  readonly today: string;
  readonly daily: readonly ChartPeriod[];
  readonly monthly: readonly ChartPeriod[];
  readonly rows: readonly UsageRow[];
  readonly freshness: readonly EnvFreshness[];
  readonly topModels: readonly { readonly model: string; readonly tokens: number }[];
  readonly claudeCostUsd: number | null;
}

interface Entry {
  readonly env: string;
  readonly day: string;
  readonly source: string;
  readonly model: string;
  readonly usage: ModelDay;
}

const EMPTY: UsageTotals = { tokens: 0, events: 0, costUsd: null };
const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;

function entriesOf(input: DashboardInput): readonly Entry[] {
  return input.months.flatMap((month) =>
    Object.entries(month.days).flatMap(([day, sources]) =>
      Object.entries(sources).flatMap(([source, models]) =>
        Object.entries(models).map(([model, usage]) => ({ env: month.env, day, source, model, usage })),
      ),
    ),
  );
}

function sumUsage(total: UsageTotals, usage: ModelDay): UsageTotals {
  return {
    tokens: total.tokens + totalTokens(usage),
    events: total.events + usage.events,
    costUsd: total.costUsd === null && usage.costUsd === null ? null : (total.costUsd ?? 0) + (usage.costUsd ?? 0),
  };
}

function freshnessOf(input: DashboardInput): readonly EnvFreshness[] {
  const latest = new Map<string, string>();
  for (const month of input.months) {
    const previous = latest.get(month.env);
    if (previous === undefined || Date.parse(month.updatedAt) > Date.parse(previous)) {
      latest.set(month.env, month.updatedAt);
    }
  }
  return [...latest]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([env, updatedAt]) => ({
      env,
      updatedAt,
      stale: Date.parse(input.generatedAt) - Date.parse(updatedAt) > TWO_DAYS_MS,
    }));
}

function monthBefore(today: string, offset: number): string {
  const date = new Date(`${monthOf(today)}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() - offset);
  return date.toISOString().slice(0, 7);
}

function chartPeriods(
  periods: readonly string[],
  envs: readonly string[],
  entries: readonly Entry[],
): readonly ChartPeriod[] {
  const totals = new Map<string, Map<string, number>>();
  for (const entry of entries) {
    const period = entry.day.slice(0, periods[0]?.length ?? 10);
    const byEnv = totals.get(period) ?? new Map<string, number>();
    byEnv.set(entry.env, (byEnv.get(entry.env) ?? 0) + totalTokens(entry.usage));
    totals.set(period, byEnv);
  }
  return periods.map((period) => ({
    period,
    envs: envs.map((env) => ({ env, tokens: totals.get(period)?.get(env) ?? 0 })),
  }));
}

function usageRows(entries: readonly Entry[], today: string): readonly UsageRow[] {
  const rows = new Map<string, Map<string, UsageRow>>();
  const firstDay = addDays(today, -29);
  for (const entry of entries) {
    const sources = rows.get(entry.env) ?? new Map<string, UsageRow>();
    const row = sources.get(entry.source) ?? {
      env: entry.env,
      source: entry.source,
      thisMonth: EMPTY,
      last30Days: EMPTY,
    };
    sources.set(entry.source, {
      ...row,
      thisMonth: monthOf(entry.day) === monthOf(today) ? sumUsage(row.thisMonth, entry.usage) : row.thisMonth,
      last30Days: entry.day >= firstDay ? sumUsage(row.last30Days, entry.usage) : row.last30Days,
    });
    rows.set(entry.env, sources);
  }
  return [...rows.values()]
    .flatMap((sources) => [...sources.values()])
    .sort((a, b) => a.env.localeCompare(b.env) || a.source.localeCompare(b.source));
}

function topModels(entries: readonly Entry[], limit: number): DashboardView['topModels'] {
  const models = new Map<string, number>();
  for (const entry of entries) {
    models.set(entry.model, (models.get(entry.model) ?? 0) + totalTokens(entry.usage));
  }
  return [...models]
    .map(([model, tokens]) => ({ model, tokens }))
    .sort((a, b) => b.tokens - a.tokens || a.model.localeCompare(b.model))
    .slice(0, limit);
}

/** Aggregates ledger data without mutating input or consulting the clock. */
export function buildDashboardView(input: DashboardInput): DashboardView {
  const today = dayIn(new Date(input.generatedAt), input.timeZone);
  const entries = entriesOf(input).filter((entry) => entry.day <= today);
  const current = entries.filter((entry) => monthOf(entry.day) === monthOf(today));
  const freshness = freshnessOf(input);
  const envs = freshness.map(({ env }) => env);
  return {
    today,
    daily: chartPeriods(
      Array.from({ length: 90 }, (_, i) => addDays(today, i - 89)),
      envs,
      entries,
    ),
    monthly: chartPeriods(
      Array.from({ length: 12 }, (_, i) => monthBefore(today, 11 - i)),
      envs,
      entries,
    ),
    rows: usageRows(entries, today),
    freshness,
    topModels: topModels(current, 10),
    claudeCostUsd: current
      .filter((entry) => entry.source === 'claude')
      .reduce((total, entry) => sumUsage(total, entry.usage), EMPTY).costUsd,
  };
}
