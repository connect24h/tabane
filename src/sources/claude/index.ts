// Claude Code session usage is recorded on assistant lines in <projects>/**/*.jsonl.
// Status-line hooks receive rate_limits on stdin and may persist that object as a snapshot.
// Origin: Claude Code sessions and status-line input observed in local logs, checked 2026-12-03.
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { idSchema, modelNameSchema, sessionIdSchema } from '../../core/usage.ts';
import type { Id, LimitSnapshot, LimitWindow, UsageEvent } from '../../core/usage.ts';
import { findFiles, readJsonFile, readJsonLines } from '../files.ts';
import {
  isValidEventTimestamp,
  parseEventTimestamp,
  withDroppedEvents,
  type Source,
  type SourceContext,
  type SourceReading,
} from '../source.ts';
import { claudeCostUsd, claudeUsageSchema } from './pricing.ts';
import {
  claudeStatusEntries,
  claudeStatusFileSchema,
  hasRecentClaudeWindow,
  type ClaudeStatusEntry,
} from './status.ts';

const lineSchema = z.object({
  timestamp: z.unknown().optional(),
  requestId: z.string().min(1).optional().catch(undefined),
  uuid: z.string().min(1).optional().catch(undefined),
  sessionId: sessionIdSchema.optional().catch(undefined),
  message: z
    .object({
      id: z.string().min(1).optional().catch(undefined),
      role: z.string().optional(),
      model: modelNameSchema.optional().catch(undefined),
      usage: claudeUsageSchema.optional().catch(undefined),
    })
    .optional(),
});

export { parseClaudeStatusInput } from './status.ts';

export interface ClaudeAccountProfile {
  readonly name?: Id | undefined;
  readonly projectsDirs: readonly string[];
  /** Snapshots dedicated to this profile. A legacy snapshot can be labelled with its name. */
  readonly snapshotPaths: readonly string[];
}

/** Explicit roots for Claude session logs and status-line snapshots. */
export interface ClaudeSourceOptions {
  readonly projectsDirs?: readonly string[] | undefined;
  /** Legacy paths, or shared snapshots to be matched by account when profiles are supplied. */
  readonly snapshotPaths?: readonly string[] | undefined;
  readonly account?: Id | undefined;
  readonly profiles?: readonly ClaudeAccountProfile[] | undefined;
}

/** Computes Claude paths from the caller's home, environment and application state directory. */
export function claudeDefaults(options: {
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stateDir: string;
}): Pick<ClaudeAccountProfile, 'projectsDirs' | 'snapshotPaths'> {
  const configured = options.env.CLAUDE_CONFIG_DIR;
  return {
    projectsDirs: configured
      ? [join(configured, 'projects')]
      : [join(options.homeDir, '.config/claude/projects'), join(options.homeDir, '.claude/projects')],
    snapshotPaths: [join(options.stateDir, 'claude-status.json')],
  };
}

/** The nearest directory below the projects root that is named after a session. */
function ancestorSessionId(projectsDir: string, file: string): string | undefined {
  for (const name of relative(projectsDir, dirname(file)).split(sep).toReversed()) {
    const sessionId = sessionIdSchema.safeParse(name).data;
    if (sessionId !== undefined) return sessionId;
  }
  return undefined;
}

async function readEvents(projectsDirs: readonly string[], ctx: SourceContext): Promise<SourceReading> {
  const invalidIds = new Set<string>();
  const byId = new Map<string, UsageEvent>();
  const seen = new Set<string>();
  for (const dir of new Set(projectsDirs)) {
    const files = await findFiles(dir, (name) => name.endsWith('.jsonl'), ctx.since, { signal: ctx.signal });
    for (const file of files) {
      if (seen.has(file)) continue;
      seen.add(file);
      // Subagent transcripts live in <session>/subagents/agent-<id>.jsonl. Their usage belongs
      // to the session that started them, named by each line or by the session directory.
      const fileSessionId = sessionIdSchema.safeParse(basename(file, '.jsonl')).data;
      const parentSessionId = fileSessionId === undefined ? ancestorSessionId(dir, file) : undefined;
      let lineNumber = 0;
      for await (const line of readJsonLines(file, lineSchema, ctx.signal)) {
        lineNumber++;
        const message = line.message;
        if (message?.role !== 'assistant' || !message.usage || message.model === '<synthetic>') continue;
        const key = message.id ?? line.requestId ?? line.uuid ?? `${file}:${lineNumber}`;
        const at = parseEventTimestamp(line.timestamp);
        if (!isValidEventTimestamp(at, ctx.now)) {
          if (!byId.has(key)) invalidIds.add(key);
          continue;
        }
        invalidIds.delete(key);
        const model = message.model ?? 'unknown';
        const usage = message.usage;
        const sessionId = fileSessionId ?? line.sessionId ?? parentSessionId;
        // One response spans multiple content blocks with the same message.id. Only its last
        // line carries the final output count; summing the blocks would count the response twice.
        byId.set(key, {
          at,
          model,
          tokens: {
            input: usage.input_tokens ?? 0,
            cachedInput: usage.cache_read_input_tokens ?? 0,
            cacheWrite: usage.cache_creation_input_tokens ?? 0,
            output: usage.output_tokens ?? 0,
          },
          costUsd: claudeCostUsd(model, usage),
          ...(sessionId === undefined ? {} : { sessionId }),
        });
      }
    }
  }
  return withDroppedEvents({ events: [...byId.values()].filter((event) => event.at >= ctx.since) }, invalidIds.size);
}

function newestEntry(entries: readonly ClaudeStatusEntry[]): ClaudeStatusEntry | undefined {
  return entries.toSorted((a, b) => (b.observedAt ?? '').localeCompare(a.observedAt ?? ''))[0];
}

function profileEntries(
  file: ReadonlyMap<string | null, ClaudeStatusEntry>,
  name: Id | undefined,
  shared: boolean,
): readonly ClaudeStatusEntry[] {
  const entries = [...file.values()];
  if (name === undefined) return entries;
  const matching = entries.filter((entry) => entry.account === name);
  if (shared || matching.length > 0) return matching;
  // A dedicated top-level snapshot belongs to its profile whatever label it carries. In an
  // `accounts` file, an entry naming another account stays with that account.
  const legacy = file.get(null) ?? newestEntry(entries.filter((entry) => entry.account === undefined));
  return legacy === undefined ? [] : [{ ...legacy, account: name }];
}

function sharedSnapshotPaths(
  profiles: readonly ClaudeAccountProfile[],
  sharedPaths: readonly string[],
): ReadonlySet<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { snapshotPaths } of profiles) {
    const paths = snapshotPaths.length === 0 ? sharedPaths : snapshotPaths;
    for (const path of new Set(paths.map((path) => resolve(path)))) {
      if (seen.has(path)) repeated.add(path);
      seen.add(path);
    }
  }
  return repeated;
}

function combineLimits(entries: readonly ClaudeStatusEntry[]): LimitSnapshot {
  const windows = new Map<string, LimitWindow>();
  const ordered = entries.toSorted((a, b) => (b.observedAt ?? '').localeCompare(a.observedAt ?? ''));
  const latest = ordered[0];
  for (const { windows: readings, observedAt, account } of ordered) {
    if (observedAt === null && ordered.length > 1) continue;
    for (const window of readings) {
      if (ordered.length > 1 && window.usedPercent === null) continue;
      const slot =
        account === undefined
          ? JSON.stringify([window.name, window.usedPercent, window.resetsAt, observedAt])
          : JSON.stringify([window.name, account]);
      // A window kept from an earlier reading is older than the entry that carries it.
      const at = window.observedAt ?? observedAt;
      const newest = windows.get(slot);
      if (newest !== undefined && (newest.observedAt ?? '') >= (at ?? '')) continue;
      windows.set(slot, {
        ...window,
        ...(account === undefined ? {} : { account }),
        ...(at === null ? {} : { observedAt: at }),
      });
    }
  }
  const values = [...windows.values()];
  const observedAt = values.reduce<string | null>(
    (newest, window) =>
      window.observedAt !== undefined && (newest === null || window.observedAt > newest) ? window.observedAt : newest,
    null,
  );
  return {
    windows: values,
    observedAt,
    notes: latest?.notes ?? [
      'No status line snapshot found; run `tabane hook claude-statusline` from your status line',
    ],
  };
}

async function readLimits(
  profiles: readonly ClaudeAccountProfile[],
  sharedPaths: readonly string[],
  ctx: SourceContext,
): Promise<LimitSnapshot> {
  const files = new Map<string, ReadonlyMap<string | null, ClaudeStatusEntry>>();
  for (const path of new Set([...sharedPaths, ...profiles.flatMap((profile) => profile.snapshotPaths)])) {
    const json = await readJsonFile(path, claudeStatusFileSchema, ctx.signal);
    if (json === null) continue;
    files.set(
      path,
      new Map(
        [...claudeStatusEntries(json)].filter(
          ([key, entry]) => key === null || (entry.observedAt !== null && hasRecentClaudeWindow(entry, ctx.now)),
        ),
      ),
    );
  }
  // A reading without a matching account can identify a profile only when that profile owns the file.
  const sharedSnapshots = sharedSnapshotPaths(profiles, sharedPaths);
  const entries = profiles.flatMap(({ name, snapshotPaths }) => {
    const multi: ClaudeStatusEntry[] = [];
    const legacy: ClaudeStatusEntry[] = [];
    for (const path of snapshotPaths) {
      const file = files.get(path);
      if (file === undefined) continue;
      const matching = profileEntries(file, name, sharedSnapshots.has(resolve(path)));
      (file.has(null) ? legacy : multi).push(...matching);
    }
    const fallback = newestEntry(legacy);
    if (snapshotPaths.length === 0) {
      for (const path of sharedPaths) {
        const file = files.get(path);
        if (file !== undefined) multi.push(...profileEntries(file, name, true));
      }
    }
    return fallback === undefined ? multi : [...multi, fallback];
  });
  return combineLimits(entries);
}

/** Creates a Claude Code source with no implicit home-directory or environment reads. */
export function createClaudeSource(options: ClaudeSourceOptions): Source {
  const profiles = (
    options.profiles ?? [
      {
        name: options.account,
        projectsDirs: options.projectsDirs ?? [],
        snapshotPaths: options.snapshotPaths ?? [],
      },
    ]
  ).map((profile) => ({
    ...profile,
    name: idSchema.safeParse(profile.name).data,
    projectsDirs: [...profile.projectsDirs],
    snapshotPaths: [...profile.snapshotPaths],
  }));
  const sharedPaths = options.profiles === undefined ? [] : [...(options.snapshotPaths ?? [])];
  const projectsDirs = profiles.flatMap((profile) => profile.projectsDirs);
  return {
    id: 'claude',
    async read(ctx) {
      ctx.signal.throwIfAborted();
      const reading = await readEvents(projectsDirs, ctx);
      const limits = await readLimits(profiles, sharedPaths, ctx);
      return { ...reading, limits };
    },
  };
}
