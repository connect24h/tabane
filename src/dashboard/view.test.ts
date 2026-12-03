import { describe, expect, it } from 'vitest';
import { dashboardInput, ledger, usage } from './test-fixtures.ts';
import { buildDashboardView } from './view.ts';

describe('buildDashboardView', () => {
  it('shows only the ten highest-token models by default', () => {
    const models = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`model-${i}`, { ...usage, input: i * 1000 }]),
    );
    const view = buildDashboardView(
      dashboardInput({ months: [ledger({ days: { '2026-12-03': { claude: models } } })] }),
    );
    expect(view.topModels).toHaveLength(10);
    expect(view.topModels[0]?.model).toBe('model-11');
    expect(view.topModels.at(-1)?.model).toBe('model-2');
  });

  it('uses local today, includes all token categories and zero-fills 90 days per env', () => {
    const input = dashboardInput({
      generatedAt: '2027-01-01T01:00:00Z',
      timeZone: 'America/Los_Angeles',
      months: [
        ledger({
          month: '2026-10',
          days: { '2026-10-02': { claude: { old: usage } }, '2026-10-03': { claude: { first: usage } } },
        }),
        ledger({ days: { '2026-12-31': { claude: { one: usage }, codex: { two: usage } } } }),
        ledger({ env: 'desktop', days: { '2026-12-31': { claude: { one: usage } } } }),
        ledger({ month: '2027-01', days: { '2027-01-01': { claude: { future: usage } } } }),
      ],
    });
    const before = JSON.stringify(input);
    const view = buildDashboardView(input);
    expect(view.today).toBe('2026-12-31');
    expect(view.daily).toHaveLength(90);
    expect(view.daily[0]).toEqual({
      period: '2026-10-03',
      envs: [
        { env: 'desktop', tokens: 0 },
        { env: 'laptop', tokens: 100 },
      ],
    });
    expect(view.daily.at(-1)).toEqual({
      period: '2026-12-31',
      envs: [
        { env: 'desktop', tokens: 100 },
        { env: 'laptop', tokens: 200 },
      ],
    });
    expect(JSON.stringify(input)).toBe(before);
  });

  it('rolls up 12 months across a year boundary and ignores future days', () => {
    const view = buildDashboardView(
      dashboardInput({
        generatedAt: '2027-01-02T00:00:00Z',
        months: [
          ledger({ month: '2026-01', days: { '2026-01-31': { claude: { old: usage } } } }),
          ledger({ month: '2026-02', days: { '2026-02-01': { claude: { first: usage } } } }),
          ledger({
            month: '2027-01',
            days: { '2027-01-01': { claude: { current: usage } }, '2027-01-03': { claude: { future: usage } } },
          }),
        ],
      }),
    );
    expect(view.monthly).toHaveLength(12);
    expect(view.monthly[0]).toEqual({ period: '2026-02', envs: [{ env: 'laptop', tokens: 100 }] });
    expect(view.monthly.at(-1)).toEqual({ period: '2027-01', envs: [{ env: 'laptop', tokens: 100 }] });
  });

  it('sums this month and the inclusive last 30 days independently, preserving unknown costs', () => {
    const view = buildDashboardView(
      dashboardInput({
        months: [
          ledger({
            month: '2026-11',
            days: {
              '2026-11-03': { claude: { excluded: usage } },
              '2026-11-04': { claude: { included: usage } },
            },
          }),
          ledger({
            days: {
              '2026-12-03': {
                claude: { shared: usage, unknown: { ...usage, costUsd: null } },
                codex: { shared: { ...usage, costUsd: null } },
              },
            },
          }),
          ledger({ env: 'desktop', days: { '2026-12-01': { claude: { shared: usage } } } }),
        ],
      }),
    );
    expect(view.rows.find((row) => row.env === 'laptop' && row.source === 'claude')).toEqual({
      env: 'laptop',
      source: 'claude',
      thisMonth: { tokens: 200, events: 4, costUsd: 1.5 },
      last30Days: { tokens: 300, events: 6, costUsd: 3 },
    });
    expect(view.rows.find((row) => row.source === 'codex')?.thisMonth.costUsd).toBeNull();
    expect(view.claudeCostUsd).toBe(3);
    expect(view.topModels).toEqual([
      { model: 'shared', tokens: 300 },
      { model: 'unknown', tokens: 100 },
    ]);
  });

  it('uses each env latest instant and marks stale only after more than two days', () => {
    const view = buildDashboardView(
      dashboardInput({
        months: [
          ledger({ month: '2026-11', updatedAt: '2026-12-02T22:00:00+09:00' }),
          ledger({ updatedAt: '2026-12-02T12:00:00Z' }),
          ledger({ env: 'boundary', updatedAt: '2026-12-01T12:00:00Z' }),
          ledger({ env: 'stale', updatedAt: '2026-12-01T11:59:59Z' }),
        ],
      }),
    );
    expect(view.freshness).toEqual([
      { env: 'boundary', updatedAt: '2026-12-01T12:00:00Z', stale: false },
      { env: 'laptop', updatedAt: '2026-12-02T22:00:00+09:00', stale: false },
      { env: 'stale', updatedAt: '2026-12-01T11:59:59Z', stale: true },
    ]);
  });

  it('returns empty totals and continuous empty chart periods without data', () => {
    const view = buildDashboardView(dashboardInput());
    expect(view.rows).toEqual([]);
    expect(view.freshness).toEqual([]);
    expect(view.topModels).toEqual([]);
    expect(view.claudeCostUsd).toBeNull();
    expect(view.daily).toHaveLength(90);
    expect(view.monthly).toHaveLength(12);
  });
});
