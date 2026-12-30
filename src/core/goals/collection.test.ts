import { describe, expect, it } from 'vitest';
import { withCollectionHeartbeat } from '../ledger/merge.ts';
import type { LedgerMonth } from '../ledger/schema.ts';
import { collectionHealth } from './collection.ts';

const now = new Date('2026-12-05T16:00:00Z');
const month: LedgerMonth = {
  version: 1,
  env: 'lab',
  month: '2026-12',
  updatedAt: '2026-12-04T14:00:00Z',
  days: {},
  limits: {},
};

describe('collectionHealth', () => {
  it('selects the newest legacy update and keeps an environment fresh at the threshold', () => {
    const older = { ...month, month: '2026-11', updatedAt: '2026-12-04T22:59:59+09:00' };
    expect(collectionHealth([month, older], now, 26)).toEqual([
      { env: 'lab', lastCollectedAt: month.updatedAt, stale: false, source: 'updatedAt' },
    ]);
  });

  it('selects the newest heartbeat over legacy updates and marks it stale just past the threshold', () => {
    const older = { ...month, month: '2026-10', lastCollectedAt: '2026-12-03T00:00:00Z' };
    const lastCollectedAt = '2026-12-04T13:59:59.999Z';
    const newer = { ...month, month: '2026-11', lastCollectedAt };
    expect(collectionHealth([newer, older, month], now, 26)).toEqual([
      { env: 'lab', lastCollectedAt, stale: true, source: 'heartbeat' },
    ]);
  });

  it('marks collection stale 26 hours and a millisecond after a clock rollback is recorded', () => {
    const future = '2026-12-15T12:00:00Z';
    const current = { ...month, updatedAt: future, lastCollectedAt: future };
    const collectedAt = new Date('2026-12-03T12:00:00Z');
    const plan = withCollectionHeartbeat(
      { months: { [month.month]: current }, changed: [] },
      { env: month.env, now: collectedAt, timeZone: 'UTC' },
      true,
    );
    const months = Object.values(plan.months);
    expect(collectionHealth(months, new Date('2026-12-04T14:00:00Z'), 26)[0]?.stale).toBe(false);
    expect(collectionHealth(months, new Date('2026-12-04T14:00:00.001Z'), 26)).toEqual([
      { env: month.env, lastCollectedAt: collectedAt.toISOString(), stale: true, source: 'heartbeat' },
    ]);
  });

  it('treats future timestamps as now and sorts by environment', () => {
    const future = '2026-12-05T16:00:00.001Z';
    expect(
      collectionHealth(
        [
          { ...month, lastCollectedAt: future },
          { ...month, env: 'desktop', updatedAt: future },
        ],
        now,
        26,
      ),
    ).toEqual([
      { env: 'desktop', lastCollectedAt: now.toISOString(), stale: false, source: 'updatedAt' },
      { env: 'lab', lastCollectedAt: now.toISOString(), stale: false, source: 'heartbeat' },
    ]);
  });
});
