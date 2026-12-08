import { parseArgs } from 'node:util';
import type { ParseArgsConfig } from 'node:util';
import { z } from 'zod';
import { TabaneError } from '../core/errors.ts';
import { describeIssues } from '../core/issues.ts';

/** Strictly parses options; positionals are permitted only by commands that request them. */
export function parseOptions(
  args: readonly string[],
  options: ParseArgsConfig['options'] = {},
  allowPositionals = false,
): {
  readonly values: Readonly<Record<string, string | boolean | readonly string[] | readonly boolean[] | undefined>>;
  readonly positionals: readonly string[];
} {
  try {
    return parseArgs({
      args: [...args],
      options: { ...options, help: { type: 'boolean', short: 'h' } },
      strict: true,
      allowPositionals,
    });
  } catch (error) {
    throw new TabaneError('CONFIG_INVALID', error instanceof Error ? error.message : 'Invalid arguments');
  }
}

/** Parses CLI values without echoing potentially sensitive input in schema errors. */
export function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new TabaneError('CONFIG_INVALID', describeIssues(result.error.issues).join('\n'));
  return result.data;
}

/** Decimal integer argument bounded to the command's supported range. */
export function integerOption(max: number, min = 1) {
  return z
    .string()
    .regex(/^\d+$/, 'must be a decimal integer')
    .transform(Number)
    .pipe(z.number().int().min(min).max(max));
}
