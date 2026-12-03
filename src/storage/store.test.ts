import { describe, expect, it, vi } from 'vitest';
import { openStore } from './store.ts';

describe('storage configuration', () => {
  it('opens a folder with no command execution', async () => {
    const run = vi.fn<() => Promise<{ stdout: string }>>();
    const store = openStore({ type: 'folder', path: '/synthetic/storage' }, { run });
    expect(store.root).toBe('/synthetic/storage');
    await store.sync('machine-a');
    await store.syncAll();
    expect(await store.publish('machine-a', 'synthetic', [])).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    '-main',
    '../main',
    'topic..branch',
    'topic@{1}',
    'topic.lock',
    'topic/.hidden',
    'topic//branch',
    'topic/',
    'topic.',
    '@',
    '',
  ])('rejects unsafe git branch %s', (branch) => {
    expect(() => openStore({ type: 'git', path: '/synthetic/storage', branch }, { run: vi.fn() })).toThrow(
      'Invalid git branch name',
    );
  });

  it.each(['-remote:path', 'remote', ':path', 'remote name:path', 'remote\n:path'])(
    'rejects invalid rclone remote %s',
    (remote) => {
      expect(() => openStore({ type: 'rclone', path: '/synthetic/storage', remote }, { run: vi.fn() })).toThrow(
        'Invalid rclone remote',
      );
    },
  );
});
