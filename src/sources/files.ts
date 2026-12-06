// File mtimes let repeated collection skip old logs without reading their contents.
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { z } from 'zod';
import { walkFiles } from '../io/walk.ts';

/** Finds recent matching files without following directory symlinks. Missing roots are empty. */
export async function findFiles(
  root: string,
  match: (name: string) => boolean,
  since: Date,
  options: { readonly maxDepth?: number; readonly signal?: AbortSignal } = {},
): Promise<string[]> {
  const files = await walkFiles(root, {
    matches: (_path, name) => match(name),
    maxDepth: options.maxDepth ?? 6,
    since,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  return files.map((file) => file.path);
}

/** Streams optional CLI logs and propagates read errors so a partial recount cannot replace history. */
export async function* readLines(path: string, signal?: AbortSignal): AsyncGenerator<string> {
  signal?.throwIfAborted();
  const input = createReadStream(path, { encoding: 'utf-8', ...(signal ? { signal } : {}) });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      signal?.throwIfAborted();
      yield line;
    }
  } catch (error) {
    signal?.throwIfAborted();
    // Optional logs may disappear while their owning CLI rotates them.
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  } finally {
    lines.close();
    input.destroy();
  }
  signal?.throwIfAborted();
}

function parseJson<T>(text: string, schema: z.ZodType<T>): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    // JSONL tails can be incomplete while a CLI is appending to them.
    return null;
  }
}

/** Parses every JSONL record at the boundary and skips malformed or unrelated lines. */
export async function* readJsonLines<T>(path: string, schema: z.ZodType<T>, signal?: AbortSignal): AsyncGenerator<T> {
  for await (const line of readLines(path, signal)) {
    const parsed = parseJson(line, schema);
    if (parsed !== null) yield parsed;
  }
}

/** Reads and schema-parses an optional JSON snapshot, returning null for invalid input. */
export async function readJsonFile<T>(path: string, schema: z.ZodType<T>, signal?: AbortSignal): Promise<T | null> {
  signal?.throwIfAborted();
  const text = await readFile(path, { encoding: 'utf-8', ...(signal ? { signal } : {}) }).catch(() => null);
  signal?.throwIfAborted();
  return text === null ? null : parseJson(text, schema);
}
