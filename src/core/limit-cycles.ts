import { z } from 'zod';

/** Reset timestamps reported by one account may differ slightly between readers. */
export const RESET_TOLERANCE_MS = 5 * 60 * 1000;
export const USAGE_DROP_TOLERANCE = 5;

const timestampSchema = z.iso.datetime({ offset: true });

export function observationDate(value: string | null): Date | null {
  if (value === null || !timestampSchema.safeParse(value).success) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && /^\d{4}-/.test(date.toISOString()) ? date : null;
}

interface Reading {
  readonly resetsAt: string | null;
  readonly observedAt: string;
  readonly usedPercent: number | null;
}

export function newestReading(a: Reading, b: Reading): number {
  return Date.parse(b.observedAt) - Date.parse(a.observedAt);
}

export function resetDistance(a: Reading, b: Reading): number {
  return a.resetsAt === null || b.resetsAt === null
    ? Infinity
    : Math.abs(Date.parse(a.resetsAt) - Date.parse(b.resetsAt));
}

export function usageDistance(a: Reading, b: Reading): number {
  return a.usedPercent === null || b.usedPercent === null ? Infinity : Math.abs(a.usedPercent - b.usedPercent);
}

export function usageDropped(earlier: Reading, later: Reading): boolean {
  return (
    newestReading(earlier, later) > 0 &&
    earlier.usedPercent !== null &&
    later.usedPercent !== null &&
    earlier.usedPercent - later.usedPercent > USAGE_DROP_TOLERANCE
  );
}

interface Cluster<T> {
  readonly readings: T[];
  readonly maxUsed: Map<string | undefined, number>;
}

interface ClusterOptions<T> {
  readonly splitDrops: boolean;
  readonly origin?: (reading: T) => string;
  readonly compatible?: (a: T, b: T) => boolean;
}

function splitCycle<T extends Reading>(readings: readonly T[], { origin, compatible }: ClusterOptions<T>): T[][] {
  const groups: Cluster<T>[] = [];
  let at: number | undefined;
  let pending: { group: Cluster<T>; file: string | undefined; used: number }[] = [];
  for (const reading of readings.toSorted((a, b) => newestReading(b, a))) {
    const time = Date.parse(reading.observedAt);
    if (time !== at) {
      for (const { group, file, used } of pending) {
        group.maxUsed.set(file, Math.max(group.maxUsed.get(file) ?? 0, used));
      }
      at = time;
      pending = [];
    }
    const file = origin?.(reading);
    const used = reading.usedPercent ?? 0;
    const eligible = groups.filter(
      (group) =>
        (compatible === undefined || group.readings.every((other) => compatible(other, reading))) &&
        (reading.usedPercent === null ||
          [...group.maxUsed].every(
            ([other, max]) => (file !== undefined && other === file) || max - used <= USAGE_DROP_TOLERANCE,
          )),
    );
    const distance = (group: Cluster<T>) => Math.abs((group.readings.at(-1)?.usedPercent ?? used) - used);
    let group = eligible.sort((a, b) => distance(a) - distance(b))[0];
    if (group === undefined) {
      group = { readings: [], maxUsed: new Map() };
      groups.push(group);
    }
    group.readings.push(reading);
    if (reading.usedPercent !== null) pending.push({ group, file, used });
  }
  return groups.map((group) => group.readings.reverse());
}

/** Groups timed readings by reset jitter and, for inferred accounts, by compatible usage. */
export function clusterLimitCycles<T extends Reading>(readings: readonly T[], options: ClusterOptions<T>): T[][] {
  const cycles: T[][] = [];
  const byReset = readings.toSorted((a, b) => {
    if (a.resetsAt === null) return b.resetsAt === null ? 0 : 1;
    if (b.resetsAt === null) return -1;
    return Date.parse(a.resetsAt) - Date.parse(b.resetsAt);
  });
  for (const reading of byReset) {
    const cycle = cycles.at(-1);
    const anchor = cycle?.[0];
    if (cycle !== undefined && anchor !== undefined && resetDistance(anchor, reading) <= RESET_TOLERANCE_MS) {
      cycle.push(reading);
    } else cycles.push([reading]);
  }
  return cycles.flatMap((cycle) => (options.splitDrops ? splitCycle(cycle, options) : [cycle.sort(newestReading)]));
}
