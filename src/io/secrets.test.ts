import { execFile } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readSecretFile } from './secrets.ts';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tabane-secret-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('readSecretFile', () => {
  it('reads regular private files up to exactly 64 KiB', async () => {
    const file = join(root, 'key');
    const content = 'x'.repeat(64 * 1024);
    await writeFile(file, content, { mode: 0o600 });
    expect(await readSecretFile(file, process.platform)).toBe(content);
  });

  it('rejects directories, oversized files and missing files with the existing generic error', async () => {
    const large = join(root, 'large');
    await writeFile(large, 'x'.repeat(64 * 1024 + 1), { mode: 0o600 });
    for (const file of [root, large, join(root, 'missing')]) {
      await expect(readSecretFile(file, process.platform)).rejects.toMatchObject({
        code: 'KEY_MISSING',
        message: `Cannot read ${file}`,
      });
    }
  });

  it.skipIf(process.platform === 'win32')('rejects FIFOs without waiting for a writer', async () => {
    const fifo = join(root, 'fifo');
    await promisify(execFile)('mkfifo', ['-m', '600', fifo]);
    await expect(readSecretFile(fifo, process.platform)).rejects.toMatchObject({ code: 'KEY_MISSING' });
  });

  it.skipIf(process.platform === 'win32')(
    'preserves POSIX permission errors and skips mode checks on Windows',
    async () => {
      const file = join(root, 'key');
      await writeFile(file, 'synthetic', { mode: 0o600 });
      await chmod(file, 0o644);
      await expect(readSecretFile(file, 'linux')).rejects.toMatchObject({
        code: 'KEY_INSECURE',
        message: `${file} is accessible by other users; run: chmod 600 ${file}`,
      });
      expect(await readSecretFile(file, 'win32')).toBe('synthetic');
    },
  );
});
