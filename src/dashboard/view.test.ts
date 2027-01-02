import { describe, expect, it } from 'vitest';
import { renderLimits } from './limits.ts';
import { renderNode } from './nodes.ts';
import { buildDashboardView } from './view.ts';
import { dashboardInput, ledger, usage } from './test-fixtures.ts';

function oneDay(day: string, env = 'laptop', extra = {}) {
  return ledger({ env, month: day.slice(0, 7), days: { [day]: { claude: { model: { ...usage, ...extra } } } } });
}

describe('monthly budget tile', () => {
  function renderBudget(projectedPercent: number | null, lang: 'en' | 'ja' = 'en') {
    const input = dashboardInput({
      lang,
      budgets: [
        {
          source: 'openrouter',
          level: 'ok',
          spentUsd: 6,
          budgetUsd: 10,
          usedPercent: 60,
          elapsed: 1 / 3,
          projectedPercent,
        },
      ],
    });
    return renderLimits(input).content.map(renderNode).join('');
  }

  it.each([180, 100.1])('warns at %f%% before rounding the projection for display', (percent) => {
    expect(renderBudget(percent)).toContain(
      `<span class="warn-text" title="At this pace, spending will exceed the monthly budget">Projected ${Math.round(percent)}%</span>`,
    );
  });

  it('localizes the monthly budget warning in Japanese', () => {
    expect(renderBudget(180, 'ja')).toContain(
      '<span class="warn-text" title="このペースだと今月の予算を超えます">見込み 180%</span>',
    );
  });

  it.each([80, 100])('keeps a projection of %i%% plain', (percent) => {
    expect(renderBudget(percent)).toContain(`<span>Projected ${percent}%</span>`);
  });

  it('omits an unknown projection', () => {
    expect(renderBudget(null)).not.toContain('Projected');
  });
});

describe('dashboard range view', () => {
  it('creates all ranges, zero-filled bars and null costs/cache ratios for no data', () => {
    const view = buildDashboardView(dashboardInput());
    for (const days of [7, 30, 90, 365] as const) {
      const range = view.ranges[days];
      expect(range.kpis.tokens.value).toBe(0);
      expect(range.kpis.costUsd.value).toBeNull();
      expect(range.kpis.cacheRatio.value).toBeNull();
      expect(range.kpis.tokens.deltaPercent).toBeNull();
      expect(range.charts.env.buckets).toHaveLength(days === 365 ? 52 : days);
      expect(range.locations).toEqual([]);
      expect(range.modelShare).toEqual([]);
    }
    expect(view.calendar.daysUsed).toBe(0);
    expect(view.calendar.currentStreak).toBe(0);
    expect(view.calendar.longestStreak).toBe(0);
  });

  it('uses local today and ignores future days across a year boundary without mutating input', () => {
    const input = dashboardInput({
      generatedAt: '2027-01-01T01:00:00Z',
      timeZone: 'America/Los_Angeles',
      months: [oneDay('2026-12-31'), oneDay('2027-01-01'), oneDay('2026-12-01')],
    });
    const before = JSON.stringify(input);
    const view = buildDashboardView(input);
    expect(view.today).toBe('2026-12-31');
    expect(view.ranges[30].start).toBe('2026-12-02');
    expect(view.ranges[30].kpis.tokens.value).toBe(100);
    expect(view.ranges[30].kpis.tokens.previous).toBe(100);
    expect(view.ranges[30].kpis.tokens.deltaPercent).toBe(0);
    expect(view.ranges[30].charts.source.buckets.at(-1)?.total).toBe(100);
    expect(view.calendar.days.at(-1)?.day).toBe('2026-12-31');
    expect(JSON.stringify(input)).toBe(before);
  });

  it('computes all four KPIs with previous periods, active env totals and daily series', () => {
    const input = dashboardInput({
      months: [
        oneDay('2026-12-03'),
        oneDay('2026-11-26', 'desktop', { input: 20, cachedInput: 0, cacheWrite: 0, output: 30, costUsd: 3 }),
        ledger({ env: 'unused' }),
      ],
    });
    const range = buildDashboardView(input).ranges[7];
    expect(range.kpis.tokens).toMatchObject({ value: 100, previous: 50, deltaPercent: 100 });
    expect(range.kpis.costUsd).toMatchObject({ value: 1.5, previous: 3, deltaPercent: -50 });
    expect(range.kpis.activeEnvs).toMatchObject({ value: 1, previous: 1 });
    expect(range.totalEnvs).toBe(3);
    expect(range.kpis.cacheRatio.value).toBeCloseTo(1 / 3);
    expect(range.kpis.cacheRatio.deltaPercent).toBeNull();
    expect(range.kpis.tokens.series).toEqual([0, 0, 0, 0, 0, 0, 100]);
    expect(buildDashboardView(input).ranges[365].kpis.tokens.series).toHaveLength(30);
  });

  it('combines models and counts each active environment once in the daily KPI series', () => {
    const input = dashboardInput({
      months: [
        ledger({
          days: {
            '2026-12-03': {
              claude: {
                'model-a': usage,
                'model-b': { ...usage, input: 70, cachedInput: 0, cacheWrite: 0, costUsd: null },
              },
            },
          },
        }),
        ledger({
          env: 'desktop',
          days: {
            '2026-12-02': { claude: { 'model-a': usage } },
            '2026-12-03': { claude: { 'model-a': { ...usage, costUsd: 0.5 } } },
          },
        }),
      ],
    });
    const { kpis } = buildDashboardView(input).ranges[7];
    expect(kpis.tokens.series).toEqual([0, 0, 0, 0, 0, 100, 310]);
    expect(kpis.costUsd.series).toEqual([null, null, null, null, null, 1.5, 2]);
    expect(kpis.activeEnvs.series).toEqual([0, 0, 0, 0, 0, 1, 2]);
    expect(kpis.cacheRatio.series).toEqual([null, null, null, null, null, 1 / 3, 40 / 190]);
  });

  it('keeps unknown costs null, counts known zero costs and handles zero input cache ratios', () => {
    const unknown = buildDashboardView(
      dashboardInput({
        months: [oneDay('2026-12-03', 'laptop', { input: 0, cachedInput: 0, cacheWrite: 0, costUsd: null })],
      }),
    ).ranges[30];
    expect(unknown.kpis.cacheRatio.value).toBeNull();
    const writeOnly = buildDashboardView(
      dashboardInput({ months: [oneDay('2026-12-03', 'laptop', { input: 0, cachedInput: 0, cacheWrite: 30 })] }),
    ).ranges[30];
    expect(writeOnly.kpis.cacheRatio.value).toBe(0);
    expect(unknown.kpis.costUsd.value).toBeNull();
    const known = buildDashboardView(dashboardInput({ months: [oneDay('2026-12-03', 'laptop', { costUsd: 0 })] }))
      .ranges[30];
    expect(known.kpis.costUsd.value).toBe(0);
  });

  it('builds a work-location matrix and uses limit observation freshness instead of ledger write time', () => {
    const month = oneDay('2026-12-03');
    const view = buildDashboardView(
      dashboardInput({
        months: [
          {
            ...month,
            limits: {
              '2026-12-03': {
                claude: [{ name: '7d', usedPercent: 10, resetsAt: null, observedAt: '2026-12-03T05:59:59Z' }],
              },
            },
          },
          oneDay('2026-11-01', 'old'),
          ledger({ env: 'empty' }),
        ],
      }),
    );
    expect(view.ranges[7].locations.find((row) => row.env === 'laptop')).toMatchObject({
      tokens: 100,
      lastUsedDay: '2026-12-03',
      observedAt: '2026-12-03T05:59:59Z',
      stale: true,
      sources: [{ source: 'claude', tokens: 100 }],
    });
    expect(view.ranges[7].locations.find((row) => row.env === 'old')).toMatchObject({
      tokens: 0,
      lastUsedDay: '2026-11-01',
    });
    expect(view.ranges[7].locations.find((row) => row.env === 'empty')).toMatchObject({
      lastUsedDay: null,
      observedAt: null,
      stale: true,
    });
  });

  it('keeps every day of a 365-day range in 52 weekly buckets and separates all grouping axes', () => {
    const input = dashboardInput({ months: [oneDay('2025-12-04'), oneDay('2026-12-03', 'desktop')] });
    const range = buildDashboardView(input).ranges[365];
    expect(range.charts.env.buckets).toHaveLength(52);
    for (const group of ['env', 'source', 'model'] as const) {
      expect(range.charts[group].buckets.reduce((sum, bucket) => sum + bucket.total, 0)).toBe(200);
      expect(range.charts[group].series.reduce((sum, series) => sum + series.tokens, 0)).toBe(200);
    }
    expect(range.charts.env.series.map((series) => series.name)).toEqual(['desktop', 'laptop']);
    expect(range.charts.source.series[0]?.name).toBe('claude');
  });

  it('uses top six models for bars and top eight for share, with a distinct other bucket', () => {
    const models = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => [i === 0 ? 'other' : `model-${i}`, { ...usage, input: i * 1000 }]),
    );
    const range = buildDashboardView(
      dashboardInput({ months: [ledger({ days: { '2026-12-03': { claude: models } } })] }),
    ).ranges[30];
    expect(range.charts.model.series).toHaveLength(7);
    expect(range.charts.model.series.at(-1)?.other).toBe(true);
    expect(range.modelShare).toHaveLength(9);
    expect(range.modelShare.at(-1)?.other).toBe(true);
    expect(range.modelShare.reduce((sum, model) => sum + model.percent, 0)).toBeCloseTo(100);
  });

  it('calculates calendar quartiles and streaks within the visible 53 weeks', () => {
    const months = [
      oneDay('2026-12-01'),
      oneDay('2026-12-02'),
      oneDay('2026-12-03'),
      oneDay('2026-11-01', 'laptop', { input: 500 }),
      oneDay('2025-01-01'),
    ];
    const calendar = buildDashboardView(dashboardInput({ months })).calendar;
    expect(calendar.daysUsed).toBe(4);
    expect(calendar.currentStreak).toBe(3);
    expect(calendar.longestStreak).toBe(3);
    expect(calendar.days.filter((day) => day.level > 0)).toHaveLength(4);
    expect(calendar.days.find((day) => day.day === '2026-11-01')?.level).toBe(4);
    expect(new Date(`${calendar.start}T00:00:00Z`).getUTCDay()).toBe(0);
  });

  it('counts spend-only days as used and breaks the streak only on days with no activity', () => {
    const spendOnly = { input: 0, cachedInput: 0, cacheWrite: 0, output: 0, events: 0, costUsd: 2.25 };
    const nothing = { ...spendOnly, costUsd: 0 };
    const spendDay = (day: string, model: typeof spendOnly) =>
      ledger({ env: 'desktop', days: { [day]: { openrouter: { spend: model } } } });
    const view = buildDashboardView(
      dashboardInput({ months: [oneDay('2026-12-02'), spendDay('2026-12-03', spendOnly)] }),
    );
    expect(view.calendar.daysUsed).toBe(2);
    expect(view.calendar.currentStreak).toBe(2);
    expect(view.calendar.longestStreak).toBe(2);
    expect(view.calendar.days.at(-1)).toEqual({ day: '2026-12-03', tokens: 0, active: true, level: 1 });
    expect(view.ranges[7].kpis.activeEnvs.series.slice(-2)).toEqual([1, 1]);

    const broken = buildDashboardView(
      dashboardInput({
        months: [oneDay('2026-12-01'), spendDay('2026-12-02', nothing), spendDay('2026-12-03', spendOnly)],
      }),
    ).calendar;
    expect(broken.days.at(-2)).toEqual({ day: '2026-12-02', tokens: 0, active: false, level: 0 });
    expect(broken.daysUsed).toBe(2);
    expect(broken.currentStreak).toBe(1);
    expect(broken.longestStreak).toBe(1);

    const idleToday = buildDashboardView(
      dashboardInput({ months: [oneDay('2026-12-02'), spendDay('2026-12-03', nothing)] }),
    ).calendar;
    expect(idleToday.daysUsed).toBe(1);
    expect(idleToday.currentStreak).toBe(0);
    expect(idleToday.longestStreak).toBe(1);
  });
});
