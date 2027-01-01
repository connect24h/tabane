import { TabaneError } from '../errors.ts';
import { normalizeWindowName, windowMinutes } from '../goals/windows.ts';
import {
  newestReading,
  observationDate,
  RESET_TOLERANCE_MS,
  resetDistance,
  usageDistance,
  usageDropped,
} from '../limit-cycles.ts';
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
  type ModelDays,
  type SourceDays,
  type WorkspaceDays,
} from './schema.ts';
import { serializeMonth } from './serialize.ts';
import { mergeWorkspaceDay } from './workspaces.ts';

/** Number of days recounted on every run; well below the 30 days after which Claude Code deletes old logs. */
export const RECOUNT_DAYS = 14;

/** Default minimum age, in hours, of a stored collection timestamp before an idle run writes a heartbeat. */
export const COLLECTION_HEARTBEAT_HOURS = 12;

const HOUR_MS = 60 * 60 * 1000;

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
  readonly workspaces?: WorkspaceDays;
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

function sourceTotal(models: ModelDays): bigint {
  let total = 0n;
  for (const { input, cachedInput, cacheWrite, output } of Object.values(models)) {
    total += BigInt(input) + BigInt(cachedInput) + BigInt(cacheWrite) + BigInt(output);
  }
  return total;
}

/** Sum of the spend the source reported; models without a known cost add nothing. */
function knownSpend(models: ModelDays): number {
  let total = 0;
  for (const { costUsd } of Object.values(models)) total += costUsd ?? 0;
  return total;
}

/** Whether a recount of one source on one day may replace what the ledger already holds. */
function recountReplaces(recorded: ModelDays, recounted: ModelDays): boolean {
  const recordedTokens = sourceTotal(recorded);
  const recountedTokens = sourceTotal(recounted);
  if (recountedTokens < recordedTokens) return false;
  // Cost-only sources record no tokens, so their spend is the only sign that logs went missing.
  const costOnly = recordedTokens === 0n && recountedTokens === 0n;
  return !costOnly || knownSpend(recounted) >= knownSpend(recorded);
}

function mergeDay(existing: SourceDays | undefined, counted: SourceDays, inWindow: boolean): SourceDays {
  const current = existing ?? {};
  // Log deletion can leave a partial recount even inside the window. Replace only whole sources.
  const fresh = Object.entries(counted).filter(([source, models]) => {
    const recorded = current[source];
    return recorded === undefined || (inWindow && recountReplaces(recorded, models));
  });
  return { ...current, ...Object.fromEntries(fresh) };
}

function observationsByDay(snapshot: LimitSnapshot, timeZone: string): Map<Day, LimitObservation[]> {
  const days = new Map<Day, LimitObservation[]>();
  for (const { observedAt, ...window } of snapshot.windows) {
    const date = observationDate(observedAt ?? snapshot.observedAt);
    if (date === null || window.usedPercent === null) continue;
    const day = dayIn(date, timeZone);
    const observations = days.get(day) ?? [];
    observations.push({ ...window, observedAt: date.toISOString() });
    days.set(day, observations);
  }
  return days;
}

function compareSlots(a: LimitObservation, b: LimitObservation): number {
  return (
    a.name.localeCompare(b.name) ||
    (a.account ?? '').localeCompare(b.account ?? '') ||
    (a.resetsAt ?? '').localeCompare(b.resetsAt ?? '') ||
    a.observedAt.localeCompare(b.observedAt)
  );
}

// The collector fixes now before it reads sources, so a concurrent hook can be a few seconds ahead.
const COLLECTION_GRACE_MS = 10_000;

function usableFirst(a: LimitObservation, b: LimitObservation, now: Date): number {
  const cutoff = now.getTime() + COLLECTION_GRACE_MS;
  return Number(Date.parse(a.observedAt) > cutoff) - Number(Date.parse(b.observedAt) > cutoff);
}

function retainSlots(slots: LimitObservation[], now: Date): LimitObservation[] {
  if (slots.length <= MAX_LIMIT_WINDOWS) return slots;

  // Reserve the newest reading for each named window before filling spare space with older cycles.
  const seen = new Set<string>();
  const current: LimitObservation[] = [];
  const history: LimitObservation[] = [];
  for (const slot of slots.sort((a, b) => usableFirst(a, b, now) || newestReading(a, b) || compareSlots(a, b))) {
    const key = JSON.stringify([slot.account, normalizeWindowName(slot.name)]);
    if (slot.account !== undefined && seen.has(key)) history.push(slot);
    else {
      seen.add(key);
      current.push(slot);
    }
  }
  // Rank distinct windows by recency even if a window has only a future reading.
  return [...current.sort(newestReading), ...history].slice(0, MAX_LIMIT_WINDOWS);
}

function mergeSlots(
  previous: readonly LimitObservation[],
  incoming: readonly LimitObservation[],
  now: Date,
): readonly LimitObservation[] {
  const slots = [...previous];
  for (const observation of incoming.toSorted((a, b) => newestReading(b, a) || compareSlots(a, b))) {
    const name = normalizeWindowName(observation.name);
    const named = observation.account !== undefined;
    const weekly = windowMinutes(name) === 7 * 24 * 60;
    const match = slots
      .map((slot, index) => ({ slot, index }))
      .filter(({ slot }) => {
        if (normalizeWindowName(slot.name) !== name || slot.account !== observation.account) return false;
        if (named && !weekly) return true;
        if (observation.resetsAt === null) return slot.resetsAt === null;
        return (
          resetDistance(slot, observation) <= RESET_TOLERANCE_MS &&
          (named || (!usageDropped(slot, observation) && !usageDropped(observation, slot)))
        );
      })
      .sort(
        (a, b) =>
          (!named && observation.resetsAt !== null
            ? usageDistance(a.slot, observation) - usageDistance(b.slot, observation) ||
              resetDistance(a.slot, observation) - resetDistance(b.slot, observation)
            : 0) || newestReading(a.slot, b.slot),
      )[0];
    if (match === undefined) slots.push(observation);
    else if ((usableFirst(match.slot, observation, now) || newestReading(match.slot, observation)) > 0) {
      slots[match.index] = observation;
    }
  }
  return retainSlots(slots, now).sort(compareSlots);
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

  for (const [day, counted] of Object.entries(input.workspaces ?? {})) {
    const month = monthFor(day);
    const previous = month.workspaces ?? {};
    months[month.month] = {
      ...month,
      workspaces: { ...previous, [day]: mergeWorkspaceDay(previous[day] ?? {}, counted, day >= windowStart) },
    };
  }

  for (const [source, snapshot] of limits) {
    for (const [day, observations] of observationsByDay(snapshot, timeZone)) {
      const month = monthFor(day);
      const dayLimits = month.limits[day] ?? {};
      const merged = mergeSlots(dayLimits[source] ?? [], observations, now);
      months[month.month] = { ...month, limits: { ...month.limits, [day]: { ...dayLimits, [source]: merged } } };
    }
  }

  const changed: string[] = [];
  for (const [key, month] of Object.entries(months)) {
    const before = existing[key];
    if (before === month || (before && serializeMonth(before) === serializeMonth(month))) continue;
    const parsed = ledgerMonthSchema.safeParse({ ...month, updatedAt: stamp });
    if (!parsed.success) {
      const issues = parsed.error.issues;
      const reason = issues.some((issue) => issue.path[0] === 'workspaces')
        ? 'invalid workspace totals'
        : describeIssues(issues).join(', ');
      throw new TabaneError('SOURCE_INVALID', `Invalid merged month: ${reason}`);
    }
    months[key] = parsed.data;
    changed.push(key);
  }
  return { months, changed: changed.sort() };
}

/** What a heartbeat needs from one collect run. */
export interface HeartbeatInput extends Pick<MergeInput, 'env' | 'now' | 'timeZone'> {
  readonly collectorVersion?: LedgerMonth['collectorVersion'];
  /** Hours an idle run waits after the stored collection timestamp; defaults to COLLECTION_HEARTBEAT_HOURS. */
  readonly heartbeatHours?: number;
}

/** Stamps the current month on planned writes and when an idle collect is due for a heartbeat. */
export function withCollectionHeartbeat(plan: MergeResult, input: HeartbeatInput, write: boolean): MergeResult {
  const { now, timeZone } = input;
  const month = monthOf(dayIn(now, timeZone));
  const current = plan.months[month];
  const writingCurrent = plan.changed.includes(month);
  const intervalMs = (input.heartbeatHours ?? COLLECTION_HEARTBEAT_HOURS) * HOUR_MS;
  const elapsedMs =
    current === undefined ? Infinity : now.getTime() - Date.parse(current.lastCollectedAt ?? current.updatedAt);
  // Repair a future timestamp after a clock rollback so stale alerts can start counting again.
  const due = elapsedMs < 0 || elapsedMs > intervalMs;
  // Preview shows the heartbeat on planned usage writes without generating idle writes of its own.
  if (!writingCurrent && !(write && due)) return plan;

  const stamp = now.toISOString();
  return {
    months: {
      ...plan.months,
      [month]: {
        ...(current ?? emptyMonth(month, input, stamp)),
        lastCollectedAt: stamp,
        ...(input.collectorVersion === undefined ? {} : { collectorVersion: input.collectorVersion }),
      },
    },
    changed: writingCurrent ? plan.changed : [...plan.changed, month].sort(),
  };
}
