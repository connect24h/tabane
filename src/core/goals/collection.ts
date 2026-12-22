import type { LedgerMonth } from '../ledger/schema.ts';

/** The last known collection and its freshness for one environment. */
export interface CollectionHealth {
  readonly env: string;
  readonly lastCollectedAt: string;
  readonly collectorVersion?: string;
  readonly stale: boolean;
  readonly source: 'heartbeat' | 'updatedAt';
}

/** Prefers the newest heartbeat per environment, using legacy updates only without a heartbeat. */
export function collectionHealth(
  months: readonly LedgerMonth[],
  now: Date,
  staleHours: number,
): readonly CollectionHealth[] {
  const latest = new Map<
    string,
    {
      stamp: string;
      time: number;
      source: CollectionHealth['source'];
      collectorVersion: LedgerMonth['collectorVersion'];
    }
  >();
  for (const month of months) {
    const stamp = month.lastCollectedAt ?? month.updatedAt;
    const source = month.lastCollectedAt === undefined ? 'updatedAt' : 'heartbeat';
    const time = Date.parse(stamp);
    const previous = latest.get(month.env);
    if (previous === undefined || (source === previous.source ? time > previous.time : source === 'heartbeat')) {
      latest.set(month.env, { stamp, time, source, collectorVersion: month.collectorVersion });
    }
  }

  const nowMs = now.getTime();
  return [...latest]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([env, { stamp, time, source, collectorVersion }]) => ({
      env,
      lastCollectedAt: time > nowMs ? now.toISOString() : stamp,
      ...(collectorVersion === undefined ? {} : { collectorVersion }),
      stale: Math.max(0, nowMs - time) > staleHours * 60 * 60 * 1000,
      source,
    }));
}
