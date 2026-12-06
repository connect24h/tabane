import { mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openStore } from './store.ts';
import type { StoreDeps } from './store.ts';

function listing(...files: string[]) {
  return { stdout: JSON.stringify(files.map((Path) => ({ Path }))) };
}

describe('rclone storage', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tabane-rclone-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it.each(['synthetic:ledger/', 'synthetic:'])(
    'syncs every environment from %s without temporary files',
    async (remote) => {
      const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
      await openStore({ type: 'rclone', path: root, remote }, { run }).syncAll();
      expect(run.mock.calls).toEqual([
        [
          'rclone',
          [
            'copy',
            '--update',
            '--exclude',
            '.tabane-*.tmp',
            '--',
            remote === 'synthetic:' ? 'synthetic:data' : 'synthetic:ledger/data',
            join(root, 'data'),
          ],
          { env: {} },
        ],
      ]);
      expect((await stat(join(root, 'data'))).isDirectory()).toBe(true);
    },
  );

  it('allows a missing all-environment remote but hides other sync errors', async () => {
    const run = vi.fn<StoreDeps['run']>().mockRejectedValue({ stderr: 'directory not found' });
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run });
    await expect(store.syncAll()).resolves.toBeUndefined();
    run.mockRejectedValue(new Error('synthetic secret'));
    await expect(store.syncAll()).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
      message: 'Cannot sync rclone storage',
    });
  });

  it('copies with exact argument arrays and excludes atomic-write temporary files', async () => {
    const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:ledger/' }, { run });
    await store.sync('machine-a');
    expect((await stat(join(root, 'data', 'machine-a'))).isDirectory()).toBe(true);
    expect(await store.publish('machine-a', 'synthetic', [])).toBe(true);
    expect(run.mock.calls).toEqual([
      [
        'rclone',
        [
          'copy',
          '--update',
          '--exclude',
          '.tabane-*.tmp',
          '--',
          'synthetic:ledger/data/machine-a',
          join(root, 'data', 'machine-a'),
        ],
        { env: {} },
      ],
      [
        'rclone',
        [
          'copy',
          '--exclude',
          '.tabane-*.tmp',
          '--',
          join(root, 'data', 'machine-a'),
          'synthetic:ledger/data/machine-a',
        ],
        { env: {} },
      ],
    ]);
  });

  it('ignores a missing remote directory on every sync but never on publish', async () => {
    const missing = Object.assign(new Error('synthetic'), { stderr: 'directory not found' });
    const run = vi.fn<StoreDeps['run']>().mockRejectedValue(missing);
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run });
    await store.sync('machine-a');
    await expect(store.sync('machine-a')).resolves.toBeUndefined();
    await expect(store.publish('machine-a', 'synthetic', [])).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
  });

  it('uses a root remote without a leading slash and deletes plaintext after confirming its encrypted replacement', async () => {
    const run = vi
      .fn<StoreDeps['run']>()
      .mockResolvedValue({ stdout: '' })
      .mockResolvedValueOnce({ stdout: '' })
      .mockResolvedValueOnce({ stdout: '' })
      .mockResolvedValueOnce(listing('2026-11.json', '2026-11.json.age', '2026-12.json'));
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run });
    await store.sync('machine-a');
    await store.publish('machine-a', 'synthetic', ['2026-11.json.age', '2026-12.json']);
    expect(run.mock.calls).toEqual([
      [
        'rclone',
        [
          'copy',
          '--update',
          '--exclude',
          '.tabane-*.tmp',
          '--',
          'synthetic:data/machine-a',
          join(root, 'data', 'machine-a'),
        ],
        { env: {} },
      ],
      [
        'rclone',
        ['copy', '--exclude', '.tabane-*.tmp', '--', join(root, 'data', 'machine-a'), 'synthetic:data/machine-a'],
        { env: {} },
      ],
      ['rclone', ['lsjson', '--files-only', '--', 'synthetic:data/machine-a'], { env: {} }],
      ['rclone', ['deletefile', '--', 'synthetic:data/machine-a/2026-11.json'], { env: {} }],
    ]);
  });

  it.each(['object not found', 'file not found'])('ignores deletefile %s after a successful upload', async (stderr) => {
    const run = vi
      .fn<StoreDeps['run']>()
      .mockResolvedValueOnce({ stdout: '' })
      .mockResolvedValueOnce(listing('2026-12.json', '2026-12.json.age'))
      .mockRejectedValueOnce({ stderr });
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:ledger' }, { run });
    await expect(store.publish('machine-a', 'synthetic', ['2026-12.json.age'])).resolves.toBe(true);
    expect(run.mock.calls[2]).toEqual([
      'rclone',
      ['deletefile', '--', 'synthetic:ledger/data/machine-a/2026-12.json'],
      { env: {} },
    ]);
  });

  it('does not delete plaintext after an upload failure', async () => {
    const run = vi.fn<StoreDeps['run']>().mockRejectedValue({ stderr: 'directory not found' });
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run });
    await expect(store.publish('machine-a', 'synthetic', ['2026-12.json.age'])).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
    });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each(['permission denied', 'directory not found'])('reports deletefile failure: %s', async (stderr) => {
    const run = vi
      .fn<StoreDeps['run']>()
      .mockResolvedValueOnce({ stdout: '' })
      .mockResolvedValueOnce(listing('2026-12.json', '2026-12.json.age'))
      .mockRejectedValueOnce({ stderr });
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run });
    await expect(store.publish('machine-a', 'synthetic', ['2026-12.json.age'])).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
    });
  });

  it('retries deleting a past plaintext month after a fresh sync with no new writes', async () => {
    const remote = 'synthetic:data/machine-a';
    const local = join(root, 'data', 'machine-a');
    const plain = '2026-10.json';
    const encrypted = plain + '.age';
    const remoteFiles = new Set([plain, '2026-11.json']);
    let rejectDelete = true;
    const run = vi.fn<StoreDeps['run']>().mockImplementation(async (_cmd, args) => {
      if (args[0] === 'copy') {
        if (args.at(-1) === remote) {
          for (const file of await readdir(local)) {
            if (!args.includes('/' + file)) remoteFiles.add(file);
          }
        } else {
          for (const file of remoteFiles) await writeFile(join(local, file), 'synthetic ledger');
        }
        return { stdout: '' };
      }
      if (args[0] === 'lsjson') {
        return listing(...remoteFiles);
      }
      expect(args).toEqual(['deletefile', '--', remote + '/' + plain]);
      expect(remoteFiles.has(encrypted)).toBe(true);
      if (rejectDelete) throw new Error('synthetic permission denied');
      remoteFiles.delete(plain);
      return { stdout: '' };
    });
    const config = { type: 'rclone', path: root, remote: 'synthetic:' } as const;
    const first = openStore(config, { run });
    await first.sync('machine-a');
    await writeFile(join(local, encrypted), 'synthetic encrypted replacement');
    await rm(join(local, plain));
    await expect(first.publish('machine-a', 'migration', [encrypted])).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
    });
    expect(remoteFiles.has(plain)).toBe(true);

    rejectDelete = false;
    const next = openStore(config, { run });
    await next.sync('machine-a');
    await expect(next.publish('machine-a', 'normal collect', [])).resolves.toBe(true);
    expect([...remoteFiles]).toEqual(['2026-11.json', encrypted]);

    await next.sync('machine-a');
    await next.publish('machine-a', 'another normal collect', []);
    expect([...remoteFiles]).toEqual(['2026-11.json', encrypted]);
  });

  it('keeps the remote plaintext if a local encrypted replacement is missing on the remote after copying', async () => {
    const local = join(root, 'data', 'machine-a');
    await mkdir(local, { recursive: true });
    await writeFile(join(local, '2026-10.json'), 'synthetic plaintext');
    await writeFile(join(local, '2026-10.json.age'), 'synthetic encrypted replacement');
    const run = vi
      .fn<StoreDeps['run']>()
      .mockResolvedValueOnce({ stdout: '' })
      .mockResolvedValueOnce(listing('2026-10.json'));
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run });

    await expect(store.publish('machine-a', 'migration', ['2026-10.json.age'])).resolves.toBe(true);
    expect(run.mock.calls.map(([, args]) => args[0])).toEqual(['copy', 'lsjson']);
  });

  it.each(['../2026-12.json.age', '/synthetic/2026-12.json.age', '2026-13.json.age'])(
    'rejects unsafe written filenames: %s',
    async (filename) => {
      const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
      const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run });
      await expect(store.publish('machine-a', 'synthetic', [filename])).rejects.toMatchObject({
        code: 'STORAGE_FAILED',
      });
      expect(run).not.toHaveBeenCalled();
    },
  );

  it('surfaces other command failures and rejects traversal before invoking commands', async () => {
    const run = vi.fn<StoreDeps['run']>().mockRejectedValue(new Error('synthetic-private-content'));
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:path' }, { run });
    await expect(store.sync('machine-a')).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
    await expect(store.sync('machine-a')).rejects.not.toThrow('synthetic-private-content');
    run.mockClear();
    await expect(store.sync('../outside')).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
    await expect(store.publish('../outside', 'synthetic', [])).rejects.toMatchObject({ code: 'STORAGE_FAILED' });
    expect(run).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')(
    'creates missing storage directories with mode 700 on sync and syncAll',
    async () => {
      const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
      const syncRoot = join(root, 'missing-sync');
      await openStore({ type: 'rclone', path: syncRoot, remote: 'synthetic:' }, { run }).sync('machine-a');
      for (const path of [syncRoot, join(syncRoot, 'data'), join(syncRoot, 'data', 'machine-a')]) {
        expect((await stat(path)).mode & 0o777).toBe(0o700);
      }

      const syncAllRoot = join(root, 'missing-all');
      await openStore({ type: 'rclone', path: syncAllRoot, remote: 'synthetic:' }, { run }).syncAll();
      for (const path of [syncAllRoot, join(syncAllRoot, 'data')]) {
        expect((await stat(path)).mode & 0o777).toBe(0o700);
      }
    },
  );

  it.skipIf(process.platform === 'win32').each(['data', 'env'])(
    'rejects a symlinked %s directory before invoking rclone',
    async (component) => {
      const outside = join(root, 'outside');
      await mkdir(join(outside, 'machine-a'), { recursive: true });
      if (component === 'data') await symlink(outside, join(root, 'data'));
      else {
        await mkdir(join(root, 'data'));
        await symlink(join(outside, 'machine-a'), join(root, 'data', 'machine-a'));
      }
      const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
      const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run });
      await expect(store.sync('machine-a')).rejects.toMatchObject({
        code: 'STORAGE_FAILED',
        message: 'Cannot sync rclone storage',
      });
      if (component === 'data') {
        await expect(store.syncAll()).rejects.toMatchObject({
          code: 'STORAGE_FAILED',
          message: 'Cannot sync rclone storage',
        });
      }
      expect(run).not.toHaveBeenCalled();
    },
  );

  it.each(['data', 'env'])(
    'refuses a regular file in place of the %s directory before invoking rclone',
    async (component) => {
      const path = component === 'data' ? join(root, 'data') : join(root, 'data', 'machine-a');
      if (component === 'env') await mkdir(join(root, 'data'));
      await writeFile(path, 'synthetic');
      const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
      const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run });
      await expect(store.sync('machine-a')).rejects.toMatchObject({
        code: 'STORAGE_FAILED',
        message: 'Cannot sync rclone storage',
      });
      if (component === 'data') {
        await expect(store.syncAll()).rejects.toMatchObject({
          code: 'STORAGE_FAILED',
          message: 'Cannot sync rclone storage',
        });
      }
      expect(run).not.toHaveBeenCalled();
    },
  );
});
