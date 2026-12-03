// agy records no quota percentage; a quota-hit log line is the only available limit observation.
// Origin: Antigravity CLI quota-hit lines observed in local logs, checked 2026-12-03.
import { basename } from 'node:path';
import { z } from 'zod';
import type { LimitSnapshot } from '../../core/usage.ts';
import { findFiles, readLines } from '../files.ts';

const QUOTA_LINE =
  /^E(\d{2})(\d{2}) (\d{2}):(\d{2}):(\d{2})\.\d+ .*Individual quota reached.*Resets in (?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/;
const quotaSchema = z.object({
  year: z.coerce.number().int().min(1970).max(9999),
  month: z.coerce.number().int().min(1).max(12),
  day: z.coerce.number().int().min(1).max(31),
  hour: z.coerce.number().int().min(0).max(23),
  minute: z.coerce.number().int().min(0).max(59),
  second: z.coerce.number().int().min(0).max(59),
  hours: z.coerce.number().int().nonnegative(),
  minutes: z.coerce.number().int().nonnegative(),
  seconds: z.coerce.number().int().nonnegative(),
});
interface QuotaHit {
  readonly at: Date;
  readonly resetsAt: Date;
}

function parseHit(line: string, fileDate: string): QuotaHit | null {
  const match = QUOTA_LINE.exec(line);
  if (!match) return null;
  if ([match[6], match[7], match[8]].every((value) => value === undefined)) return null;
  const result = quotaSchema.safeParse({
    // The filename is the session start date; earlier month/day pairs fall in the next year.
    year: Number(fileDate.slice(0, 4)) + (fileDate.slice(4, 8) > `${match[1] ?? ''}${match[2] ?? ''}` ? 1 : 0),
    month: match[1],
    day: match[2],
    hour: match[3],
    minute: match[4],
    second: match[5],
    hours: match[6] ?? 0,
    minutes: match[7] ?? 0,
    seconds: match[8] ?? 0,
  });
  if (!result.success) return null;
  const value = result.data;
  // Log timestamps are in the machine's local time, with the year supplied by the file name.
  const at = new Date(value.year, value.month - 1, value.day, value.hour, value.minute, value.second);
  if (at.getFullYear() !== value.year || at.getMonth() !== value.month - 1 || at.getDate() !== value.day) return null;
  const resetsAt = new Date(at.getTime() + ((value.hours * 60 + value.minutes) * 60 + value.seconds) * 1000);
  return Number.isFinite(resetsAt.getTime()) ? { at, resetsAt } : null;
}

/** Reads quota hits in local time and reports whether the last observed hit is still active. */
export async function readAgyLimits(
  logDir: string,
  context: {
    readonly since: Date;
    readonly now: Date;
    readonly signal: AbortSignal;
  },
): Promise<LimitSnapshot> {
  context.signal.throwIfAborted();
  const files = await findFiles(logDir, (name) => /^cli-\d{8}_\d{6}\.log$/.test(name), context.since, {
    maxDepth: 0,
    signal: context.signal,
  });
  let latest: QuotaHit | null = null;
  for (const path of files) {
    for await (const line of readLines(path, context.signal)) {
      const hit = parseHit(line, basename(path).slice(4, 12));
      if (hit && (!latest || hit.at > latest.at)) latest = hit;
    }
  }
  context.signal.throwIfAborted();
  const notes = [
    'agy records no usage percentage; only the reset time after a quota hit is known',
    'Token counts are estimates read from the record structure',
  ];
  if (latest && latest.resetsAt > context.now) {
    return {
      windows: [{ name: 'quota', usedPercent: 100, resetsAt: latest.resetsAt.toISOString() }],
      observedAt: latest.at.toISOString(),
      notes,
    };
  }
  return {
    windows: [],
    observedAt: latest?.at.toISOString() ?? null,
    notes: latest ? [`Last quota hit at ${latest.at.toISOString()} (already reset)`, ...notes] : notes,
  };
}
