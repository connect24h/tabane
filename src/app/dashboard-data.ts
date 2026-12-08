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
import { listEnvs, listMonthFiles, readMonthFile } from '../storage/month-files.ts';
import type { AppContext } from './context.ts';
import { readIdentities } from './keys.ts';
import { openConfiguredStore, PLAINTEXT_MIGRATION_WARNING } from './store.ts';

/** Bounds on what one dashboard render decrypts, so a flooded storage folder cannot stall it. */
const MAX_ENVS = 100;
const MAX_MONTHS_PER_ENV = 240;

/** Synchronization policy for assembling a dashboard snapshot. */
export interface DashboardOptions {
  /** Pull the storage first (git pull). Off for repeated renders within one `serve` session. */
  readonly sync?: boolean;
  /** Include the reminder to disable plaintext migration in a built report. */
  readonly warnPlaintextMigration?: boolean;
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
 * Reads every machine's months from storage and evaluates the goals. A month that cannot be read is
 * reported as a problem and left out; it never stops the dashboard.
 */
export async function loadDashboardInput(
  config: Config,
  ctx: AppContext,
  options: DashboardOptions = {},
): Promise<DashboardInput> {
  const now = ctx.now();
  if (options.sync === true) await openConfiguredStore(config, ctx).syncAll();

  const identities = await dashboardIdentities(config, ctx);
  const months: LedgerMonth[] = [];
  const problems: string[] = [];
  let readPlaintext = false;
  const encryptedOnly = config.encryption.enabled && !config.encryption.allowPlaintextMigration;
  const warnIgnoredPlaintext = encryptedOnly ? (problem: string) => problems.push(problem) : undefined;
  const envs = await listEnvs(config.storage.path);
  if (envs.length > MAX_ENVS)
    problems.push(`${envs.length - MAX_ENVS} machine folders over the limit of ${MAX_ENVS} were skipped`);
  for (const env of envs.slice(0, MAX_ENVS)) {
    // Newest months first, so the limit drops the oldest history rather than the current month.
    const files = [...(await listMonthFiles(config.storage.path, env, warnIgnoredPlaintext))].sort((a, b) =>
      b.month.localeCompare(a.month),
    );
    if (files.length > MAX_MONTHS_PER_ENV) {
      problems.push(
        `${env}: ${files.length - MAX_MONTHS_PER_ENV} months over the limit of ${MAX_MONTHS_PER_ENV} were skipped`,
      );
    }
    for (const file of files.slice(0, MAX_MONTHS_PER_ENV)) {
      if (file.duplicates?.length) {
        problems.push(`${env}: ${file.month}: ignored ${file.duplicates.length} duplicate plaintext month file(s)`);
      }
      try {
        months.push(await readMonthFile(file, identities, { decrypt }));
        if (!file.encrypted) readPlaintext = true;
      } catch (error) {
        problems.push(errorMessage(error));
      }
    }
  }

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
  return {
    generatedAt: now.toISOString(),
    timeZone: config.timeZone,
    lang: config.dashboard.lang,
    defaultTheme: config.dashboard.defaultTheme,
    links: config.dashboard.links,
    cautionPercent,
    warnPercent,
    months,
    collection: collectionHealth(months, now, config.dashboard.staleCollectHours),
    windows: accountWindows(namedMonths, now, warnPercent),
    budgets: Object.entries(monthlyBudgetUsd).map(([source, budget]) =>
      evaluateBudget(source, spend.get(source) ?? 0, budget, now, config.timeZone, warnPercent),
    ),
    problems,
  };
}
