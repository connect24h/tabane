import type * as fsPromises from 'node:fs/promises';
import { mkdtemp, mkdir, open, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type * as path from 'node:path';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it, onTestFinished, vi } from 'vitest';
import { withGitLock, withLocalWriteLock } from './write-lock.ts';

vi.mock('node:fs/promises', { spy: true });
vi.mock('node:path', { spy: true });
vi.mock('node:timers/promises', { spy: true });

async function lockRoot() {
  const root = await mkdtemp(join(tmpdir(), 'tabane-git-lock-platform-'));
  await mkdir(join(root, '.git'));
  onTestFinished(async () => {
    vi.mocked(open).mockReset();
    vi.mocked(unlink).mockReset();
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

it.each(['EPERM', 'EACCES'])('retries a transient Windows %s while creating the lock', async (code) => {
  const root = await lockRoot();
  vi.mocked(open).mockRejectedValueOnce(Object.assign(new Error('synthetic contention'), { code }));
  const sleep = vi.fn().mockResolvedValue(undefined);
  const deps = { platform: 'win32' as const, sleep };
  await expect(withGitLock(root, deps, () => Promise.resolve('acquired'))).resolves.toBe('acquired');
  expect(sleep).toHaveBeenCalledOnce();
});

it('fails immediately with the original EPERM as cause on other platforms', async () => {
  const root = await lockRoot();
  const cause = Object.assign(new Error('synthetic permission failure'), { code: 'EPERM' });
  vi.mocked(open).mockRejectedValueOnce(cause);
  const sleep = vi.fn().mockResolvedValue(undefined);
  const deps = { platform: 'linux' as const, sleep };
  await expect(withGitLock(root, deps, () => Promise.resolve('acquired'))).rejects.toMatchObject({
    code: 'STORAGE_FAILED',
    message: `Cannot acquire git storage lock at ${join(root, '.git', 'tabane.lock')}`,
    cause,
  });
  expect(sleep).not.toHaveBeenCalled();
});

it('retains the original Windows permission error when contention times out', async () => {
  const root = await lockRoot();
  const cause = Object.assign(new Error('synthetic permission failure'), { code: 'EPERM' });
  vi.mocked(open)
    .mockRejectedValueOnce(cause)
    .mockRejectedValueOnce(Object.assign(new Error('synthetic existing lock'), { code: 'EEXIST' }));
  let time = 0;
  const deps = {
    platform: 'win32' as const,
    now: () => time,
    sleep: () => {
      time += 600_000;
      return Promise.resolve();
    },
  };
  const result = withGitLock(root, deps, () => Promise.resolve('acquired'));
  await expect(result).rejects.toMatchObject({ code: 'STORAGE_FAILED', cause });
  await expect(result).rejects.toThrow(
    `Timed out after 10 minutes waiting for git storage lock at ${join(root, '.git', 'tabane.lock')}`,
  );
});

it.each([
  ['exactly thirty minutes old', 30, 10],
  ['within the clock adjustment margin', 61, 60],
] as const)('waits for a live PID when a pre-boot lock is %s', async (_label, ageMinutes, uptimeMinutes) => {
  const root = await lockRoot();
  const lock = join(root, '.git', 'tabane.lock');
  const now = Date.parse('2026-12-05T00:00:00Z');
  const contents = JSON.stringify({ pid: process.pid + 1, startedAt: now - ageMinutes * 60_000 });
  await writeFile(lock, contents);
  const wait = vi.fn(async () => {
    expect(await readFile(lock, 'utf8')).toBe(contents);
    await unlink(lock);
  });
  const deps = { now: () => now, bootTime: () => now - uptimeMinutes * 60_000, isPidAlive: () => true, sleep: wait };
  await withGitLock(root, deps, () => Promise.resolve());
  expect(wait).toHaveBeenCalledOnce();
});

it('waits for an unheld lock with our PID at exactly thirty minutes', async () => {
  const root = await lockRoot();
  const lock = join(root, '.git', 'tabane.lock');
  const contents = JSON.stringify({ pid: process.pid, startedAt: 0 });
  await writeFile(lock, contents);
  const wait = vi.fn(() => unlink(lock));
  await withGitLock(root, { now: () => 30 * 60_000, sleep: wait }, () => Promise.resolve());
  expect(wait).toHaveBeenCalledOnce();
});

it('protects a long-running writer and forgets its lock after success and failure', async () => {
  const root = await lockRoot();
  const lock = join(root, '.git', 'tabane.lock');
  let now = 0;
  const deps = {
    now: () => now,
    bootTime: () => -60_000,
    sleep: (ms: number) => {
      now += ms;
      return Promise.resolve();
    },
  };
  await withGitLock(root, deps, async () => {
    now = 31 * 60_000;
    const contender = vi.fn(() => Promise.resolve());
    await expect(withGitLock(root, deps, contender)).rejects.toThrow('Timed out');
    expect(contender).not.toHaveBeenCalled();
  });

  const abandoned = JSON.stringify({ pid: process.pid, startedAt: 0 });
  await writeFile(lock, abandoned, { flag: 'wx' });
  const failure = new Error('synthetic operation failure');
  await expect(withGitLock(root, deps, () => Promise.reject(failure))).rejects.toBe(failure);
  await writeFile(lock, abandoned, { flag: 'wx' });
  await withGitLock(root, deps, () => Promise.resolve());
});

it('can recover its own record after release fails to unlink it', async () => {
  const root = await lockRoot();
  let now = 0;
  const deps = {
    now: () => now,
    sleep: () => {
      now += 10 * 60_000;
      return Promise.resolve();
    },
  };
  vi.mocked(unlink).mockRejectedValueOnce(new Error('synthetic unlink failure'));
  await expect(withGitLock(root, deps, () => Promise.resolve())).rejects.toThrow('Cannot remove');
  now = 31 * 60_000;
  await withGitLock(root, deps, () => Promise.resolve());
});

async function localLockFixture() {
  const root = await mkdtemp(join(tmpdir(), 'tabane-local-lock-'));
  const storage = join(root, 'storage');
  const state = join(root, 'state');
  const legacy = join(root, 'legacy');
  await mkdir(storage);
  const { dev, ino } = await stat(storage, { bigint: true });
  const name = `${dev}-${ino}.lock`;
  const uid = process.getuid?.();
  const actual = uid === undefined ? join(tmpdir(), 'tabane-locks') : join('/tmp', `tabane-locks-${uid}`);
  const realPath = await vi.importActual<typeof path>('node:path');
  let temporaryLockDirectory = legacy;
  vi.mocked(join).mockImplementation((...parts) => {
    const result = realPath.join(...parts);
    return result === actual ? temporaryLockDirectory : result;
  });
  onTestFinished(async () => {
    vi.mocked(join).mockReset();
    vi.mocked(sleep).mockReset();
    vi.mocked(open).mockReset();
    await rm(root, { recursive: true, force: true });
  });
  return {
    storage,
    state,
    legacy,
    legacyLock: join(legacy, name),
    stateLock: join(state, 'storage-locks', name),
    useOtherTemporaryDirectory: () => {
      temporaryLockDirectory = join(root, 'other-legacy');
    },
  };
}

it('waits for the old lock and holds both paths while writing', async () => {
  const { storage, state, legacy, legacyLock, stateLock } = await localLockFixture();
  await mkdir(legacy, { mode: 0o700 });
  const owner = JSON.stringify({ pid: process.pid, startedAt: Date.now() });
  await writeFile(legacyLock, owner, { flag: 'wx', mode: 0o600 });
  const operation = vi.fn(async () => {
    await expect(readFile(stateLock, 'utf8')).resolves.toContain(`"pid":${process.pid}`);
    await expect(readFile(legacyLock, 'utf8')).resolves.toContain(`"pid":${process.pid}`);
    await expect(open(legacyLock, 'wx').then((file) => file.close())).rejects.toMatchObject({ code: 'EEXIST' });
  });
  vi.mocked(sleep).mockImplementationOnce(async () => {
    expect(operation).not.toHaveBeenCalled();
    expect(await readFile(legacyLock, 'utf8')).toBe(owner);
    await unlink(legacyLock);
  });
  await withLocalWriteLock(storage, state, operation);
  expect(sleep).toHaveBeenCalledOnce();
  expect(operation).toHaveBeenCalledOnce();
  for (const lock of [stateLock, legacyLock]) {
    await expect(stat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
  }
});

it('keeps writers serialized when they see different legacy temporary directories', async () => {
  const { storage, state, stateLock, useOtherTemporaryDirectory } = await localLockFixture();
  const operation = vi.fn().mockResolvedValue(undefined);
  await withLocalWriteLock(storage, state, async () => {
    useOtherTemporaryDirectory();
    const contention = new Error('synthetic wait');
    vi.mocked(sleep).mockRejectedValueOnce(contention);
    await expect(withLocalWriteLock(storage, state, operation)).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
      message: `Cannot acquire local storage lock at ${stateLock}`,
      cause: contention,
    });
    expect(operation).not.toHaveBeenCalled();
  });
  await withLocalWriteLock(storage, state, operation);
  expect(operation).toHaveBeenCalledOnce();
});

it('uses the state lock when the legacy path is occupied by a file', async () => {
  const { storage, state, legacy, stateLock } = await localLockFixture();
  await writeFile(legacy, 'occupied');
  await withLocalWriteLock(storage, state, async () => {
    expect((await stat(stateLock)).isFile()).toBe(true);
  });
  expect(await readFile(legacy, 'utf8')).toBe('occupied');
});

it('reports the legacy lock path and releases the state lock if the second acquisition fails', async () => {
  const { storage, state, legacyLock, stateLock } = await localLockFixture();
  const cause = new Error('synthetic create failure');
  const { open: realOpen } = await vi.importActual<typeof fsPromises>('node:fs/promises');
  vi.mocked(open).mockImplementation((path, ...args) =>
    path === legacyLock ? Promise.reject(cause) : realOpen(path, ...args),
  );
  const operation = vi.fn();
  await expect(withLocalWriteLock(storage, state, operation)).rejects.toMatchObject({
    code: 'STORAGE_FAILED',
    message: `Cannot acquire local storage lock at ${legacyLock}`,
    cause,
  });
  expect(operation).not.toHaveBeenCalled();
  await expect(stat(stateLock)).rejects.toMatchObject({ code: 'ENOENT' });
});
