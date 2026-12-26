// Antigravity CLI exposes quota remaining fractions via status-line stdin and `agy usage --json`.
// When no status-line snapshot is present, quota-hit lines in local logs provide a fallback.
// Origin: Antigravity CLI status-line spec, `agy usage --json`, and local logs, checked 2026-12-05.
import { basename } from 'node:path';
import { z } from 'zod';
import { isSecretLike } from '../../core/rules.ts';
import { idSchema, type Id, type LimitSnapshot } from '../../core/usage.ts';
import { findFiles, readJsonFile, readLines } from '../files.ts';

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

const bucketEntrySchema = z.object({
  observedAt: z.string().optional(),
  remaining_fraction: z.number().optional(),
  reset_time: z.string().nullish(),
});
const usageBucketSchema = bucketEntrySchema.extend({
  id: z.string().min(1),
});

/** Accepts an account pseudonym only if it also passes the shared credential-format check. */
export const agyAccountNameSchema = idSchema.refine((name) => !isSecretLike(name));

const statusInputSchema = z.object({
  observedAt: z.string().optional(),
  account: z.unknown().optional(),
  quota: z.record(z.string(), bucketEntrySchema).nullish(),
  command: z
    .object({
      name: z.string().optional(),
      data: z
        .object({
          groups: z
            .array(
              z.object({
                buckets: z.array(usageBucketSchema).optional(),
              }),
            )
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

export const AGY_KEYS: Readonly<Record<string, string>> = {
  '5h': 'gemini-5h',
  '7d': 'gemini-weekly',
  '3p-5h': '3p-5h',
  '3p-7d': '3p-weekly',
};

function parseIsoTimestamp(value: string | null | undefined, allowEpochZero: boolean): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const date = new Date(value.trim());
  const millis = date.getTime();
  if (!Number.isFinite(millis) || date.getUTCFullYear() > 9999) return null;
  if (!allowEpochZero && millis <= 0) return null;
  return millis >= 0 ? date.toISOString() : null;
}

function collectBuckets(
  parsed: z.infer<typeof statusInputSchema>,
): ReadonlyMap<string, z.infer<typeof bucketEntrySchema>> {
  const buckets = new Map<string, z.infer<typeof bucketEntrySchema>>();
  if (parsed.quota) {
    for (const [id, entry] of Object.entries(parsed.quota)) {
      if (entry.remaining_fraction !== undefined) buckets.set(id, entry);
    }
  }
  for (const group of parsed.command?.data?.groups ?? []) {
    for (const bucket of group.buckets ?? []) {
      if (bucket.remaining_fraction !== undefined && !buckets.has(bucket.id)) buckets.set(bucket.id, bucket);
    }
  }
  return buckets;
}

export interface AgyStatusEntry extends LimitSnapshot {
  readonly account?: Id;
  /** The input supplied a name that cannot identify a configured profile. */
  readonly invalidAccount?: true;
}

function parseEntry(json: unknown): AgyStatusEntry {
  const parsed = statusInputSchema.safeParse(json);
  if (!parsed.success) return { windows: [], observedAt: null, notes: ['Invalid Antigravity status snapshot'] };
  const buckets = collectBuckets(parsed.data);
  const windows = Object.entries(AGY_KEYS).flatMap(([name, id]) => {
    const match = buckets.get(id);
    if (match?.remaining_fraction === undefined) return [];
    const clampedRemaining = Math.min(1, Math.max(0, match.remaining_fraction));
    const usedPercent = Math.round((1 - clampedRemaining) * 1000) / 10;
    const observedAt = parseIsoTimestamp(match.observedAt, true);
    return [
      {
        name,
        usedPercent,
        resetsAt: parseIsoTimestamp(match.reset_time, false),
        ...(observedAt ? { observedAt } : {}),
      },
    ];
  });
  const account = agyAccountNameSchema.safeParse(parsed.data.account).data;
  return {
    ...(account === undefined ? {} : { account }),
    ...(parsed.data.account !== undefined && account === undefined ? { invalidAccount: true } : {}),
    windows,
    observedAt: parseIsoTimestamp(parsed.data.observedAt, true),
    notes: windows.length === 0 ? ['Antigravity has not reported quota buckets yet'] : [],
  };
}

/** Parses Antigravity status-line stdin, `agy usage --json`, or a saved snapshot into rate-limit windows. */
export function parseAgyStatusInput(json: unknown): LimitSnapshot {
  const { windows, observedAt, notes } = parseEntry(json);
  return { windows, observedAt, notes };
}

export const agyStatusFileSchema = z.looseObject({ accounts: z.record(z.string(), z.unknown()).optional() });

/** Null keys designate legacy snapshots. Account labels come only from validated fields. */
export function agyStatusEntries(json: z.output<typeof agyStatusFileSchema>): Map<string | null, AgyStatusEntry> {
  return json.accounts === undefined
    ? new Map([[null, parseEntry(json)]])
    : new Map(Object.entries(json.accounts).map(([key, entry]) => [key, parseEntry(entry)]));
}

const RESET_RETENTION_MS = 24 * 60 * 60 * 1000;

export function hasRecentAgyWindow(entry: AgyStatusEntry, now: Date): boolean {
  return entry.windows.some(
    (window) =>
      window.usedPercent !== null &&
      (window.resetsAt === null || Date.parse(window.resetsAt) >= now.getTime() - RESET_RETENTION_MS),
  );
}

/** Reads the newest valid Antigravity quota snapshot from the candidate paths. */
export async function readAgyLimitSnapshot(
  paths: readonly string[],
  signal: AbortSignal,
): Promise<LimitSnapshot | null> {
  let best: LimitSnapshot | null = null;
  for (const path of paths) {
    const raw = await readJsonFile(path, statusInputSchema, signal);
    if (!raw) continue;
    const limits = parseAgyStatusInput(raw);
    if (limits.windows.length === 0 || limits.observedAt === null) continue;
    if (!best || limits.observedAt > (best.observedAt ?? '')) best = limits;
  }
  return best;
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
