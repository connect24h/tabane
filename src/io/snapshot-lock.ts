import { mkdir, rmdir, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const SNAPSHOT_LOCK_STALE_MS = 60_000;

/** Acquires a short-lived local snapshot lock. The caller removes it after writing. */
export async function lockSnapshot(path: string): Promise<string> {
  const lock = `${path}.lock`;
  const deadline = Date.now() + 1000;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  for (;;) {
    try {
      await mkdir(lock, { mode: 0o700 });
      return lock;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST') || Date.now() >= deadline)
        throw error;
      const info = await stat(lock).catch(() => null);
      if (info !== null && Date.now() - info.mtimeMs > SNAPSHOT_LOCK_STALE_MS) {
        await rmdir(lock).catch(() => undefined);
      }
      await delay(10);
    }
  }
}
