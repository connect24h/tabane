// Goals for pay-as-you-go sources (OpenRouter, DeepSeek, ...): spend against a monthly budget.

import type { LedgerMonth } from '../ledger/schema.ts';
import { addDays, dayIn, monthOf, startOfDay } from '../time.ts';
import type { Id } from '../usage.ts';

/** Total cost per source in one calendar month, across all machines. */
export function monthlySpend(months: readonly LedgerMonth[], month: string): ReadonlyMap<Id, number> {
  const spend = new Map<Id, number>();
  for (const ledger of months) {
    if (ledger.month !== month) continue;
    for (const bySource of Object.values(ledger.days)) {
      for (const [source, byModel] of Object.entries(bySource)) {
        for (const usage of Object.values(byModel)) {
          if (usage.costUsd !== null) spend.set(source, (spend.get(source) ?? 0) + usage.costUsd);
        }
      }
    }
  }
  return spend;
}

export interface BudgetStatus {
  readonly source: Id;
  readonly level: 'ok' | 'warning';
  readonly spentUsd: number;
  readonly budgetUsd: number;
  readonly usedPercent: number;
  /** Share of the month that has passed (0-1) */
  readonly elapsed: number;
  /** Spend expected by the end of the month at the current pace, in percent of the budget */
  readonly projectedPercent: number | null;
}

function monthElapsed(now: Date, timeZone: string): number {
  const today = dayIn(now, timeZone);
  const start = startOfDay(`${monthOf(today)}-01`, timeZone).getTime();
  let lastDay = today;
  while (monthOf(addDays(lastDay, 1)) === monthOf(today)) lastDay = addDays(lastDay, 1);
  const end = startOfDay(addDays(lastDay, 1), timeZone).getTime();
  return (now.getTime() - start) / (end - start);
}

export function evaluateBudget(
  source: Id,
  spentUsd: number,
  budgetUsd: number,
  now: Date,
  timeZone: string,
  warnPercent: number,
): BudgetStatus {
  const usedPercent = (spentUsd / budgetUsd) * 100;
  const elapsed = monthElapsed(now, timeZone);
  return {
    source,
    level: usedPercent >= warnPercent ? 'warning' : 'ok',
    spentUsd,
    budgetUsd,
    usedPercent,
    elapsed,
    projectedPercent: elapsed >= 0.05 ? usedPercent / elapsed : null,
  };
}
