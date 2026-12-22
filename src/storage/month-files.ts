import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { TabaneError } from '../core/errors.ts';
import { ledgerMonthSchema, type LedgerMonth } from '../core/ledger/schema.ts';
import { serializeMonth } from '../core/ledger/serialize.ts';
import { idSchema } from '../core/usage.ts';
import { writePrivateFile } from '../io/files.ts';

const monthNameSchema = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/);
/** Allowed month filenames at the local and remote storage boundary. */
export const MONTH_FILE_NAME_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])\.json(?:\.age)?$/;
export const monthFileNameSchema = z.string().regex(MONTH_FILE_NAME_PATTERN);

/** Maximum ciphertext or plaintext month file size: 8 MiB. */
export const MAX_FILE_BYTES = 8 * 1024 * 1024;

/**
 * Bytes that a series of reads may still take from storage, shared across calls and reduced by each file read.
 * age output is never smaller than its plaintext, so the file bytes also bound the decrypted bytes.
 */
export interface ReadBudget {
  remainingBytes: number;
}

/** A month file was not read because it does not fit in the remaining {@link ReadBudget}. */
export class ReadLimitError extends TabaneError {
  constructor() {
    super('LEDGER_UNREADABLE', 'Read limit reached');
  }
}

/** A month file discovered under a machine's data folder. */
export interface MonthFile {
  readonly env: string;
  readonly month: string;
  readonly path: string;
  readonly encrypted: boolean;
  /** Ignored plaintext paths when the encrypted version exists, for app diagnostics. */
  readonly duplicates?: readonly string[];
}

/** Injected encryption functions keep storage independent of the crypto layer. */
export interface MonthCrypto {
  readonly encrypt: (text: string, recipients: readonly string[]) => Promise<Uint8Array>;
  readonly decrypt: (bytes: Uint8Array, identities: readonly string[]) => Promise<string>;
}

/** Changed months and an explicit choice of encryption or disabled encryption. */
export type WriteMonthsOptions = {
  readonly months: Readonly<Record<string, LedgerMonth>>;
  readonly changed: readonly string[];
} & (
  | {
      readonly recipients: readonly string[];
      readonly encrypt: MonthCrypto['encrypt'];
      readonly preservePlaintext?: boolean;
    }
  | { readonly recipients: null }
);

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

async function requireDirectory(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory()) throw new Error('Expected a real directory');
}

async function createDirectory(path: string): Promise<void> {
  try {
    await requireDirectory(path);
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error;
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (createError) {
      if (!hasCode(createError, 'EEXIST')) throw createError;
    }
    await requireDirectory(path);
  }
}

async function prepareEnvDirectory(root: string, env: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  await createDirectory(join(root, 'data'));
  await createDirectory(envDir(root, env));
}

async function checkEnvDirectory(dir: string): Promise<void> {
  await requireDirectory(dirname(dir));
  await requireDirectory(dir);
}

/** Resolves the data directory of a valid env without allowing traversal. */
export function envDir(root: string, env: string): string {
  if (!idSchema.safeParse(env).success) throw new TabaneError('STORAGE_FAILED', 'Invalid env name');
  return join(root, 'data', env);
}

/** Lists one regular file per month. Passing a warning callback excludes all plaintext files. */
export async function listMonthFiles(
  root: string,
  env: string,
  warnIgnoredPlaintext?: (problem: string, plaintextOnlyMonth?: string) => void,
  months?: ReadonlySet<string>,
): Promise<readonly MonthFile[]> {
  const dir = envDir(root, env);
  try {
    await checkEnvDirectory(dir);
    const entries = await readdir(dir, { withFileTypes: true });
    const files = entries
      .filter(
        (entry) =>
          entry.isFile() &&
          monthFileNameSchema.safeParse(entry.name).success &&
          (months === undefined || months.has(entry.name.slice(0, 7))),
      )
      .map((entry) => ({
        env,
        month: entry.name.slice(0, 7),
        path: join(dir, entry.name),
        encrypted: entry.name.endsWith('.age'),
      }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const byMonth = new Map<string, MonthFile>();
    for (const file of files) {
      const previous = byMonth.get(file.month);
      if (!previous) byMonth.set(file.month, file);
      else {
        const preferred = file.encrypted ? file : previous;
        const duplicate = file.encrypted ? previous : file;
        byMonth.set(file.month, { ...preferred, duplicates: [duplicate.path] });
      }
    }
    const preferred = [...byMonth.values()];
    if (warnIgnoredPlaintext === undefined) return preferred;
    return preferred.filter((file) => {
      if (!file.encrypted || file.duplicates !== undefined) {
        warnIgnoredPlaintext(
          `Ignored plaintext month file ${env}/${file.month}.json while encryption is enabled`,
          file.encrypted ? undefined : file.month,
        );
      }
      return file.encrypted;
    });
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return [];
    throw new TabaneError('LEDGER_UNREADABLE', 'Cannot list month files');
  }
}

/** Lists valid env directory names, excluding files and symbolic links. */
export async function listEnvs(root: string): Promise<readonly string[]> {
  try {
    await requireDirectory(join(root, 'data'));
    const entries = await readdir(join(root, 'data'), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && idSchema.safeParse(entry.name).success)
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return [];
    throw new TabaneError('LEDGER_UNREADABLE', 'Cannot list env folders');
  }
}

async function readBounded(path: string, budget: ReadBudget | undefined): Promise<Uint8Array> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error('Invalid file size');
    const allowed = budget === undefined ? Infinity : budget.remainingBytes;
    if (info.size > allowed) throw new ReadLimitError();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for (;;) {
        const buffer = Buffer.alloc(Math.min(64 * 1024, MAX_FILE_BYTES + 1 - size));
        const { bytesRead } = await file.read(buffer);
        if (bytesRead === 0) return Buffer.concat(chunks, size);
        size += bytesRead;
        if (size > MAX_FILE_BYTES) throw new Error('Invalid file size');
        // The file grew after stat: stop at the budget instead of reading past it.
        if (size > allowed) throw new ReadLimitError();
        chunks.push(buffer.subarray(0, bytesRead));
      }
    } finally {
      if (budget !== undefined) budget.remainingBytes -= Math.min(size, allowed);
    }
  } finally {
    await file.close();
  }
}

function matchesPath(file: MonthFile): boolean {
  return (
    idSchema.safeParse(file.env).success &&
    monthNameSchema.safeParse(file.month).success &&
    basename(dirname(file.path)) === file.env &&
    basename(dirname(dirname(file.path))) === 'data' &&
    basename(file.path) === `${file.month}.json${file.encrypted ? '.age' : ''}`
  );
}

/**
 * Reads, decrypts and schema-parses a bounded month, rejecting a mismatched path. With a budget, the bytes read
 * are deducted from it even when the month turns out to be unreadable, and a file that does not fit is refused
 * with {@link ReadLimitError} before it is read.
 */
export async function readMonthFile(
  file: MonthFile,
  identities: readonly string[],
  deps: Pick<MonthCrypto, 'decrypt'>,
  budget?: ReadBudget,
): Promise<LedgerMonth> {
  try {
    if (!matchesPath(file)) throw new Error('Invalid month path');
    await checkEnvDirectory(dirname(file.path));
    const bytes = await readBounded(file.path, budget);
    const text = file.encrypted
      ? await deps.decrypt(bytes, identities)
      : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) throw new Error('Invalid plaintext size');
    const raw: unknown = JSON.parse(text);
    const parsed = ledgerMonthSchema.safeParse(raw);
    if (!parsed.success || parsed.data.env !== file.env || parsed.data.month !== file.month)
      throw new Error('Invalid ledger');
    return parsed.data;
  } catch (error) {
    if (error instanceof ReadLimitError) throw error;
    // Parser and crypto errors can contain input, so do not preserve their messages or causes.
    throw new TabaneError('LEDGER_UNREADABLE', 'Cannot read ledger month');
  }
}

/** Writes canonical months atomically and cleans up files superseded by a format change. */
export async function writeMonths(root: string, env: string, options: WriteMonthsOptions): Promise<readonly string[]> {
  try {
    const dir = envDir(root, env);
    const months = options.changed.map((key) => {
      const month = ledgerMonthSchema.parse(options.months[key]);
      if (!monthNameSchema.safeParse(key).success || month.env !== env || month.month !== key) {
        throw new Error('Invalid month');
      }
      return month;
    });
    const written: string[] = [];
    for (const month of months) {
      const key = month.month;
      const encrypted = options.recipients !== null;
      const text = serializeMonth(month, { includeWorkspaces: encrypted });
      if (encrypted && options.recipients.length === 0) throw new Error('Missing recipients');
      const bytes = options.recipients === null ? text : await options.encrypt(text, options.recipients);
      if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES || Buffer.byteLength(bytes) > MAX_FILE_BYTES)
        throw new Error('Invalid file size');
      await prepareEnvDirectory(root, env);
      const path = join(dir, `${key}.json${encrypted ? '.age' : ''}`);
      await writePrivateFile(path, bytes);
      if (options.recipients === null || options.preservePlaintext !== true) {
        await rm(join(dir, `${key}.json${encrypted ? '' : '.age'}`), { force: true });
      }
      written.push(path);
    }
    return written;
  } catch {
    throw new TabaneError('STORAGE_FAILED', 'Cannot write ledger months');
  }
}
