import { describe, expect, it } from 'vitest';
import { accountWindows } from '../goals/accounts.ts';
import type { LimitSnapshot, LimitWindow, UsageEvent } from '../usage.ts';
import { aggregateDays, aggregateSources } from './aggregate.ts';
import { mergeLedger, recountStart, type MergeInput } from './merge.ts';
import { MAX_LIMIT_WINDOWS, ledgerMonthSchema, type LedgerDays, type LedgerMonth, type ModelDay } from './schema.ts';
import { serializeMonth } from './serialize.ts';
import { storableModelName } from '../rules.ts';

const TZ = 'Asia/Tokyo';
const NOW = new Date('2026-12-03T14:00:00Z'); // 23:00 in Tokyo

const event = (at: string, model: string, input: number, costUsd: number | null = null): UsageEvent => ({
  at: new Date(at),
  model,
  tokens: { input, cachedInput: 0, cacheWrite: 0, output: input * 2 },
  costUsd,
});

const usage = (input: number, events = 1): ModelDay => ({
  input,
  cachedInput: 0,
  cacheWrite: 0,
  output: input * 2,
  events,
  costUsd: null,
});

function merge(overrides: Partial<MergeInput>): ReturnType<typeof mergeLedger> {
  return mergeLedger({
    existing: {},
    env: 'laptop',
    counted: {},
    limits: new Map(),
    now: NOW,
    timeZone: TZ,
    ...overrides,
  });
}

describe('recountStart', () => {
  it('is the first of the last 14 days, counted in the zone', () => {
    expect(recountStart(NOW, TZ)).toBe('2026-11-20');
    expect(recountStart(NOW, 'America/Los_Angeles')).toBe('2026-11-20');
    expect(recountStart(new Date('2026-12-03T16:00:00Z'), TZ)).toBe('2026-11-21');
  });
});

it('replaces recounted workspace usage for one source and preserves older workspace totals', () => {
  const recent = '2026-12-03';
  const older = '2026-12-01';
  const workspaces = { [recent]: { Before: { claude: 8, codex: 2 } }, [older]: { Before: { claude: 5 } } };
  const initial = merge({ workspaces });
  const recounted = merge({
    existing: initial.months,
    now: new Date('2026-12-15T00:00:00Z'),
    workspaces: { [recent]: { After: { claude: 10 } }, [older]: { After: { claude: 7, codex: 3 } } },
  });
  expect(recounted.months['2026-12']?.workspaces).toEqual({
    [recent]: { Before: { codex: 2 }, After: { claude: 10 } },
    [older]: { Before: { claude: 5 }, After: { codex: 3 } },
  });
});

it('keeps the entire workspace breakdown when a source recount is smaller', () => {
  const day = '2026-12-03';
  const initial = merge({ workspaces: { [day]: { First: { claude: 90 }, Second: { claude: 10, codex: 5 } } } });
  const result = merge({
    existing: initial.months,
    workspaces: { [day]: { Renamed: { claude: 10, codex: 5 } } },
  });
  expect(result.months['2026-12']?.workspaces?.[day]).toEqual({
    First: { claude: 90 },
    Second: { claude: 10 },
    Renamed: { codex: 5 },
  });
});

describe('aggregateDays', () => {
  it('sums per day in the zone, source and model, counting events and known costs', () => {
    const days = aggregateDays(
      new Map([
        [
          'claude',
          [
            event('2026-12-02T14:59:00Z', 'opus', 10, 0.5), // 23:59 Dec 2 in Tokyo
            event('2026-12-02T15:00:00Z', 'opus', 20, 0.25), // 00:00 Dec 3
            event('2026-12-02T16:00:00Z', 'opus', 30, null),
          ],
        ],
        ['codex', [event('2026-12-03T01:00:00Z', 'gpt', 5)]],
      ]),
      TZ,
    );
    expect(days['2026-12-02']?.claude?.opus).toEqual({ ...usage(10), costUsd: 0.5 });
    expect(days['2026-12-03']?.claude?.opus).toEqual({ ...usage(50, 2), costUsd: 0.25 });
    expect(days['2026-12-03']?.codex?.gpt).toEqual(usage(5));
  });

  it('produces a valid month at the model limit and rejects additional models', () => {
    const events = Array.from({ length: 501 }, (_, i) => event(NOW.toISOString(), `m-${i}`, 1));
    const counted = aggregateDays(new Map([['codex', events.slice(0, 500)]]), TZ);
    const { months } = merge({ counted });
    expect(ledgerMonthSchema.parse(months['2026-12'])).toEqual(months['2026-12']);
    expect(Object.keys(months['2026-12']!.days['2026-12-03']!.codex!)).toHaveLength(500);
    expect(() => aggregateDays(new Map([['codex', events]]), TZ)).toThrow(
      expect.objectContaining({ code: 'SOURCE_INVALID' }),
    );
  });

  it('counts the other sources when one source exceeds the model limit', () => {
    const tooMany = Array.from({ length: 501 }, (_, i) => event(NOW.toISOString(), `m-${i}`, 1));
    const eventsBySource = new Map([
      ['claude', [event('2026-12-02T14:59:00Z', 'opus', 10), event(NOW.toISOString(), 'opus', 20)]],
      // One valid day does not rescue the source: a partial recount must not replace its history.
      ['plugin', [event('2026-12-02T14:59:00Z', 'm-0', 3), ...tooMany]],
      ['codex', [event(NOW.toISOString(), 'gpt', 5)]],
    ]);
    const { days, rejected } = aggregateSources(eventsBySource, TZ);
    expect(days).toEqual({
      '2026-12-02': { claude: { opus: usage(10) } },
      '2026-12-03': { claude: { opus: usage(20) }, codex: { gpt: usage(5) } },
    });
    expect([...rejected]).toEqual([['plugin', expect.stringContaining('too many models')]]);
    eventsBySource.delete('plugin');
    expect(days).toEqual(aggregateDays(eventsBySource, TZ));
  });

  it('rejects a daily total that overflows the ledger token count', () => {
    const base = event(NOW.toISOString(), 'm', 0);
    const events = [
      { ...base, tokens: { ...base.tokens, input: Number.MAX_SAFE_INTEGER } },
      { ...base, tokens: { ...base.tokens, input: 1 } },
    ];
    expect(() => aggregateDays(new Map([['codex', events]]), TZ)).toThrow(
      expect.objectContaining({ code: 'SOURCE_INVALID' }),
    );
  });

  it('rejects an event whose local day has a five-digit year', () => {
    const events = [event('9999-12-31T15:00:00Z', 'm', 1)];
    expect(() => aggregateDays(new Map([['codex', events]]), TZ)).toThrow(
      expect.objectContaining({ code: 'SOURCE_INVALID' }),
    );
  });
});

describe('model names in the ledger', () => {
  it.each(['claude-opus-5-5', 'gpt-6.1-sol', 'openai/gpt-4.1', 'anthropic/claude-3.5-sonnet:beta'])(
    'keeps %s',
    (name) => {
      expect(storableModelName(name)).toBe(name);
    },
  );

  it.each([
    '/home/someone/models/x.gguf',
    'someone@example.invalid',
    'C:\\models\\x',
    ' leading-space',
    'a/b/c',
    '<img>',
  ])('replaces %s with unknown', (name) => {
    expect(storableModelName(name)).toBe('unknown');
  });

  it('aggregates unsafe names under unknown', () => {
    const days = aggregateDays(new Map([['local', [event('2026-12-02T12:00:00Z', '/srv/models/x.gguf', 5)]]]), TZ);
    expect(Object.keys(days['2026-12-02']?.local ?? {})).toEqual(['unknown']);
  });
});

describe('aggregateDays with daily totals', () => {
  it('counts a record that stands for several responses by its count', () => {
    const days = aggregateDays(new Map([['openrouter', [{ ...event('2026-12-02T12:00:00Z', 'm', 1), count: 4 }]]]), TZ);
    expect(days['2026-12-02']?.openrouter?.m?.events).toBe(4);
  });
});

describe('mergeLedger', () => {
  it('splits the first run into month files', () => {
    const { months, changed } = merge({
      counted: { '2026-11-30': { claude: { opus: usage(1) } }, '2026-12-01': { claude: { opus: usage(2) } } },
    });
    expect(changed).toEqual(['2026-11', '2026-12']);
    expect(months['2026-11']).toMatchObject({ version: 1, env: 'laptop', month: '2026-11', timeZone: TZ });
    expect(months['2026-12']?.days['2026-12-01']).toEqual({ claude: { opus: usage(2) } });
  });

  const existing: Record<string, LedgerMonth> = {
    '2026-11': {
      version: 1,
      env: 'laptop',
      month: '2026-11',
      timeZone: TZ,
      updatedAt: '2026-11-30T00:00:00.000Z',
      days: {
        '2026-11-01': { claude: { opus: usage(100) } }, // outside the window
        '2026-11-25': { claude: { opus: usage(200) }, codex: { gpt: usage(7) } }, // inside
      },
      limits: {},
    },
  };

  it('replaces recounted sources inside the window and keeps older days', () => {
    const { months } = merge({
      existing,
      counted: { '2026-11-01': { claude: { opus: usage(1) } }, '2026-11-25': { claude: { opus: usage(201) } } },
    });
    expect(months['2026-11']?.days['2026-11-01']).toEqual({ claude: { opus: usage(100) } });
    expect(months['2026-11']?.days['2026-11-25']).toEqual({ claude: { opus: usage(201) }, codex: { gpt: usage(7) } });
  });

  it('keeps a smaller recount out and replaces all models on an equal-token recount', () => {
    const day = '2026-12-03';
    const initial = merge({ counted: { [day]: { claude: { opus: usage(30), sonnet: usage(3) } } } });
    const smaller = merge({ existing: initial.months, counted: { [day]: { claude: { sonnet: usage(3) } } } });
    expect(smaller.months['2026-12']?.days[day]).toEqual({ claude: { opus: usage(30), sonnet: usage(3) } });
    expect(smaller.changed).toEqual([]);
    const equal = merge({
      existing: initial.months,
      counted: { [day]: { claude: { renamed: { ...usage(0), cacheWrite: 99 } } } },
    });
    expect(equal.months['2026-12']?.days[day]).toEqual({ claude: { renamed: { ...usage(0), cacheWrite: 99 } } });
  });

  it('keeps the stored spend of a cost-only source when a recount finds less of it', () => {
    const day = '2026-12-03';
    const spend = (costUsd: number, events: number): ModelDay => ({ ...usage(0, events), costUsd });
    const dayOf = (result: ReturnType<typeof merge>) => result.months['2026-12']?.days[day];
    const initial = merge({ counted: { [day]: { billing: { api: spend(10, 2) } } } });

    const partial = merge({ existing: initial.months, counted: { [day]: { billing: { api: spend(3, 1) } } } });
    expect(dayOf(partial)).toEqual({ billing: { api: spend(10, 2) } });
    expect(partial.changed).toEqual([]);

    const grown = merge({ existing: initial.months, counted: { [day]: { billing: { api: spend(12, 3) } } } });
    expect(dayOf(grown)).toEqual({ billing: { api: spend(12, 3) } });

    const renamed = merge({ existing: initial.months, counted: { [day]: { billing: { other: spend(10, 2) } } } });
    expect(dayOf(renamed)).toEqual({ billing: { other: spend(10, 2) } });
  });

  it('still replaces models on an equal-token recount whose known spend is lower', () => {
    const day = '2026-12-03';
    const initial = merge({ counted: { [day]: { claude: { opus: { ...usage(5), costUsd: 10 } } } } });
    const recount = { [day]: { claude: { sonnet: { ...usage(5), costUsd: 3 } } } };
    const result = merge({ existing: initial.months, counted: recount });
    expect(result.months['2026-12']?.days[day]).toEqual(recount[day]);
  });

  it('distinguishes totals one token apart even above the safe integer range', () => {
    const day = '2026-12-03';
    const max = Number.MAX_SAFE_INTEGER;
    const counted = { [day]: { claude: { opus: { ...usage(0), cachedInput: max, output: 2 } } } };
    const workspaces = { [day]: { Large: { claude: max }, Small: { claude: 2 } } };
    const initial = merge({ counted, workspaces });
    const result = merge({
      existing: initial.months,
      counted: { [day]: { claude: { opus: { ...usage(0), cachedInput: max, output: 1 } } } },
      workspaces: { [day]: { Large: { claude: max }, Small: { claude: 1 } } },
    });
    expect(result.changed).toEqual([]);
    expect(result.months).toEqual(initial.months);
  });

  it('adds sources that had no value, even outside the window', () => {
    const { months } = merge({ existing, counted: { '2026-11-01': { grok: { 'grok-4': usage(3) } } } });
    expect(months['2026-11']?.days['2026-11-01']).toEqual({
      claude: { opus: usage(100) },
      grok: { 'grok-4': usage(3) },
    });
  });

  it('keeps a day inside the window that a source no longer reports (its logs were deleted)', () => {
    // Observed on a real machine: Claude Code session logs disappeared eight days later, while the
    // ledger still held that day. A recount that sees nothing must not erase it.
    const { months, changed } = merge({ existing, counted: { '2026-11-26': { claude: { opus: usage(9) } } } });
    expect(changed).toEqual(['2026-11']);
    expect(months['2026-11']?.days['2026-11-25']).toEqual({ claude: { opus: usage(200) }, codex: { gpt: usage(7) } });
  });

  it('does not modify its inputs', () => {
    const snapshot = serializeMonth(existing['2026-11']!);
    const counted: LedgerDays = { '2026-11-25': { claude: { opus: usage(2) } } };
    merge({ existing, counted });
    expect(serializeMonth(existing['2026-11']!)).toBe(snapshot);
    expect(counted).toEqual({ '2026-11-25': { claude: { opus: usage(2) } } });
  });

  it('reports no change and keeps updatedAt when nothing changed', () => {
    const first = merge({ counted: { '2026-12-01': { claude: { opus: usage(2) } } } });
    const second = merge({
      existing: first.months,
      counted: { '2026-12-01': { claude: { opus: usage(2) } } },
      now: new Date('2026-12-03T15:00:00Z'),
    });
    expect(second.changed).toEqual([]);
    expect(second.months['2026-12']?.updatedAt).toBe(NOW.toISOString());
  });

  it('stores limit observations on the day observed and keeps the newest', () => {
    const snapshot = (observedAt: string, used: number): LimitSnapshot => ({
      observedAt,
      notes: [],
      windows: [
        { name: '7d', usedPercent: used, resetsAt: '2026-12-07T00:00:00.000Z' },
        { name: '5h', usedPercent: null, resetsAt: null },
      ],
    });
    const first = merge({ limits: new Map([['claude', snapshot('2026-12-03T10:00:00.000Z', 40)]]) });
    expect(first.months['2026-12']?.limits['2026-12-03']?.claude).toEqual([
      { name: '7d', usedPercent: 40, resetsAt: '2026-12-07T00:00:00.000Z', observedAt: '2026-12-03T10:00:00.000Z' },
    ]);

    const older = merge({
      existing: first.months,
      limits: new Map([['claude', snapshot('2026-12-03T09:00:00.000Z', 10)]]),
    });
    expect(older.changed).toEqual([]);

    const newer = merge({
      existing: first.months,
      limits: new Map([['claude', snapshot('2026-12-03T12:00:00.000Z', 55)]]),
    });
    expect(newer.months['2026-12']?.limits['2026-12-03']?.claude?.[0]?.usedPercent).toBe(55);
  });

  const noon = new Date('2026-12-03T12:00:00Z');
  const future = new Date('2026-12-03T15:00:00Z');
  const namedLimits = (at: Date, usedPercent: number) => {
    const windows = [{ name: '5h', account: 'alpha', usedPercent, resetsAt: null }];
    return new Map([['claude', { observedAt: at.toISOString(), notes: [], windows }]]);
  };

  it('restores the warning for a named window after a clock rollback', () => {
    const stored = merge({ timeZone: 'UTC', now: future, limits: namedLimits(future, 10) });
    const corrected = merge({ timeZone: 'UTC', now: noon, existing: stored.months, limits: namedLimits(noon, 95) });
    expect(corrected.changed).toEqual(['2026-12']);
    expect(corrected.months['2026-12']?.limits['2026-12-03']?.claude).toMatchObject([
      { observedAt: noon.toISOString(), usedPercent: 95 },
    ]);
    expect(accountWindows(Object.values(corrected.months), noon, 90)).toMatchObject([
      { accountLabel: 'alpha', window: '5h', usedPercent: 95, level: 'warning' },
    ]);
  });

  it.each([future, new Date('2026-12-03T12:00:10.001Z'), new Date('2026-12-03T11:00:00Z')])(
    'keeps the noon reading when receiving %s',
    (at) => {
      const first = merge({ timeZone: 'UTC', now: noon, limits: namedLimits(noon, 95) });
      const result = merge({ timeZone: 'UTC', now: noon, existing: first.months, limits: namedLimits(at, 10) });
      expect(result.changed).toEqual([]);
    },
  );

  it.each([3, 10])('updates a stored window %i seconds after collection started', (seconds) => {
    const first = merge({ now: noon, limits: namedLimits(noon, 20) });
    const duringRun = new Date(noon.getTime() + seconds * 1000);
    const result = merge({ now: noon, existing: first.months, limits: namedLimits(duringRun, 50) });
    expect(result.months['2026-12']?.limits['2026-12-03']?.claude).toMatchObject([
      { observedAt: duringRun.toISOString(), usedPercent: 50 },
    ]);
  });

  it('keeps the newest usable reading when a snapshot also includes a future reading', () => {
    const earlier = new Date('2026-12-03T11:00:00Z');
    const stored = merge({ timeZone: 'UTC', now: noon, limits: namedLimits(earlier, 20) });
    const latest = { name: '5h', account: 'alpha', usedPercent: 95, resetsAt: null, observedAt: noon.toISOString() };
    const windows = [{ ...latest, usedPercent: 10, observedAt: future.toISOString() }, latest];
    const limits = new Map([['claude', { observedAt: null, notes: [], windows }]]);
    const result = merge({ timeZone: 'UTC', now: noon, existing: stored.months, limits });
    expect(result.months['2026-12']?.limits['2026-12-03']?.claude).toEqual([latest]);
  });

  it('preserves an unmatched weekly reading after a clock rollback', () => {
    const weekly = { name: '7d', account: 'alpha', usedPercent: 30, resetsAt: null, observedAt: future.toISOString() };
    const limits = new Map([['claude', { observedAt: null, notes: [], windows: [weekly] }]]);
    const stored = merge({ timeZone: 'UTC', now: future, limits });
    const result = merge({ timeZone: 'UTC', now: noon, existing: stored.months, limits: namedLimits(noon, 95) });
    expect(result.months['2026-12']?.limits['2026-12-03']?.claude).toContainEqual(weekly);
  });

  it('ignores snapshots without an observation time or known values', () => {
    const { changed } = merge({
      limits: new Map([
        ['claude', { observedAt: null, notes: [], windows: [{ name: '7d', usedPercent: 10, resetsAt: null }] }],
        [
          'codex',
          { observedAt: NOW.toISOString(), notes: [], windows: [{ name: '5h', usedPercent: null, resetsAt: null }] },
        ],
      ]),
    });
    expect(changed).toEqual([]);
  });

  it('uses each window timestamp for local day and month, falling back to the snapshot timestamp', () => {
    const result = merge({
      limits: new Map([
        [
          'codex',
          {
            observedAt: '2026-12-01T02:00:00Z',
            notes: [],
            windows: [
              { name: '7d', account: 'alpha', usedPercent: 21, resetsAt: null, observedAt: '2026-11-30T14:59:00Z' },
              { name: '7d', account: 'beta', usedPercent: 34, resetsAt: null },
              { name: '7d', account: 'gamma', usedPercent: 50, resetsAt: null, observedAt: '2026-02-31T00:00:00Z' },
            ],
          },
        ],
      ]),
    });
    expect(result.changed).toEqual(['2026-11', '2026-12']);
    expect(result.months['2026-11']?.limits['2026-11-30']?.codex).toMatchObject([{ account: 'alpha' }]);
    expect(result.months['2026-12']?.limits['2026-12-01']?.codex).toMatchObject([{ account: 'beta' }]);
  });

  it('merges only matching slots, tolerates reset jitter and protects newer observations', () => {
    const reset = '2026-12-07T00:00:00Z';
    const reading = (usedPercent: number, hour: string, overrides: Partial<LimitWindow> = {}): LimitWindow => ({
      name: '7d',
      resetsAt: reset,
      usedPercent,
      observedAt: `2026-12-03T${hour}:00Z`,
      ...overrides,
    });
    const initial = [
      reading(20, '08:00', { account: 'alpha', name: '週' }),
      reading(80, '08:00', { account: 'beta' }),
      reading(64, '08:00'),
      reading(10, '10:00'),
      reading(50, '09:00', { resetsAt: '2026-12-07T00:11:00Z' }),
      reading(30, '08:00', { resetsAt: null }),
    ];
    const limits = (windows: readonly LimitWindow[]) => new Map([['claude', { observedAt: null, windows, notes: [] }]]);
    const first = merge({ limits: limits(initial) });
    const result = merge({
      existing: first.months,
      limits: limits([
        reading(99, '07:00', { account: 'beta' }),
        reading(10, '11:00', { account: 'alpha' }),
        reading(15, '11:00', { resetsAt: '2026-12-07T00:05:00Z' }),
        reading(42, '11:00', { resetsAt: null }),
      ]),
    });
    const observations = result.months['2026-12']?.limits['2026-12-03']?.claude;
    expect(observations?.map(({ account, usedPercent, resetsAt }) => [account ?? '', usedPercent, resetsAt])).toEqual([
      ['', 42, null],
      ['', 64, reset],
      ['', 15, '2026-12-07T00:05:00Z'],
      ['', 50, '2026-12-07T00:11:00Z'],
      ['alpha', 10, reset],
      ['beta', 80, reset],
    ]);
    expect(merge({ existing: first.months, limits: limits(initial.toReversed()) }).changed).toEqual([]);
  });

  it('preserves both same-day weekly cycles for a named account and merges reset jitter', () => {
    const reading = (observedAt: string, usedPercent: number, resetsAt: string) =>
      new Map([
        ['claude', { observedAt, notes: [], windows: [{ name: '7d', account: 'alpha', usedPercent, resetsAt }] }],
      ]);
    const beforeReset = reading('2026-12-03T08:00:00Z', 80, '2026-12-03T09:00:00Z');
    const afterReset = reading('2026-12-03T10:00:00Z', 5, '2026-12-10T09:00:00Z');
    const jitter = reading('2026-12-03T11:00:00Z', 6, '2026-12-10T09:04:00Z');

    const first = merge({ limits: beforeReset });
    const second = merge({ existing: first.months, limits: afterReset });
    const result = merge({ existing: second.months, limits: jitter });

    expect(result.months['2026-12']?.limits['2026-12-03']?.claude).toMatchObject([
      { account: 'alpha', usedPercent: 80, resetsAt: '2026-12-03T09:00:00Z' },
      { account: 'alpha', usedPercent: 6, resetsAt: '2026-12-10T09:04:00Z' },
    ]);
    expect(merge({ existing: result.months, limits: afterReset }).changed).toEqual([]);
  });

  const agyWindows = Array.from({ length: 20 }, (_, i) => `profile-${i}`).flatMap((account) =>
    ['5h', '7d', '3p-5h', '3p-7d'].map((name) => ({
      account,
      name,
      usedPercent: 25,
      resetsAt: null,
      observedAt: '2026-12-03T10:00:00.000Z',
    })),
  );
  const agyLimits = (windows: readonly LimitWindow[]) => new Map([['agy', { observedAt: null, notes: [], windows }]]);

  it('round-trips all four simultaneous windows for each of 20 agy profiles', () => {
    const result = merge({ limits: agyLimits(agyWindows) });
    const month = ledgerMonthSchema.parse(JSON.parse(serializeMonth(result.months['2026-12']!)));
    const stored = month.limits['2026-12-03']?.agy;
    expect(stored).toHaveLength(80);
    expect(stored).toEqual(expect.arrayContaining(agyWindows));
  });

  it.each([
    ['13:00:00', '13:00:00'],
    ['14:00:03', '14:00:03'],
    ['14:00:11', '12:00:00'],
  ])('on overflow, a weekly reading at %s UTC leaves the %s cycle in the ledger', (time, expectedTime) => {
    const first = merge({ limits: agyLimits(agyWindows) });
    const weekly = { account: 'profile-0', name: '7d', resetsAt: '2026-12-10T12:00:00.000Z', usedPercent: 10 };
    const latest = { ...weekly, observedAt: `2026-12-03T${time}.000Z` };
    const older = { ...weekly, observedAt: '2026-12-03T12:00:00.000Z', resetsAt: '2026-12-03T12:00:00.000Z' };
    const result = merge({ existing: first.months, limits: agyLimits([latest, older]) });
    const stored = result.months['2026-12']?.limits['2026-12-03']?.agy;
    expect(stored).toHaveLength(80);
    const retained = expectedTime === '12:00:00' ? older : latest;
    const expected = agyWindows.map((window) =>
      window.account === weekly.account && window.name === weekly.name ? retained : window,
    );
    expect(stored).toEqual(expect.arrayContaining(expected));
  });

  it('reserves a separate named window even when its only reading is in the future', () => {
    const unique = { name: '5h', account: 'alpha', usedPercent: 10, resetsAt: null, observedAt: future.toISOString() };
    const weekly = {
      name: '7d',
      account: 'profile-0',
      usedPercent: 20,
      observedAt: noon.toISOString(),
      resetsAt: '2026-12-10T12:00:00.000Z',
    };
    const result = merge({ timeZone: 'UTC', now: noon, limits: agyLimits([...agyWindows.slice(1), weekly, unique]) });
    const stored = result.months['2026-12']?.limits['2026-12-03']?.agy;
    expect(stored).toHaveLength(MAX_LIMIT_WINDOWS);
    expect(stored).toContainEqual(unique);
    expect(stored).toContainEqual(weekly);
  });

  it('retains the newest windows up to the limit before sorting the stored slots', () => {
    const windows = Array.from({ length: MAX_LIMIT_WINDOWS + 3 }, (_, i): LimitWindow => ({
      name: '7d',
      resetsAt: null,
      usedPercent: 25,
      account: `slot-${String(MAX_LIMIT_WINDOWS + 2 - i).padStart(2, '0')}`,
      observedAt: new Date(Date.parse('2026-12-03T00:00:00Z') + i * 60_000).toISOString(),
    }));
    const result = merge({ limits: new Map([['claude', { observedAt: null, notes: [], windows }]]) });
    const stored = result.months['2026-12']?.limits['2026-12-03']?.claude ?? [];
    expect(stored).toHaveLength(MAX_LIMIT_WINDOWS);
    expect(stored.at(0)?.account).toBe('slot-00');
    expect(stored.at(-1)?.account).toBe(`slot-${MAX_LIMIT_WINDOWS - 1}`);
  });

  it('rejects a limit observation that would produce an invalid month', () => {
    expect(() =>
      merge({
        limits: new Map([
          [
            'codex',
            {
              observedAt: NOW.toISOString(),
              notes: [],
              windows: [{ name: '5h', usedPercent: 10, resetsAt: 'tomorrow' }],
            },
          ],
        ]),
      }),
    ).toThrow(expect.objectContaining({ code: 'SOURCE_INVALID' }));
  });
});

describe('serializeMonth and ledgerMonthSchema', () => {
  const month: LedgerMonth = {
    version: 1,
    env: 'laptop',
    month: '2026-12',
    updatedAt: NOW.toISOString(),
    days: { '2026-12-01': { codex: { gpt: usage(1) }, claude: { opus: usage(2) } } },
    limits: {},
  };

  it('writes sorted keys and parses back to the same value', () => {
    const text = serializeMonth(month);
    expect(text.indexOf('"claude"')).toBeLessThan(text.indexOf('"codex"'));
    expect(text.endsWith('}\n')).toBe(true);
    expect(ledgerMonthSchema.parse(JSON.parse(text))).toEqual(month);
  });

  it('accepts version 1 months with or without a heartbeat and still strips unknown fields', () => {
    const lastCollectedAt = '2026-12-03T22:00:00+09:00';
    expect(ledgerMonthSchema.parse({ ...month, futureField: true })).toEqual(month);
    expect(ledgerMonthSchema.parse({ ...month, lastCollectedAt, futureField: true })).toEqual({
      ...month,
      lastCollectedAt,
    });
    expect(ledgerMonthSchema.safeParse({ ...month, lastCollectedAt: '2026-12-03' }).success).toBe(false);
  });

  it('round-trips collector versions and rejects invalid metadata', () => {
    const built = { ...month, env: 'env-a', collectorVersion: '0.7.0-rc.1+abcdef0' };
    expect(ledgerMonthSchema.parse(JSON.parse(serializeMonth(built)))).toEqual(built);
    for (const collectorVersion of ['', 'v'.repeat(65), '0.7.0\n', '0.7.0/<tag>']) {
      expect(ledgerMonthSchema.safeParse({ ...built, collectorVersion }).success).toBe(false);
    }
  });

  it.each([
    ['a wrong version', { ...month, version: 2 }],
    ['an invalid env', { ...month, env: 'My Laptop' }],
    [
      'an invalid account pseudonym',
      {
        ...month,
        limits: {
          '2026-12-01': {
            claude: [
              { name: '7d', usedPercent: 1, resetsAt: null, observedAt: NOW.toISOString(), account: 'not a label' },
            ],
          },
        },
      },
    ],
    ['a day outside the month', { ...month, days: { '2026-11-30': {} } }],
    ['a negative count', { ...month, days: { '2026-12-01': { claude: { opus: { ...usage(1), input: -1 } } } } }],
    [
      'too many limit windows',
      {
        ...month,
        limits: {
          '2026-12-01': {
            claude: Array.from({ length: MAX_LIMIT_WINDOWS + 1 }, () => ({
              name: '7d',
              usedPercent: 1,
              resetsAt: null,
              observedAt: NOW.toISOString(),
            })),
          },
        },
      },
    ],
  ])('rejects %s', (_label, value) => {
    expect(ledgerMonthSchema.safeParse(value).success).toBe(false);
  });

  it('drops prototype keys from records without polluting the prototype', () => {
    const value = {
      ...month,
      days: { '2026-12-01': { claude: JSON.parse('{"__proto__": {"polluted": 1}}') as object } },
    };
    const parsed = ledgerMonthSchema.parse(value);
    expect(Object.keys(parsed.days['2026-12-01']?.claude ?? {})).toEqual([]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('accepts files written by the earlier prototype collector (Japanese window names, no timeZone)', () => {
    const legacy = {
      ...month,
      limits: {
        '2026-12-01': {
          claude: [{ name: '週', usedPercent: 40, resetsAt: null, observedAt: '2026-12-01T00:00:00.000Z' }],
        },
      },
    };
    expect(ledgerMonthSchema.safeParse(legacy).success).toBe(true);
  });
});
