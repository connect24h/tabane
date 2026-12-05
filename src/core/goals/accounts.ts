import type { LedgerMonth } from '../ledger/schema.ts';
import { evaluateWindow, normalizeWindowName, windowMinutes } from './windows.ts';
import type { SourceObservation, WindowStatus } from './windows.ts';

/** Account observations older than six hours are no longer considered fresh. */
export const ACCOUNT_STALE_MS = 6 * 60 * 60 * 1000;
/** Reset timestamps reported by one account may differ slightly between machines. */
export const RESET_TOLERANCE_MS = 5 * 60 * 1000;

/** The largest observed usage in a reset cycle, including whether that cycle is still running. */
export interface WeeklyCycle {
  readonly resetsAt: string;
  readonly usedPercent: number;
  readonly inProgress: boolean;
}

/** A numbered, inferred account; no account identifiers are recorded or exposed. */
export interface AccountWindow extends Omit<WindowStatus, 'usedPercent'> {
  readonly usedPercent: number | null;
  readonly account: number;
  readonly accounts: number;
  readonly envs: readonly string[];
  readonly observingEnv: string;
  readonly stale: boolean;
  readonly history: readonly WeeklyCycle[];
}

function newestFirst(a: SourceObservation, b: SourceObservation): number {
  return Date.parse(b.observedAt) - Date.parse(a.observedAt) || a.env.localeCompare(b.env);
}

function observationsOf(months: readonly LedgerMonth[], now: Date): readonly SourceObservation[] {
  return months.flatMap((month) =>
    Object.values(month.limits).flatMap((sources) =>
      Object.entries(sources).flatMap(([source, observations]) =>
        observations
          .filter((observation) => Date.parse(observation.observedAt) <= now.getTime())
          .map((observation) => ({
            ...observation,
            name: normalizeWindowName(observation.name),
            source,
            env: month.env,
          })),
      ),
    ),
  );
}

function latestPerEnv(observations: readonly SourceObservation[]): readonly SourceObservation[] {
  const latest = new Map<string, SourceObservation>();
  for (const observation of observations.toSorted(newestFirst)) {
    const key = JSON.stringify([observation.env, observation.source, observation.name]);
    if (!latest.has(key)) latest.set(key, observation);
  }
  return [...latest.values()];
}

function cluster(observations: readonly SourceObservation[]): SourceObservation[][] {
  const groups: SourceObservation[][] = [];
  const sorted = observations.toSorted(
    (a, b) => Date.parse(a.resetsAt ?? '9999-12-31') - Date.parse(b.resetsAt ?? '9999-12-31') || newestFirst(a, b),
  );
  for (const observation of sorted) {
    const previous = groups.at(-1);
    const anchor = previous?.[0]?.resetsAt;
    if (
      observation.resetsAt !== null &&
      anchor != null &&
      Math.abs(Date.parse(observation.resetsAt) - Date.parse(anchor)) <= RESET_TOLERANCE_MS
    ) {
      previous?.push(observation);
    } else groups.push([observation]);
  }
  return groups.map((group) => group.sort(newestFirst));
}

function weeklyHistory(
  observations: readonly SourceObservation[],
  group: readonly SourceObservation[],
  now: Date,
): readonly WeeklyCycle[] {
  const winner = group[0];
  if (!winner || windowMinutes(winner.name) !== 7 * 24 * 60) return [];
  const envs = new Set(group.map((observation) => observation.env));
  const records = observations.filter(
    (observation) =>
      observation.source === winner.source &&
      observation.name === winner.name &&
      envs.has(observation.env) &&
      observation.usedPercent !== null &&
      observation.resetsAt !== null,
  );
  return cluster(records)
    .map((cycle) => ({
      resetsAt: cycle[0]?.resetsAt ?? '',
      usedPercent: Math.max(...cycle.map((observation) => observation.usedPercent ?? 0)),
      inProgress: Date.parse(cycle[0]?.resetsAt ?? '') > now.getTime(),
    }))
    .toSorted((a, b) => Date.parse(a.resetsAt) - Date.parse(b.resetsAt))
    .slice(-12);
}

function evaluateGroup(
  group: readonly SourceObservation[],
  observations: readonly SourceObservation[],
  now: Date,
  warnPercent: number,
): Omit<AccountWindow, 'account' | 'accounts'> {
  const winner = group[0];
  if (!winner) throw new Error('An account group must contain an observation');
  const status = evaluateWindow(winner, now, warnPercent);
  const stale = now.getTime() - Date.parse(winner.observedAt) > ACCOUNT_STALE_MS;
  const unknown = winner.usedPercent === null;
  return {
    ...status,
    usedPercent: unknown ? null : status.usedPercent,
    projectedPercent: unknown ? null : status.projectedPercent,
    unusedPercent: unknown ? null : status.unusedPercent,
    level: status.level === 'reset' ? 'reset' : stale ? 'stale' : status.level,
    stale,
    envs: [...new Set(group.map((observation) => observation.env))],
    observingEnv: winner.env,
    history: weeklyHistory(observations, group, now),
  };
}

/** Infers accounts from each machine's newest reset timestamps and evaluates shared usage. */
export function accountWindows(
  months: readonly LedgerMonth[],
  now: Date,
  warnPercent: number,
): readonly AccountWindow[] {
  const observations = observationsOf(months, now);
  const byWindow = new Map<string, SourceObservation[]>();
  for (const observation of latestPerEnv(observations)) {
    const key = JSON.stringify([observation.source, observation.name]);
    byWindow.set(key, [...(byWindow.get(key) ?? []), observation]);
  }
  return [...byWindow.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([, latest]) => {
      const valued = latest.filter((observation) => observation.usedPercent !== null);
      const live = valued.filter(
        (observation) => observation.resetsAt === null || Date.parse(observation.resetsAt) > now.getTime(),
      );
      const groups =
        live.length > 0
          ? cluster(live)
          : [valued.length > 0 ? valued.toSorted(newestFirst).slice(0, 1) : latest.toSorted(newestFirst)];
      const ordered = groups.sort(
        (a, b) =>
          Date.parse(b[0]?.observedAt ?? '') - Date.parse(a[0]?.observedAt ?? '') ||
          (a[0]?.env ?? '').localeCompare(b[0]?.env ?? ''),
      );
      return ordered.map((group, index) => ({
        ...evaluateGroup(group, observations, now, warnPercent),
        account: index + 1,
        accounts: ordered.length,
      }));
    });
}
