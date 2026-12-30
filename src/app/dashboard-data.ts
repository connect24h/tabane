import type { Config } from '../config/schema.ts';
import { evaluateBudget, monthlySpend } from '../core/goals/budgets.ts';
import { accountWindows } from '../core/goals/accounts.ts';
import { collectionHealth } from '../core/goals/collection.ts';
import type { LedgerMonth } from '../core/ledger/schema.ts';
import { dayIn } from '../core/time.ts';
import { decrypt } from '../crypto/age.ts';
import type { DashboardInput } from '../dashboard/input.ts';
import { readWorkFiles } from '../storage/work-files.ts';
import type { AppContext } from './context.ts';
import { readLedgerMonths, type LedgerReadOptions } from './ledger-data.ts';
import { openConfiguredStore } from './store.ts';

/** Synchronization policy for assembling a dashboard snapshot. */
export interface DashboardOptions extends Omit<LedgerReadOptions, 'months'> {
  /** Pull the storage first (git pull). Off for repeated renders within one `serve` session. */
  readonly sync?: boolean;
  /** Usage-only consumers can skip work snapshots. */
  readonly includeWork?: boolean;
  /** Reports work snapshots that could not be loaded. */
  readonly warnWork?: (problem: string) => void;
}

function missingProfiles(
  config: Config,
  months: readonly LedgerMonth[],
  now: Date,
): NonNullable<DashboardInput['missingProfiles']> {
  return (['claude', 'codex', 'agy'] as const).flatMap((source) => {
    const { enabled, accounts } = config.sources[source];
    if (!enabled || accounts === undefined || accounts.length < 2) return [];
    const seen = new Set<string>();
    for (const month of months) {
      for (const sources of Object.values(month.limits)) {
        for (const { account, observedAt } of sources[source] ?? []) {
          if (account !== undefined && Date.parse(observedAt) <= now.getTime()) seen.add(account);
        }
      }
    }
    return accounts.filter(({ name }) => !seen.has(name)).map(({ name }) => ({ source, account: name }));
  });
}

/**
 * Reads months and work snapshots from storage and evaluates the goals. A file that cannot be read is
 * reported as a problem and left out; it never stops the dashboard.
 */
export async function loadDashboardInput(
  config: Config,
  ctx: AppContext,
  options: DashboardOptions = {},
): Promise<DashboardInput> {
  const now = ctx.now();
  const problems: string[] = [];
  const warnWork = (problem: string): void => {
    problems.push(problem);
    options.warnWork?.(problem);
  };
  const includeWork = options.includeWork !== false;
  if (options.sync === true) await openConfiguredStore(config, ctx).syncAll({ includeWork, warnWork });

  const {
    months,
    namedMonths,
    budget,
    identities,
    problems: storageProblems,
  } = await readLedgerMonths(config, ctx, options);
  problems.push(...storageProblems);
  const { cautionPercent, warnPercent, monthlyBudgetUsd } = config.goals;
  const spend = monthlySpend(months, dayIn(now, config.timeZone));
  const work = includeWork
    ? await readWorkFiles(config.storage.path, ctx.environment.platform, (bytes) => decrypt(bytes, identities), budget)
    : undefined;
  work?.problems.forEach(warnWork);
  return {
    generatedAt: now.toISOString(),
    timeZone: config.timeZone,
    lang: config.dashboard.lang,
    defaultTheme: config.dashboard.defaultTheme,
    links: config.dashboard.links,
    cautionPercent,
    warnPercent,
    months,
    workResults: work?.snapshots ?? [],
    collection: collectionHealth(months, now, config.dashboard.staleCollectHours),
    windows: accountWindows(namedMonths, now, warnPercent),
    budgets: Object.entries(monthlyBudgetUsd).map(([source, budget]) =>
      evaluateBudget(source, spend.get(source) ?? 0, budget, now, config.timeZone, warnPercent),
    ),
    problems,
    missingProfiles: missingProfiles(config, namedMonths, now),
  };
}
