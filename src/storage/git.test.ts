import { describe, expect, it, vi } from 'vitest';
import { openStore } from './store.ts';
import type { StoreDeps } from './store.ts';

describe('git command failures', () => {
  it('syncs all environments with the same pull as a machine sync', async () => {
    const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: 'synthetic-branch' });
    const store = openStore({ type: 'git', path: '/synthetic/storage' }, { run });
    await store.syncAll();
    expect(run.mock.calls[0]?.[1]).toContain('user.name=tabane-dashboard');
    expect(run.mock.calls.map((call) => call[1].slice(14))).toEqual([
      ['ls-remote', '--heads', 'origin', 'refs/heads/main'],
      ['pull', '--rebase', '--autostash', '--quiet', 'origin', 'main'],
    ]);
  });

  it.each([false, true])('aborts a failed rebase and hides command output (abort fails: %s)', async (abortFails) => {
    const run = vi.fn<StoreDeps['run']>().mockImplementation((_cmd, args) => {
      if (args.includes('pull') || (abortFails && args.includes('rebase'))) {
        return Promise.reject(new Error('synthetic-private-path-and-content'));
      }
      return Promise.resolve({ stdout: 'synthetic-branch' });
    });
    const store = openStore({ type: 'git', path: '/synthetic/storage' }, { run });
    await expect(store.sync('machine-a')).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
      message: 'Cannot sync git storage',
    });
    expect(run.mock.calls.map((call) => call[1].slice(14))).toEqual([
      ['ls-remote', '--heads', 'origin', 'refs/heads/main'],
      ['pull', '--rebase', '--autostash', '--quiet', 'origin', 'main'],
      ['rebase', '--abort'],
    ]);
  });

  it('scrubs ambient identity variables while preserving the injected command environment', async () => {
    const env = {
      PATH: '/synthetic/bin',
      GIT_AUTHOR_NAME: 'synthetic-ambient-author',
      GIT_AUTHOR_EMAIL: 'synthetic-ambient-author-email',
      GIT_COMMITTER_NAME: 'synthetic-ambient-committer',
      GIT_COMMITTER_EMAIL: 'synthetic-ambient-committer-email',
      EMAIL: 'synthetic-ambient-email',
    };
    const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
    await openStore({ type: 'git', path: '/synthetic/storage' }, { run, env }).sync('machine-a');
    expect(run.mock.calls[0]?.[2]).toEqual({ cwd: '/synthetic/storage', env: { PATH: '/synthetic/bin' } });
    expect(env.GIT_AUTHOR_NAME).toBe('synthetic-ambient-author');
  });
});
