// The "activity" mode: daily tokens and cost per model from GET /activity (management key).
// The endpoint covers the last 30 days; older days stay in the ledger because only days inside
// the recount window are replaced.

import type { UsageEvent } from '../../core/usage.ts';
import {
  isValidEventTimestamp,
  parseEventTimestamp,
  withDroppedEvents,
  type SourceContext,
  type SourceReading,
} from '../source.ts';
import type { ActivityRow } from './api.ts';

/**
 * Converts activity rows to one event per UTC day and model. Rows are per provider endpoint, so
 * rows of the same day and model are summed first.
 *
 * Each day is placed at 12:00 UTC. That instant falls on the same calendar date in every zone from
 * UTC-12 to UTC+11, so the ledger, which counts days in the user's zone, files it under the date
 * OpenRouter reported. In UTC+12 and later it lands on the next date; OpenRouter only reports
 * whole UTC days, so no placement can be exact there.
 *
 * input excludes cached tokens (prompt_tokens counts both); output is completion_tokens, which
 * already includes reasoning tokens.
 */
export function readActivity(
  rows: readonly ActivityRow[],
  { since, now }: Pick<SourceContext, 'since' | 'now'>,
): SourceReading {
  let droppedEvents = 0;
  const totals = new Map<
    string,
    { at: Date; model: string; input: number; cached: number; output: number; cost: number; requests: number }
  >();
  for (const row of rows) {
    const at = parseEventTimestamp(`${row.date}T12:00:00Z`);
    if (!isValidEventTimestamp(at, now)) {
      droppedEvents++;
      continue;
    }
    if (at < since) continue;
    const key = JSON.stringify([row.date, row.model]);
    const total = totals.get(key) ?? {
      at,
      model: row.model,
      input: 0,
      cached: 0,
      output: 0,
      cost: 0,
      requests: 0,
    };
    totals.set(key, {
      ...total,
      input: total.input + Math.max(0, row.prompt_tokens - row.cached_tokens),
      cached: total.cached + row.cached_tokens,
      output: total.output + row.completion_tokens,
      cost: total.cost + row.usage,
      requests: total.requests + row.requests,
    });
  }

  const events: UsageEvent[] = [];
  for (const total of totals.values()) {
    events.push({
      at: total.at,
      model: total.model,
      tokens: { input: total.input, cachedInput: total.cached, cacheWrite: 0, output: total.output },
      costUsd: total.cost,
      count: total.requests,
    });
  }
  events.sort((a, b) => a.at.getTime() - b.at.getTime() || (a.model < b.model ? -1 : 1));
  return withDroppedEvents({ events }, droppedEvents);
}
