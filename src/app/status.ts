// `tabane status` and `tabane watch`: the current rate-limit usage on this machine, read straight
// from the local CLI records (no storage, no network for the CLI sources), so it is fast enough
// for a status line and runs every 15 minutes without sending anything anywhere.

import type { Config } from '../config/schema.ts';
import { evaluateWindow, normalizeWindowName, type WindowStatus } from '../core/goals/windows.ts';
import type { AppContext } from './context.ts';
import { readSources } from './read-sources.ts';
import { buildSources } from './sources.ts';

/** Local rate limits and failures, without reading shared storage or network sources. */
export interface LocalStatus {
  readonly windows: readonly WindowStatus[];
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

  const windows: WindowStatus[] = [];
  const failures: string[] = [...built.problems];
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      failures.push(`${outcome.id}: ${outcome.error}`);
      continue;
    }
    const snapshot = outcome.reading.limits;
    if (!snapshot?.observedAt) continue;
    for (const window of snapshot.windows) {
      if (window.usedPercent === null) continue;
      windows.push(
        evaluateWindow(
          {
            source: outcome.id,
            env: config.env,
            name: normalizeWindowName(window.name),
            usedPercent: window.usedPercent,
            resetsAt: window.resetsAt,
            observedAt: snapshot.observedAt,
          },
          now,
          config.goals.warnPercent,
        ),
      );
    }
  }
  return { windows, failures, warning: windows.some((w) => w.level === 'warning') };
}
