// Turning one record of a declarative source into a usage event. Records are arbitrary JSON or
// CSV rows. Missing usage fields are common because real logs mix several kinds of records.

import { z } from 'zod';
import type { TokenCounts, UsageEvent } from '../../core/usage.ts';
import { isValidEventTimestamp, parseEventTimestampIn, type SourceContext } from '../source.ts';
import { storableModelSchema } from '../../core/rules.ts';
import type { DeclarativeSourceDefinition } from './definition.ts';

type Fields = DeclarativeSourceDefinition['fields'];

/** A record after decoding: a JSON value, or a CSV row keyed by column header. */
export type SourceRecord = unknown;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Follows a dotted path through own properties only, so "__proto__" and friends can never be
 * reached. CSV rows are flat, so for them the whole path is one column name.
 */
export function pick(record: SourceRecord, path: string | undefined, flat = false): unknown {
  if (path === undefined) return undefined;
  if (flat) return isPlainObject(record) && Object.hasOwn(record, path) ? record[path] : undefined;
  let current: unknown = record;
  for (const key of path.split('.')) {
    if (!isPlainObject(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

const numberLike = z.union([
  z.number(),
  z
    .string()
    .trim()
    .regex(/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/)
    .transform(Number),
]);

const countValue = numberLike.pipe(z.number().nonnegative().max(Number.MAX_SAFE_INTEGER)).transform(Math.round);
const costValue = numberLike.pipe(z.number().nonnegative().max(1e9));

const isoTime = z.string().max(64);
const epochNumber = numberLike.pipe(z.number().nonnegative());

function parseTime(value: unknown, format: Fields['timeFormat'], timeZone: string): Date | null {
  let at: Date | null = null;
  if (format === 'iso') {
    const result = isoTime.safeParse(value);
    at = result.success ? parseEventTimestampIn(result.data, timeZone) : null;
  } else {
    const result = epochNumber.safeParse(value);
    if (result.success) at = new Date(format === 'epoch-s' ? result.data * 1000 : result.data);
  }
  return at !== null && Number.isFinite(at.getTime()) ? at : null;
}

// Null means absent. Undefined means a supplied value failed validation.
function usageNumber(value: unknown, schema: z.ZodType<number>): number | null | undefined {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return null;
  return schema.safeParse(value).data;
}

/** Why a record produced no event. Counted by `testDeclarativeSource`. */
export type RecordSkip = 'no-time' | 'before-since' | 'no-usage' | 'invalid-usage';

/** The window to read, and the ledger time zone for times without an offset. */
export interface RecordContext extends Pick<SourceContext, 'since' | 'now'> {
  readonly timeZone: string;
}

/** Parses one record. Returns an event, or the reason there is none. */
export function recordToEvent(
  definition: DeclarativeSourceDefinition,
  record: SourceRecord,
  { since, now, timeZone }: RecordContext,
): UsageEvent | RecordSkip {
  const fields = definition.fields;
  const flat = definition.format === 'csv';
  const at = parseTime(pick(record, fields.time, flat), fields.timeFormat, timeZone);
  const validTime = at !== null && isValidEventTimestamp(at, now);
  if (validTime && at < since) return 'before-since';

  const input = usageNumber(pick(record, fields.input, flat), countValue);
  const cached = usageNumber(pick(record, fields.cachedInput, flat), countValue);
  const cacheWrite = usageNumber(pick(record, fields.cacheWrite, flat), countValue);
  const output = usageNumber(pick(record, fields.output, flat), countValue);
  const costUsd = usageNumber(pick(record, fields.cost, flat), costValue);
  if (
    input === undefined ||
    cached === undefined ||
    cacheWrite === undefined ||
    output === undefined ||
    costUsd === undefined
  ) {
    return 'invalid-usage';
  }
  const cachedInput = cached ?? 0;
  const rawInput = input ?? 0;
  const tokens: TokenCounts = {
    input: fields.inputIncludesCached ? Math.max(0, rawInput - cachedInput) : rawInput,
    cachedInput,
    cacheWrite: cacheWrite ?? 0,
    output: output ?? 0,
  };
  if (tokens.input + tokens.cachedInput + tokens.cacheWrite + tokens.output === 0 && !costUsd) return 'no-usage';

  if (!validTime) return 'no-time';
  const model = storableModelSchema.safeParse(pick(record, fields.model, flat)).data ?? definition.id;
  return { at, model, tokens, costUsd };
}

/** Complete CSV rows, and whether the text ended inside a quoted field. */
export interface CsvScan {
  readonly rows: string[][];
  /** A quoted field was still open at the end; the row it started in is not in `rows`. */
  readonly unclosedQuote: boolean;
}

/**
 * Minimal RFC 4180 CSV parser: quoted fields, doubled quotes, CRLF or LF line ends. A quote opens a
 * quoted field only as the first character of a field; anywhere else in an unquoted field (`5" panel`)
 * it is an ordinary character, so it cannot swallow the rows after it. A leading byte order mark is
 * dropped so that it does not hide a quote at the start of the header.
 */
export function scanCsv(text: string): CsvScan {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let atFieldStart = true;
  for (let i = text.startsWith('\uFEFF') ? 1 : 0; i < text.length; i++) {
    const char = text.charAt(i);
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && atFieldStart) {
      quoted = true;
      atFieldStart = false;
    } else if (char === ',') {
      row.push(field);
      field = '';
      atFieldStart = true;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      atFieldStart = true;
    } else {
      field += char;
      atFieldStart = false;
    }
  }
  // Everything after an unclosed quote is one field, possibly many lines long, so that row is not data.
  if (!quoted && (field !== '' || row.length > 0)) {
    row.push(field);
    rows.push(row);
  }
  return { rows: rows.filter((r) => r.length > 1 || r[0] !== ''), unclosedQuote: quoted };
}

/** The complete rows of a CSV text. Use `scanCsv` to learn whether a quoted field was left open. */
export function parseCsv(text: string): string[][] {
  return scanCsv(text).rows;
}

/** CSV rows as records, and whether the text ended inside a quoted field. */
export interface CsvRecords {
  readonly records: Record<string, string>[];
  readonly unclosedQuote: boolean;
}

/**
 * CSV rows as records keyed by the header row. Object.fromEntries defines own properties, so a
 * column named "__proto__" stays an ordinary key.
 */
export function scanCsvRecords(text: string): CsvRecords {
  const { rows: allRows, unclosedQuote } = scanCsv(text);
  const [header, ...rows] = allRows;
  if (!header) return { records: [], unclosedQuote };
  const names = header.map((name) => name.trim());
  const records = rows.map((row) => Object.fromEntries(names.map((name, index) => [name, row[index] ?? ''])));
  return { records, unclosedQuote };
}

/** The records of a CSV text, without the row of a quoted field that is never closed. */
export function csvRecords(text: string): Record<string, string>[] {
  return scanCsvRecords(text).records;
}
