// `tabane status` and `tabane watch`: the current rate-limit usage on this machine, read straight
// from the local CLI records (no storage, no network for the CLI sources), so it is fast enough
// for a status line and runs every 15 minutes without sending anything anywhere.

import type { Config } from '../config/schema.ts';
import { accountWindows, type AccountWindow } from '../core/goals/accounts.ts';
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
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      failures.push(`${outcome.id}: ${outcome.error}`);
      continue;
    }
    const snapshot = outcome.reading.limits;
    if (snapshot === undefined || snapshot.observedAt === null) continue;
    const { observedAt } = snapshot;
    const instant = new Date(observedAt);
    if (!Number.isFinite(instant.getTime())) {
      failures.push(`${outcome.id}: invalid limit snapshot observedAt`);
      continue;
    }
    const day = dayIn(instant, config.timeZone);
    for (const [index, window] of snapshot.windows.entries()) {
      if (window.usedPercent === null) continue;
      // A single local snapshot can contain several accounts for the same normalized window.
      // Give each simultaneous window a separate slot through the ledger's latest-per-env step.
      months.push({
        version: LEDGER_VERSION,
        env: `local-${String(index).padStart(2, '0')}`,
        month: monthOf(day),
        updatedAt: observedAt,
        days: {},
        limits: { [day]: { [outcome.id]: [{ ...window, observedAt }] } },
      });
    }
  }
  const windows = accountWindows(months, now, config.goals.warnPercent).map((window) => ({
    ...window,
    envs: [config.env],
    observingEnv: config.env,
  }));
  return { windows, failures, warning: windows.some((w) => w.level === 'warning') };
}
