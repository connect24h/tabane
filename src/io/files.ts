import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** Reads a regular UTF-8 file through one handle, enforcing the cap even if it grows. */
export async function readBoundedTextFile(
  path: string,
  platform: string,
  maxBytes: number,
  checkMode?: (mode: number) => void,
): Promise<string> {
  const handle = await open(path, platform === 'win32' ? 'r' : constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) throw new Error('Invalid file size or type');
    checkMode?.(info.mode);

    const buffer = Buffer.alloc(maxBytes + 1);
    let size = 0;
    while (size <= maxBytes) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
      if (bytesRead === 0) return buffer.subarray(0, size).toString('utf8');
      size += bytesRead;
    }
    throw new Error('Invalid file size');
  } finally {
    await handle.close();
  }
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

/** Creates a private file exclusively, so existing keys and configuration are not overwritten. */
export async function createPrivateFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, content, { mode: 0o600, flag: 'wx' });
}
