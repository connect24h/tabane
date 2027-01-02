// Calendar days in an IANA time zone. Every machine in one ledger should count days in the same
// zone, so that "2026-12-03" means the same day everywhere.

/** A calendar day, "YYYY-MM-DD". */
export type Day = string;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

interface WallClock {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

function wallClock(epochMs: number, timeZone: string): WallClock {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const part of formatterFor(timeZone).formatToParts(new Date(epochMs))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year ?? 0,
    month: parts.month ?? 1,
    day: parts.day ?? 1,
    hour: parts.hour ?? 0,
    minute: parts.minute ?? 0,
    second: parts.second ?? 0,
  };
}

/** Whether the runtime knows this IANA time zone name. */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    formatterFor(timeZone);
    return true;
  } catch {
    return false;
  }
}

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** The calendar day ("YYYY-MM-DD") of an instant in a zone. */
export function dayIn(at: Date, timeZone: string): Day {
  const w = wallClock(at.getTime(), timeZone);
  return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`;
}

/** UTC offsets span -12:00 to +14:00, so a day starts within 15 hours of its UTC midnight. */
const SEARCH_RADIUS_MS = 15 * 60 * 60 * 1000;

/**
 * The first instant of a calendar day in a zone. Usually 00:00 on the wall clock, but where a DST
 * change happens at midnight (for example America/Havana) the day starts at 01:00. Days never go
 * backwards as time moves forward, so a binary search for the first millisecond on or after the day
 * is exact whatever the zone's rules are.
 */
export function startOfDay(day: Day, timeZone: string): Date {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  const utcMidnight = Date.UTC(year, month - 1, date);
  let low = utcMidnight - SEARCH_RADIUS_MS; // before the day starts
  let high = utcMidnight + SEARCH_RADIUS_MS; // after the day has started
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (dayIn(new Date(mid), timeZone) >= day) high = mid;
    else low = mid;
  }
  return new Date(high);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** How far the zone's wall clock is ahead of UTC at an instant, in milliseconds. */
function utcOffset(epochMs: number, timeZone: string): number {
  const w = wallClock(epochMs, timeZone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(epochMs / 1000) * 1000;
}

/**
 * The instant at which a zone's wall clock shows a date and time, given as the instant at which a UTC
 * clock shows them. Like Date and Temporal, a time repeated by a DST change is its first occurrence,
 * and a time skipped by one moves forward by the length of the gap.
 */
export function instantOfWallClock(wallAsUtc: Date, timeZone: string): Date {
  const wallMs = wallAsUtc.getTime();
  if (!Number.isFinite(wallMs)) return new Date(NaN);
  // Zones are within a day of UTC, so these are the offsets in force before and after the wall time.
  const before = wallMs - utcOffset(wallMs - DAY_MS, timeZone);
  const after = wallMs - utcOffset(wallMs + DAY_MS, timeZone);
  const shows = (epochMs: number): boolean => epochMs + utcOffset(epochMs, timeZone) === wallMs;
  return new Date(!shows(before) && shows(after) ? after : before);
}

/** Adds whole calendar days to a "YYYY-MM-DD" day. */
export function addDays(day: Day, delta: number): Day {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/** The month ("YYYY-MM") of a day. */
export const monthOf = (day: Day): string => day.slice(0, 7);
