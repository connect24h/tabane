// `tabane hook <claude-statusline|agy-statusline>`: status-line commands receive JSON on stdin
// that includes rate limits or quota buckets. The matching source reads a small snapshot of
// limit observations and optional configured pseudonyms.

import { join } from 'node:path';
import { stateDir } from '../config/paths.ts';
import {
  AGY_KEYS,
  agyAccountNameSchema,
  agyStatusEntries,
  agyStatusFileSchema,
  hasRecentAgyWindow,
  parseAgyStatusInput,
  type AgyStatusEntry,
} from '../sources/agy/quota.ts';
import {
  claudeStatusEntries,
  claudeStatusFileSchema,
  hasRecentClaudeWindow,
  parseClaudeStatusInput,
  type ClaudeStatusEntry,
} from '../sources/claude/status.ts';
import { RESET_TOLERANCE_MS, USAGE_DROP_TOLERANCE } from '../core/limit-cycles.ts';
import { idSchema, type Id, type LimitSnapshot, type LimitWindow } from '../core/usage.ts';
import type { AppContext } from './context.ts';
import { readBoundedTextFile, writePrivateFile } from '../io/files.ts';
import { lockSnapshot } from '../io/snapshot-lock.ts';

const CLAUDE_KEYS: Readonly<Record<string, string>> = { '5h': 'five_hour', '7d': 'seven_day' };

function parseStatus(stdin: string, parser: (json: unknown) => LimitSnapshot): LimitSnapshot | null {
  try {
    return parser(JSON.parse(stdin));
  } catch {
    return null;
  }
}

function formatStatusText(snapshot: LimitSnapshot | null): string {
  return (snapshot?.windows ?? [])
    .flatMap((window) => (window.usedPercent === null ? [] : [`${window.name} ${Math.round(window.usedPercent)}%`]))
    .join(' · ');
}

/** Formats the same parsed Claude limits saved by the status-line hook. */
export function claudeStatusText(stdin: string): string {
  return formatStatusText(parseStatus(stdin, parseClaudeStatusInput));
}

/** Formats the same parsed Antigravity limits saved by the status-line hook. */
export function agyStatusText(stdin: string): string {
  return formatStatusText(parseStatus(stdin, parseAgyStatusInput));
}

/** Where the Claude source looks for the snapshot by default. */
export function claudeSnapshotPath(ctx: AppContext): string {
  return join(stateDir(ctx.environment), 'claude-status.json');
}

/** Where the Antigravity source looks for the snapshot by default. */
export function agySnapshotPath(ctx: AppContext): string {
  return join(stateDir(ctx.environment), 'agy-status.json');
}

const MAX_CLAUDE_ACCOUNTS = 20;
const BUCKET_MS = 10 * 60 * 1000;

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}

function currentCycle(entry: ClaudeStatusEntry, now: Date) {
  const active = entry.windows.filter(
    (w) => w.usedPercent !== null && w.resetsAt !== null && Date.parse(w.resetsAt) > now.getTime(),
  );
  const window = active.find((w) => w.name === '7d') ?? active.find((w) => w.name === '5h');
  if (window?.resetsAt == null || window.usedPercent === null) return null;
  return {
    name: window.name,
    used: window.usedPercent,
    base: `cycle:${CLAUDE_KEYS[window.name]}:${Math.floor(Date.parse(window.resetsAt) / BUCKET_MS)}`,
  };
}

function slotFor(entry: ClaudeStatusEntry, accounts: ReadonlyMap<string, ClaudeStatusEntry>, now: Date): string {
  if (entry.account !== undefined) return `acct:${entry.account}`;
  const cycle = currentCycle(entry, now);
  if (cycle === null) return 'cycle:unknown';
  const { name, used, base } = cycle;
  const compatible = [...accounts]
    .flatMap(([slot, previous]) => {
      if (slot !== base && !slot.startsWith(`${base}#`)) return [];
      const before = previous.windows.find((candidate) => candidate.name === name)?.usedPercent;
      if (before == null) return [];
      const observedLater = (entry.observedAt ?? '') >= (previous.observedAt ?? '');
      const drop = observedLater ? before - used : used - before;
      return drop <= USAGE_DROP_TOLERANCE ? [{ slot, distance: Math.abs(before - used) }] : [];
    })
    .sort((a, b) => a.distance - b.distance)[0];
  if (compatible !== undefined) return compatible.slot;
  if (!accounts.has(base)) return base;
  let suffix = 2;
  while (accounts.has(`${base}#${suffix}`)) suffix++;
  return `${base}#${suffix}`;
}

function persistedStatus(entry: ClaudeStatusEntry) {
  const rateLimits = Object.fromEntries(
    entry.windows.flatMap((w) => {
      const key = CLAUDE_KEYS[w.name];
      return key === undefined || w.usedPercent === null
        ? []
        : [
            [
              key,
              {
                used_percentage: w.usedPercent,
                resets_at: w.resetsAt,
                ...(w.observedAt === undefined ? {} : { observedAt: w.observedAt }),
              },
            ],
          ];
    }),
  );
  return { observedAt: entry.observedAt, account: entry.account, rate_limits: rateLimits };
}

/**
 * Claude Code can omit either window, for example once a session's 5h window has expired. Another session may have
 * reported a newer one, so windows missing from this reading are kept, with their own time, while they are active.
 */
function withOmittedWindows(entry: ClaudeStatusEntry, previous: ClaudeStatusEntry, now: Date): ClaudeStatusEntry {
  const windows = entry.windows.map((window) => {
    if (window.usedPercent !== null) return window;
    const earlier = previous.windows.find(({ name }) => name === window.name);
    const observedAt = earlier?.observedAt ?? previous.observedAt;
    if (earlier === undefined || earlier.usedPercent === null || observedAt === null) return window;
    const active = earlier.resetsAt === null || Date.parse(earlier.resetsAt) > now.getTime();
    return active ? { ...earlier, observedAt } : window;
  });
  return { ...entry, windows };
}

function readSnapshot(path: string, platform: string): Promise<string> {
  return readBoundedTextFile(path, platform, 1024 * 1024).catch((error: unknown) => {
    if (errorCode(error) === 'ENOENT') return '';
    throw error;
  });
}

async function previousAccounts(path: string, platform: string, now: Date): Promise<Map<string, ClaudeStatusEntry>> {
  const text = await readSnapshot(path, platform);
  const accounts = new Map<string, ClaudeStatusEntry>();
  const file = parseStatusFile(text);
  if (file === undefined) return accounts;
  for (const [key, entry] of claudeStatusEntries(file)) {
    if (entry.observedAt === null || !hasRecentClaudeWindow(entry, now)) continue;
    // Only carry forward keys consistent with the saved reset and observation times.
    const at = new Date(entry.observedAt);
    const base = currentCycle(entry, at)?.base ?? 'cycle:unknown';
    const suffix = key?.startsWith(`${base}#`) ? Number(key.slice(base.length + 1)) : 0;
    const generated =
      key === base ||
      (base !== 'cycle:unknown' &&
        Number.isInteger(suffix) &&
        suffix >= 2 &&
        suffix <= MAX_CLAUDE_ACCOUNTS + 1 &&
        key === `${base}#${suffix}`);
    const slot = entry.account === undefined && generated ? key : slotFor(entry, accounts, at);
    const previous = accounts.get(slot)?.observedAt;
    if (previous == null || previous < entry.observedAt) accounts.set(slot, entry);
  }
  return accounts;
}

function parseStatusFile(text: string) {
  try {
    return claudeStatusFileSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

/**
 * Saves the rate limits from one Claude status-line invocation. Input without rate limits
 * leaves the previous snapshot intact.
 */
export async function saveClaudeStatus(
  stdin: string,
  ctx: AppContext,
  options: { readonly account?: Id | undefined } = {},
): Promise<boolean> {
  const snapshot = parseStatus(stdin, parseClaudeStatusInput);
  if (snapshot === null || snapshot.windows.every((w) => w.usedPercent === null)) return false;
  const account =
    idSchema.safeParse(options.account).data ?? idSchema.safeParse(ctx.environment.variables.TABANE_ACCOUNT).data;
  const now = ctx.now();
  const observedAt = now.toISOString();
  const reading = { ...snapshot, ...(account === undefined ? {} : { account }), observedAt };
  const path = claudeSnapshotPath(ctx);
  const release = await lockSnapshot(path);
  try {
    const accounts = await previousAccounts(path, ctx.environment.platform, now);
    const slot = slotFor(reading, accounts, now);
    const saved = accounts.get(slot);
    const previous = saved?.observedAt ?? '';
    // Readings without a known cycle share one slot, so they cannot be assumed to come from one account.
    const entry =
      saved === undefined || previous > observedAt || slot === 'cycle:unknown'
        ? reading
        : withOmittedWindows(reading, saved, now);
    const retained = [...accounts].filter(([key]) => key !== slot || previous > observedAt);
    if (hasRecentClaudeWindow(entry, now) && previous <= observedAt) retained.unshift([slot, entry]);
    const stored = retained
      .sort(([, a], [, b]) => (b.observedAt ?? '').localeCompare(a.observedAt ?? ''))
      .slice(0, MAX_CLAUDE_ACCOUNTS)
      .map(([key, value]) => [key, persistedStatus(value)] as const);
    await writePrivateFile(
      path,
      `${JSON.stringify({ ...persistedStatus(entry), accounts: Object.fromEntries(stored) })}\n`,
    );
  } finally {
    await release();
  }
  return true;
}

const AGY_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function isPlaceholderAgyReset(
  existing: LimitWindow,
  incoming: LimitWindow,
  nowMs: number,
  known: readonly LimitWindow[],
): boolean {
  if (incoming.usedPercent !== 0) return false;
  const existingResetMs = Date.parse(existing.resetsAt ?? '');
  if (!(existingResetMs > nowMs) || (existing.usedPercent ?? 0) <= 0) return false;
  const incomingResetMs = Date.parse(incoming.resetsAt ?? '');
  const prefix = incoming.name.startsWith('3p-') ? '3p-' : '';
  const fiveHourMissingReset = known.some(
    (w) => w.name === prefix + '5h' && w.usedPercent === 0 && w.resetsAt === null,
  );
  if (incoming.name === prefix + '5h' && incoming.resetsAt === null) return true;
  if (incoming.name === prefix + '7d') {
    const looksLikeNowPlusWeek =
      Number.isFinite(incomingResetMs) && Math.abs(incomingResetMs - (nowMs + AGY_WEEK_MS)) <= RESET_TOLERANCE_MS;
    if (looksLikeNowPlusWeek || fiveHourMissingReset) return true;
  }
  return false;
}

function regressesAgyCycle(
  existing: LimitWindow,
  incoming: LimitWindow,
  nowMs: number,
  known: readonly LimitWindow[],
): boolean {
  if (isPlaceholderAgyReset(existing, incoming, nowMs, known)) return true;
  const existingResetMs = Date.parse(existing.resetsAt ?? '');
  const incomingResetMs = Date.parse(incoming.resetsAt ?? '');
  if (existingResetMs > nowMs && (!Number.isFinite(incomingResetMs) || incomingResetMs <= nowMs)) return true;
  // A live reading with actual usage recovers from a previously saved 0% placeholder reset.
  if (existing.usedPercent === 0 && (incoming.usedPercent ?? 0) > 0 && incomingResetMs > nowMs) return false;
  return existingResetMs > incomingResetMs + RESET_TOLERANCE_MS;
}

function parseAgyStatusFile(text: string) {
  try {
    return agyStatusFileSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

function persistedAgyStatus(entry: AgyStatusEntry) {
  const quota: Record<string, { remaining_fraction: number; reset_time: string | null; observedAt?: string }> = {};
  for (const window of entry.windows) {
    const key = AGY_KEYS[window.name];
    if (key === undefined || window.usedPercent === null) continue;
    const remainingFraction = Math.round((1 - window.usedPercent / 100) * 10_000) / 10_000;
    quota[key] = {
      remaining_fraction: remainingFraction,
      reset_time: window.resetsAt,
      ...(window.observedAt ? { observedAt: window.observedAt } : {}),
    };
  }
  return {
    observedAt: entry.observedAt,
    ...(entry.account === undefined ? {} : { account: entry.account }),
    quota,
  };
}

function agySlotFor(account: Id | undefined): string {
  return account === undefined ? 'default' : `acct:${account}`;
}

/**
 * Saves Antigravity quota buckets from one status-line or `agy usage --json` invocation.
 * Returns false when no quota bucket can update the snapshot.
 */
export async function saveAgyStatus(
  stdin: string,
  ctx: AppContext,
  options: { readonly account?: Id | undefined } = {},
): Promise<boolean> {
  const snapshot = parseStatus(stdin, parseAgyStatusInput);
  if (snapshot === null) return false;
  const known = snapshot.windows.filter((w) => w.usedPercent !== null);
  if (known.length === 0) return false;
  const account =
    agyAccountNameSchema.safeParse(options.account).data ??
    agyAccountNameSchema.safeParse(ctx.environment.variables.TABANE_ACCOUNT).data;

  const path = agySnapshotPath(ctx);
  const release = await lockSnapshot(path);
  try {
    const now = ctx.now();
    const observedAt = now.toISOString();
    const rawText = await readSnapshot(path, ctx.environment.platform);
    const file = parseAgyStatusFile(rawText);
    const multiMode = account !== undefined || file?.accounts !== undefined;

    const accounts = new Map<string, AgyStatusEntry>();
    if (file !== undefined) {
      for (const [, entry] of agyStatusEntries(file)) {
        if (entry.observedAt === null || entry.windows.length === 0) continue;
        if (multiMode && !hasRecentAgyWindow(entry, now)) continue;
        const entrySlot = agySlotFor(entry.account);
        const existingAt = accounts.get(entrySlot)?.observedAt;
        if (existingAt == null || existingAt < entry.observedAt) accounts.set(entrySlot, entry);
      }
    }

    const slot = agySlotFor(account);
    const previous = accounts.get(slot);
    const mergedWindows: LimitWindow[] = [];
    let updated = false;
    for (const incoming of known) {
      const key = AGY_KEYS[incoming.name];
      if (key === undefined) continue;
      const existing = previous?.windows.find((w) => w.name === incoming.name);
      const retained = existing !== undefined && regressesAgyCycle(existing, incoming, now.getTime(), known);
      const originalTime = existing?.observedAt ?? previous?.observedAt;
      const bucket = retained && originalTime ? { ...existing, observedAt: originalTime } : incoming;
      if (bucket.usedPercent === null) continue;
      updated ||= !retained;
      mergedWindows.push(bucket);
    }
    if (!updated) return false;
    // A partial payload keeps the slot's other active buckets; expired ones stay dropped.
    for (const window of previous?.windows ?? []) {
      const active = window.resetsAt === null || Date.parse(window.resetsAt) > now.getTime();
      if (!active || window.usedPercent === null) continue;
      if (mergedWindows.some((item) => item.name === window.name)) continue;
      const at = window.observedAt ?? previous?.observedAt;
      if (at) mergedWindows.push({ ...window, observedAt: at });
    }

    const nextEntry: AgyStatusEntry = {
      ...(account === undefined ? {} : { account }),
      observedAt,
      windows: mergedWindows,
      notes: [],
    };
    const topLevel = persistedAgyStatus(nextEntry);
    if (!multiMode) {
      await writePrivateFile(path, `${JSON.stringify(topLevel)}\n`);
      return true;
    }

    accounts.set(slot, nextEntry);
    const stored = [...accounts]
      .sort(([, a], [, b]) => (b.observedAt ?? '').localeCompare(a.observedAt ?? ''))
      .slice(0, MAX_CLAUDE_ACCOUNTS)
      .map(([key, value]) => [key, persistedAgyStatus(value)] as const);
    await writePrivateFile(path, `${JSON.stringify({ ...topLevel, accounts: Object.fromEntries(stored) })}\n`);
    return true;
  } finally {
    await release();
  }
}
