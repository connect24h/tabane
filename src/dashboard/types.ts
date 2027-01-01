import type { WorkspaceSource } from '../core/ledger/schema.ts';

/** Supported local-day ranges. */
export const RANGE_DAYS = [7, 30, 90, 365] as const;
/** A selectable local-day range. */
export type RangeDays = (typeof RANGE_DAYS)[number];
/** The three chart breakdowns. */
export type Group = 'env' | 'source' | 'model';
/** A KPI and its comparison with the previous equal-length period. */
export interface Metric {
  readonly value: number | null;
  readonly previous: number | null;
  readonly deltaPercent: number | null;
  readonly series: readonly (number | null)[];
}
/** Date boundaries and total of one chart bucket. */
export interface Bucket {
  readonly start: string;
  readonly end: string;
  readonly total: number;
}
/** One labelled series; other is separate from any model literally named "other". */
export interface Series {
  readonly name: string;
  readonly other: boolean;
  readonly tokens: number;
  readonly values: readonly number[];
}
/** A stacked chart with precomputed totals. */
export interface BarChart {
  readonly buckets: readonly Bucket[];
  readonly series: readonly Series[];
}
/** Usage and observation freshness of a work location. */
export interface WorkLocation {
  readonly env: string;
  readonly tokens: number;
  readonly sources: readonly { readonly source: string; readonly tokens: number }[];
  readonly lastUsedDay: string | null;
  readonly observedAt: string | null;
  readonly stale: boolean;
}
/** One ranked model's share of range tokens. */
export interface ModelShare {
  readonly model: string;
  readonly other: boolean;
  readonly tokens: number;
  readonly percent: number;
}
/** Everything that changes with the range selection. */
export interface RangeView {
  readonly days: RangeDays;
  readonly start: string;
  readonly end: string;
  readonly totalEnvs: number;
  readonly kpis: Readonly<Record<'tokens' | 'costUsd' | 'activeEnvs' | 'cacheRatio', Metric>>;
  readonly charts: Readonly<Record<Group, BarChart>>;
  readonly locations: readonly WorkLocation[];
  readonly workspaces?: readonly {
    readonly label: string;
    readonly tokens: number;
    readonly sources: Readonly<Partial<Record<WorkspaceSource, number>>>;
  }[];
  readonly sources: readonly string[];
  readonly modelShare: readonly ModelShare[];
}
/** The 53-week calendar and its activity statistics. */
export interface CalendarView {
  readonly start: string;
  readonly days: readonly {
    readonly day: string;
    readonly tokens: number;
    /** True when the day has tokens, events or spend; spend-only days have zero tokens. */
    readonly active: boolean;
    readonly level: number;
  }[];
  readonly daysUsed: number;
  readonly currentStreak: number;
  readonly longestStreak: number;
}
/** Clock-free dashboard numbers; all ranges end on the same local today. */
export interface DashboardView {
  readonly today: string;
  readonly ranges: Readonly<Record<RangeDays, RangeView>>;
  readonly calendar: CalendarView;
}
