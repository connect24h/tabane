import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { link, mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** Reads a regular file through one handle, enforcing the cap even if it grows. */
export async function readBoundedFile(
  path: string,
  platform: string,
  maxBytes: number,
  options: {
    readonly checkMode?: (mode: number) => void;
    readonly noFollow?: boolean;
    readonly signal?: AbortSignal;
  } = {},
): Promise<Buffer> {
  options.signal?.throwIfAborted();
  const flags = constants.O_RDONLY | constants.O_NONBLOCK | (options.noFollow === true ? constants.O_NOFOLLOW : 0);
  const handle = await open(path, platform === 'win32' ? 'r' : flags);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) throw new Error('Invalid file size or type');
    options.checkMode?.(info.mode);

    const buffer = Buffer.alloc(maxBytes + 1);
    let size = 0;
    while (size <= maxBytes) {
      options.signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, size, Math.min(buffer.length - size, 256 * 1024), null);
      options.signal?.throwIfAborted();
      if (bytesRead === 0) return buffer.subarray(0, size);
      size += bytesRead;
    }
    throw new Error('Invalid file size');
  } finally {
    await handle.close();
  }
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
