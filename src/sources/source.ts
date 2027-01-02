// The contract every usage source implements: built-in readers, declarative definitions and
// local code plugins alike. See docs/ARCHITECTURE.md.

import { instantOfWallClock } from '../core/time.ts';
import type { Id, LimitSnapshot, UsageEvent } from '../core/usage.ts';

export interface SourceContext {
  /** Read records at or after this instant. */
  readonly since: Date;
  readonly now: Date;
  readonly signal: AbortSignal;
}

export interface SourceReading {
  readonly events: readonly UsageEvent[];
  readonly limits?: LimitSnapshot;
  /** Invalid usage records reported by the reader, including records with invalid timestamps. */
  readonly droppedEvents?: number;
  /** Databases that could not be read completely, so some of their usage may be missing from `events`. */
  readonly unreadableDatabases?: number;
  /** Source files that could not be read completely, excluding individual malformed records. */
  readonly unreadableFiles?: number;
}

export interface Source {
  readonly id: Id;
  read(ctx: SourceContext): Promise<SourceReading>;
}

/** Outcome of reading one source. A failure is a value, so one broken source never stops the others. */
export type SourceOutcome =
  | { readonly id: Id; readonly ok: true; readonly reading: SourceReading }
  | { readonly id: Id; readonly ok: false; readonly error: string };

const EARLIEST_EVENT_MS = Date.UTC(2000, 0, 1);
const FUTURE_TOLERANCE_MS = 2 * 24 * 60 * 60 * 1000;
const FIRST_EXTENDED_YEAR_MS = Date.UTC(10_000, 0, 1);
const CALENDAR_DATE = /^\s*(\d{4}-\d{2}-\d{2})(?=[Tt\s]|$)/;

/** Parses a log timestamp while rejecting dates that Date would silently roll into the next month. */
export function parseEventTimestamp(value: unknown): Date {
  if (typeof value !== 'string') return new Date(NaN);
  const day = CALENDAR_DATE.exec(value)?.[1];
  if (day !== undefined) {
    const midnight = new Date(day + 'T00:00:00Z');
    if (!Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(day)) return new Date(NaN);
  }
  return new Date(value);
}

/** An ISO date, or date and time, without Z, a zone name or a numeric offset. */
const OFFSETLESS_ISO = /^\s*\d{4}-\d{2}-\d{2}(?:[Tt\s][\d\s:.]*(?:[AaPp][Mm])?)?\s*$/;

/**
 * Like `parseEventTimestamp`, but reads an ISO value without an offset in `timeZone` instead of the
 * process's zone. A date alone is the start of that day. Every other value is read the same way.
 */
export function parseEventTimestampIn(value: unknown, timeZone: string): Date {
  const at = parseEventTimestamp(value);
  if (typeof value !== 'string' || !Number.isFinite(at.getTime()) || !OFFSETLESS_ISO.test(value)) return at;
  // Date accepts "T10:00Z" only without a space before the Z, and "10:00 PM Z" only with one.
  const wallClock = [new Date(`${value}Z`), new Date(`${value} Z`)].find((date) => Number.isFinite(date.getTime()));
  return wallClock === undefined ? at : instantOfWallClock(wallClock, timeZone);
}

/** Tests the timestamp independently of the recount window, which may omit valid older events. */
export function isValidEventTimestamp(at: Date, now: Date): boolean {
  const time = at.getTime();
  return time >= EARLIEST_EVENT_MS && time < FIRST_EXTENDED_YEAR_MS && time <= now.getTime() + FUTURE_TOLERANCE_MS;
}

/** Adds the number of invalid usage records discarded by the reader. */
export function withDroppedEvents(reading: SourceReading, count: number): SourceReading {
  return count === 0 ? reading : { ...reading, droppedEvents: count };
}

/** Adds a count of databases whose usage may be missing because they could not be read completely. */
export function withUnreadableDatabases(reading: SourceReading, count: number): SourceReading {
  return count === 0 ? reading : { ...reading, unreadableDatabases: count };
}
