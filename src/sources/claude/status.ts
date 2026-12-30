import { z } from 'zod';
import { idSchema, type Id, type LimitSnapshot } from '../../core/usage.ts';

const windowSchema = z.object({
  used_percentage: z.number().nullish(),
  resets_at: z.union([z.string(), z.number()]).nullish(),
  /** Written by the hook for a window kept from an earlier reading; absent in Claude Code's own input. */
  observedAt: z.string().optional().catch(undefined),
});
const statusSchema = z.object({
  observedAt: z.string().optional(),
  account: idSchema.optional().catch(undefined),
  timestamp: z.number().optional(),
  rate_limits: z
    .object({
      five_hour: windowSchema.nullish(),
      seven_day: windowSchema.nullish(),
    })
    .nullish(),
});
const WINDOWS = [
  { key: 'five_hour', name: '5h' },
  { key: 'seven_day', name: '7d' },
] as const;

function toIso(value: string | number | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = typeof value === 'string' ? value.trim() : value;
  if (trimmed === '') return null;
  const numeric = Number(trimmed);
  // Contemporary epochs in seconds have fewer than 12 digits; snapshots also use milliseconds.
  const date = Number.isFinite(numeric)
    ? new Date(numeric < 100_000_000_000 ? numeric * 1000 : numeric)
    : new Date(trimmed);
  const millis = date.getTime();
  // Keep dates within the four-digit, post-epoch range supported by the ledger format.
  return Number.isFinite(millis) && millis >= 0 && date.getUTCFullYear() <= 9999 ? date.toISOString() : null;
}

export interface ClaudeStatusEntry extends LimitSnapshot {
  readonly account?: Id;
}

function parseEntry(json: unknown): ClaudeStatusEntry {
  const parsed = statusSchema.safeParse(json);
  if (!parsed.success) return { windows: [], observedAt: null, notes: ['Invalid Claude status line snapshot'] };
  const snapshot = parsed.data;
  const windows = WINDOWS.map(({ key, name }) => {
    const window = snapshot.rate_limits?.[key];
    const percentage = window?.used_percentage;
    const usedPercent = percentage != null && percentage >= 0 ? Math.min(100, percentage) : null;
    if (usedPercent === null) return { name, usedPercent, resetsAt: null };
    const observedAt = toIso(window?.observedAt);
    return {
      name,
      usedPercent,
      resetsAt: toIso(window?.resets_at),
      ...(observedAt === null ? {} : { observedAt }),
    };
  });
  return {
    ...(snapshot.account === undefined ? {} : { account: snapshot.account }),
    windows,
    observedAt: toIso(snapshot.observedAt) ?? toIso(snapshot.timestamp),
    notes: windows.every((window) => window.usedPercent === null)
      ? ['Claude Code has not passed rate limits to the status line yet']
      : [],
  };
}

/** Parses Claude Code status-line stdin without retaining account or session metadata. */
export function parseClaudeStatusInput(json: unknown): LimitSnapshot {
  const { windows, observedAt, notes } = parseEntry(json);
  return { windows, observedAt, notes };
}

export const claudeStatusFileSchema = z.looseObject({ accounts: z.record(z.string(), z.unknown()).optional() });

/** Null keys designate legacy snapshots. Account labels come only from validated fields. */
export function claudeStatusEntries(
  json: z.output<typeof claudeStatusFileSchema>,
): Map<string | null, ClaudeStatusEntry> {
  return json.accounts === undefined
    ? new Map([[null, parseEntry(json)]])
    : new Map(Object.entries(json.accounts).map(([key, entry]) => [key, parseEntry(entry)]));
}

const RESET_RETENTION_MS = 24 * 60 * 60 * 1000;

export function hasRecentClaudeWindow(entry: ClaudeStatusEntry, now: Date): boolean {
  return entry.windows.some(
    (window) =>
      window.usedPercent !== null &&
      (window.resetsAt === null || Date.parse(window.resetsAt) >= now.getTime() - RESET_RETENTION_MS),
  );
}
