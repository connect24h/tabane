// Antigravity stores token usage in conversations/*.db, table gen_metadata, column data (protobuf).
// gen_metadata has no timestamps: use the conversation start from history.jsonl or the DB mtime.
// Origin: Antigravity history and conversation databases observed in local logs, checked 2026-12-03.
import { lstat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { UsageEvent } from '../../core/usage.ts';
import { findFiles, readJsonLines } from '../files.ts';
import type { Source, SourceContext } from '../source.ts';
import { decodeAgyUsage } from './protobuf.ts';
import { readAgyLimits } from './quota.ts';

const historySchema = z.object({
  conversationId: z.string().min(1).optional(),
  timestamp: z
    .number()
    .refine((value) => Number.isFinite(new Date(value).getTime()))
    .optional(),
});
const rowSchema = z.object({ data: z.instanceof(Uint8Array).nullable() });

async function readStarts(path: string, signal: AbortSignal): Promise<ReadonlyMap<string, Date>> {
  const starts = new Map<string, Date>();
  for await (const record of readJsonLines(path, historySchema, signal)) {
    if (!record.conversationId || record.timestamp === undefined) continue;
    const at = new Date(record.timestamp);
    const previous = starts.get(record.conversationId);
    if (!previous || at < previous) starts.set(record.conversationId, at);
  }
  return starts;
}

function readDatabase(path: string, at: Date, signal: AbortSignal): readonly UsageEvent[] {
  let database: DatabaseSync | null = null;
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

/** Explicit root for Antigravity CLI's history, conversation databases and logs. */
export interface AgySourceOptions {
  readonly baseDir: string;
}

/** Computes the Antigravity data directory from an injected home directory. */
export function agyDefaults(options: { readonly homeDir: string }): AgySourceOptions {
  return { baseDir: join(options.homeDir, '.gemini/antigravity-cli') };
}

async function readEvents(baseDir: string, ctx: SourceContext): Promise<readonly UsageEvent[]> {
  const starts = await readStarts(join(baseDir, 'history.jsonl'), ctx.signal);
  const files = await findFiles(join(baseDir, 'conversations'), (name) => name.endsWith('.db'), ctx.since, {
    maxDepth: 0,
    signal: ctx.signal,
  });
  const events: UsageEvent[] = [];
  for (const file of files) {
    ctx.signal.throwIfAborted();
    const at = starts.get(basename(file, '.db')) ?? (await lstat(file).catch(() => null))?.mtime;
    if (!at || at < ctx.since) continue;
    events.push(...readDatabase(file, at, ctx.signal));
  }
  return events;
}

/** Creates an Antigravity source using read-only SQLite and estimated protobuf usage. */
export function createAgySource(options: AgySourceOptions): Source {
  const { baseDir } = options;
  return {
    id: 'agy',
    async read(ctx) {
      const events = await readEvents(baseDir, ctx);
      const limits = await readAgyLimits(join(baseDir, 'log'), ctx);
      return { events, limits };
    },
  };
}
