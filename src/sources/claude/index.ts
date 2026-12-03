// Claude Code session usage is recorded on assistant lines in <projects>/**/*.jsonl.
// Status-line hooks receive rate_limits on stdin and may persist that object as a snapshot.
// Origin: Claude Code sessions and status-line input observed in local logs, checked 2026-12-03.
import { join } from 'node:path';
import { z } from 'zod';
import { modelNameSchema } from '../../core/usage.ts';
import type { LimitSnapshot, UsageEvent } from '../../core/usage.ts';
import { findFiles, readJsonFile, readJsonLines } from '../files.ts';
import type { Source, SourceContext } from '../source.ts';
import { claudeCostUsd, claudeUsageSchema } from './pricing.ts';

const lineSchema = z.object({
  timestamp: z.string().optional(),
  requestId: z.string().min(1).optional().catch(undefined),
  uuid: z.string().min(1).optional().catch(undefined),
  message: z
    .object({
      id: z.string().min(1).optional().catch(undefined),
      role: z.string().optional(),
      model: modelNameSchema.optional(),
      usage: claudeUsageSchema.optional(),
    })
    .optional(),
});

const windowSchema = z.object({
  used_percentage: z.number().nullish(),
  resets_at: z.union([z.string(), z.number()]).nullish(),
});
const statusSchema = z.object({
  observedAt: z.string().optional(),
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

/** Parses Claude Code status-line stdin or a saved snapshot without retaining unrelated data. */
export function parseClaudeStatusInput(json: unknown): LimitSnapshot {
  const parsed = statusSchema.safeParse(json);
  if (!parsed.success) return { windows: [], observedAt: null, notes: ['Invalid Claude status line snapshot'] };
  const snapshot = parsed.data;
  const windows = WINDOWS.map(({ key, name }) => {
    const window = snapshot.rate_limits?.[key];
    const percentage = window?.used_percentage;
    const usedPercent = percentage != null && percentage >= 0 ? Math.min(100, percentage) : null;
    return { name, usedPercent, resetsAt: usedPercent === null ? null : toIso(window?.resets_at) };
  });
  return {
    windows,
    observedAt: toIso(snapshot.observedAt) ?? toIso(snapshot.timestamp),
    notes: windows.every((window) => window.usedPercent === null)
      ? ['Claude Code has not passed rate limits to the status line yet']
      : [],
  };
}

/** Explicit roots for Claude session logs and status-line snapshots. */
export interface ClaudeSourceOptions {
  readonly projectsDirs: readonly string[];
  readonly snapshotPaths: readonly string[];
}

/** Computes Claude paths from the caller's home, environment and application state directory. */
export function claudeDefaults(options: {
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stateDir: string;
}): ClaudeSourceOptions {
  const configured = options.env.CLAUDE_CONFIG_DIR;
  return {
    projectsDirs: configured
      ? [join(configured, 'projects')]
      : [join(options.homeDir, '.config/claude/projects'), join(options.homeDir, '.claude/projects')],
    snapshotPaths: [join(options.stateDir, 'claude-status.json')],
  };
}

async function readEvents(projectsDirs: readonly string[], ctx: SourceContext): Promise<readonly UsageEvent[]> {
  const byId = new Map<string, UsageEvent>();
  for (const dir of projectsDirs) {
    const files = await findFiles(dir, (name) => name.endsWith('.jsonl'), ctx.since, { signal: ctx.signal });
    for (const file of files) {
      let lineNumber = 0;
      for await (const line of readJsonLines(file, lineSchema, ctx.signal)) {
        lineNumber++;
        const message = line.message;
        if (message?.role !== 'assistant' || !message.usage || message.model === '<synthetic>') continue;
        const at = new Date(line.timestamp ?? '');
        if (!Number.isFinite(at.getTime())) continue;
        const model = message.model ?? 'unknown';
        const usage = message.usage;
        const key = message.id ?? line.requestId ?? line.uuid ?? `${file}:${lineNumber}`;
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
        });
      }
    }
  }
  return [...byId.values()].filter((event) => event.at >= ctx.since);
}

async function readLimits(paths: readonly string[], signal: AbortSignal): Promise<LimitSnapshot> {
  let best: LimitSnapshot | null = null;
  for (const path of paths) {
    const snapshot = await readJsonFile(path, statusSchema, signal);
    if (!snapshot) continue;
    const limits = parseClaudeStatusInput(snapshot);
    if (!best || (limits.observedAt ?? '') > (best.observedAt ?? '')) best = limits;
  }
  return (
    best ?? {
      windows: [],
      observedAt: null,
      notes: ['No status line snapshot found; run `tabane hook claude-statusline` from your status line'],
    }
  );
}

/** Creates a Claude Code source with no implicit home-directory or environment reads. */
export function createClaudeSource(options: ClaudeSourceOptions): Source {
  const projectsDirs = [...options.projectsDirs];
  const snapshotPaths = [...options.snapshotPaths];
  return {
    id: 'claude',
    async read(ctx) {
      ctx.signal.throwIfAborted();
      const events = await readEvents(projectsDirs, ctx);
      const limits = await readLimits(snapshotPaths, ctx.signal);
      return { events, limits };
    },
  };
}
