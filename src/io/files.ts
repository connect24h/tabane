import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** The file exceeds the byte budget shared across reads. */
export class ReadBudgetExceededError extends Error {}

/** Reads a regular file through one handle, enforcing the cap even if it grows. */
export async function readBoundedFile(
  path: string,
  platform: string,
  maxBytes: number,
  options: {
    readonly checkMode?: (mode: number) => void;
    readonly noFollow?: boolean;
    readonly signal?: AbortSignal;
    readonly budget?: { remainingBytes: number } | undefined;
  } = {},
): Promise<Buffer> {
  const { signal, budget } = options;
  signal?.throwIfAborted();
  const allowed = Math.min(maxBytes, budget?.remainingBytes ?? maxBytes);
  const flags = constants.O_RDONLY | constants.O_NONBLOCK | (options.noFollow === true ? constants.O_NOFOLLOW : 0);
  const handle = await open(path, platform === 'win32' ? 'r' : flags);
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    const info = await handle.stat();
    signal?.throwIfAborted();
    if (!info.isFile() || info.size > maxBytes) throw new Error('Invalid file size or type');
    if (info.size > allowed) throw new ReadBudgetExceededError();
    if (platform === 'win32' && options.noFollow) {
      // Windows lacks O_NOFOLLOW. Verify the directory entry against the open file.
      const entry = await lstat(path);
      if (!entry.isFile() || entry.dev !== info.dev || entry.ino !== info.ino) throw new Error('Invalid file');
    }
    options.checkMode?.(info.mode);

    // Probe one extra byte for growth without reserving the entire cap for small files.
    const chunkSize = Math.min(256 * 1024, Math.max(4096, info.size + 1));
    for (;;) {
      signal?.throwIfAborted();
      const length = Math.min(chunkSize, allowed - size + 1);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, null);
      size += bytesRead;
      signal?.throwIfAborted();
      if (bytesRead === 0) break;
      if (size > maxBytes) throw new Error('Invalid file size');
      if (size > allowed) throw new ReadBudgetExceededError();
      chunks.push(buffer.subarray(0, bytesRead));
    }
  } finally {
    // Charge partial reads on failure, excluding the extra byte used to detect growth.
    if (budget !== undefined) budget.remainingBytes -= Math.min(size, allowed);
    await handle.close();
  }
  signal?.throwIfAborted();
  return chunks.length === 1 && chunks[0] ? chunks[0] : Buffer.concat(chunks, size);
}

/** Reads a regular UTF-8 file within the specified size limit. */
export async function readBoundedTextFile(
  path: string,
  platform: string,
  maxBytes: number,
  checkMode?: (mode: number) => void,
): Promise<string> {
  return (await readBoundedFile(path, platform, maxBytes, checkMode === undefined ? {} : { checkMode })).toString(
    'utf8',
  );
}

/** Atomically writes private text or bytes through an exclusive mode-600 temporary file. */
export async function writePrivateFile(path: string, content: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = join(dirname(path), `.tabane-${randomBytes(12).toString('hex')}.tmp`);
  let renamed = false;
  try {
    await writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
    renamed = true;
  } finally {
    if (!renamed) await rm(temporary, { force: true });
  }
}

/** Publishes a fully written private file atomically without replacing an existing destination. */
export async function createPrivateFile(path: string, content: string | Uint8Array): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(directory, '.tabane-'));
  const temporary = join(staging, 'pending');
  let linked = false;
  try {
    try {
      await writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
      await link(temporary, path);
      linked = true;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  } catch (error) {
    if (linked) await rm(path);
    throw error;
  }
}
