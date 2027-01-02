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
  /** Invalid usage records discarded per source during the local read */
  readonly droppedEvents: Readonly<Record<Id, number>>;
  /** Databases per source that could not be read completely; quota windows do not depend on them */
  readonly unreadableDatabases: Readonly<Record<Id, number>>;
  /** Declarative files per source that could not be read completely */
  readonly unreadableFiles: Readonly<Record<Id, number>>;
  /** true when any window is at or above the warning threshold */
  readonly warning: boolean;
}

/** Drops limit readings observed before the given time; a reading exactly at that time stays. */
function withoutReadingsBefore(month: LedgerMonth, since: Date): LedgerMonth {
  const limits = Object.fromEntries(
    Object.entries(month.limits).map(([day, sources]) => [
      day,
      Object.fromEntries(
        Object.entries(sources).map(([source, readings]) => [
          source,
          readings.filter((reading) => Date.parse(reading.observedAt) >= since.getTime()),
        ]),
      ),
    ]),
  );
  return { ...month, limits };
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
  const droppedEvents: Record<Id, number> = {};
  const unreadableDatabases: Record<Id, number> = {};
  const unreadableFiles: Record<Id, number> = {};
  const aliases = config.accountAliases[config.env];
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      failures.push(`${outcome.id}: ${outcome.error}`);
      continue;
    }
    if (outcome.reading.droppedEvents !== undefined) droppedEvents[outcome.id] = outcome.reading.droppedEvents;
    if (outcome.reading.unreadableDatabases !== undefined) {
      unreadableDatabases[outcome.id] = outcome.reading.unreadableDatabases;
    }
    if (outcome.reading.unreadableFiles !== undefined) unreadableFiles[outcome.id] = outcome.reading.unreadableFiles;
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
  // Merging takes the highest usage across machines, so outdated readings must be dropped before it.
  const recent = options.ledger === true ? months.map((month) => withoutReadingsBefore(month, since)) : months;
  // Old ledger windows would make a source with a fresh window look outdated to schedulers.
  const windows = accountWindows(recent, now, config.goals.warnPercent).filter(
    (window) =>
      window.source !== 'openrouter' && (options.ledger !== true || !(window.stale && window.level === 'reset')),
  );
  return {
    ...(ledgerState && { ledgerState }),
    windows,
    failures,
    droppedEvents,
    unreadableDatabases,
    unreadableFiles,
    warning: windows.some((w) => w.level === 'warning'),
  };
}
