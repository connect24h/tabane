import { TabaneError } from '../core/errors.ts';
import { readBoundedTextFile } from './files.ts';

const MAX_SECRET_BYTES = 64 * 1024;

/**
 * Opens and reads a bounded regular secret file through one handle.
 * @throws TabaneError KEY_MISSING when the file cannot be read or exceeds the size limit
 * @throws TabaneError KEY_INSECURE when POSIX group or others may access the file
 */
export async function readSecretFile(path: string, platform: string, maxBytes = MAX_SECRET_BYTES): Promise<string> {
  try {
    return await readBoundedTextFile(path, platform, maxBytes, (mode) => {
      if (platform !== 'win32' && (mode & 0o077) !== 0) {
        throw new TabaneError('KEY_INSECURE', `${path} is accessible by other users; run: chmod 600 ${path}`);
      }
    });
  } catch (error) {
    if (error instanceof TabaneError) throw error;
    throw new TabaneError('KEY_MISSING', `Cannot read ${path}`);
  }
}
