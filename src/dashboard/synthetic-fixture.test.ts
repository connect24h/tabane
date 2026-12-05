import { describe, expect, it } from 'vitest';
import { ledgerMonthSchema } from '../core/ledger/schema.ts';
import { renderDashboard } from './render.ts';
import { syntheticDashboardInput } from './test-fixtures.ts';
import { buildDashboardView } from './view.ts';

describe('screenshot fixture', () => {
  it('creates schema-valid, reproducible usage for four locations and twelve weekly cycles', () => {
    const input = syntheticDashboardInput();
    expect(syntheticDashboardInput()).toEqual(input);
    expect(new Set(input.months.map((month) => month.env)).size).toBe(4);
    for (const month of input.months) expect(ledgerMonthSchema.safeParse(month).success).toBe(true);
    expect(
      input.windows.filter((window) => window.window === '7d').every((window) => window.history.length === 12),
    ).toBe(true);
    const view = buildDashboardView(input);
    expect(view.ranges[30].kpis.tokens.value).toBeGreaterThan(1000000);
    expect(view.calendar.daysUsed).toBeGreaterThan(300);
    expect(view.ranges[30].locations.find((row) => row.env === 'lab')?.stale).toBe(true);
  });
  it.each(['en', 'ja'] as const)('renders a complete synthetic dashboard in %s', (lang) => {
    const html = renderDashboard(syntheticDashboardInput(lang));
    expect(html).toContain(`<html lang="${lang}">`);
    expect(html).toContain('vps');
    expect(html).toContain('claude-opus-5-5');
    expect(html).toContain(lang === 'en' ? 'Monthly budget' : '月の予算');
  });
});
