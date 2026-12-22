import { mkdtemp, mkdir, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { withGitLock } from './write-lock.ts';

vi.mock('node:fs/promises', { spy: true });

async function lockRoot() {
  const root = await mkdtemp(join(tmpdir(), 'tabane-git-lock-platform-'));
  await mkdir(join(root, '.git'));
  onTestFinished(async () => {
    vi.mocked(open).mockReset();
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
  await expect(result).rejects.toThrow('Timed out');
});
