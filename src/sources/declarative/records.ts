// Turning one record of a declarative source into a usage event. Records are arbitrary JSON or
// CSV rows; each picked value is parsed by a small schema, and anything unusable becomes "absent"
// rather than an error, because real logs mix usage lines with other kinds of lines.

import { z } from 'zod';
import type { TokenCounts, UsageEvent } from '../../core/usage.ts';
import { isValidEventTimestamp, parseEventTimestamp, type SourceContext } from '../source.ts';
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

const isoTime = z.string().max(64).transform(parseEventTimestamp);
const epochNumber = numberLike.pipe(z.number().nonnegative());

function parseTime(value: unknown, format: Fields['timeFormat']): Date | null {
  let at: Date | null = null;
  if (format === 'iso') {
    const result = isoTime.safeParse(value);
    at = result.success ? result.data : null;
  } else {
    const result = epochNumber.safeParse(value);
    if (result.success) at = new Date(format === 'epoch-s' ? result.data * 1000 : result.data);
  }
  return at !== null && Number.isFinite(at.getTime()) ? at : null;
}

const count = (value: unknown): number => countValue.safeParse(value).data ?? 0;

/** Why a record produced no event. Counted by `testDeclarativeSource`. */
export type RecordSkip = 'no-time' | 'before-since' | 'no-usage';

/** Parses one record. Returns an event, or the reason there is none. */
export function recordToEvent(
  definition: DeclarativeSourceDefinition,
  record: SourceRecord,
  { since, now }: Pick<SourceContext, 'since' | 'now'>,
): UsageEvent | RecordSkip {
  const fields = definition.fields;
  const flat = definition.format === 'csv';
  const cachedInput = count(pick(record, fields.cachedInput, flat));
  const rawInput = count(pick(record, fields.input, flat));
  const tokens: TokenCounts = {
    input: fields.inputIncludesCached ? Math.max(0, rawInput - cachedInput) : rawInput,
    cachedInput,
    cacheWrite: count(pick(record, fields.cacheWrite, flat)),
    output: count(pick(record, fields.output, flat)),
  };
  const costUsd = costValue.safeParse(pick(record, fields.cost, flat)).data ?? null;
  if (tokens.input + tokens.cachedInput + tokens.cacheWrite + tokens.output === 0 && !costUsd) return 'no-usage';

  const at = parseTime(pick(record, fields.time, flat), fields.timeFormat);
  if (at === null || !isValidEventTimestamp(at, now)) return 'no-time';
  if (at < since) return 'before-since';
  const model = storableModelSchema.safeParse(pick(record, fields.model, flat)).data ?? definition.id;
  return { at, model, tokens, costUsd };
}

/** Minimal RFC 4180 CSV parser: quoted fields, doubled quotes, CRLF or LF line ends. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1 || r[0] !== '');
}

/**
 * CSV rows as records keyed by the header row. Object.fromEntries defines own properties, so a
 * column named "__proto__" stays an ordinary key.
 */
export function csvRecords(text: string): Record<string, string>[] {
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  const names = header.map((name) => name.trim());
  return rows.map((row) => Object.fromEntries(names.map((name, index) => [name, row[index] ?? ''])));
}
