// Codex rollout-*.jsonl records contain cumulative session totals, not per-response usage.
// Origin: Codex rollout sessions observed in local logs, checked 2026-12-03.
import { basename, dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { normalizeWindowName } from '../../core/goals/windows.ts';
import { clusterLimitCycles, newestReading } from '../../core/limit-cycles.ts';
import { idSchema, modelNameSchema, SESSION_ID_PATTERN, tokenCount } from '../../core/usage.ts';
import type { Id, LimitSnapshot, LimitWindow, TokenCounts, UsageEvent } from '../../core/usage.ts';
import { findFiles, readJsonLines } from '../files.ts';
import {
  isValidEventTimestamp,
  parseEventTimestamp,
  withDroppedEvents,
  type Source,
  type SourceContext,
} from '../source.ts';

const FIRST_FIVE_DIGIT_YEAR_SECONDS = Date.UTC(10_000, 0, 1) / 1000;
const rolloutSessionId = new RegExp(`(?:^|-)(${SESSION_ID_PATTERN})(?:-|$)`, 'i');

const totalsSchema = z.object({
  input_tokens: tokenCount.nullish(),
  cached_input_tokens: tokenCount.nullish(),
  cache_write_input_tokens: tokenCount.nullish(),
  output_tokens: tokenCount.nullish(),
});
const windowSchema = z.object({
  used_percent: z
    .number()
    .transform((value) => Math.max(0, Math.min(100, value)))
    .nullish(),
  window_minutes: z.number().positive().nullish(),
  // A window can still report usage when its reset time is unusable.
  resets_at: z.number().nonnegative().lt(FIRST_FIVE_DIGIT_YEAR_SECONDS).nullish().catch(null),
});
const limitsSchema = z.object({
  primary: windowSchema.nullish().catch(undefined),
  secondary: windowSchema.nullish().catch(undefined),
  rate_limit_reached_type: z
    .string()
    .regex(/^[A-Za-z0-9_ -]{1,40}$/)
    .nullish()
    .catch(undefined),
});
const lineSchema = z.object({
  timestamp: z.unknown().optional(),
  type: z.string().nullish(),
  payload: z
    .object({
      type: z.string().nullish(),
      model: modelNameSchema.nullish().catch(undefined),
      // A malformed token total or rate limit should not discard the other reading.
      info: z.object({ total_token_usage: totalsSchema.nullish() }).nullish().catch(undefined),
      rate_limits: limitsSchema.nullish().catch(undefined),
    })
    .nullish(),
});
type Totals = z.infer<typeof totalsSchema>;

function rawTokens(totals: Totals, previous: TokenCounts | null): TokenCounts {
  // Keep input inclusive of cached tokens until deltas and resets have been computed.
  // An omitted counter contributes no delta until it is reported again.
  return {
    input: totals.input_tokens ?? previous?.input ?? 0,
    cachedInput: totals.cached_input_tokens ?? previous?.cachedInput ?? 0,
    cacheWrite: totals.cache_write_input_tokens ?? previous?.cacheWrite ?? 0,
    output: totals.output_tokens ?? previous?.output ?? 0,
  };
}

interface TokenUsage {
  readonly current: TokenCounts;
  readonly delta: TokenCounts;
}

function deltaTokens(totals: Totals, previous: TokenCounts | null): TokenUsage {
  const current = rawTokens(totals, previous);
  if (!previous) return { current, delta: current };
  const delta = {
    input: current.input - previous.input,
    cachedInput: current.cachedInput - previous.cachedInput,
    cacheWrite: current.cacheWrite - previous.cacheWrite,
    output: current.output - previous.output,
  };
  // A restarted session must not inherit omitted counters from the old baseline.
  if (Object.values(delta).some((value) => value < 0)) {
    const reset = rawTokens(totals, null);
    return { current: reset, delta: reset };
  }
  return { current, delta };
}

function windowName(minutes: number | null | undefined): string {
  if (minutes == null) return 'window';
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function toWindow(window: z.infer<typeof windowSchema>): LimitWindow {
  return {
    name: windowName(window.window_minutes),
    usedPercent: window.used_percent ?? null,
    resetsAt: window.resets_at == null ? null : new Date(window.resets_at * 1000).toISOString(),
  };
}

interface WindowReading extends LimitWindow {
  readonly observedAt: string;
  readonly file: string;
  readonly note: string | null;
}

interface SessionReading {
  readonly droppedEvents: number;
  readonly events: readonly UsageEvent[];
  readonly windows: readonly WindowReading[];
}

export interface CodexAccountProfile {
  readonly name?: Id | undefined;
  readonly sessionsDir: string;
}

/** Explicit session roots for the Codex reader. */
export interface CodexSourceOptions {
  readonly sessionsDir?: string | undefined;
  readonly account?: Id | undefined;
  readonly profiles?: readonly CodexAccountProfile[] | undefined;
}

/** Resolves Codex's home folder: `CODEX_HOME` when set and non-empty, else `~/.codex`. */
export function codexHome(options: {
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): string {
  const configured = options.env.CODEX_HOME;
  return configured === undefined || configured === '' ? join(options.homeDir, '.codex') : configured;
}

/** Computes Codex's session path from injected home and environment values. */
export function codexDefaults(options: {
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Pick<CodexAccountProfile, 'sessionsDir'> {
  return { sessionsDir: join(codexHome(options), 'sessions') };
}

async function readSession(file: string, ctx: SourceContext): Promise<SessionReading> {
  const events: UsageEvent[] = [];
  let droppedEvents = 0;
  const windows: WindowReading[] = [];
  const sessionId = rolloutSessionId.exec(basename(file, '.jsonl'))?.[1]?.toLowerCase();
  let model = 'codex';
  let previous: TokenCounts | null = null;
  for await (const line of readJsonLines(file, lineSchema, ctx.signal)) {
    if (line.type === 'turn_context' && line.payload?.model) {
      model = line.payload.model;
      continue;
    }
    if (line.payload?.type !== 'token_count') continue;
    const totals = line.payload.info?.total_token_usage;
    const usage: TokenUsage | null = totals == null ? null : deltaTokens(totals, previous);
    // Advance the baseline even for bad timestamps and pre-window rows. Usage at a bad
    // timestamp is discarded, so it cannot be attributed to the next valid timestamp.
    previous = usage?.current ?? previous;
    // Codex includes cached input in input_tokens; split only the resulting usage delta.
    const delta = usage?.delta ?? null;
    const tokens = delta === null ? null : { ...delta, input: Math.max(0, delta.input - delta.cachedInput) };
    const hasUsage = tokens !== null && Object.values(tokens).some((value) => value > 0);
    const at = parseEventTimestamp(line.timestamp);
    if (!isValidEventTimestamp(at, ctx.now)) {
      if (hasUsage) droppedEvents++;
      continue;
    }
    const limits = line.payload.rate_limits;
    for (const window of [limits?.primary, limits?.secondary]) {
      if (window != null)
        windows.push({
          ...toWindow(window),
          observedAt: at.toISOString(),
          file,
          note: limits?.rate_limit_reached_type ?? null,
        });
    }
    if (hasUsage && at >= ctx.since)
      events.push({ at, model, tokens, costUsd: null, ...(sessionId === undefined ? {} : { sessionId }) });
  }
  return { events, windows, droppedEvents };
}

function latestCycles(windows: readonly WindowReading[], now: Date): WindowReading[] {
  const byName = new Map<string, WindowReading[]>();
  for (const window of windows.toSorted(newestReading)) {
    const name = normalizeWindowName(window.name);
    const readings = byName.get(name) ?? [];
    readings.push(window);
    byName.set(name, readings);
  }
  return [...byName.values()].flatMap((readings) => {
    const timed = readings.filter((r) => r.resetsAt !== null && Date.parse(r.resetsAt) > now.getTime());
    const untimed = readings.find((r) => r.resetsAt === null);
    if (timed.length === 0 && untimed === undefined) return readings.slice(0, 1);
    const cycles = clusterLimitCycles(timed, { splitDrops: true, origin: (r) => r.file });
    return [...(untimed === undefined ? [] : [untimed]), ...cycles.flatMap((cycle) => cycle.slice(0, 1))];
  });
}

/**
 * Finds active rollouts and those `codex archive` moved to `archived_sessions` next to `sessions` (checked
 * 2026-12-30). Without the archive, a recount would fall short of the recorded day and hide its newer usage.
 */
async function rolloutFiles(sessionsDir: string, ctx: SourceContext): Promise<readonly string[]> {
  const find = (dir: string) =>
    findFiles(dir, (name) => name.startsWith('rollout-') && name.endsWith('.jsonl'), ctx.since, {
      signal: ctx.signal,
    });
  const active = await find(sessionsDir);
  const root = resolve(sessionsDir);
  if (basename(root) !== 'sessions') return active;
  const archived = await find(join(dirname(root), 'archived_sessions'));
  // A session archived between the two listings appears in both; only the archived copy still exists.
  const moved = new Set(archived.map((file) => basename(file)));
  return [...active.filter((file) => !moved.has(basename(file))), ...archived];
}

async function readSessions(
  profile: CodexAccountProfile,
  ctx: SourceContext,
  sessions: Map<string, SessionReading>,
): Promise<WindowReading[]> {
  const files = await rolloutFiles(profile.sessionsDir, ctx);
  const windows: WindowReading[] = [];
  for (const file of files) {
    const key = resolve(file);
    const session = sessions.get(key) ?? (await readSession(key, ctx));
    sessions.set(key, session);
    for (const window of session.windows) windows.push(window);
  }
  return latestCycles(windows, ctx.now).map((window) => ({
    ...window,
    ...(profile.name === undefined ? {} : { account: profile.name }),
  }));
}

function snapshot(readings: readonly WindowReading[]): LimitSnapshot {
  const latest = readings.toSorted(newestReading)[0];
  if (latest === undefined)
    return { windows: [], observedAt: null, notes: ['No rate-limit record in the period (Codex was not used)'] };
  const windows = new Map<string, LimitWindow>();
  for (const { name, usedPercent, resetsAt, observedAt, account } of readings) {
    const window = { name, usedPercent, resetsAt, observedAt, ...(account === undefined ? {} : { account }) };
    windows.set(JSON.stringify(window), window);
  }
  return {
    windows: [...windows.values()],
    observedAt: latest.observedAt,
    notes: latest.note !== null ? [`Limit reached (${latest.note})`] : [],
  };
}

/** Creates a Codex source that converts each session's cumulative totals into usage deltas. */
export function createCodexSource(options: CodexSourceOptions): Source {
  const profiles = (
    options.profiles ??
    (options.sessionsDir === undefined ? [] : [{ name: options.account, sessionsDir: options.sessionsDir }])
  ).map((profile) => ({ ...profile, name: idSchema.safeParse(profile.name).data }));
  return {
    id: 'codex',
    async read(ctx) {
      ctx.signal.throwIfAborted();
      const sessions = new Map<string, SessionReading>();
      const windows: WindowReading[] = [];
      for (const profile of profiles) {
        for (const window of await readSessions(profile, ctx, sessions)) windows.push(window);
      }
      const readings = [...sessions.values()];
      return withDroppedEvents(
        { events: readings.flatMap(({ events }) => events), limits: snapshot(windows) },
        readings.reduce((total, { droppedEvents }) => total + droppedEvents, 0),
      );
    },
  };
}
