import { describe, expect, it } from 'vitest';
import { mergeLedger } from '../ledger/merge.ts';
import type { LedgerMonth, LimitObservation } from '../ledger/schema.ts';
import type { LimitWindow } from '../usage.ts';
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
  it('ignores never-used third-party buckets recorded by older collectors', () => {
    const unused = { usedPercent: 0, resetsAt: null, account: 'profile-a' };
    const windows = accountWindows(
      [
        month(
          'node-a',
          [
            { account: 'profile-a' },
            { ...unused, name: '3p-7d' },
            { ...unused, name: '3p-5h' },
            { ...unused, name: '5h' },
            { name: '3p-5h', usedPercent: 3, resetsAt: null, account: 'profile-a' },
          ],
          'agy',
        ),
      ],
      now,
      90,
    );
    expect(windows.map(({ window, usedPercent }) => [window, usedPercent])).toEqual([
      ['3p-5h', 3],
      ['5h', 0],
      ['7d', 40],
    ]);
  });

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
      observedAt: new Date(now.getTime() - (13 - i) * 7 * 86400000 - 3600000).toISOString(),
      usedPercent: Math.min(20, i + 10),
    }));
    const current = {
      usedPercent: 80,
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
            usedPercent: 20,
          },
        ]),
      ],
      now,
      90,
    );
    expect(result[0]?.history).toHaveLength(12);
    expect(result[0]?.history.at(-1)).toMatchObject({ usedPercent: 80, inProgress: true });
  });
  it('replaces the live Antigravity weekly cycle after an early reset and keeps both cycles in history', () => {
    const oldReset = '2026-12-08T00:00:00Z';
    const newReset = '2026-12-12T00:00:00Z';
    const laptop = month(
      'laptop',
      [
        { usedPercent: 58.2, resetsAt: oldReset, observedAt: '2026-12-04T10:00:00Z' },
        { usedPercent: 5.7, resetsAt: newReset },
      ],
      'agy',
    );
    const current = {
      source: 'agy',
      window: '7d',
      envs: ['laptop'],
      usedPercent: 5.7,
      resetsAt: newReset,
      history: [
        { usedPercent: 58.2, resetsAt: oldReset },
        { usedPercent: 5.7, resetsAt: newReset },
      ],
    };
    expect(accountWindows([laptop], now, 90)).toMatchObject([{ ...current, accounts: 1 }]);

    const desktop = month(
      'desktop',
      [{ usedPercent: 70, resetsAt: oldReset, observedAt: '2026-12-04T10:30:00Z' }],
      'agy',
    );
    expect(accountWindows([laptop, desktop], now, 90)).toMatchObject([
      { ...current, accounts: 2 },
      { envs: ['desktop'], usedPercent: 70, accounts: 2, history: [{ usedPercent: 70, resetsAt: oldReset }] },
    ]);
  });

  it.each(['claude', 'codex'])('keeps same-env %s accounts with distinct resets or a usage drop', (source) => {
    const result = accountWindows(
      [
        month(
          'one',
          [
            { usedPercent: 64, observedAt: '2026-12-04T09:55:00Z' },
            { usedPercent: 10, observedAt: '2026-12-04T11:45:00Z' },
            { usedPercent: 12, observedAt: '2026-12-04T11:50:00Z' },
            { usedPercent: 20, observedAt: '2026-12-04T11:55:00Z', resetsAt: '2026-12-07T00:06:00Z' },
          ],
          source,
        ),
      ],
      now,
      90,
    );
    expect(result.map(({ usedPercent, accounts, envs }) => [usedPercent, accounts, envs])).toEqual([
      [20, 3, ['one']],
      [12, 3, ['one']],
      [64, 3, ['one']],
    ]);
    expect(result.map(({ history }) => history.map(({ usedPercent }) => usedPercent))).toEqual([[20], [12], [64]]);
  });

  it.each(['10:55', '11:00'])('attributes active tracks to their own envs with overlapping resets (%s)', (time) => {
    const result = accountWindows(
      [
        month('env-a', [{ usedPercent: 6, observedAt: '2026-12-03T11:00:00Z' }, { usedPercent: 10 }]),
        month('env-b', [{ usedPercent: 64, observedAt: `2026-12-04T${time}:00Z` }]),
      ],
      now,
      90,
    );
    expect(result).toMatchObject([
      { usedPercent: 10, envs: ['env-a'], history: [{ usedPercent: 10 }] },
      { usedPercent: 64, envs: ['env-b'], history: [{ usedPercent: 64 }] },
    ]);
  });

  it('compares drops against the maximum of earlier observations within the reset cycle', () => {
    const result = accountWindows(
      [
        month('one', [
          { usedPercent: 64, observedAt: '2026-12-04T10:00:00Z' },
          { usedPercent: 59, observedAt: '2026-12-04T11:00:00Z' },
          { usedPercent: 58, observedAt: '2026-12-04T11:30:00Z' },
        ]),
      ],
      now,
      90,
    );
    expect(result.map(({ usedPercent, history }) => [usedPercent, history[0]?.usedPercent])).toEqual([
      [58, 58],
      [59, 64],
    ]);
  });

  it('does not add a second history bar when reset jitter straddles the current instant', () => {
    const result = accountWindows(
      [
        month('env-a', [
          { usedPercent: 9, observedAt: '2026-12-04T10:30:00Z', resetsAt: '2026-12-04T12:00:00Z' },
          { usedPercent: 10, resetsAt: '2026-12-04T12:03:00Z' },
        ]),
      ],
      now,
      90,
    );
    expect(result).toMatchObject([{ history: [{ usedPercent: 10, inProgress: true }] }]);
  });

  it('matches labels across envs and filters weekly history by label', () => {
    const result = accountWindows(
      [
        month('one', [
          { account: 'alpha', usedPercent: 24 },
          { account: 'beta', usedPercent: 92 },
          { usedPercent: 40 },
        ]),
        month('two', [
          { account: 'alpha', usedPercent: 55, observedAt: '2026-12-04T11:10:00Z' },
          { account: 'alpha', usedPercent: 75, resetsAt: '2026-11-30T00:00:00Z', observedAt: '2026-11-29T23:00:00Z' },
        ]),
      ],
      now,
      90,
    );
    expect(result).toHaveLength(3);
    expect(result.find(({ accountLabel }) => accountLabel === 'alpha')).toMatchObject({
      envs: ['two', 'one'],
      usedPercent: 55,
      history: [
        { usedPercent: 75, inProgress: false },
        { usedPercent: 55, inProgress: true },
      ],
    });
    expect(result.find(({ accountLabel }) => accountLabel === 'beta')?.history).toMatchObject([{ usedPercent: 92 }]);
    expect(result.find(({ accountLabel }) => accountLabel === undefined)?.history).toMatchObject([{ usedPercent: 40 }]);
  });

  it('reports current usage and both weekly cycles after a same-day reset for a named account', () => {
    const collect = (
      existing: Readonly<Record<string, LedgerMonth>>,
      reading: LimitWindow & { readonly observedAt: string },
    ) =>
      mergeLedger({
        existing,
        env: 'one',
        counted: {},
        limits: new Map([['claude', { observedAt: reading.observedAt, notes: [], windows: [reading] }]]),
        now: new Date(reading.observedAt),
        timeZone: 'UTC',
      }).months;
    const oldReset = '2026-12-04T10:00:00Z';
    const newReset = '2026-12-11T10:00:00Z';
    const beforeReset = {
      name: '7d',
      account: 'alpha',
      usedPercent: 80,
      resetsAt: oldReset,
      observedAt: '2026-12-04T09:00:00Z',
    };
    const first = collect({}, beforeReset);
    const collected = collect(first, {
      ...beforeReset,
      usedPercent: 5,
      resetsAt: newReset,
      observedAt: '2026-12-04T11:30:00Z',
    });
    const jittered = month('two', [{ account: 'alpha', usedPercent: 4, resetsAt: '2026-12-11T10:03:00Z' }]);

    expect(accountWindows([...Object.values(collected), jittered], now, 90)).toMatchObject([
      {
        accountLabel: 'alpha',
        usedPercent: 5,
        resetsAt: newReset,
        history: [
          { usedPercent: 80, resetsAt: oldReset, inProgress: false },
          { usedPercent: 5, resetsAt: newReset, inProgress: true },
        ],
      },
    ]);
  });

  it('takes the largest current-cycle usage from per-env latest readings for a named account', () => {
    const account = 'account-a';
    const observedAt = '2026-12-04T11:30:00Z';
    const result = accountWindows(
      [
        month('env-a', [{ account, usedPercent: 15, observedAt }]),
        month('env-b', [
          { account, usedPercent: 99, observedAt: '2026-12-04T09:00:00Z' },
          { account, usedPercent: 72, resetsAt: '2026-12-07T00:05:00Z' },
        ]),
        month('env-c', [{ account, usedPercent: 91, resetsAt: '2026-12-06T00:00:00Z' }]),
        month('env-d', [{ account, usedPercent: 98, resetsAt: '2026-12-04T12:00:00Z', observedAt: now.toISOString() }]),
      ],
      now,
      90,
    );
    expect(result).toMatchObject([
      {
        accountLabel: account,
        usedPercent: 72,
        observedAt,
        resetsAt: reset,
        observingEnv: 'env-a',
        stale: false,
      },
    ]);
    expect(result[0]?.envs).toHaveLength(4);
    expect(result[0]?.history).toContainEqual({ resetsAt: reset, usedPercent: 72, inProgress: true });
  });

  it('reports the latest named cycle as reset with no usage when all readings expired', () => {
    const account = 'account-a';
    const resetsAt = now.toISOString();
    expect(
      accountWindows(
        [
          month('env-a', [{ account, resetsAt, usedPercent: 25, observedAt: '2026-12-04T11:30:00Z' }]),
          month('env-b', [{ account, resetsAt, usedPercent: 62 }]),
        ],
        now,
        90,
      ),
    ).toMatchObject([{ level: 'reset', usedPercent: 0, observingEnv: 'env-a' }]);
  });

  describe('an expired quota-hit window without a known length', () => {
    const account = 'account-a';
    const hit = { account, name: 'quota', usedPercent: 100, resetsAt: '2026-12-03T10:00:00Z' };
    const expired = { ...hit, observedAt: '2026-12-03T09:00:00Z' };
    const names = (...months: LedgerMonth[]) => accountWindows(months, now, 90).map((entry) => entry.window);

    it('is hidden once the same account has a newer live timed window', () => {
      expect(names(month('env-a', [{ account }], 'agy'), month('env-b', [expired], 'agy'))).toEqual(['7d']);
    });

    it('stays while it is the only information about that account', () => {
      expect(names(month('env-b', [expired], 'agy'))).toEqual(['quota']);
      expect(names(month('env-a', [{ account: 'other' }], 'agy'), month('env-b', [expired], 'agy'))).toEqual([
        '7d',
        'quota',
      ]);
      expect(names(month('env-a', [{ account }], 'claude'), month('env-b', [expired], 'agy'))).toContain('quota');
      expect(names(month('env-a', [{}], 'agy'), month('env-b', [expired], 'agy'))).toContain('quota');
    });

    it('stays when the timed window is older or has also expired', () => {
      const older = { account, observedAt: '2026-12-03T08:00:00Z' };
      const alsoExpired = { account, resetsAt: '2026-12-04T11:30:00Z' };
      expect(names(month('env-a', [older], 'agy'), month('env-b', [expired], 'agy'))).toContain('quota');
      expect(names(month('env-a', [alsoExpired], 'agy'), month('env-b', [expired], 'agy'))).toContain('quota');
    });

    it('stays while the quota hit is still active', () => {
      const active = { ...hit, resetsAt: '2026-12-04T13:00:00Z', observedAt: '2026-12-04T10:00:00Z' };
      expect(names(month('env-a', [{ account }], 'agy'), month('env-b', [active], 'agy'))).toContain('quota');
    });

    it('does not count toward the number of accounts', () => {
      const other = { ...expired, account: 'account-b' };
      const result = accountWindows(
        [month('env-a', [{ account }], 'agy'), month('env-b', [expired], 'agy'), month('env-c', [other], 'agy')],
        now,
        90,
      );
      expect(result.filter((entry) => entry.window === 'quota')).toMatchObject([
        { accountLabel: 'account-b', account: 1, accounts: 1 },
      ]);
    });
  });

  it('keeps the newest named reading as-is when its reset is unknown', () => {
    const account = 'account-a';
    expect(
      accountWindows(
        [
          month('env-a', [{ account, usedPercent: 10, resetsAt: null, observedAt: now.toISOString() }]),
          month('env-b', [{ account, usedPercent: 70 }]),
        ],
        now,
        90,
      ),
    ).toMatchObject([{ resetsAt: null, usedPercent: 10, observingEnv: 'env-a' }]);
  });

  it('uses each env’s last non-null weekly reading and removes superseded zero cycles before the history limit', () => {
    const account = 'account-a';
    const pastReset = '2026-11-28T12:00:00Z';
    const zeroReset = '2026-12-01T12:00:00Z';
    const currentReset = '2026-12-11T12:00:00Z';
    const sliding = Array.from({ length: 14 }, (_, i) => ({
      account,
      usedPercent: 0,
      resetsAt: new Date(Date.parse('2026-12-08T00:00:00Z') + i * 3600000).toISOString(),
      observedAt: new Date(Date.parse('2026-12-03T00:00:00Z') + i * 3600000).toISOString(),
    }));
    const result = accountWindows(
      [
        month(
          'env-a',
          [
            { account, resetsAt: pastReset, usedPercent: 98, observedAt: '2026-11-26T00:00:00Z' },
            { account, resetsAt: pastReset, usedPercent: 50, observedAt: '2026-11-27T00:00:00Z' },
            { account, resetsAt: pastReset, usedPercent: null, observedAt: '2026-11-28T00:00:00Z' },
            { account, resetsAt: zeroReset, usedPercent: 0, observedAt: '2026-12-01T11:00:00Z' },
            ...sliding,
            { account, resetsAt: '2026-12-12T12:00:00Z', usedPercent: 0, observedAt: '2026-12-04T10:00:00Z' },
            { account, resetsAt: currentReset, usedPercent: 0, observedAt: now.toISOString() },
          ],
          'agy',
        ),
        month('env-b', [{ account, resetsAt: pastReset, usedPercent: 60, observedAt: '2026-11-27T00:00:00Z' }], 'agy'),
      ],
      now,
      90,
    );
    expect(result).toMatchObject([
      {
        usedPercent: 0,
        resetsAt: currentReset,
        history: [
          { resetsAt: pastReset, usedPercent: 60 },
          { resetsAt: zeroReset, usedPercent: 0 },
          { resetsAt: currentReset, usedPercent: 0 },
          { resetsAt: '2026-12-12T12:00:00Z', usedPercent: 0 },
        ],
      },
    ]);
  });

  it('ignores future observations and returns no accounts for empty ledgers', () => {
    expect(accountWindows([], now, 90)).toEqual([]);
    expect(accountWindows([month('one', [{ observedAt: '2026-12-05T00:00:00Z' }])], now, 90)).toEqual([]);
  });

  it('suggests an alias only when a unique named account supports the unlabelled usage', () => {
    const named = [
      { account: 'primary', observedAt: '2026-12-04T10:40:00Z', usedPercent: 37 },
      { account: 'primary', observedAt: '2026-12-04T11:20:00Z', usedPercent: 45 },
    ];
    const anonymous = month('workstation', [{}, { usedPercent: 80, observedAt: '2026-12-04T10:50:00Z' }]);
    const result = accountWindows([month('server', named), anonymous], now, 90);
    expect(result).toHaveLength(3);
    const matching = result.find(({ usedPercent }) => usedPercent === 40);
    expect(matching?.accountCandidate).toBe('primary');
    expect(matching?.accountLabel).toBeUndefined();
    expect(result.find(({ usedPercent }) => usedPercent === 80)?.accountCandidate).toBeUndefined();

    const ambiguous = accountWindows(
      [month('server', [...named, ...named.map((reading) => ({ ...reading, account: 'secondary' }))]), anonymous],
      now,
      90,
    );
    expect(ambiguous.find(({ usedPercent }) => usedPercent === 40)?.accountCandidate).toBeUndefined();
  });
});
