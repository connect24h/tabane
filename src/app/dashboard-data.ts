import type { Config } from '../config/schema.ts';
import { evaluateBudget, monthlySpend } from '../core/goals/budgets.ts';
import { accountWindows } from '../core/goals/accounts.ts';
import { collectionHealth } from '../core/goals/collection.ts';
import { labelLedgerMonth } from '../core/ledger/account-aliases.ts';
import type { LedgerMonth } from '../core/ledger/schema.ts';
import { errorMessage } from '../core/errors.ts';
import { dayIn, monthOf } from '../core/time.ts';
import { decrypt } from '../crypto/age.ts';
import type { DashboardInput } from '../dashboard/input.ts';
import {
  listEnvs,
  listMonthFiles,
  type MonthFile,
  readMonthFile,
  ReadLimitError,
  type ReadBudget,
} from '../storage/month-files.ts';
import { readWorkFiles } from '../storage/work-files.ts';
import type { AppContext } from './context.ts';
import { readIdentities } from './keys.ts';
import { openConfiguredStore, PLAINTEXT_MIGRATION_WARNING } from './store.ts';

/** Bounds on what one dashboard render decrypts, so a flooded storage folder cannot stall it. */
const MAX_ENVS = 100;
const MAX_MONTHS_PER_ENV = 240;
/**
 * Total month-file bytes one load reads (and so decrypts). A heavy machine month is a few hundred KiB, so
 * this holds hundreds of months; without it, 100 folders of 240 files of 8 MiB could take minutes and GiBs.
 */
export const MAX_DASHBOARD_READ_BYTES = 64 * 1024 * 1024;

function formatBytes(bytes: number): string {
  const mebibytes = bytes / (1024 * 1024);
  return Number.isInteger(mebibytes) ? `${mebibytes} MiB` : `${bytes} bytes`;
}

/** Every machine's newest month first, then the month before, machines alphabetically within a month. */
function readingOrder(a: MonthFile, b: MonthFile): number {
  return b.month.localeCompare(a.month) || (a.env < b.env ? -1 : a.env > b.env ? 1 : 0);
}

/** Synchronization policy for assembling a dashboard snapshot. */
export interface DashboardOptions {
  /** Pull the storage first (git pull). Off for repeated renders within one `serve` session. */
  readonly sync?: boolean;
  /** Include the reminder to disable plaintext migration in a built report. */
  readonly warnPlaintextMigration?: boolean;
  /** Usage-only consumers can skip work snapshots. */
  readonly includeWork?: boolean;
  /** Reports work snapshots that could not be loaded. */
  readonly warnWork?: (problem: string) => void;
  /** Total bytes to read from storage; defaults to {@link MAX_DASHBOARD_READ_BYTES}. */
  readonly maxReadBytes?: number;
}

async function dashboardIdentities(config: Config, ctx: AppContext): Promise<readonly string[]> {
  const files = [config.dashboard.identityFile, config.encryption.enabled ? config.encryption.identityFile : undefined];
  const identities: string[] = [];
  for (const file of files) {
    if (file !== undefined) identities.push(...(await readIdentities(file, ctx.environment.platform)));
  }
  return identities;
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

  const identities = await dashboardIdentities(config, ctx);
  let readPlaintext = false;
  const encryptedOnly = config.encryption.enabled && !config.encryption.allowPlaintextMigration;
  const warnIgnoredPlaintext = encryptedOnly ? (problem: string) => problems.push(problem) : undefined;
  const envs = await listEnvs(config.storage.path);
  if (envs.length > MAX_ENVS)
    problems.push(`${envs.length - MAX_ENVS} machine folders over the limit of ${MAX_ENVS} were skipped`);
  const selected: MonthFile[] = [];
  for (const env of envs.slice(0, MAX_ENVS)) {
    // Newest months first, so the limit drops the oldest history rather than the current month.
    const files = [...(await listMonthFiles(config.storage.path, env, warnIgnoredPlaintext))].sort(readingOrder);
    if (files.length > MAX_MONTHS_PER_ENV) {
      problems.push(
        `${env}: ${files.length - MAX_MONTHS_PER_ENV} months over the limit of ${MAX_MONTHS_PER_ENV} were skipped`,
      );
    }
    selected.push(...files.slice(0, MAX_MONTHS_PER_ENV));
  }
  // A deterministic order makes the total limit keep the same months on every load.
  selected.sort(readingOrder);
  const maxReadBytes = options.maxReadBytes ?? MAX_DASHBOARD_READ_BYTES;
  const budget: ReadBudget = { remainingBytes: maxReadBytes };
  const read: { readonly file: MonthFile; readonly month: LedgerMonth }[] = [];
  for (const [index, file] of selected.entries()) {
    if (file.duplicates?.length) {
      problems.push(`${file.env}: ${file.month}: ignored ${file.duplicates.length} duplicate plaintext month file(s)`);
    }
    try {
      read.push({ file, month: await readMonthFile(file, identities, { decrypt }, budget) });
      if (!file.encrypted) readPlaintext = true;
    } catch (error) {
      if (error instanceof ReadLimitError) {
        problems.push(
          `${selected.length - index} month files over the total read limit of ${formatBytes(maxReadBytes)} were skipped, starting with ${file.env}: ${file.month}`,
        );
        break;
      }
      problems.push(errorMessage(error));
    }
  }
  // Present months grouped by machine, as before the total limit changed the reading order.
  const months = read
    .sort((a, b) => (a.file.env < b.file.env ? -1 : a.file.env > b.file.env ? 1 : readingOrder(a.file, b.file)))
    .map(({ month }) => month);

  if (
    options.warnPlaintextMigration === true &&
    config.encryption.enabled &&
    config.encryption.allowPlaintextMigration &&
    readPlaintext
  ) {
    problems.push(PLAINTEXT_MIGRATION_WARNING);
  }
  const { cautionPercent, warnPercent, monthlyBudgetUsd } = config.goals;
  const spend = monthlySpend(months, monthOf(dayIn(now, config.timeZone)));
  const namedMonths = months.map((month) => labelLedgerMonth(month, config.accountAliases[month.env]));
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
  };
}
