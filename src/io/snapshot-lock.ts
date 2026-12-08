import { randomBytes } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, rename, rm, rmdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const SNAPSHOT_LOCK_STALE_MS = 60_000;
const OWNER_TOKEN = /^[0-9a-f]{32}$/;

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

async function ignoreMissing<T>(operation: Promise<T>): Promise<T | undefined> {
  return operation.catch((error: unknown) => {
    if (!hasCode(error, 'ENOENT')) throw error;
    return undefined;
  });
}

async function removeEmptyLock(lock: string): Promise<void> {
  await rmdir(lock).catch((error: unknown) => {
    if (!hasCode(error, 'ENOENT') && !hasCode(error, 'ENOTEMPTY') && !hasCode(error, 'EEXIST')) throw error;
  });
}

async function releaseSnapshot(lock: string, token: string): Promise<void> {
  // The token is part of the path so checking ownership and removing the marker are one operation.
  try {
    await rmdir(join(lock, token));
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return;
    throw error;
  }
  await removeEmptyLock(lock);
}

async function lockIsAvailable(lock: string): Promise<boolean> {
  const info = await ignoreMissing(lstat(lock));
  if (info === undefined) return true;
  if (!info.isDirectory() || Date.now() - info.mtimeMs <= SNAPSHOT_LOCK_STALE_MS) return false;

  const entries = await ignoreMissing(readdir(lock));
  if (entries === undefined) return true;
  const current = await ignoreMissing(lstat(lock));
  if (current === undefined) return true;
  // The directory may have changed while listing the owner. Only reap a lock that is still stale.
  if (!current.isDirectory() || Date.now() - current.mtimeMs <= SNAPSHOT_LOCK_STALE_MS) return false;

  const [token] = entries;
  if (token === undefined) await removeEmptyLock(lock);
  else if (entries.length === 1 && OWNER_TOKEN.test(token)) await releaseSnapshot(lock, token);
  return false;
}

/** Acquires a short-lived local snapshot lock and returns its owner's release function. */
export async function lockSnapshot(path: string): Promise<() => Promise<void>> {
  const lock = `${path}.lock`;
  const token = randomBytes(16).toString('hex');
  const directory = dirname(path);
  const deadline = Date.now() + 1000;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(directory, '.tabane-snapshot-'));
  let acquired = false;
  try {
    // Publishing a nonempty directory atomically keeps a concurrent rmdir from removing a new lock.
    await mkdir(join(staging, token), { mode: 0o700 });
    do {
      if (await lockIsAvailable(lock)) {
        try {
          await rename(staging, lock);
          acquired = true;
          return async () => releaseSnapshot(lock, token);
        } catch (error) {
          // Another contender may have published first. Rename reports this differently across platforms.
          if (!hasCode(error, 'EEXIST') && !hasCode(error, 'ENOTEMPTY') && !(await ignoreMissing(lstat(lock))))
            throw error;
        }
      }
      await delay(10);
    } while (Date.now() < deadline);
    throw new Error('Timed out waiting for snapshot lock');
  } finally {
    if (!acquired) await rm(staging, { recursive: true, force: true });
  }
}
