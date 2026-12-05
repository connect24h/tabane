import { describe, expect, it } from 'vitest';
import type { LedgerMonth, LimitObservation } from '../ledger/schema.ts';
import { accountWindows, ACCOUNT_STALE_MS } from './accounts.ts';

const now = new Date('2026-12-04T12:00:00Z');
const reset = '2026-12-07T00:00:00Z';
function month(env: string, observations: readonly Partial<LimitObservation>[], source = 'claude'): LedgerMonth {
  return {
    version: 1,
    env,
    month: '2026-12',
    updatedAt: now.toISOString(),
    days: {},
    limits: {
      '2026-12-04': {
        [source]: observations.map((obs) => ({
          name: '7d',
          usedPercent: 40,
          resetsAt: reset,
          observedAt: '2026-12-04T11:00:00Z',
          ...obs,
        })),
      },
    },
  };
}

describe('accountWindows', () => {
  it('evaluates one environment and preserves its observing location', () => {
    expect(accountWindows([month('laptop', [{}])], now, 90)).toMatchObject([
      {
        source: 'claude',
        window: '7d',
        usedPercent: 40,
        account: 1,
        accounts: 1,
        envs: ['laptop'],
        observingEnv: 'laptop',
        stale: false,
        level: 'ok',
      },
    ]);
  });
  it('uses the latest observation per env across months and orders account envs newest first', () => {
    const old = { ...month('laptop', [{ usedPercent: 10, observedAt: '2026-11-30T00:00:00Z' }]), month: '2026-11' };
    const result = accountWindows(
      [
        old,
        month('laptop', [{ usedPercent: 60, observedAt: '2026-12-04T11:50:00Z' }]),
        month('desktop', [{ usedPercent: 55 }]),
        month('server', [{ usedPercent: 59, observedAt: '2026-12-04T11:30:00Z' }]),
      ],
      now,
      90,
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ usedPercent: 60, observingEnv: 'laptop', envs: ['laptop', 'server', 'desktop'] });
  });
  it.each([1, 300])('groups reset jitter of %s seconds', (seconds) => {
    const jittered = new Date(Date.parse(reset) + seconds * 1000).toISOString();
    expect(accountWindows([month('one', [{}]), month('two', [{ resetsAt: jittered }])], now, 90)).toHaveLength(1);
  });
  it('splits different accounts and numbers the newest group first', () => {
    const result = accountWindows(
      [
        month('one', [{}]),
        month('two', [{ resetsAt: '2026-12-07T00:10:00Z', observedAt: '2026-12-04T11:30:00Z', usedPercent: 95 }]),
      ],
      now,
      90,
    );
    expect(result.map((entry) => [entry.account, entry.accounts, entry.observingEnv, entry.level])).toEqual([
      [1, 2, 'two', 'warning'],
      [2, 2, 'one', 'ok'],
    ]);
  });
  it('does not group different sources or windows, or observations without resets', () => {
    const result = accountWindows(
      [
        month('one', [{ resetsAt: null }]),
        month('two', [{ resetsAt: null }]),
        month('three', [{}], 'codex'),
        month('four', [{ name: '5h' }]),
      ],
      now,
      90,
    );
    expect(result).toHaveLength(4);
  });
  it('excludes reset observations while an active account exists', () => {
    const result = accountWindows(
      [month('old', [{ resetsAt: '2026-12-04T10:00:00Z', usedPercent: 99 }]), month('new', [{}])],
      now,
      90,
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.envs).toEqual(['new']);
  });
  it('returns one reset entry when only expired observations remain', () => {
    const result = accountWindows(
      [month('old', [{ resetsAt: '2026-12-04T10:00:00Z' }]), month('older', [{ resetsAt: '2026-12-03T10:00:00Z' }])],
      now,
      90,
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ level: 'reset', usedPercent: 0 });
  });
  it('shows one unknown entry only when every env lacks a value', () => {
    expect(
      accountWindows([month('one', [{ usedPercent: null }]), month('two', [{ usedPercent: null }])], now, 90),
    ).toMatchObject([{ usedPercent: null }]);
    const valued = accountWindows(
      [month('one', [{ usedPercent: null, observedAt: '2026-12-04T11:59:00Z' }]), month('two', [{ usedPercent: 30 }])],
      now,
      90,
    );
    expect(valued).toHaveLength(1);
    expect(valued[0]).toMatchObject({ observingEnv: 'two', usedPercent: 30 });
  });
  it('normalizes Japanese legacy window names', () => {
    expect(
      accountWindows(
        [
          month('one', [{ name: '週' }]),
          month('two', [{ name: '7d' }]),
          month('one', [{ name: '5時間', resetsAt: null }], 'codex'),
        ],
        now,
        90,
      ).map((entry) => entry.window),
    ).toEqual(['7d', '5h']);
  });
  it('marks readings older than six hours stale without changing reset states', () => {
    const atBoundary = new Date(now.getTime() - ACCOUNT_STALE_MS).toISOString();
    expect(accountWindows([month('one', [{ observedAt: atBoundary }])], now, 90)[0]?.stale).toBe(false);
    const older = new Date(Date.parse(atBoundary) - 1).toISOString();
    expect(accountWindows([month('one', [{ observedAt: older }])], now, 90)[0]).toMatchObject({
      level: 'stale',
      stale: true,
    });
  });
  it('keeps the maximum per weekly cycle, tolerates jitter and limits history to 12 cycles', () => {
    const observations = Array.from({ length: 14 }, (_, i) => ({
      resetsAt: new Date(now.getTime() - (12 - i) * 7 * 86400000).toISOString(),
      observedAt: new Date(now.getTime() - (13 - i) * 7 * 86400000).toISOString(),
      usedPercent: i + 10,
    }));
    const current = {
      usedPercent: 20,
      observedAt: '2026-12-04T11:59:00Z',
      resetsAt: observations.at(-1)?.resetsAt ?? reset,
    };
    const data = month('one', [...observations, current]);
    const result = accountWindows(
      [
        data,
        month('two', [
          {
            ...current,
            resetsAt: new Date(Date.parse(current.resetsAt) + 1000).toISOString(),
            observedAt: '2026-12-04T11:58:00Z',
            usedPercent: 80,
          },
        ]),
      ],
      now,
      90,
    );
    expect(result[0]?.history).toHaveLength(12);
    expect(result[0]?.history.at(-1)).toMatchObject({ usedPercent: 80, inProgress: true });
  });
  it('ignores future observations and returns no accounts for empty ledgers', () => {
    expect(accountWindows([], now, 90)).toEqual([]);
    expect(accountWindows([month('one', [{ observedAt: '2026-12-05T00:00:00Z' }])], now, 90)).toEqual([]);
  });
});
