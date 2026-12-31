// The "activity" mode: daily tokens and cost per model from GET /activity (management key).
// The endpoint covers the last 30 days; older days stay in the ledger because only days inside
// the recount window are replaced.

import { dayIn, startOfDay } from '../../core/time.ts';
import type { UsageEvent } from '../../core/usage.ts';
import {
  isValidEventTimestamp,
  parseEventTimestamp,
  withDroppedEvents,
  type SourceContext,
  type SourceReading,
} from '../source.ts';
import { activityRowSchema } from './api.ts';

/**
 * Which ledger day a UTC day reported by OpenRouter is filed under.
 * - "utc-noon": the day's 12:00 UTC instant, wherever that falls in the ledger's zone.
 * - "reported": the date OpenRouter reported, read as a calendar day of the ledger's zone.
 */
export type ActivityDay = 'utc-noon' | 'reported';

export interface ActivityPlacement {
  readonly activityDay: ActivityDay;
  /** The ledger's zone; only "reported" needs it */
  readonly timeZone: string;
}

const DEFAULT_PLACEMENT: ActivityPlacement = { activityDay: 'utc-noon', timeZone: 'UTC' };
const HALF_DAY_MS = 12 * 60 * 60 * 1000;

/**
 * The instant that stands for a reported day, or null when the day is before the recount window.
 *
 * "utc-noon" falls on the reported date in every zone from UTC-12 to UTC+11, but on the next date in
 * UTC+12 and later: there 31 December is filed under 1 January. It stays the default because
 * existing ledgers were written with it.
 *
 * "reported" uses the middle of the reported date in the ledger's zone, so the ledger shows the
 * dates OpenRouter shows in every zone. The window is compared by day, and the instant is kept at
 * or after `since`, so a day is either read whole or not at all. West of UTC the newest reported
 * date can be the ledger's tomorrow; it is kept, since the ledger counts by date.
 */
function placeDay(utcNoon: Date, date: string, since: Date, placement: ActivityPlacement): Date | null {
  if (placement.activityDay === 'utc-noon') return utcNoon < since ? null : utcNoon;
  if (date < dayIn(since, placement.timeZone)) return null;
  const noon = startOfDay(date, placement.timeZone).getTime() + HALF_DAY_MS;
  return new Date(Math.max(noon, since.getTime()));
}

/**
 * Converts activity rows to one event per UTC day and model. Rows are per provider endpoint, so
 * rows of the same day and model are summed first. OpenRouter only reports whole UTC days, so the
 * placement decides the ledger date and cannot move usage between reported days.
 *
 * input excludes cached tokens (prompt_tokens counts both); output is completion_tokens, which
 * already includes reasoning tokens.
 */
export function readActivity(
  rows: readonly unknown[],
  { since, now }: Pick<SourceContext, 'since' | 'now'>,
  placement: ActivityPlacement = DEFAULT_PLACEMENT,
): SourceReading {
  let droppedEvents = 0;
  const totals = new Map<
    string,
    { at: Date; model: string; input: number; cached: number; output: number; cost: number; requests: number }
  >();
  for (const raw of rows) {
    const result = activityRowSchema.safeParse(raw);
    if (!result.success) {
      droppedEvents++;
      continue;
    }
    const row = result.data;
    const utcNoon = parseEventTimestamp(`${row.date}T12:00:00Z`);
    if (!isValidEventTimestamp(utcNoon, now)) {
      droppedEvents++;
      continue;
    }
    const at = placeDay(utcNoon, row.date, since, placement);
    if (at === null) continue;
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
