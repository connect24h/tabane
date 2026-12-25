// The "credits" mode: spend only, with an ordinary API key. GET /key reports the key's total spend
// and today's spend but no history, so tabane keeps a small local state file with the last total
// and the spend it attributed to each day.

import { readFile, stat } from 'node:fs/promises';
import { z } from 'zod';
import { TabaneError } from '../../core/errors.ts';
import { daySchema } from '../../core/ledger/schema.ts';
import { addDays, dayIn, startOfDay, type Day } from '../../core/time.ts';
import { ZERO_TOKENS, type LimitSnapshot, type UsageEvent } from '../../core/usage.ts';
import type { KeyInfo } from './api.ts';
import { writePrivateFile } from '../../io/files.ts';

/** Days older than this are dropped from the state; the ledger already holds them. */
const KEEP_DAYS = 62;
const MAX_STATE_BYTES = 1024 * 1024;
const HALF_DAY_MS = 12 * 60 * 60 * 1000;

export const creditsStateSchema = z
  .strictObject({
    version: z.literal(1),
    /** The key's total spend (USD) at the last run */
    lastTotalUsd: z.number().nonnegative(),
    /** day (in the ledger's zone) -> USD attributed to it */
    days: z.record(daySchema, z.number().nonnegative()).readonly(),
  })
  .readonly();
export type CreditsState = z.output<typeof creditsStateSchema>;

/** Rounds away floating-point noise from repeated subtraction (OpenRouter reports far fewer digits). */
const round = (usd: number): number => Math.round(usd * 1e8) / 1e8;

/**
 * Records one observation of the key. The spend since the previous run is attributed to `today`;
 * on the first run the key's own `usage_daily` is used. A total lower than before (a new key behind
 * the same variable) counts as no spend and becomes the new baseline.
 */
export function recordCredits(previous: CreditsState | null, key: KeyInfo, today: Day): CreditsState {
  const spent = previous === null ? key.usage_daily : Math.max(0, key.usage - previous.lastTotalUsd);
  const oldest = addDays(today, -KEEP_DAYS);
  const days: Record<string, number> = {};
  for (const [day, usd] of Object.entries(previous?.days ?? {})) if (day >= oldest) days[day] = usd;
  if (spent > 0) days[today] = round((days[today] ?? 0) + spent);
  return { version: 1, lastTotalUsd: key.usage, days };
}

/**
 * One "spend" event per recorded day from the day of `since` to the day of `now` in the ledger's
 * zone. Each event is placed at noon of its day, moved into [since, now] so it is never before the
 * window or in the future. Days after today (left by a clock that went back) stay in the state and
 * are reported once their day comes, instead of being folded into today.
 */
export function creditEvents(state: CreditsState, since: Date, now: Date, timeZone: string): UsageEvent[] {
  const firstDay = dayIn(since, timeZone);
  const lastDay = dayIn(now, timeZone);
  return Object.entries(state.days)
    .filter(([day]) => day >= firstDay && day <= lastDay)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, usd]) => {
      const noon = startOfDay(day, timeZone).getTime() + HALF_DAY_MS;
      const at = new Date(Math.min(Math.max(noon, since.getTime()), now.getTime()));
      return { at, model: 'spend', tokens: ZERO_TOKENS, costUsd: usd };
    });
}

/** The key's spending limit as a rate-limit window, when the key has one. */
export function keyLimit(key: KeyInfo, now: Date): LimitSnapshot | undefined {
  if (key.limit === null || key.limit === undefined || key.limit <= 0) return undefined;
  const used =
    key.limit_remaining === null || key.limit_remaining === undefined ? key.usage : key.limit - key.limit_remaining;
  const usedPercent = Math.min(100, Math.max(0, (used / key.limit) * 100));
  return {
    windows: [{ name: 'key limit', usedPercent: Math.round(usedPercent * 10) / 10, resetsAt: null }],
    observedAt: now.toISOString(),
    notes: [],
  };
}

/**
 * Reads the state file; null when there is none yet.
 * @throws TabaneError SOURCE_INVALID when the file exists but is not a state file
 */
export async function readCreditsState(file: string): Promise<CreditsState | null> {
  let text: string;
  try {
    const info = await stat(file);
    if (info.size > MAX_STATE_BYTES) throw new Error('too large');
    text = await readFile(file, 'utf-8');
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return null;
    throw new TabaneError('SOURCE_INVALID', `Cannot read the OpenRouter state file ${file}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = undefined;
  }
  const result = creditsStateSchema.safeParse(raw);
  if (!result.success) {
    // Starting over silently would attribute the key's whole day to the wrong history; say so instead.
    throw new TabaneError('SOURCE_INVALID', `${file} is not an OpenRouter state file; delete it to start over`);
  }
  return result.data;
}

/** Writes the state file atomically with mode 600 (it reveals spend, though no secret). */
export async function writeCreditsState(file: string, state: CreditsState): Promise<void> {
  await writePrivateFile(file, `${JSON.stringify(state)}\n`);
}
