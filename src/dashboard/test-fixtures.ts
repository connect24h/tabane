import type { LedgerMonth, LimitObservation, ModelDay } from '../core/ledger/schema.ts';
import { accountWindows } from '../core/goals/accounts.ts';
import { evaluateBudget } from '../core/goals/budgets.ts';
import { collectionHealth } from '../core/goals/collection.ts';
import { addDays, dayIn } from '../core/time.ts';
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
  const { generatedAt = '2026-12-03T12:00:00Z', months = [] } = overrides;
  return {
    generatedAt,
    timeZone: 'Asia/Tokyo',
    lang: 'en',
    cautionPercent: 70,
    warnPercent: 90,
    months,
    collection: collectionHealth(months, new Date(generatedAt), 26),
    windows: [],
    budgets: [],
    problems: [],
    ...overrides,
  };
}

interface SyntheticMonth {
  readonly version: 1;
  readonly env: string;
  readonly month: string;
  readonly updatedAt: string;
  readonly timeZone: string;
  readonly days: Record<string, Record<string, Record<string, ModelDay>>>;
  readonly limits: Record<string, Record<string, LimitObservation[]>>;
}

/** A complete, deterministic year of synthetic data for tests and screenshot exports. */
export function syntheticDashboardInput(lang: 'en' | 'ja' = 'en'): DashboardInput {
  const now = new Date('2026-12-04T01:20:00Z'),
    timeZone = 'Asia/Tokyo';
  const today = dayIn(now, timeZone),
    months = new Map<string, SyntheticMonth>();
  let seed = 42;
  const random = (): number => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const profiles = [
    { env: 'vps', scale: 1, ageMinutes: 4, sources: ['claude', 'codex', 'agy', 'grok'] },
    { env: 'laptop', scale: 0.55, ageMinutes: 38, sources: ['claude', 'codex'] },
    { env: 'desktop', scale: 0.4, ageMinutes: 132, sources: ['claude', 'agy'] },
    { env: 'lab', scale: 0.25, ageMinutes: 570, sources: ['codex', 'openrouter'] },
  ];
  const models: Readonly<Record<string, readonly string[]>> = {
    claude: ['claude-opus-5-5', 'claude-sonnet-5-5'],
    codex: ['gpt-6.1-sol', 'gpt-6.2-sol'],
    agy: ['gemini-4-neon'],
    grok: ['grok-5'],
    openrouter: ['deepseek-v4'],
  };
  const bases: Readonly<Record<string, number>> = {
    claude: 6000000,
    codex: 2500000,
    agy: 1000000,
    grok: 400000,
    openrouter: 600000,
  };
  function monthFor(env: string, day: string): SyntheticMonth {
    const key = `${env}/${day.slice(0, 7)}`;
    const existing = months.get(key);
    if (existing) return existing;
    const created: SyntheticMonth = {
      version: 1,
      env,
      month: day.slice(0, 7),
      timeZone,
      updatedAt: now.toISOString(),
      days: {},
      limits: {},
    };
    months.set(key, created);
    return created;
  }
  function observe(env: string, source: string, observation: LimitObservation): void {
    const day = dayIn(new Date(observation.observedAt), timeZone);
    const month = monthFor(env, day);
    const sources = (month.limits[day] ??= {});
    const observations = (sources[source] ??= []);
    observations.push(observation);
  }
  for (let ago = 364; ago >= 0; ago--) {
    const day = addDays(today, -ago),
      weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    for (const profile of profiles) {
      if (profile.env !== 'vps' && ago > 200) continue;
      for (const source of profile.sources) {
        if (random() < (weekday === 0 || weekday === 6 ? 0.55 : 0.2)) continue;
        const bySource = (monthFor(profile.env, day).days[day] ??= {});
        const byModel = (bySource[source] ??= {});
        for (const [index, model] of (models[source] ?? []).entries()) {
          const total = Math.round(
            (bases[source] ?? 100000) *
              profile.scale *
              (index === 0 ? 1 : 0.3) *
              (random() < 0.03 ? 8 : 1) *
              (0.3 + random() * 1.4),
          );
          const cachedInput = Math.round(total * (source === 'claude' ? 0.93 : 0.8)),
            output = Math.round(total * 0.02),
            cacheWrite = source === 'claude' ? Math.round(total * 0.02) : 0;
          byModel[model] = {
            input: total - cachedInput - output - cacheWrite,
            cachedInput,
            cacheWrite,
            output,
            events: Math.max(1, Math.round(total / 50000)),
            costUsd: (total / 1000000) * (source === 'claude' ? 1.08 : 0.2),
          };
        }
      }
    }
  }
  // Each source shares one weekly account across the synthetic environments.
  const weeklyPeaks = new Map<string, number>();
  for (const profile of profiles) {
    const observedAt = new Date(now.getTime() - profile.ageMinutes * 60000).toISOString();
    for (const source of profile.sources.filter((source) => source === 'claude' || source === 'codex')) {
      const currentReset = now.getTime() + (source === 'claude' ? 133 : 151) * 3600000;
      for (let cycle = 11; cycle >= 0; cycle--) {
        const resetsAt = new Date(
          currentReset - cycle * 7 * 86400000 + (source === 'codex' ? (profile.ageMinutes % 3) * 1000 : 0),
        ).toISOString();
        const key = `${source}:${cycle}`;
        const peak = weeklyPeaks.get(key) ?? Math.round(25 + random() * 55);
        weeklyPeaks.set(key, peak);
        observe(profile.env, source, {
          name: cycle === 0 ? '週' : '7d',
          usedPercent:
            cycle === 0
              ? source === 'claude'
                ? profile.env === 'desktop'
                  ? 13
                  : 14
                : profile.env === 'lab'
                  ? 7
                  : 9
              : peak,
          resetsAt,
          observedAt: cycle === 0 ? observedAt : new Date(Date.parse(resetsAt) - 3600000).toISOString(),
        });
      }
      if (source === 'claude')
        observe(profile.env, source, {
          name: '5時間',
          usedPercent: profile.env === 'vps' ? null : profile.env === 'laptop' ? 72 : 41,
          resetsAt: profile.env === 'vps' ? null : new Date(now.getTime() + 1.6 * 3600000).toISOString(),
          observedAt,
        });
    }
  }
  const otherReset = now.getTime() + 145 * 3600000;
  for (let cycle = 11; cycle >= 0; cycle--) {
    const resetsAt = new Date(otherReset - cycle * 7 * 86400000).toISOString();
    observe('vps', 'claude', {
      account: 'secondary',
      name: '7d',
      usedPercent: cycle === 0 ? 64 : Math.round(28 + random() * 60),
      resetsAt,
      observedAt: cycle === 0 ? now.toISOString() : new Date(Date.parse(resetsAt) - 3600000).toISOString(),
    });
  }
  observe('vps', 'claude', {
    account: 'secondary',
    name: '5h',
    usedPercent: 94,
    resetsAt: new Date(now.getTime() + 2 * 3600000).toISOString(),
    observedAt: now.toISOString(),
  });
  const allMonths = [...months.values()].sort((a, b) => a.env.localeCompare(b.env) || a.month.localeCompare(b.month));
  return dashboardInput({
    generatedAt: now.toISOString(),
    lang,
    timeZone,
    months: allMonths,
    windows: accountWindows(allMonths, now, 90),
    budgets: [evaluateBudget('openrouter', 21.8, 30, now, timeZone, 90)],
  });
}
