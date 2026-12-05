import type { BigIntStats } from 'node:fs';
import { lstat, open, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import { TabaneError } from '../core/errors.ts';

const WAIT_MS = 10 * 60_000;
const STALE_MS = 30 * 60_000;
const MAX_BACKOFF_MS = 5_000;
const ownerSchema = z.object({ pid: z.int().min(1).max(2_147_483_647), startedAt: z.int() });

/** Clock, delay and process probe for the git advisory lock. */
export interface GitLockDeps {
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly isPidAlive: (pid: number) => boolean;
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

async function tryCreate(path: string, deps: GitLockDeps): Promise<boolean> {
  const file = await open(path, 'wx', 0o600).catch((error: unknown) => {
    if (hasCode(error, 'EEXIST')) return undefined;
    throw error;
  });
  if (file === undefined) return false;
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
  return true;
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

async function staleLock(path: string, deps: GitLockDeps): Promise<BigIntStats | undefined> {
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

async function reapStaleLock(path: string, deps: GitLockDeps): Promise<boolean> {
  const stale = await staleLock(path, deps);
  if (stale === undefined) return false;

  // Serialize the compare and unlink among reapers so one cannot unlink a successor's lock.
  const claim = `${path}.reap`;
  if (!(await tryCreate(claim, deps))) {
    await reapStaleLock(claim, deps);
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

async function acquire(path: string, overrides: Partial<GitLockDeps>): Promise<void> {
  const deps = { now: Date.now, sleep: setTimeout, isPidAlive, ...overrides };
  const elapsedNow = overrides.now ?? (() => performance.now());
  const deadline = elapsedNow() + WAIT_MS;
  let delay = 100;
  for (;;) {
    if (await tryCreate(path, deps)) return;
    const reaped = await reapStaleLock(path, deps);
    const remaining = deadline - elapsedNow();
    if (remaining <= 0)
      throw new TabaneError('STORAGE_FAILED', 'Timed out after 10 minutes waiting for git storage lock');
    if (!reaped) {
      await deps.sleep(Math.min(delay, remaining));
      delay = Math.min(delay * 2, MAX_BACKOFF_MS);
    }
  }
}

/** Holds the clone's lock until the operation succeeds or fails. */
export async function withGitLock<T>(
  root: string,
  deps: Partial<GitLockDeps> | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  const path = join(root, '.git', 'tabane.lock');
  try {
    await acquire(path, deps ?? {});
  } catch (error) {
    if (error instanceof TabaneError) throw error;
    throw new TabaneError('STORAGE_FAILED', 'Cannot acquire git storage lock in .git');
  }
  try {
    return await operation();
  } finally {
    await unlink(path).catch(() => {
      throw new TabaneError('STORAGE_FAILED', 'Cannot remove git storage lock from .git');
    });
  }
}
