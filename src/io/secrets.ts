import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { TabaneError } from '../core/errors.ts';

const MAX_SECRET_BYTES = 64 * 1024;

async function readBounded(handle: FileHandle, maxBytes: number): Promise<string> {
  const buffer = Buffer.alloc(maxBytes + 1);
  let size = 0;
  while (size < buffer.length) {
    const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
    if (bytesRead === 0) return buffer.subarray(0, size).toString('utf8');
    size += bytesRead;
    if (size > maxBytes) throw new Error('Invalid secret file size');
  }
  throw new Error('Invalid secret file size');
}

/**
 * Opens and reads a bounded regular secret file through one handle.
 * @throws TabaneError KEY_MISSING when the file cannot be read or exceeds the size limit
 * @throws TabaneError KEY_INSECURE when POSIX group or others may access the file
 */
export async function readSecretFile(path: string, platform: string, maxBytes = MAX_SECRET_BYTES): Promise<string> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(path, platform === 'win32' ? 'r' : constants.O_RDONLY | constants.O_NONBLOCK);
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) throw new Error('Invalid secret file');
    if (platform !== 'win32' && (info.mode & 0o077) !== 0) {
      throw new TabaneError('KEY_INSECURE', `${path} is accessible by other users; run: chmod 600 ${path}`);
    }
    return await readBounded(handle, maxBytes);
  } catch (error) {
    if (error instanceof TabaneError) throw error;
    throw new TabaneError('KEY_MISSING', `Cannot read ${path}`);
  } finally {
    await handle?.close();
  }
}
