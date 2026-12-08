// Reading usage from a declarative source definition. Files are found by the definition's path
// pattern; JSON Lines files are streamed, JSON and CSV files are read whole (with a size limit).

import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { UsageEvent } from '../../core/usage.ts';
import { withDroppedEvents, type Source, type SourceContext, type SourceReading } from '../source.ts';
import type { DeclarativeSourceDefinition } from './definition.ts';
import { compilePathPattern, DEFAULT_FIND_LIMITS, findMatchingFiles, type FindLimits } from './path-pattern.ts';
import { csvRecords, pick, recordToEvent, type RecordSkip, type SourceRecord } from './records.ts';

/** JSON Lines files are streamed, so they may be large; JSON and CSV files are parsed in memory. */
const MAX_STREAMED_BYTES = 1024 * 1024 * 1024;
const MAX_WHOLE_FILE_BYTES = 64 * 1024 * 1024;

/** What the reader needs from the machine. */
export interface DeclarativeReaderDeps {
  /** Expands `~/` in the definition's path */
  readonly homeDir: string;
  readonly limits?: FindLimits;
}

/** Counts from one pass over a declarative source, for `tabane source test`. */
export interface DeclarativeScanStats {
  /** Files the path pattern matched */
  readonly filesMatched: number;
  /** Files opened (the others were last modified before `since`, or too large) */
  readonly filesRead: number;
  readonly filesTooLarge: number;
  /** Records decoded from the files */
  readonly records: number;
  /** Lines or files that were not valid JSON, or JSON files without a record array */
  readonly unparseable: number;
  readonly events: number;
  /** Records that produced no event, by reason */
  readonly skipped: Readonly<Record<RecordSkip, number>>;
}

async function scan(
  definition: DeclarativeSourceDefinition,
  time: { readonly since: Date; readonly now?: Date },
  deps: DeclarativeReaderDeps,
  signal: AbortSignal,
  onEvent: (event: UsageEvent) => void,
): Promise<DeclarativeScanStats> {
  const { since, now } = time;
  const pattern = compilePathPattern(definition.path, deps.homeDir);
  const files = await findMatchingFiles(pattern, signal, deps.limits ?? DEFAULT_FIND_LIMITS);
  const skipped: Record<RecordSkip, number> = { 'no-time': 0, 'before-since': 0, 'no-usage': 0 };
  let filesRead = 0;
  let filesTooLarge = 0;
  let records = 0;
  let unparseable = 0;
  let events = 0;

  const add = (record: SourceRecord): void => {
    records++;
    const result = recordToEvent(definition, record, since, now);
    if (typeof result === 'string') skipped[result]++;
    else {
      events++;
      onEvent(result);
    }
  };
  const parseJson = (text: string): { ok: true; value: unknown } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch {
      unparseable++;
      return { ok: false };
    }
  };

  for (const file of files) {
    signal.throwIfAborted();
    // A file last written before `since` cannot hold newer records.
    if (file.modifiedAt < since) continue;
    const limit = definition.format === 'jsonl' ? MAX_STREAMED_BYTES : MAX_WHOLE_FILE_BYTES;
    if (file.size > limit) {
      filesTooLarge++;
      continue;
    }
    filesRead++;
    try {
      if (definition.format === 'jsonl') {
        const lines = createInterface({
          input: createReadStream(file.path, { encoding: 'utf-8' }),
          crlfDelay: Infinity,
        });
        for await (const line of lines) {
          signal.throwIfAborted();
          if (line.trim() === '') continue;
          const parsed = parseJson(line);
          if (parsed.ok) add(parsed.value);
        }
      } else if (definition.format === 'json') {
        const parsed = parseJson(await readFile(file.path, 'utf-8'));
        if (!parsed.ok) continue;
        const list = definition.records === undefined ? parsed.value : pick(parsed.value, definition.records);
        if (Array.isArray(list)) list.forEach(add);
        else unparseable++;
      } else {
        csvRecords(await readFile(file.path, 'utf-8')).forEach(add);
      }
    } catch (error) {
      if (signal.aborted) throw error;
      unparseable++; // the file vanished or became unreadable while we read it
    }
  }

  return { filesMatched: files.length, filesRead, filesTooLarge, records, unparseable, events, skipped };
}

/** Wraps a parsed definition as a Source. The definition is data only; nothing in it is executed. */
export function createDeclarativeSource(definition: DeclarativeSourceDefinition, deps: DeclarativeReaderDeps): Source {
  return {
    id: definition.id,
    async read(ctx: SourceContext): Promise<SourceReading> {
      const events: UsageEvent[] = [];
      const stats = await scan(definition, ctx, deps, ctx.signal, (event) => events.push(event));
      return withDroppedEvents({ events }, stats.skipped['no-time']);
    },
  };
}

/** The result of a trial read: counts plus the first events, so a user can check field mappings. */
export interface DeclarativeTestResult {
  readonly stats: DeclarativeScanStats;
  readonly sample: readonly UsageEvent[];
}

export interface DeclarativeTestOptions extends DeclarativeReaderDeps {
  readonly signal?: AbortSignal;
  /** How many events to return (default 5) */
  readonly sampleSize?: number;
}

/** Reads a definition once and reports what it found for `tabane source test`. */
export async function testDeclarativeSource(
  definition: DeclarativeSourceDefinition,
  since: Date,
  options: DeclarativeTestOptions,
): Promise<DeclarativeTestResult> {
  const sampleSize = options.sampleSize ?? 5;
  const sample: UsageEvent[] = [];
  const stats = await scan(definition, { since }, options, options.signal ?? new AbortController().signal, (event) => {
    if (sample.length < sampleSize) sample.push(event);
  });
  return { stats, sample };
}
