// Writes JSON Schema files for config.json and declarative source definitions to schemas/, so
// editors can validate and complete them. The Zod schemas in src/ are the source of truth.
//
//   node scripts/generate-schemas.ts           write the files
//   node scripts/generate-schemas.ts --check   fail when a file is missing or out of date

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { format, resolveConfig } from 'prettier';
import { z } from 'zod';
import { createConfigSchema } from '../src/config/schema.ts';
import { declarativeSourceSchema } from '../src/sources/declarative/definition.ts';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'schemas');

/**
 * Zod marks `.readonly()` schemas as `readOnly`, which in JSON Schema means "owned by the server,
 * do not edit". Users edit these files, so the keyword is removed.
 */
function withoutReadOnly(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutReadOnly);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'readOnly')
      .map(([key, item]) => [key, withoutReadOnly(item)]),
  );
}

function document(schema: z.ZodType, title: string, description: string): unknown {
  // io: 'input' describes what a user writes (defaults optional), not what parsing produces.
  const generated = z.toJSONSchema(schema, { io: 'input', target: 'draft-2020-12', unrepresentable: 'any' });
  const { $schema, ...rest } = withoutReadOnly(generated) as Record<string, unknown>; // toJSONSchema returns a plain object
  return { $schema, title, description, ...rest };
}

// Placeholders: they only affect transforms, which input-mode JSON Schema does not describe.
const configSchema = createConfigSchema({ platform: 'linux', homeDir: '/home/user', localTimeZone: 'UTC' });

const files: readonly { name: string; content: unknown }[] = [
  {
    name: 'config.schema.json',
    content: document(
      configSchema,
      'tabane config',
      'Local tabane configuration (config.json). Holds no secrets: only file paths and environment variable names.',
    ),
  },
  {
    name: 'source.schema.json',
    content: document(
      declarativeSourceSchema,
      'tabane declarative source',
      'A declarative usage source: where the logs are and which fields hold the numbers. Never runs code.',
    ),
  },
];

const check = process.argv.includes('--check');
const prettierOptions = (await resolveConfig(join(OUT, 'x.json'))) ?? {};
let stale = 0;
await mkdir(OUT, { recursive: true });
for (const file of files) {
  const path = join(OUT, file.name);
  const text = await format(JSON.stringify(file.content), { ...prettierOptions, parser: 'json' });
  if (check) {
    const current = await readFile(path, 'utf-8').catch(() => '');
    if (current !== text) {
      console.error(`${file.name} is out of date; run node scripts/generate-schemas.ts`);
      stale++;
    }
  } else {
    await writeFile(path, text);
    console.log(`wrote schemas/${file.name}`);
  }
}
if (stale > 0) process.exitCode = 1;
