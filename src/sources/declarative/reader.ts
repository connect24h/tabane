// Reading usage from a declarative source definition. Files are found by the definition's path
// pattern; JSON Lines files are streamed, JSON and CSV files are read whole (with a size limit).

import { readBoundedFile } from '../../io/files.ts';
import { readLines } from '../files.ts';
import type { UsageEvent } from '../../core/usage.ts';
import { withDroppedEvents, type Source, type SourceContext, type SourceReading } from '../source.ts';
import type { DeclarativeSourceDefinition } from './definition.ts';
import { compilePathPattern, DEFAULT_FIND_LIMITS, findMatchingFiles, type FindLimits } from './path-pattern.ts';
import { pick, recordToEvent, scanCsvRecords, type RecordSkip, type SourceRecord } from './records.ts';

/** JSON Lines files are streamed, so they may be large; JSON and CSV files are parsed in memory. */
const MAX_STREAMED_BYTES = 1024 * 1024 * 1024;
const MAX_WHOLE_FILE_BYTES = 64 * 1024 * 1024;

/** What the reader needs from the machine. */
export interface DeclarativeReaderDeps {
  /** Expands `~/` in the definition's path */
  readonly homeDir: string;
  /** The ledger's IANA time zone, in which ISO times without an offset are read */
  readonly timeZone: string;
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
  /**
   * Read errors, invalid JSON lines or documents, JSON files without a record array, and CSV files
   * that end inside a quoted field
   */
  readonly unparseable: number;
  readonly events: number;
  /** Records that produced no event, by reason */
  readonly skipped: Readonly<Record<RecordSkip, number>>;
}

async function scan(
  definition: DeclarativeSourceDefinition,
  time: Pick<SourceContext, 'since' | 'now'>,
  deps: DeclarativeReaderDeps,
  signal: AbortSignal,
  onEvent: (event: UsageEvent) => void,
): Promise<{ stats: DeclarativeScanStats; unreadableFiles: number }> {
  const pattern = compilePathPattern(definition.path, deps.homeDir);
  // A file last written before `since` cannot hold newer records, so only later ones are listed.
  const { files, filesMatched, limitReached } = await findMatchingFiles(
    pattern,
    { since: time.since, signal },
    deps.limits ?? DEFAULT_FIND_LIMITS,
  );
  const context = { since: time.since, now: time.now, timeZone: deps.timeZone };
  const skipped: Record<RecordSkip, number> = {
    'no-time': 0,
    'before-since': 0,
    'no-usage': 0,
    'invalid-usage': 0,
  };
  let filesRead = 0;
  let filesTooLarge = 0;
  let failedFiles = 0;
  let records = 0;
  let unparseable = 0;
  let events = 0;

  const add = (record: SourceRecord): void => {
    records++;
    const result = recordToEvent(definition, record, context);
    if (typeof result === 'string') skipped[result]++;
    else {
      events++;
      onEvent(result);
    }
  };

  for (const file of files) {
    signal.throwIfAborted();
    const limit = definition.format === 'jsonl' ? MAX_STREAMED_BYTES : MAX_WHOLE_FILE_BYTES;
    if (file.size > limit) {
      filesTooLarge++;
      continue;
    }
    filesRead++;
    try {
      if (definition.format === 'jsonl') {
        const lines = readLines(file.path, signal, undefined, MAX_STREAMED_BYTES);
        let atFileStart = true;
        for await (const rawLine of lines) {
          signal.throwIfAborted();
          // JSON.parse rejects a byte order mark; only one at the start of the file is valid.
          const line = atFileStart ? rawLine.replace(/^\uFEFF/, '') : rawLine;
          atFileStart = false;
          if (line.trim() === '') continue;
          let record: unknown;
          try {
            record = JSON.parse(line);
          } catch {
            unparseable++; // An incomplete tail does not make the file unreadable.
            continue;
          }
          add(record);
        }
      } else {
        const text = (await readBoundedFile(file.path, process.platform, limit, { noFollow: true, signal })).toString(
          'utf8',
        );
        if (definition.format === 'csv') {
          const { records: rows, unclosedQuote } = scanCsvRecords(text);
          rows.forEach(add);
          // The rows from the opening quote to the end of the file could not be told apart.
          if (unclosedQuote) {
            unparseable++;
            failedFiles++;
          }
          continue;
        }
        const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
        const list = definition.records === undefined ? parsed : pick(parsed, definition.records);
        if (Array.isArray(list)) list.forEach(add);
        else {
          unparseable++;
          failedFiles++;
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      unparseable++;
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) failedFiles++;
    }
  }

  signal.throwIfAborted();
  const stats = { filesMatched, filesRead, filesTooLarge, records, unparseable, events, skipped };
  // The search stops at the limit, so how many files were left out is unknown; count them as one.
  return { stats, unreadableFiles: filesTooLarge + failedFiles + Number(limitReached) };
}

/** Wraps a parsed definition as a Source. The definition is data only; nothing in it is executed. */
export function createDeclarativeSource(definition: DeclarativeSourceDefinition, deps: DeclarativeReaderDeps): Source {
  return {
    id: definition.id,
    async read(ctx: SourceContext): Promise<SourceReading> {
      const events: UsageEvent[] = [];
      const { stats, unreadableFiles } = await scan(definition, ctx, deps, ctx.signal, (event) => events.push(event));
      const reading = withDroppedEvents({ events }, stats.skipped['no-time'] + stats.skipped['invalid-usage']);
      return unreadableFiles === 0 ? reading : { ...reading, unreadableFiles };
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
  time: Pick<SourceContext, 'since' | 'now'>,
  options: DeclarativeTestOptions,
): Promise<DeclarativeTestResult> {
  const sampleSize = options.sampleSize ?? 5;
  const sample: UsageEvent[] = [];
  const { stats } = await scan(definition, time, options, options.signal ?? new AbortController().signal, (event) => {
    if (sample.length < sampleSize) sample.push(event);
  });
  return { stats, sample };
}
