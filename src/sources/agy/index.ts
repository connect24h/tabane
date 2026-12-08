// Antigravity stores token usage in conversations/*.db, table gen_metadata, column data (protobuf).
// gen_metadata has no timestamps: use the conversation start from history.jsonl or the DB mtime.
// Origin: Antigravity history and conversation databases observed in local logs, checked 2026-12-03.
import { lstat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { z } from 'zod';
import type { Id, LimitSnapshot, LimitWindow, UsageEvent } from '../../core/usage.ts';
import { findFiles, readJsonFile, readJsonLines } from '../files.ts';
import {
  isValidEventTimestamp,
  withDroppedEvents,
  type Source,
  type SourceContext,
  type SourceReading,
} from '../source.ts';
import { decodeAgyUsage } from './protobuf.ts';
import {
  agyAccountNameSchema,
  agyStatusEntries,
  agyStatusFileSchema,
  hasRecentAgyWindow,
  readAgyLimits,
  type AgyStatusEntry,
} from './quota.ts';

const historySchema = z.object({
  conversationId: z.string().min(1).optional(),
  timestamp: z.unknown().optional(),
});
const rowSchema = z.object({ data: z.instanceof(Uint8Array).nullable() });

async function readStarts(path: string, ctx: SourceContext): Promise<ReadonlyMap<string, Date>> {
  const starts = new Map<string, Date>();
  for await (const record of readJsonLines(path, historySchema, ctx.signal)) {
    if (!record.conversationId || record.timestamp === undefined) continue;
    const at = new Date(typeof record.timestamp === 'number' ? record.timestamp : NaN);
    const previous = starts.get(record.conversationId);
    if (
      !previous ||
      (isValidEventTimestamp(at, ctx.now) && (!isValidEventTimestamp(previous, ctx.now) || at < previous))
    ) {
      starts.set(record.conversationId, at);
    }
  }
  return starts;
}

async function readDatabase(path: string, at: Date, signal: AbortSignal): Promise<readonly UsageEvent[]> {
  const { DatabaseSync } = await import('node:sqlite');
  let database: InstanceType<typeof DatabaseSync> | null = null;
  const events: UsageEvent[] = [];
  try {
    database = new DatabaseSync(path, { readOnly: true });
    for (const row of database.prepare('SELECT data FROM gen_metadata ORDER BY idx').iterate()) {
      signal.throwIfAborted();
      const parsed = rowSchema.safeParse(row);
      if (!parsed.success || !parsed.data.data) continue;
      const tokens = decodeAgyUsage(parsed.data.data);
      if (tokens) events.push({ at, model: 'agy', tokens, costUsd: null });
    }
  } catch {
    // A live CLI database can be locked, incomplete, or use a newer schema.
    signal.throwIfAborted();
  } finally {
    database?.close();
  }
  return events;
}

export interface AgyAccountProfile {
  readonly name?: Id | undefined;
  readonly baseDir: string;
  /** Snapshots dedicated to this profile. A legacy snapshot can be labelled with its name. */
  readonly snapshotPaths: readonly string[];
}

/** Explicit root for Antigravity CLI's history, conversation databases, logs, and status snapshots. */
export interface AgySourceOptions {
  readonly baseDir?: string | undefined;
  /** Legacy paths, or shared snapshots to be matched by account when profiles are supplied. */
  readonly snapshotPaths?: readonly string[] | undefined;
  readonly account?: Id | undefined;
  /** A configured default account label eligible to appear in readings from shared snapshots. */
  readonly accountAlias?: Id | undefined;
  readonly profiles?: readonly AgyAccountProfile[] | undefined;
}

/** Computes the Antigravity data directory and optional status snapshot path. */
export function agyDefaults(options: { readonly homeDir: string; readonly stateDir?: string }): {
  readonly baseDir: string;
  readonly snapshotPaths?: readonly string[];
} {
  const baseDir = join(options.homeDir, '.gemini/antigravity-cli');
  return options.stateDir === undefined
    ? { baseDir }
    : { baseDir, snapshotPaths: [join(options.stateDir, 'agy-status.json')] };
}

const TOKEN_NOTE = 'Token counts are estimates read from the record structure';

async function readEvents(baseDirs: readonly string[], ctx: SourceContext): Promise<SourceReading> {
  let droppedEvents = 0;
  const events: UsageEvent[] = [];
  for (const baseDir of new Set(baseDirs)) {
    const starts = await readStarts(join(baseDir, 'history.jsonl'), ctx);
    const files = await findFiles(join(baseDir, 'conversations'), (name) => name.endsWith('.db'), ctx.since, {
      maxDepth: 0,
      signal: ctx.signal,
    });
    for (const file of files) {
      ctx.signal.throwIfAborted();
      const at = starts.get(basename(file, '.db')) ?? (await lstat(file).catch(() => null))?.mtime;
      if (!at) continue;
      const valid = isValidEventTimestamp(at, ctx.now);
      if (valid && at < ctx.since) continue;
      const records = await readDatabase(file, at, ctx.signal);
      if (valid) events.push(...records);
      else droppedEvents += records.length;
    }
  }
  return withDroppedEvents({ events }, droppedEvents);
}

function newestEntry(entries: readonly AgyStatusEntry[]): AgyStatusEntry | undefined {
  return entries.toSorted((a, b) => (b.observedAt ?? '').localeCompare(a.observedAt ?? ''))[0];
}

function validEntries(entries: readonly AgyStatusEntry[]): readonly AgyStatusEntry[] {
  return entries.filter((entry) => entry.windows.length > 0 && entry.observedAt !== null);
}

function profileEntries(
  entries: readonly AgyStatusEntry[],
  name: Id | undefined,
  shared: boolean,
): readonly AgyStatusEntry[] {
  const valid = validEntries(entries);
  if (name === undefined) return valid;
  const matching = valid.filter((entry) => entry.account === name);
  if (shared || matching.length > 0) return matching;
  const legacy = newestEntry(valid.filter((entry) => entry.account === undefined && !entry.invalidAccount));
  return legacy === undefined ? [] : [{ ...legacy, account: name }];
}

function withAccount(entry: AgyStatusEntry, name: Id | undefined): AgyStatusEntry {
  if (name === undefined || entry.account !== undefined) return entry;
  return { ...entry, account: name };
}

function combineLimits(entries: readonly AgyStatusEntry[]): LimitSnapshot {
  if (entries.length === 0) {
    return { windows: [], observedAt: null, notes: [TOKEN_NOTE] };
  }
  const ordered = entries.toSorted((a, b) => (b.observedAt ?? '').localeCompare(a.observedAt ?? ''));
  const single = ordered.length === 1 ? ordered[0] : undefined;
  if (single !== undefined) {
    const account = single.account;
    const windows: readonly LimitWindow[] =
      account === undefined ? single.windows : single.windows.map((window) => ({ ...window, account }));
    const notes = single.notes.includes(TOKEN_NOTE) ? single.notes : [...single.notes, TOKEN_NOTE];
    return { windows, observedAt: single.observedAt, notes };
  }
  const windows = new Map<string, LimitWindow>();
  for (const { windows: readings, observedAt, account } of ordered) {
    if (observedAt === null) continue;
    for (const window of readings) {
      if (window.usedPercent === null) continue;
      const slot =
        account === undefined
          ? JSON.stringify([window.name, window.usedPercent, window.resetsAt, observedAt])
          : JSON.stringify([window.name, account]);
      if (windows.has(slot)) continue;
      windows.set(slot, {
        ...window,
        ...(account === undefined ? {} : { account }),
        observedAt,
      });
    }
  }
  const values = [...windows.values()];
  const observedAt = values.reduce<string | null>(
    (newest, window) =>
      window.observedAt !== undefined && (newest === null || window.observedAt > newest) ? window.observedAt : newest,
    null,
  );
  const notes = [...new Set([...ordered.flatMap((entry) => entry.notes), TOKEN_NOTE])];
  return { windows: values, observedAt, notes };
}

function repeatedPaths(paths: readonly string[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const path of paths.map((path) => resolve(path))) {
    if (seen.has(path)) repeated.add(path);
    seen.add(path);
  }
  return repeated;
}

async function readLimits(
  profiles: readonly AgyAccountProfile[],
  sharedPaths: readonly string[],
  registered: ReadonlySet<Id>,
  ctx: SourceContext,
): Promise<LimitSnapshot> {
  const files = new Map<string, ReadonlyMap<string | null, AgyStatusEntry>>();
  for (const path of new Set([...sharedPaths, ...profiles.flatMap((profile) => profile.snapshotPaths)])) {
    const json = await readJsonFile(path, agyStatusFileSchema, ctx.signal);
    if (json === null) continue;
    files.set(
      path,
      new Map(
        [...agyStatusEntries(json)].filter(
          ([key, entry]) => key === null || (entry.observedAt !== null && hasRecentAgyWindow(entry, ctx.now)),
        ),
      ),
    );
  }
  // A reading without an account can identify a profile only when that profile owns the input.
  const sharedDirs = repeatedPaths(profiles.map(({ baseDir }) => baseDir));
  const sharedSnapshots = repeatedPaths(profiles.flatMap(({ snapshotPaths }) => [...new Set(snapshotPaths)]));
  const entries: AgyStatusEntry[] = [];
  for (const profile of profiles) {
    const multi: AgyStatusEntry[] = [];
    const legacy: AgyStatusEntry[] = [];
    for (const path of profile.snapshotPaths) {
      const file = files.get(path);
      if (file === undefined) continue;
      const matching = profileEntries([...file.values()], profile.name, sharedSnapshots.has(resolve(path)));
      (file.has(null) ? legacy : multi).push(...matching);
    }
    const fallback = newestEntry(legacy);
    if (profile.snapshotPaths.length === 0) {
      for (const path of sharedPaths) {
        const file = files.get(path);
        if (file !== undefined) multi.push(...profileEntries([...file.values()], profile.name, true));
      }
    }
    const snapshotEntries = fallback === undefined ? multi : [...multi, fallback];
    const newestSnapshot = newestEntry(snapshotEntries);
    const logLimits = sharedDirs.has(resolve(profile.baseDir))
      ? undefined
      : await readAgyLimits(join(profile.baseDir, 'log'), ctx);
    const logHasNewerHit =
      logLimits !== undefined &&
      logLimits.windows.length > 0 &&
      logLimits.observedAt !== null &&
      newestSnapshot?.observedAt !== null &&
      newestSnapshot?.observedAt !== undefined &&
      logLimits.observedAt > newestSnapshot.observedAt;
    if (snapshotEntries.length > 0 && !logHasNewerHit) {
      entries.push(...snapshotEntries);
    } else if (logLimits !== undefined) {
      entries.push(withAccount(logLimits, profile.name));
    }
  }
  return combineLimits(
    entries.map(({ account, ...entry }) =>
      account !== undefined && registered.has(account) ? { ...entry, account } : entry,
    ),
  );
}

/** Creates an Antigravity source using read-only SQLite, estimated protobuf usage, and quota snapshots/logs. */
export function createAgySource(options: AgySourceOptions): Source {
  const profiles = (
    options.profiles ??
    (options.baseDir === undefined
      ? []
      : [
          {
            name: options.account ?? options.accountAlias,
            baseDir: options.baseDir,
            snapshotPaths: options.snapshotPaths ?? [],
          },
        ])
  ).map((profile) => ({
    ...profile,
    name: agyAccountNameSchema.safeParse(profile.name).data,
    snapshotPaths: [...profile.snapshotPaths],
  }));
  const sharedPaths = options.profiles === undefined ? [] : [...(options.snapshotPaths ?? [])];
  const baseDirs = profiles.map((profile) => profile.baseDir);
  const registered = new Set(profiles.flatMap(({ name }) => (name === undefined ? [] : [name])));
  const alias = agyAccountNameSchema.safeParse(options.accountAlias);
  if (alias.success) registered.add(alias.data);
  return {
    id: 'agy',
    async read(ctx) {
      ctx.signal.throwIfAborted();
      const reading = await readEvents(baseDirs, ctx);
      const limits = await readLimits(profiles, sharedPaths, registered, ctx);
      return { ...reading, limits };
    },
  };
}
