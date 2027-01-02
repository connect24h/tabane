// Declarative source definitions: a JSON file that says where usage logs live and which fields
// hold the numbers. A definition never runs code, so it can be shared and copied.
//
// {
//   "id": "my-tool",
//   "path": "~/.local/share/my-tool/usage/**/*.jsonl",
//   "format": "jsonl",                        // jsonl | json | csv
//   "records": "data",                        // json only: dotted path to the array (default: the root)
//   "fields": {
//     "time": "created_at",                   // required
//     "timeFormat": "iso",                    // iso | epoch-s | epoch-ms (default iso)
//                                             // iso without an offset is read in the ledger's timeZone
//     "model": "model",                       // optional; defaults to the source id
//     "input": "usage.prompt_tokens",
//     "cachedInput": "usage.cached_tokens",
//     "cacheWrite": "usage.cache_write_tokens",
//     "output": "usage.completion_tokens",
//     "inputIncludesCached": true,            // subtract cachedInput from input
//     "cost": "usage.cost"                    // USD
//   }
// }

import { readBoundedFile } from '../../io/files.ts';
import { z } from 'zod';
import { TabaneError } from '../../core/errors.ts';
import { describeIssues } from '../../core/issues.ts';
import { customSourceIdSchema } from '../../core/usage.ts';
import { RESERVED_OBJECT_KEYS } from '../../core/rules.ts';

/**
 * A dotted path into a record, such as "usage.prompt_tokens". For CSV it is a column header.
 * Prototype keys are refused even though lookups only follow own properties.
 */
export const fieldPathSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_$ -]+(\.[A-Za-z0-9_$ -]+)*$/, 'must be a dotted field path such as "usage.prompt_tokens"')
  .refine((path) => path.split('.').every((key) => !RESERVED_OBJECT_KEYS.has(key)), 'must not use prototype keys');

export const declarativeSourceSchema = z
  .strictObject({
    /** Lets editors find the JSON Schema; ignored by tabane */
    $schema: z.string().max(1024).optional(),
    id: customSourceIdSchema,
    /** Absolute path or ~/..., with *, ? and ** wildcards */
    path: z.string().min(1).max(1024),
    format: z.enum(['jsonl', 'json', 'csv']),
    /** json only: dotted path to the array of records (default: the document itself) */
    records: fieldPathSchema.optional(),
    fields: z
      .strictObject({
        time: fieldPathSchema,
        /** An iso value without an offset is read in the ledger's time zone, not the process's */
        timeFormat: z.enum(['iso', 'epoch-s', 'epoch-ms']).default('iso'),
        model: fieldPathSchema.optional(),
        input: fieldPathSchema.optional(),
        cachedInput: fieldPathSchema.optional(),
        cacheWrite: fieldPathSchema.optional(),
        output: fieldPathSchema.optional(),
        /** The input field counts cached tokens too; subtract cachedInput from it */
        inputIncludesCached: z.boolean().default(false),
        /** USD */
        cost: fieldPathSchema.optional(),
      })
      .refine(
        (fields) => fields.input !== undefined || fields.output !== undefined || fields.cost !== undefined,
        'needs at least one of input, output or cost',
      )
      .readonly(),
  })
  .refine((def) => def.records === undefined || def.format === 'json', {
    error: 'is only used with format "json"',
    path: ['records'],
  })
  .readonly();

/** A parsed declarative source definition. */
export type DeclarativeSourceDefinition = z.output<typeof declarativeSourceSchema>;

/**
 * Parses a definition document.
 * @throws TabaneError SOURCE_INVALID
 */
export function parseDeclarativeSource(raw: unknown, where = 'source definition'): DeclarativeSourceDefinition {
  const result = declarativeSourceSchema.safeParse(raw);
  if (!result.success) {
    throw new TabaneError('SOURCE_INVALID', `${where} is invalid: ${describeIssues(result.error.issues).join('; ')}`);
  }
  return result.data;
}

const MAX_DEFINITION_BYTES = 64 * 1024;

/**
 * Reads and parses a definition file listed in config.customSources.
 * @throws TabaneError SOURCE_INVALID
 */
export async function loadDeclarativeSource(file: string, signal?: AbortSignal): Promise<DeclarativeSourceDefinition> {
  let text: string;
  try {
    text = (
      await readBoundedFile(file, process.platform, MAX_DEFINITION_BYTES, { noFollow: true, ...(signal && { signal }) })
    ).toString('utf8');
  } catch {
    signal?.throwIfAborted();
    throw new TabaneError('SOURCE_INVALID', `Cannot read source definition ${file}`);
  }
  signal?.throwIfAborted();
  let raw: unknown;
  try {
    // Editors on Windows may save a byte order mark, which JSON.parse rejects.
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new TabaneError('SOURCE_INVALID', `${file} is not valid JSON`);
  }
  return parseDeclarativeSource(raw, file);
}
