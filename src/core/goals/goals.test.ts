import { describe, expect, it } from 'vitest';
import type { LedgerMonth, ModelDay } from '../ledger/schema.ts';
import { dayIn } from '../time.ts';
import { evaluateBudget, monthlySpend } from './budgets.ts';
import { evaluateWindow, normalizeWindowName, windowMinutes, type SourceObservation } from './windows.ts';

const observation = (overrides: Partial<SourceObservation>): SourceObservation => ({
  source: 'claude',
  env: 'laptop',
  name: '5h',
  usedPercent: 50,
  resetsAt: '2026-12-03T15:00:00.000Z',
  observedAt: '2026-12-03T12:30:00.000Z',
  ...overrides,
});

describe('window names', () => {
  it('maps legacy names and reads lengths', () => {
    expect(normalizeWindowName('週')).toBe('7d');
    expect(normalizeWindowName('5時間')).toBe('5h');
    expect(windowMinutes('15m')).toBe(15);
    expect(windowMinutes('5h')).toBe(300);
    expect(windowMinutes('7d')).toBe(10_080);
    expect(windowMinutes('週')).toBe(10_080);
    expect(windowMinutes('quota')).toBeNull();
  });
});

describe('evaluateWindow', () => {
  const now = new Date('2026-12-03T13:00:00Z');

  it('projects usage at reset from the pace at observation time', () => {
    // 5h window ending 15:00 started 10:00; observed at 12:30 = half way, 50% used -> 100% projected
    const status = evaluateWindow(observation({}), now, 90);
    expect(status.level).toBe('ok');
    expect(status.elapsed).toBeCloseTo(0.5);
    expect(status.projectedPercent).toBeCloseTo(100);
    expect(status.unusedPercent).toBeCloseTo(0);
  });

  it('shows how much would go unused at a slow pace', () => {
    const status = evaluateWindow(observation({ usedPercent: 20 }), now, 90);
    expect(status.projectedPercent).toBeCloseTo(40);
    expect(status.unusedPercent).toBeCloseTo(60);
  });

  it.each([
    [89.9, 'ok'],
    [90, 'warning'],
    [100, 'warning'],
  ] as const)('at %s%% the level is %s', (used, level) => {
    expect(evaluateWindow(observation({ usedPercent: used }), now, 90).level).toBe(level);
  });

  it('treats a window whose reset time has passed as reset to zero', () => {
    const status = evaluateWindow(observation({ usedPercent: 95, resetsAt: '2026-12-03T12:59:00.000Z' }), now, 90);
    expect(status).toMatchObject({ level: 'reset', usedPercent: 0, projectedPercent: null });
  });

  it('keeps a 15-minute warning without a reset time until its window is exceeded', () => {
    const reading = observation({ name: '15m', usedPercent: 92, resetsAt: null });
    const observedAt = Date.parse(reading.observedAt);
    const levelAfter = (seconds: number) => evaluateWindow(reading, new Date(observedAt + seconds * 1000), 90).level;
    expect(levelAfter(1)).toBe('warning');
    expect(levelAfter(15 * 60)).toBe('warning');
    expect(levelAfter(15 * 60 + 1)).toBe('stale');
  });

  it('marks an observation older than its window as stale when the reset time is unknown', () => {
    const status = evaluateWindow(observation({ resetsAt: null, observedAt: '2026-12-03T07:00:00.000Z' }), now, 90);
    expect(status.level).toBe('stale');
  });

  it('does not project in the first moments of a window', () => {
    const status = evaluateWindow(observation({ usedPercent: 3, observedAt: '2026-12-03T10:05:00.000Z' }), now, 90);
    expect(status.projectedPercent).toBeNull();
  });
});

const month = (env: string, limitsDay: LedgerMonth['limits']): LedgerMonth => ({
  version: 1,
  env,
  month: '2026-12',
  updatedAt: '2026-12-03T00:00:00.000Z',
  days: {},
  limits: limitsDay,
});

describe('budgets', () => {
  const day = (costUsd: number | null): ModelDay => ({
    input: 1,
    cachedInput: 0,
    cacheWrite: 0,
    output: 1,
    events: 1,
    costUsd,
  });

  it('sums cost per source for one month across machines', () => {
    const a: LedgerMonth = {
      ...month('laptop', {}),
      days: { '2026-12-01': { openrouter: { spend: day(3.5) }, claude: { opus: day(null) } } },
    };
    const b: LedgerMonth = { ...month('server', {}), days: { '2026-12-02': { openrouter: { spend: day(1.5) } } } };
    const spend = monthlySpend([a, b, { ...b, month: '2026-11', days: {} }], '2026-12-02');
    expect(spend.get('openrouter')).toBeCloseTo(5);
    expect(spend.has('claude')).toBe(false);
  });

  it('includes the next day’s spend starting at midnight in the ledger time zone', () => {
    const ledger: LedgerMonth = {
      ...month('laptop', {}),
      days: {
        '2026-12-16': { openrouter: { spend: day(40) } },
        '2026-12-17': { openrouter: { spend: day(10) } },
      },
    };
    const timeZone = 'Asia/Tokyo';
    const budgetAt = (now: Date) => {
      const spend = monthlySpend([ledger], dayIn(now, timeZone));
      return evaluateBudget('openrouter', spend.get('openrouter') ?? 0, 50, now, timeZone, 90);
    };

    expect(budgetAt(new Date('2026-12-16T14:59:59Z'))).toMatchObject({ spentUsd: 40, level: 'ok' });
    expect(budgetAt(new Date('2026-12-16T15:00:00Z'))).toMatchObject({ spentUsd: 50, level: 'warning' });
  });

  it('warns at exactly 90% of a $9 budget and preserves sub-cent differences below it', () => {
    const now = new Date('2026-12-16T00:00:00Z');
    const below = evaluateBudget('openrouter', 8.0999, 9, now, 'UTC', 90);
    expect(below.usedPercent).toBeLessThan(90);
    expect(below.level).toBe('ok');
    expect(evaluateBudget('openrouter', 8.1, 9, now, 'UTC', 90)).toMatchObject({ usedPercent: 90, level: 'warning' });
  });

  it('starts projecting at exactly 36 hours (5%) into April in UTC', () => {
    const threshold = new Date('2026-04-02T12:00:00Z');
    const before = new Date(threshold.getTime() - 1);
    expect(evaluateBudget('openrouter', 4, 50, before, 'UTC', 90).projectedPercent).toBeNull();

    const status = evaluateBudget('openrouter', 4, 50, threshold, 'UTC', 90);
    expect(status.elapsed).toBe(0.05);
    expect(status.projectedPercent).toBe(8 / 0.05);
  });

  it('accounts for the lost hour when daylight saving time starts in New York', () => {
    const now = new Date('2026-03-16T00:00:00-04:00');
    const status = evaluateBudget('openrouter', 20, 50, now, 'America/New_York', 90);
    // The spring transition removes one hour from both intervals.
    const elapsed = (15 * 24 - 1) / 743;
    expect(status.elapsed).toBeCloseTo(elapsed, 10);
    expect(status.projectedPercent).toBeCloseTo(40 / elapsed, 10);
  });

  it('warns at the threshold and projects to the end of the month', () => {
    const now = new Date('2026-12-16T15:00:00Z'); // Dec 17 00:00 in Tokyo: 16 of 31 days passed
    const status = evaluateBudget('openrouter', 45, 50, now, 'Asia/Tokyo', 90);
    expect(status.level).toBe('warning');
    expect(status.usedPercent).toBeCloseTo(90);
    expect(status.elapsed).toBeCloseTo(16 / 31);
    expect(status.projectedPercent).toBeCloseTo(90 / (16 / 31));
    expect(evaluateBudget('openrouter', 44.9, 50, now, 'Asia/Tokyo', 90).level).toBe('ok');
  });
});
