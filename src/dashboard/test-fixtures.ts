import type { LedgerMonth, ModelDay } from '../core/ledger/schema.ts';
import type { DashboardInput } from './input.ts';

/** Synthetic usage with every token category represented. */
export const usage: ModelDay = {
  input: 10,
  cachedInput: 20,
  cacheWrite: 30,
  output: 40,
  events: 2,
  costUsd: 1.5,
};

/** Builds a synthetic, empty month for dashboard tests. */
export function ledger(overrides: Partial<LedgerMonth> = {}): LedgerMonth {
  return {
    version: 1,
    env: 'laptop',
    month: '2026-12',
    updatedAt: '2026-12-03T00:00:00Z',
    days: {},
    limits: {},
    ...overrides,
  };
}

/** Builds deterministic input without touching the clock or storage. */
export function dashboardInput(overrides: Partial<DashboardInput> = {}): DashboardInput {
  return {
    generatedAt: '2026-12-03T12:00:00Z',
    timeZone: 'Asia/Tokyo',
    warnPercent: 90,
    months: [],
    windows: [],
    budgets: [],
    problems: [],
    ...overrides,
  };
}
