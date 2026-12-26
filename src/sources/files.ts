// File mtimes let repeated collection skip old logs without reading their contents.
import { constants, createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import type { z } from 'zod';
import { walkFiles } from '../io/walk.ts';

// Claude Code records can contain base64 images and legitimately reach several MiB.
const MAX_LOG_LINE_BYTES = 32 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;
const LF = 10;
const CR = 13;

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

function* lineParts(chunk: Buffer, previousCr: boolean): Generator<{ bytes: Buffer; endsLine: boolean }> {
  let start = 0;
  for (let end = 0; end < chunk.length; end++) {
    const byte = chunk[end];
    if (byte !== LF && byte !== CR) continue;
    // A CRLF pair counts as a single delimiter even when it spans chunks.
    if (byte === CR || (end === 0 ? !previousCr : chunk[end - 1] !== CR)) {
      yield { bytes: chunk.subarray(start, end), endsLine: true };
    }
    start = end + 1;
  }
  if (start < chunk.length) yield { bytes: chunk.subarray(start), endsLine: false };
}

function decodeLine(parts: Buffer[], size: number): string {
  return (parts[0] !== undefined && parts.length === 1 ? parts[0] : Buffer.concat(parts, size)).toString('utf8');
}

/** Streams optional CLI logs, skipping oversized lines and propagating read errors. */
export async function* readLines(
  path: string,
  signal?: AbortSignal,
  maxBytes = MAX_LOG_LINE_BYTES,
  fileLimit?: number,
): AsyncGenerator<string> {
  signal?.throwIfAborted();
  const handle =
    fileLimit === undefined
      ? undefined
      : await open(
          path,
          process.platform === 'win32' ? 'r' : constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
        );
  let input: ReturnType<typeof createReadStream> | undefined;
  let total = 0;
  let parts: Buffer[] = [];
  let size = 0;
  let previousCr = false;
  try {
    if (handle && fileLimit !== undefined) {
      const info = await handle.stat();
      if (!info.isFile() || info.size > fileLimit) throw new Error('Invalid log size or type');
    }
    signal?.throwIfAborted();
    input =
      handle && fileLimit !== undefined
        ? handle.createReadStream({ signal, end: fileLimit })
        : createReadStream(path, { signal });
    // With no encoding set, the stream emits Buffers.
    for await (const chunk of input as AsyncIterable<Buffer>) {
      signal?.throwIfAborted();
      total += chunk.length;
      if (fileLimit !== undefined && total > fileLimit) throw new Error('Log grew beyond file limit');
      for (const { bytes, endsLine } of lineParts(chunk, previousCr)) {
        if (size <= maxBytes) {
          size += bytes.length;
          if (size > maxBytes) parts = [];
          else if (bytes.length > 0) parts.push(bytes);
        }
        if (!endsLine) continue;
        const line = size <= maxBytes ? decodeLine(parts, size) : null;
        parts = [];
        size = 0;
        signal?.throwIfAborted();
        if (line !== null) yield line;
      }
      previousCr = chunk.at(-1) === CR;
    }
    signal?.throwIfAborted();
    if (size > 0 && size <= maxBytes) yield decodeLine(parts, size);
  } catch (error) {
    signal?.throwIfAborted();
    // Optional logs may disappear while their owning CLI rotates them.
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  } finally {
    input?.destroy();
    await handle?.close();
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
export async function readJsonFile<T>(
  path: string,
  schema: z.ZodType<T>,
  signal?: AbortSignal,
  maxBytes = MAX_SNAPSHOT_BYTES,
): Promise<T | null> {
  signal?.throwIfAborted();
  try {
    const file = await open(path, process.platform === 'win32' ? 'r' : constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      signal?.throwIfAborted();
      if (!info.isFile() || info.size > maxBytes) return null;

      // The inclusive end reads one extra byte to detect growth after stat.
      const input = file.createReadStream({ start: 0, end: maxBytes, signal });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of input as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > maxBytes) return null;
        chunks.push(chunk);
      }
      signal?.throwIfAborted();
      return parseJson(Buffer.concat(chunks, size).toString('utf8'), schema);
    } finally {
      await file.close();
    }
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}
