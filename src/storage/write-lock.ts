import type { BigIntStats } from 'node:fs';
import { lstat, mkdir, open, readFile, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import { TabaneError } from '../core/errors.ts';

const WAIT_MS = 10 * 60_000;
const STALE_MS = 30 * 60_000;
const MAX_BACKOFF_MS = 5_000;
const ownerSchema = z.object({ pid: z.int().min(1).max(2_147_483_647), startedAt: z.int() });

/** Clock, delay and process information for a storage advisory lock. */
export interface WriteLockDeps {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly isPidAlive: (pid: number) => boolean;
  readonly platform: NodeJS.Platform;
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // A process we lack permission to signal can still own the lock.
    return !hasCode(error, 'ESRCH');
  }
}

/** Returns the original contention error, or undefined after acquiring the lock. */
async function tryCreate(path: string, deps: WriteLockDeps): Promise<Error | undefined> {
  const file = await open(path, 'wx', 0o600).catch((error: unknown) => {
    if (
      error instanceof Error &&
      (hasCode(error, 'EEXIST') || (deps.platform === 'win32' && (hasCode(error, 'EPERM') || hasCode(error, 'EACCES'))))
    )
      return error;
    throw error;
  });
  if (file instanceof Error) return file;
  try {
    try {
      await file.writeFile(`${JSON.stringify({ pid: process.pid, startedAt: deps.now() })}\n`);
    } finally {
      await file.close();
    }
  } catch (error) {
    await unlink(path);
    throw error;
  }
  return undefined;
}

function parseOwner(text: string): z.infer<typeof ownerSchema> | undefined {
  try {
    const owner = ownerSchema.safeParse(JSON.parse(text));
    return owner.success ? owner.data : undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

async function staleLock(path: string, deps: WriteLockDeps): Promise<BigIntStats | undefined> {
  try {
    const info = await lstat(path, { bigint: true });
    if (!info.isFile() || info.size > 256n) return undefined;
    const owner = parseOwner(await readFile(path, 'utf8'));
    if (owner === undefined) {
      // The owner may still be writing the record, or it died between create and write; only age tells.
      return deps.now() - Number(info.mtimeMs) > STALE_MS ? info : undefined;
    }
    if (deps.now() - owner.startedAt > STALE_MS && !deps.isPidAlive(owner.pid)) return info;
  } catch (error) {
    // The owner may already have released it.
    if (!hasCode(error, 'ENOENT')) throw error;
  }
  return undefined;
}

async function reapStaleLock(path: string, deps: WriteLockDeps): Promise<boolean> {
  const stale = await staleLock(path, deps);
  if (stale === undefined) return false;

  // Serialize the compare and unlink among reapers so one cannot unlink a successor's lock.
  const claim = `${path}.reap`;
  const busy = await tryCreate(claim, deps);
  if (busy !== undefined) {
    if (hasCode(busy, 'EEXIST')) await reapStaleLock(claim, deps);
    return false;
  }
  try {
    const current = await lstat(path, { bigint: true });
    if (current.dev !== stale.dev || current.ino !== stale.ino || current.ctimeNs !== stale.ctimeNs) return false;
    await unlink(path);
    return true;
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return false;
    throw error;
  } finally {
    await unlink(claim);
  }
}

async function acquire(path: string, label: string, overrides: Partial<WriteLockDeps>): Promise<void> {
  const deps = { now: Date.now, sleep: setTimeout, isPidAlive, platform: process.platform, ...overrides };
  const elapsedNow = overrides.now ?? (() => performance.now());
  const deadline = elapsedNow() + WAIT_MS;
  let delay = 100;
  let permissionError: Error | undefined;
  for (;;) {
    const busy = await tryCreate(path, deps);
    if (busy === undefined) return;
    const exists = hasCode(busy, 'EEXIST');
    // A delete-pending Windows file can also deny the reads used for stale-lock detection.
    if (!exists) permissionError ??= busy;
    const reaped = exists && (await reapStaleLock(path, deps));
    const remaining = deadline - elapsedNow();
    if (remaining <= 0)
      throw new TabaneError('STORAGE_FAILED', `Timed out after 10 minutes waiting for ${label}`, {
        cause: permissionError ?? busy,
      });
    if (!reaped) {
      await deps.sleep(Math.min(delay, remaining));
      delay = Math.min(delay * 2, MAX_BACKOFF_MS);
    }
  }
}

interface WriteLock {
  readonly path: string;
  readonly backend: 'git' | 'local' | 'state';
  readonly deps?: Partial<WriteLockDeps> | undefined;
}

async function withWriteLock<T>({ path, backend, deps }: WriteLock, operation: () => Promise<T>): Promise<T> {
  const label = backend === 'state' ? 'local state lock' : `${backend} storage lock`;
  try {
    await acquire(path, label, deps ?? {});
  } catch (error) {
    if (error instanceof TabaneError) throw error;
    throw new TabaneError('STORAGE_FAILED', `Cannot acquire ${label}${backend === 'git' ? ' in .git' : ''}`, {
      cause: error,
    });
  }
  try {
    return await operation();
  } finally {
    await unlink(path).catch(() => {
      throw new TabaneError('STORAGE_FAILED', `Cannot remove ${label}${backend === 'git' ? ' from .git' : ''}`);
    });
  }
}

/** Holds the clone's lock until the operation succeeds or fails. */
export function withGitLock<T>(
  root: string,
  deps: Partial<WriteLockDeps> | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  return withWriteLock({ path: join(root, '.git', 'tabane.lock'), backend: 'git', deps }, operation);
}

/** Serializes updates to a local state file using a sibling lock file. */
export async function withStateWriteLock<T>(path: string, operation: () => Promise<T>): Promise<T> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 }).catch((error: unknown) => {
    throw new TabaneError('STORAGE_FAILED', 'Cannot prepare local state lock', { cause: error });
  });
  return withWriteLock({ path: `${path}.lock`, backend: 'state' }, operation);
}

async function localLockPath(root: string): Promise<string> {
  const uid = process.getuid?.();
  // Keep PID-based locks outside the synced folder and use one location across POSIX launch environments.
  const directory = uid === undefined ? join(tmpdir(), 'tabane-locks') : join('/tmp', `tabane-locks-${uid}`);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || (uid !== undefined && (info.uid !== uid || (info.mode & 0o077) !== 0))) {
    throw new Error('Expected a private lock directory');
  }
  await mkdir(root, { recursive: true, mode: 0o700 });
  // Aliases of one physical directory must share a lock, including across folder and rclone.
  const { dev, ino } = await stat(root, { bigint: true });
  return join(directory, `${dev}-${ino}.lock`);
}

/** Serializes writes to one physical folder or rclone cache on this machine. */
export async function withLocalWriteLock<T>(root: string, operation: () => Promise<T>): Promise<T> {
  const path = await localLockPath(root).catch((error: unknown) => {
    throw new TabaneError('STORAGE_FAILED', 'Cannot prepare local storage lock', { cause: error });
  });
  return withWriteLock({ path, backend: 'local' }, operation);
}
