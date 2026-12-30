import type { LedgerMonth } from '../ledger/schema.ts';
import {
  clusterLimitCycles,
  newestReading,
  RESET_TOLERANCE_MS,
  resetDistance,
  USAGE_DROP_TOLERANCE,
  usageDistance,
} from '../limit-cycles.ts';
import type { Id } from '../usage.ts';
import { evaluateWindow, isUnusedThirdPartyWindow, normalizeWindowName, windowMinutes } from './windows.ts';
import type { SourceObservation, WindowStatus } from './windows.ts';

export { RESET_TOLERANCE_MS } from '../limit-cycles.ts';

/** Account observations older than six hours are no longer considered fresh. */
export const ACCOUNT_STALE_MS = 6 * 60 * 60 * 1000;
const WEEK_MINUTES = 7 * 24 * 60;
const ALIAS_EVIDENCE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Usage in a reset cycle, including whether that cycle is still running. */
export interface WeeklyCycle {
  readonly resetsAt: string;
  readonly usedPercent: number;
  readonly inProgress: boolean;
}

/** A rate-limit window for a named or inferred account. */
export interface AccountWindow extends Omit<WindowStatus, 'usedPercent'> {
  readonly usedPercent: number | null;
  readonly account: number;
  readonly accounts: number;
  readonly accountLabel?: Id;
  /** A display suggestion from matching quota observations, never used to merge accounts. */
  readonly accountCandidate?: Id;
  readonly envs: readonly string[];
  readonly observingEnv: string;
  readonly stale: boolean;
  readonly history: readonly WeeklyCycle[];
}

type Group = readonly SourceObservation[];

function newestFirst(a: SourceObservation, b: SourceObservation): number {
  return newestReading(a, b) || a.env.localeCompare(b.env);
}

function byKey<T>(values: readonly T[], keyOf: (value: T) => string): Map<string, T[]> {
  const by = new Map<string, T[]>();
  for (const value of values) {
    const key = keyOf(value);
    const group = by.get(key) ?? [];
    group.push(value);
    by.set(key, group);
  }
  return by;
}

function observationsOf(months: readonly LedgerMonth[], now: Date): Group {
  return months.flatMap((month) =>
    Object.values(month.limits).flatMap((sources) =>
      Object.entries(sources).flatMap(([source, observations]) =>
        observations
          // Ledgers written by older collectors still hold unused third-party buckets.
          .filter(
            (observation) =>
              Date.parse(observation.observedAt) <= now.getTime() && !isUnusedThirdPartyWindow(observation),
          )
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

function latestPerEnv(observations: Group): Group {
  return [...byKey(observations.toSorted(newestFirst), (obs) => obs.env).values()].flatMap((group) =>
    group.slice(0, 1),
  );
}

function timedValues(observations: Group): Group {
  return observations.filter((obs) => obs.usedPercent !== null && obs.resetsAt !== null);
}

function maxUsage(readings: Group): number | null {
  return readings.reduce<number | null>(
    (max, { usedPercent }) => (usedPercent === null ? max : Math.max(max ?? 0, usedPercent)),
    null,
  );
}

function weeklyHistory(
  cycles: readonly Group[],
  winner: SourceObservation,
  now: Date,
  named?: Group,
): readonly WeeklyCycle[] {
  const history = cycles
    .flatMap((cycle) => {
      const reset = (cycle.find((obs) => isLive(obs, now)) ?? cycle[0])?.resetsAt;
      if (reset == null) return [];
      return [
        {
          resetsAt: reset,
          usedPercent: maxUsage(named === undefined ? cycle : latestPerEnv(cycle)) ?? 0,
          inProgress: Date.parse(reset) > now.getTime(),
        },
      ];
    })
    .sort((a, b) => Date.parse(a.resetsAt) - Date.parse(b.resetsAt));
  if (history.length === 0) return [];
  const readings = (named ?? cycles.flat())
    .flatMap(({ resetsAt, observedAt }) =>
      resetsAt === null ? [] : [{ reset: Date.parse(resetsAt), observed: Date.parse(observedAt) }],
    )
    .sort((a, b) => b.reset - a.reset);
  let next = 0;
  let earliest = Infinity;
  const currentReset = winner.resetsAt === null ? Infinity : Date.parse(winner.resetsAt);
  // As resets get earlier, include more readings that could have superseded the cycle.
  const kept: WeeklyCycle[] = [];
  for (const cycle of history.reverse()) {
    const reset = Date.parse(cycle.resetsAt);
    for (
      let reading = readings[next];
      reading !== undefined && reading.reset > reset + RESET_TOLERANCE_MS;
      reading = readings[++next]
    ) {
      earliest = Math.min(earliest, reading.observed);
    }
    if (cycle.usedPercent !== 0 || Math.abs(currentReset - reset) <= RESET_TOLERANCE_MS || earliest >= reset) {
      kept.push(cycle);
      if (kept.length === 12) break;
    }
  }
  return kept.reverse();
}

function evaluateGroup(
  group: Group,
  cycles: readonly Group[],
  now: Date,
  warnPercent: number,
  named?: Group,
): Omit<AccountWindow, 'account' | 'accounts'> {
  const live = named === undefined ? [] : group.filter((obs) => isLive(obs, now));
  const candidates = live.length > 0 ? live : group;
  const winner = candidates[0];
  if (!winner) throw new Error('An account group must contain an observation');
  const usedPercent =
    named === undefined || winner.resetsAt === null
      ? winner.usedPercent
      : maxUsage(candidates.filter((obs) => resetDistance(winner, obs) <= RESET_TOLERANCE_MS));
  const status = evaluateWindow({ ...winner, usedPercent }, now, warnPercent);
  const stale = now.getTime() - Date.parse(winner.observedAt) > ACCOUNT_STALE_MS;
  const unknown = usedPercent === null;
  return {
    ...status,
    ...(winner.account === undefined ? {} : { accountLabel: winner.account }),
    usedPercent: unknown ? null : status.usedPercent,
    projectedPercent: unknown ? null : status.projectedPercent,
    unusedPercent: unknown ? null : status.unusedPercent,
    level: status.level === 'reset' ? 'reset' : stale ? 'stale' : status.level,
    stale,
    envs: group.map((obs) => obs.env),
    observingEnv: winner.env,
    history: weeklyHistory(cycles, winner, now, named),
  };
}

function isLive(obs: SourceObservation, now: Date): boolean {
  return obs.resetsAt === null || Date.parse(obs.resetsAt) > now.getTime();
}

interface AccountGroup {
  readonly latest: Group;
  readonly history: readonly Group[];
  readonly named?: Group;
}

function inferredHistory(
  current: AccountGroup,
  live: readonly AccountGroup[],
  cycles: readonly Group[],
  now: Date,
): readonly Group[] {
  const envs = new Set(current.latest.map((obs) => obs.env));
  const competingEnvs = new Set(
    live.filter((group) => group !== current).flatMap(({ latest }) => latest.map((obs) => obs.env)),
  );
  const active = current.latest.filter((obs) => isLive(obs, now));
  const candidates = cycles.flatMap((cycle) => {
    if (current.history.includes(cycle)) return [];
    // Once this environment shows multiple accounts, a previous cycle alone cannot identify one.
    const scoped = cycle.filter((obs) => envs.has(obs.env) && !competingEnvs.has(obs.env));
    // Reset jitter can put readings from the active cycle on either side of the current time.
    if (active.some((reading) => scoped.some((obs) => resetDistance(reading, obs) <= RESET_TOLERANCE_MS))) return [];
    return scoped.length > 0 ? [scoped] : [];
  });
  return [
    ...current.history.map((cycle) => cycle.filter((obs) => envs.has(obs.env))),
    ...candidates.filter(
      (cycle) =>
        !candidates.some(
          (other) => other !== cycle && cycle.some((a) => other.some((b) => resetDistance(a, b) <= RESET_TOLERANCE_MS)),
        ),
    ),
  ];
}

function liveTimedGroups(observations: Group, weekly: boolean): AccountGroup[] {
  const tracks = [...byKey(observations, (obs) => obs.env).values()].flatMap((records) =>
    clusterLimitCycles(records, { splitDrops: true }),
  );
  const byWinner = new Map(
    tracks.flatMap((track) => {
      const winner = track.toSorted(newestFirst)[0];
      return winner === undefined ? [] : [[winner, track] as const];
    }),
  );
  return clusterLimitCycles([...byWinner.keys()], {
    splitDrops: true,
    // A second track on the same env already indicates a distinct account. Simultaneous
    // readings cannot establish a rise or drop, so their usage needs to agree within tolerance.
    compatible: (a, b) => a.env !== b.env && (newestReading(a, b) !== 0 || usageDistance(a, b) <= USAGE_DROP_TOLERANCE),
  }).map((winners) => ({
    latest: winners.sort(newestFirst),
    history: weekly ? [winners.flatMap((winner) => byWinner.get(winner) ?? [])] : [],
  }));
}

function inferredGroups(observations: Group, now: Date): AccountGroup[] {
  const first = observations[0];
  if (first === undefined) return [];
  const weekly = windowMinutes(first.name) === WEEK_MINUTES;
  // Plugins can report multiple accounts for one window, as Claude and Codex can.
  const singleAccount = first.source === 'agy' || first.source === 'openrouter';
  const liveValues = observations.filter((obs) => obs.usedPercent !== null && isLive(obs, now));
  const candidates = singleAccount ? latestPerEnv(liveValues) : liveValues;
  const live = liveTimedGroups(timedValues(candidates), weekly && !singleAccount);
  for (const obs of latestPerEnv(candidates.filter((obs) => obs.resetsAt === null))) {
    live.push({ latest: [obs], history: [] });
  }
  if (live.length > 0 && !weekly) return live;

  const timed = timedValues(observations);
  if (live.length > 0 && singleAccount) {
    return live.map((group) => {
      const envs = new Set(group.latest.map((obs) => obs.env));
      // An early reset can supersede a cycle whose reported reset is still in the future.
      const history = clusterLimitCycles(
        timed.filter((obs) => envs.has(obs.env)),
        { splitDrops: false },
      );
      return { ...group, history };
    });
  }
  const cycles = weekly
    ? clusterLimitCycles(
        timed.filter((obs) => !isLive(obs, now)),
        { splitDrops: true },
      )
    : [];
  if (live.length > 0) return live.map((group) => ({ ...group, history: inferredHistory(group, live, cycles, now) }));

  const newest = observations.toSorted(newestFirst);
  const expired = newest.find((obs) => obs.usedPercent !== null);
  const fallback = {
    latest: expired === undefined ? latestPerEnv(newest) : [expired],
    history: weekly ? cycles.filter((cycle) => expired !== undefined && cycle.includes(expired)) : [],
  };
  return [{ ...fallback, history: weekly ? inferredHistory(fallback, [], cycles, now) : [] }];
}

function supportsAlias(observation: SourceObservation, named: Group, now: Date): boolean {
  const { usedPercent } = observation;
  if (usedPercent === null || !isLive(observation, now)) return false;
  const cycle = named.filter(
    (reading) =>
      resetDistance(observation, reading) === 0 &&
      Math.abs(newestReading(observation, reading)) <= ALIAS_EVIDENCE_MAX_AGE_MS &&
      reading.usedPercent !== null,
  );
  if (cycle.some((reading) => newestReading(reading, observation) === 0 && reading.usedPercent !== usedPercent))
    return false;
  if (
    cycle.some(
      (reading) =>
        Math.abs(newestReading(observation, reading)) <= RESET_TOLERANCE_MS && reading.usedPercent === usedPercent,
    )
  )
    return true;

  const ordered = cycle.toSorted(newestFirst);
  const before = ordered.find((reading) => newestReading(reading, observation) > 0)?.usedPercent;
  const after = ordered.findLast((reading) => newestReading(reading, observation) < 0)?.usedPercent;
  return before != null && after != null && before <= usedPercent && usedPercent <= after;
}

function suggestAccountAlias(latest: Group, named: ReadonlyMap<Id, Group>, now: Date): Id | undefined {
  const matches = [...named].filter(([, records]) => latest.every((reading) => supportsAlias(reading, records, now)));
  return matches.length === 1 ? matches[0]?.[0] : undefined;
}

/**
 * Finds expired windows of unknown length, such as the "quota" window recorded after a quota hit, that a newer
 * live window of known length for the same named account has replaced. Showing both looks like two accounts.
 */
function supersededBy(
  observations: Group,
  now: Date,
): (window: Omit<AccountWindow, 'account' | 'accounts'>) => boolean {
  const newest = new Map<string, number>();
  for (const obs of observations) {
    if (obs.account === undefined || windowMinutes(obs.name) === null || !isLive(obs, now)) continue;
    const key = JSON.stringify([obs.source, obs.account]);
    newest.set(key, Math.max(newest.get(key) ?? 0, Date.parse(obs.observedAt)));
  }
  return ({ level, window, source, accountLabel, observedAt }) =>
    level === 'reset' &&
    windowMinutes(window) === null &&
    accountLabel !== undefined &&
    (newest.get(JSON.stringify([source, accountLabel])) ?? 0) > Date.parse(observedAt);
}

/** Evaluates named accounts and infers unlabelled accounts from their reset cycles. */
export function accountWindows(
  months: readonly LedgerMonth[],
  now: Date,
  warnPercent: number,
): readonly AccountWindow[] {
  const all = observationsOf(months, now);
  const isSuperseded = supersededBy(all, now);
  const byWindow = byKey(all, (obs) => JSON.stringify([obs.source, obs.name]));
  return [...byWindow.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([, observations]) => {
      const named = byKey(
        observations.filter((obs) => obs.account !== undefined),
        (obs) => obs.account ?? '',
      );
      const inferred = inferredGroups(
        observations.filter((obs) => obs.account === undefined),
        now,
      );
      const groups = [...named.values()].map((records): AccountGroup => ({
        latest: latestPerEnv(records),
        named: records,
        history:
          windowMinutes(records[0]?.name ?? '') === WEEK_MINUTES
            ? clusterLimitCycles(timedValues(records), { splitDrops: false })
            : [],
      }));
      const ordered = [...groups, ...inferred]
        .map(({ latest, history, named: records }) => {
          const window = evaluateGroup(latest, history, now, warnPercent, records);
          const accountCandidate =
            window.accountLabel === undefined ? suggestAccountAlias(latest, named, now) : undefined;
          return accountCandidate === undefined ? window : { ...window, accountCandidate };
        })
        .filter((window) => !isSuperseded(window))
        .sort(
          (a, b) =>
            Date.parse(b.observedAt) - Date.parse(a.observedAt) ||
            a.observingEnv.localeCompare(b.observingEnv) ||
            (a.accountLabel ?? '').localeCompare(b.accountLabel ?? '') ||
            (a.resetsAt ?? '').localeCompare(b.resetsAt ?? '') ||
            (a.usedPercent ?? 0) - (b.usedPercent ?? 0),
        );
      return ordered.map((window, index) => ({ ...window, account: index + 1, accounts: ordered.length }));
    });
}

export function formatAccount(window: AccountWindow): string {
  if (window.accountLabel !== undefined) return ` [${window.accountLabel}]`;
  return window.accounts > 1 ? ` account ${window.account}/${window.accounts}` : '';
}
