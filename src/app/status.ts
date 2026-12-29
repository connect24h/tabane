// Status reads local CLI records and can also merge observations already on disk.

import { stat } from 'node:fs/promises';
import type { Config } from '../config/schema.ts';
import { errorMessage, TabaneError } from '../core/errors.ts';
import { accountWindows, type AccountWindow } from '../core/goals/accounts.ts';
import { observationDate } from '../core/limit-cycles.ts';
import { labelLimitSnapshot } from '../core/ledger/account-aliases.ts';
import { LEDGER_VERSION, type LedgerMonth } from '../core/ledger/schema.ts';
import { addDays, dayIn, monthOf } from '../core/time.ts';
import type { Id } from '../core/usage.ts';
import type { AppContext } from './context.ts';
import { readLedgerMonths } from './ledger-data.ts';
import { readSources } from './read-sources.ts';
import { buildSources } from './sources.ts';

/** Rate-limit windows and failures from status. */
export interface LocalStatus {
  readonly ledgerState?: 'ok' | 'empty' | 'partial' | 'unavailable';
  readonly windows: readonly AccountWindow[];
  /** Source and ledger read failures */
  readonly failures: readonly string[];
  /** Databases per source that could not be read completely; quota windows do not depend on them */
  readonly unreadableDatabases: Readonly<Record<Id, number>>;
  /** true when any window is at or above the warning threshold */
  readonly warning: boolean;
}

/** Reads recent local observations and optionally merges in the latest months already on disk. */
export async function localStatus(
  config: Config,
  ctx: AppContext,
  options: { readonly ledger?: boolean } = {},
): Promise<LocalStatus> {
  const now = ctx.now();
  const built = await buildSources(config, ctx, { writeState: false });
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const outcomes = await readSources(
    built.sources.filter((source) => source.id !== 'openrouter'),
    { since, now, timeoutMs: 30_000 },
  );

  const months: LedgerMonth[] = [];
  const failures: string[] = [...built.problems];
  const unreadableDatabases: Record<Id, number> = {};
  const aliases = config.accountAliases[config.env];
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      failures.push(`${outcome.id}: ${outcome.error}`);
      continue;
    }
    if (outcome.reading.unreadableDatabases !== undefined) {
      unreadableDatabases[outcome.id] = outcome.reading.unreadableDatabases;
    }
    if (outcome.reading.limits === undefined) continue;
    const snapshot = labelLimitSnapshot(outcome.reading.limits, aliases?.[outcome.id]);
    let invalidTimestamp = false;
    for (const { observedAt: perWindow, ...window } of snapshot.windows) {
      const observedAt = perWindow ?? snapshot.observedAt;
      if (observedAt === null || window.usedPercent === null) continue;
      const instant = observationDate(observedAt);
      if (instant === null) {
        invalidTimestamp = true;
        continue;
      }
      const day = dayIn(instant, config.timeZone);
      months.push({
        version: LEDGER_VERSION,
        env: config.env,
        month: monthOf(day),
        updatedAt: observedAt,
        days: {},
        limits: { [day]: { [outcome.id]: [{ ...window, observedAt }] } },
      });
    }
    if (invalidTimestamp) failures.push(`${outcome.id}: invalid limit snapshot observedAt`);
  }
  let ledgerState: LocalStatus['ledgerState'];
  if (options.ledger === true) {
    const current = monthOf(dayIn(now, config.timeZone));
    try {
      const root = await stat(config.storage.path).catch(() => undefined);
      if (!root?.isDirectory()) throw new TabaneError('LEDGER_UNREADABLE', 'Cannot open local ledger folder');
      const ledger = await readLedgerMonths(config, ctx, {
        months: new Set([current, monthOf(addDays(`${current}-01`, -1))]),
      });
      ledgerState = ledger.problems.length ? 'partial' : ledger.namedMonths.length ? 'ok' : 'empty';
      failures.push(...ledger.problems);
      months.push(...ledger.namedMonths);
    } catch (error) {
      ledgerState = 'unavailable';
      failures.push(errorMessage(error));
    }
  }
  // Old ledger windows would make a source with a fresh window look outdated to schedulers.
  const windows = accountWindows(months, now, config.goals.warnPercent).filter(
    (window) =>
      window.source !== 'openrouter' &&
      (options.ledger !== true ||
        (Date.parse(window.observedAt) >= since.getTime() && !(window.stale && window.level === 'reset'))),
  );
  return {
    ...(ledgerState && { ledgerState }),
    windows,
    failures,
    unreadableDatabases,
    warning: windows.some((w) => w.level === 'warning'),
  };
}
