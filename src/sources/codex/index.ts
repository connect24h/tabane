// Codex rollout-*.jsonl records contain cumulative session totals, not per-response usage.
// Origin: Codex rollout sessions observed in local logs, checked 2026-12-03.
import { join } from 'node:path';
import { z } from 'zod';
import { modelNameSchema, tokenCount } from '../../core/usage.ts';
import type { LimitSnapshot, LimitWindow, TokenCounts, UsageEvent } from '../../core/usage.ts';
import { findFiles, readJsonLines } from '../files.ts';
import type { Source, SourceContext } from '../source.ts';

const FIRST_FIVE_DIGIT_YEAR_SECONDS = Date.UTC(10_000, 0, 1) / 1000;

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
  // An unusable reset time should not discard cumulative token counts in the same record.
  resets_at: z.number().nonnegative().lt(FIRST_FIVE_DIGIT_YEAR_SECONDS).nullish().catch(null),
});
const limitsSchema = z.object({
  primary: windowSchema.nullish(),
  secondary: windowSchema.nullish(),
  rate_limit_reached_type: z
    .string()
    .regex(/^[A-Za-z0-9_ -]{1,40}$/)
    .nullish()
    .catch(undefined),
});
const lineSchema = z.object({
  timestamp: z.string().nullish(),
  type: z.string().nullish(),
  payload: z
    .object({
      type: z.string().nullish(),
      model: modelNameSchema.nullish(),
      info: z.object({ total_token_usage: totalsSchema.nullish() }).nullish(),
      rate_limits: limitsSchema.nullish(),
    })
    .nullish(),
});
type Totals = z.infer<typeof totalsSchema>;
type Limits = z.infer<typeof limitsSchema>;

function rawTokens(totals: Totals): TokenCounts {
  // Keep input inclusive of cached tokens until deltas and resets have been computed.
  return {
    input: totals.input_tokens ?? 0,
    cachedInput: totals.cached_input_tokens ?? 0,
    cacheWrite: totals.cache_write_input_tokens ?? 0,
    output: totals.output_tokens ?? 0,
  };
}

function deltaTokens(current: TokenCounts, previous: TokenCounts | null): TokenCounts {
  if (!previous) return current;
  const delta = {
    input: current.input - previous.input,
    cachedInput: current.cachedInput - previous.cachedInput,
    cacheWrite: current.cacheWrite - previous.cacheWrite,
    output: current.output - previous.output,
  };
  // A restarted session can reset its cumulative counters. Its first record is a new baseline.
  return Object.values(delta).some((value) => value < 0) ? current : delta;
}

function toWindow(window: z.infer<typeof windowSchema>): LimitWindow {
  const minutes = window.window_minutes;
  const name =
    minutes == null ? 'window' : minutes % 1440 === 0 ? `${minutes / 1440}d` : `${Math.round(minutes / 60)}h`;
  return {
    name,
    usedPercent: window.used_percent ?? null,
    resetsAt: window.resets_at == null ? null : new Date(window.resets_at * 1000).toISOString(),
  };
}

function snapshot(latest: { readonly at: Date; readonly limits: Limits } | null): LimitSnapshot {
  if (!latest)
    return { windows: [], observedAt: null, notes: ['No rate-limit record in the period (Codex was not used)'] };
  return {
    windows: [latest.limits.primary, latest.limits.secondary].flatMap((window) => (window ? [toWindow(window)] : [])),
    observedAt: latest.at.toISOString(),
    notes: latest.limits.rate_limit_reached_type ? [`Limit reached (${latest.limits.rate_limit_reached_type})`] : [],
  };
}

/** Explicit session root for the Codex reader. */
export interface CodexSourceOptions {
  readonly sessionsDir: string;
}

/** Computes Codex's session path from injected home and environment values. */
export function codexDefaults(options: {
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): CodexSourceOptions {
  const configured = options.env.CODEX_HOME;
  const home = configured === undefined || configured === '' ? join(options.homeDir, '.codex') : configured;
  return { sessionsDir: join(home, 'sessions') };
}

async function readSessions(sessionsDir: string, ctx: SourceContext) {
  const files = await findFiles(
    sessionsDir,
    (name) => name.startsWith('rollout-') && name.endsWith('.jsonl'),
    ctx.since,
    { signal: ctx.signal },
  );
  const events: UsageEvent[] = [];
  let latest: { readonly at: Date; readonly limits: Limits } | null = null;
  for (const file of files) {
    let model = 'codex';
    let previous: TokenCounts | null = null;
    for await (const line of readJsonLines(file, lineSchema, ctx.signal)) {
      if (line.type === 'turn_context' && line.payload?.model) {
        model = line.payload.model;
        continue;
      }
      if (line.payload?.type !== 'token_count') continue;
      const at = new Date(line.timestamp ?? '');
      if (!Number.isFinite(at.getTime())) continue;
      const limits = line.payload.rate_limits;
      if ((limits?.primary || limits?.secondary) && (!latest || at > latest.at)) latest = { at, limits };
      const totals = line.payload.info?.total_token_usage;
      if (!totals) continue;
      const current = rawTokens(totals);
      const delta = deltaTokens(current, previous);
      // Codex includes cached input in input_tokens; split only the resulting usage delta.
      const tokens = { ...delta, input: Math.max(0, delta.input - delta.cachedInput) };
      // Keep baselines before since so the first included record only contributes new usage.
      previous = current;
      if (Object.values(tokens).some((value) => value > 0) && at >= ctx.since)
        events.push({ at, model, tokens, costUsd: null });
    }
  }
  return { events, limits: snapshot(latest) };
}

/** Creates a Codex source that converts each session's cumulative totals into usage deltas. */
export function createCodexSource(options: CodexSourceOptions): Source {
  const { sessionsDir } = options;
  return { id: 'codex', read: async (ctx) => readSessions(sessionsDir, ctx) };
}
