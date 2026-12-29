import type { Config } from '../config/schema.ts';
import { errorMessage } from '../core/errors.ts';
import { labelLedgerMonth } from '../core/ledger/account-aliases.ts';
import type { LedgerMonth } from '../core/ledger/schema.ts';
import { decrypt } from '../crypto/age.ts';
import {
  listEnvs,
  listMonthFiles,
  type MonthFile,
  readMonthFile,
  ReadLimitError,
  type ReadBudget,
} from '../storage/month-files.ts';
import type { AppContext } from './context.ts';
import { readIdentities } from './keys.ts';
import { PLAINTEXT_MIGRATION_WARNING } from './store.ts';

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

/** Limits and diagnostics for a read of the local ledger. */
export interface LedgerReadOptions {
  /** Include the reminder to disable plaintext migration after reading plaintext. */
  readonly warnPlaintextMigration?: boolean;
  /** Total bytes to read from storage. */
  readonly maxReadBytes?: number;
  /** Read only the specified calendar months. */
  readonly months?: ReadonlySet<string>;
}

async function ledgerIdentities(config: Config, ctx: AppContext): Promise<readonly string[]> {
  const files = [config.dashboard.identityFile, config.encryption.enabled ? config.encryption.identityFile : undefined];
  const identities: string[] = [];
  for (const file of files) {
    if (file !== undefined) identities.push(...(await readIdentities(file, ctx.environment.platform)));
  }
  return identities;
}

/** Reads and labels validated ledger months from disk without syncing storage. */
export async function readLedgerMonths(config: Config, ctx: AppContext, options: LedgerReadOptions = {}) {
  const problems: string[] = [];
  const identities = await ledgerIdentities(config, ctx);
  let readPlaintext = false;
  const encryptedOnly = config.encryption.enabled && !config.encryption.allowPlaintextMigration;
  const warnIgnoredPlaintext = encryptedOnly ? (problem: string) => problems.push(problem) : undefined;
  const envs = await listEnvs(config.storage.path);
  if (envs.length > MAX_ENVS)
    problems.push(`${envs.length - MAX_ENVS} machine folders over the limit of ${MAX_ENVS} were skipped`);
  const selected: MonthFile[] = [];
  for (const env of envs.slice(0, MAX_ENVS)) {
    // Newest months first, so the limit drops the oldest history rather than the current month.
    const files = [...(await listMonthFiles(config.storage.path, env, warnIgnoredPlaintext, options.months))].sort(
      readingOrder,
    );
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
      problems.push(`${file.env}: ${file.month}: ${errorMessage(error)}`);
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
  const namedMonths = months.map((month) => labelLedgerMonth(month, config.accountAliases[month.env]));
  return { months, namedMonths, problems, budget, identities };
}
