import type { BudgetStatus } from '../core/goals/budgets.ts';
import type { WindowStatus } from '../core/goals/windows.ts';
import type { LedgerMonth } from '../core/ledger/schema.ts';

/** Everything the dashboard shows. Built by the app layer; rendering is a pure function of it. */
export interface DashboardInput {
  /** ISO time the data was assembled */
  readonly generatedAt: string;
  /** IANA zone the ledger days are counted in */
  readonly timeZone: string;
  /** Warning threshold in percent, e.g. 90 */
  readonly warnPercent: number;
  /** All machines, all months */
  readonly months: readonly LedgerMonth[];
  readonly windows: readonly WindowStatus[];
  readonly budgets: readonly BudgetStatus[];
  /** Files that could not be read, already free of secrets and file contents */
  readonly problems: readonly string[];
}
