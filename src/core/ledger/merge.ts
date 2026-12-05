import { TabaneError } from '../errors.ts';
import { describeIssues } from '../issues.ts';
import { addDays, dayIn, monthOf, type Day } from '../time.ts';
import type { Id, LimitSnapshot } from '../usage.ts';
import {
  LEDGER_VERSION,
  MAX_LIMIT_WINDOWS,
  ledgerMonthSchema,
  type LedgerDays,
  type LedgerMonth,
  type LimitObservation,
  type SourceDays,
} from './schema.ts';
import { serializeMonth } from './serialize.ts';

/** Number of days recounted on every run; well below the 30 days after which Claude Code deletes old logs. */
export const RECOUNT_DAYS = 14;

/** Minimum age of a stored collection timestamp before an idle run writes a heartbeat. */
export const COLLECTION_HEARTBEAT_MS = 12 * 60 * 60 * 1000;

/** First day of the recount window: today and the RECOUNT_DAYS - 1 days before it. */
export function recountStart(now: Date, timeZone: string): Day {
  return addDays(dayIn(now, timeZone), -(RECOUNT_DAYS - 1));
}

/** Everything one collect run contributes, plus the months already stored. */
export interface MergeInput {
  readonly existing: Readonly<Record<string, LedgerMonth>>;
  readonly env: Id;
  /** Days counted from the logs that were read this run */
  readonly counted: LedgerDays;
  readonly limits: ReadonlyMap<Id, LimitSnapshot>;
  readonly now: Date;
  readonly timeZone: string;
}

/** The merged months and which of them changed. */
export interface MergeResult {
  readonly months: Readonly<Record<string, LedgerMonth>>;
  /** Months whose content changed, sorted; these are the files to write. */
  readonly changed: readonly string[];
}

function emptyMonth(
  month: string,
  { env, timeZone }: Pick<MergeInput, 'env' | 'timeZone'>,
  stamp: string,
): LedgerMonth {
  return { version: LEDGER_VERSION, env, month, timeZone, updatedAt: stamp, days: {}, limits: {} };
}

function mergeDay(existing: SourceDays | undefined, counted: SourceDays, inWindow: boolean): SourceDays {
  const current = existing ?? {};
  // Inside the window a recount replaces the sources it reports. A source that reports nothing for a
  // day keeps its recorded value: CLIs delete logs (even within two weeks), and a recount that no
  // longer sees them must not erase history. Older days only gain sources that had no value.
  const fresh = Object.entries(counted).filter(([source]) => inWindow || !Object.hasOwn(current, source));
  return { ...current, ...Object.fromEntries(fresh) };
}

function observationsOf(snapshot: LimitSnapshot): { day: Date; list: readonly LimitObservation[] } | null {
  if (!snapshot.observedAt) return null;
  const observedAt = new Date(snapshot.observedAt);
  if (!Number.isFinite(observedAt.getTime())) return null;
  const list = snapshot.windows
    .filter((w) => w.usedPercent !== null)
    .slice(0, MAX_LIMIT_WINDOWS)
    .map((w) => ({
      name: w.name,
      usedPercent: w.usedPercent,
      resetsAt: w.resetsAt,
      observedAt: observedAt.toISOString(),
    }));
  return list.length > 0 ? { day: observedAt, list } : null;
}

/**
 * Lays freshly counted days and limit observations over the existing months and reports which
 * months changed. Inputs are not modified.
 */
export function mergeLedger(input: MergeInput): MergeResult {
  const { existing, counted, limits, now, timeZone } = input;
  const windowStart = recountStart(now, timeZone);
  const stamp = now.toISOString();
  const months: Record<string, LedgerMonth> = { ...existing };

  const monthFor = (day: Day): LedgerMonth => {
    const month = monthOf(day);
    return months[month] ?? emptyMonth(month, input, stamp);
  };

  for (const [day, sources] of Object.entries(counted)) {
    const month = monthFor(day);
    months[month.month] = {
      ...month,
      days: { ...month.days, [day]: mergeDay(month.days[day], sources, day >= windowStart) },
    };
  }

  for (const [source, snapshot] of limits) {
    const observed = observationsOf(snapshot);
    if (!observed) continue;
    const day = dayIn(observed.day, timeZone);
    const month = monthFor(day);
    const dayLimits = month.limits[day] ?? {};
    const previous = Math.max(...(dayLimits[source] ?? []).map((o) => Date.parse(o.observedAt)));
    if (previous >= observed.day.getTime()) continue;
    months[month.month] = { ...month, limits: { ...month.limits, [day]: { ...dayLimits, [source]: observed.list } } };
  }

  const changed: string[] = [];
  for (const [key, month] of Object.entries(months)) {
    const before = existing[key];
    if (before === month || (before && serializeMonth(before) === serializeMonth(month))) continue;
    const parsed = ledgerMonthSchema.safeParse({ ...month, updatedAt: stamp });
    if (!parsed.success) {
      throw new TabaneError(
        'SOURCE_INVALID',
        `Invalid merged month: ${describeIssues(parsed.error.issues).join(', ')}`,
      );
    }
    months[key] = parsed.data;
    changed.push(key);
  }
  return { months, changed: changed.sort() };
}

/** Stamps the current month on planned writes and when an idle collect is due for a heartbeat. */
export function withCollectionHeartbeat(
  plan: MergeResult,
  input: Pick<MergeInput, 'env' | 'now' | 'timeZone'>,
  write: boolean,
): MergeResult {
  const { now, timeZone } = input;
  const month = monthOf(dayIn(now, timeZone));
  const current = plan.months[month];
  const writingCurrent = plan.changed.includes(month);
  const due =
    current === undefined ||
    now.getTime() - Date.parse(current.lastCollectedAt ?? current.updatedAt) > COLLECTION_HEARTBEAT_MS;
  // Preview shows the heartbeat on planned usage writes without generating idle writes of its own.
  if (!writingCurrent && !(write && due)) return plan;

  const stamp = now.toISOString();
  return {
    months: {
      ...plan.months,
      [month]: { ...(current ?? emptyMonth(month, input, stamp)), lastCollectedAt: stamp },
    },
    changed: writingCurrent ? plan.changed : [...plan.changed, month].sort(),
  };
}
