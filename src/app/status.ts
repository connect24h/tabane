// `tabane status` and `tabane watch`: the current rate-limit usage on this machine, read straight
// from the local CLI records (no storage, no network for the CLI sources), so it is fast enough
// for a status line and runs every 15 minutes without sending anything anywhere.

import type { Config } from '../config/schema.ts';
import { accountWindows, type AccountWindow } from '../core/goals/accounts.ts';
import { observationDate } from '../core/limit-cycles.ts';
import { labelLimitSnapshot } from '../core/ledger/account-aliases.ts';
import { LEDGER_VERSION, type LedgerMonth } from '../core/ledger/schema.ts';
import { dayIn, monthOf } from '../core/time.ts';
import type { AppContext } from './context.ts';
import { readSources } from './read-sources.ts';
import { buildSources } from './sources.ts';

/** Local rate limits and failures, without reading shared storage or network sources. */
export interface LocalStatus {
  readonly windows: readonly AccountWindow[];
  /** Sources that failed to report */
  readonly failures: readonly string[];
  /** true when any window is at or above the warning threshold */
  readonly warning: boolean;
}

/** Reads recent local limit observations without fetching or updating OpenRouter credit state. */
export async function localStatus(config: Config, ctx: AppContext): Promise<LocalStatus> {
  const now = ctx.now();
  const built = await buildSources(config, ctx);
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const outcomes = await readSources(
    built.sources.filter((source) => source.id !== 'openrouter'),
    { since, now, timeoutMs: 30_000 },
  );

  const months: LedgerMonth[] = [];
  const failures: string[] = [...built.problems];
  const aliases = config.accountAliases[config.env];
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      failures.push(`${outcome.id}: ${outcome.error}`);
      continue;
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
  const windows = accountWindows(months, now, config.goals.warnPercent);
  return { windows, failures, warning: windows.some((w) => w.level === 'warning') };
}
