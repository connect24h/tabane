import type { SessionTrace } from '../core/session-trace.ts';
import type { BudgetStatus } from '../core/goals/budgets.ts';
import type { AccountWindow } from '../core/goals/accounts.ts';
import type { CollectionHealth } from '../core/goals/collection.ts';
import type { LedgerMonth } from '../core/ledger/schema.ts';
import type { EnvironmentWorkResults } from '../core/work-results.ts';

/** Everything the dashboard shows. Built by the app layer; rendering is a pure function of it. */
export interface DashboardInput {
  /** ISO time the data was assembled */
  readonly generatedAt: string;
  /** IANA zone the ledger days are counted in */
  readonly timeZone: string;
  /** UI language; independent of the ledger's calendar zone. */
  readonly lang: 'en' | 'ja';
  readonly defaultTheme?: 'system' | 'dark' | 'light';
  readonly links?: readonly { readonly label: string; readonly href: string }[];
  /** Caution threshold in percent, or null when only the critical threshold applies. */
  readonly cautionPercent: number | null;
  /** Critical threshold in percent, e.g. 90 */
  readonly warnPercent: number;
  /** All machines, all months */
  readonly months: readonly LedgerMonth[];
  readonly sessionTrace?: SessionTrace;
  readonly workResults?: readonly EnvironmentWorkResults[];
  readonly collection: readonly CollectionHealth[];
  readonly windows: readonly AccountWindow[];
  readonly budgets: readonly BudgetStatus[];
  /** Files that could not be read, already free of secrets and file contents */
  readonly problems: readonly string[];
  /** Configured profiles with no quota observations in the ledger. */
  readonly missingProfiles?: readonly { readonly source: string; readonly account: string }[];
}
