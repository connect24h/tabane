import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openStore } from './store.ts';
import type { StoreDeps } from './store.ts';

vi.mock('node:timers/promises', { spy: true });

async function createLocalMonth(root: string): Promise<void> {
  const local = join(root, 'data', 'machine-a');
  await mkdir(local, { recursive: true });
  await writeFile(join(local, '2026-12.json.age'), 'synthetic ledger');
}

function listing(...files: string[]) {
  return { stdout: JSON.stringify(files.map((Path) => ({ Path }))) };
}

function deferred() {
  let signal: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    signal = resolve;
  });
  return { promise, resolve: () => signal?.() };
}

describe('rclone storage', () => {
  let root: string;
  let fixtureState: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tabane-rclone-'));
    fixtureState = join(root, 'state');
  });
  afterEach(async () => {
    vi.mocked(sleep).mockReset();
    await rm(root, { recursive: true, force: true });
  });

  it.each(['rclone', 'folder'] as const)('serializes %s work publication with dashboard sync', async (type) => {
    const storage = join(root, 'ledger');
    const downloading = deferred();
    const finishDownload = deferred();
    const waiting = deferred();
    const run = vi.fn<StoreDeps['run']>().mockImplementation(async (_cmd, args) => {
      if (args.at(-1) === join(storage, 'work')) {
        downloading.resolve();
        await finishDownload.promise;
        await writeFile(join(storage, 'work', 'machine-a.json.age'), 'older snapshot');
      }
      return { stdout: '' };
    });
    vi.mocked(sleep).mockImplementationOnce(() => {
      waiting.resolve();
      return finishDownload.promise;
    });
    const rclone = { type: 'rclone', path: storage, remote: 'synthetic:' } as const;
    const deps = { run, stateDir: fixtureState };
    const dashboard = openStore(rclone, deps);
    const publisher = openStore(type === 'rclone' ? rclone : { type, path: storage }, deps);
    const sync = dashboard.syncAll();
    await Promise.race([downloading.promise, sync]);
    const publication = publisher.publishWork('machine-a', 'synthetic', Buffer.from('new snapshot'));
    try {
      expect(await Promise.race([waiting.promise.then(() => 'waiting'), publication])).toBe('waiting');
      await expect(stat(join(storage, 'work', 'machine-a.json.age'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      finishDownload.resolve();
      await Promise.all([sync, publication]);
    }
    expect(await readFile(join(storage, 'work', 'machine-a.json.age'), 'utf8')).toBe('new snapshot');
  });

  it.each(['rclone', 'folder'] as const)('publishes %s work through an already locked store', async (type) => {
    const storage = join(root, 'ledger');
    const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
    const config = type === 'rclone' ? { type, path: storage, remote: 'synthetic:' } : { type, path: storage };
    const store = openStore(config, { run, stateDir: fixtureState });
    vi.mocked(sleep).mockRejectedValueOnce(new Error('Unexpected attempt to reacquire the lock'));
    await expect(
      store.withWriteLock((locked) => locked.publishWork('machine-a', 'synthetic', Buffer.from('new snapshot'))),
    ).resolves.toBe(type === 'rclone');
    expect(sleep).not.toHaveBeenCalled();
    expect(await readFile(join(storage, 'work', 'machine-a.json.age'), 'utf8')).toBe('new snapshot');
  });

  it.each(['synthetic:ledger/', 'synthetic:'])(
    'syncs monthly ledgers and encrypted work snapshots from every environment of %s',
    async (remote) => {
      const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
      await openStore({ type: 'rclone', path: root, remote }, { run, stateDir: fixtureState }).syncAll();
      expect(run.mock.calls).toEqual([
        [
          'rclone',
          [
            'copy',
            '--update',
            '--filter',
            '- /constructor/**',
            '--filter',
            '- /prototype/**',
            '--filter',
            String.raw`+ /{{[a-z0-9][a-z0-9-]{0,31}}}/{{\d{4}-(?:0[1-9]|1[0-2])\.json(?:\.age)?}}`,
            '--filter',
            '- **',
            '--',
            remote === 'synthetic:' ? 'synthetic:data' : 'synthetic:ledger/data',
            join(root, 'data'),
          ],
          { env: {} },
        ],
        [
          'rclone',
          [
            'copy',
            '--update',
            '--filter',
            '- /constructor.json.age',
            '--filter',
            '- /prototype.json.age',
            '--filter',
            String.raw`+ /{{[a-z0-9][a-z0-9-]{0,31}\.json\.age}}`,
            '--filter',
            '- **',
            '--',
            remote === 'synthetic:' ? 'synthetic:work' : 'synthetic:ledger/work',
            join(root, 'work'),
          ],
          { env: {} },
        ],
      ]);
      expect((await stat(join(root, 'data'))).isDirectory()).toBe(true);
    },
  );

  it('overwrites only the specified environment work object', async () => {
    const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run, stateDir: fixtureState });
    await expect(store.publishWork('machine-a', 'synthetic', Buffer.from('synthetic ciphertext'))).resolves.toBe(true);
    expect(run).toHaveBeenCalledExactlyOnceWith(
      'rclone',
      ['copyto', '--ignore-times', '--', join(root, 'work/machine-a.json.age'), 'synthetic:work/machine-a.json.age'],
      { env: {} },
    );
  });

  it('allows a missing all-environment remote but hides other sync errors', async () => {
    const run = vi.fn<StoreDeps['run']>().mockRejectedValue({ stderr: 'directory not found' });
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run, stateDir: fixtureState });
    await expect(store.syncAll()).resolves.toBeUndefined();
    run.mockRejectedValue(new Error('synthetic secret'));
    await expect(store.syncAll()).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
      message: 'Cannot sync rclone storage',
    });
  });

  it('reports a work sync failure without losing synced months', async () => {
    const run = vi
      .fn<StoreDeps['run']>()
      .mockResolvedValueOnce({ stdout: '' })
      .mockRejectedValueOnce(new Error('private'));
    const warnWork = vi.fn<(problem: string) => void>();
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run, stateDir: fixtureState });
    await expect(store.syncAll({ warnWork })).resolves.toBeUndefined();
    expect(warnWork).toHaveBeenCalledExactlyOnceWith('Cannot sync rclone work results');
  });

  it('uploads only regular monthly ledgers and prefers encrypted duplicates', async () => {
    const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:ledger/' }, { run });
    await store.sync('machine-a');
    const local = join(root, 'data', 'machine-a');
    await Promise.all(
      ['2026-10.json', '2026-11.json', '2026-11.json.age', '2026-13.json', 'private.key', '.tabane-write.tmp'].map(
        (file) => writeFile(join(local, file), 'synthetic fixture'),
      ),
    );
    await mkdir(join(local, '2026-12.json'));
    if (process.platform !== 'win32') await symlink(join(local, 'private.key'), join(local, '2026-09.json'));
    run.mockResolvedValueOnce({ stdout: '' }).mockResolvedValueOnce(listing('2026-11.json.age'));
    expect(await store.publish('machine-a', 'synthetic', [])).toBe(true);
    expect(run.mock.calls).toEqual([
      [
        'rclone',
        [
          'copy',
          '--update',
          '--include',
          String.raw`/{{\d{4}-(?:0[1-9]|1[0-2])\.json(?:\.age)?}}`,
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
          '--include',
          '/2026-10.json',
          '--include',
          '/2026-11.json.age',
          '--',
          local,
          'synthetic:ledger/data/machine-a',
        ],
        { env: {} },
      ],
      ['rclone', ['lsjson', '--files-only', '--', 'synthetic:ledger/data/machine-a'], { env: {} }],
    ]);
  });

  it('skips uploads when the cache contains no monthly ledger', async () => {
    const run = vi.fn<StoreDeps['run']>();
    await expect(
      openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run }).publish('machine-a', 'synthetic', []),
    ).resolves.toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('leaves ignored plaintext months out of encrypted-only publication', async () => {
    await createLocalMonth(root);
    const local = join(root, 'data', 'machine-a');
    await writeFile(join(local, '2026-11.json'), 'synthetic plaintext');
    const run = vi.fn<StoreDeps['run']>().mockResolvedValue({ stdout: '' });
    const deps = { run, encryptedOnly: true };
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, deps);
    expect(await store.publish('machine-a', 'synthetic', ['2026-12.json.age'])).toBe(true);
    expect(run).toHaveBeenCalledExactlyOnceWith(
      'rclone',
      ['copy', '--include', '/2026-12.json.age', '--', local, 'synthetic:data/machine-a'],
      { env: {} },
    );
  });

  it('ignores a missing remote directory on every sync but never on publish', async () => {
    const missing = Object.assign(new Error('synthetic'), { stderr: 'directory not found' });
    const run = vi.fn<StoreDeps['run']>().mockRejectedValue(missing);
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run });
    await store.sync('machine-a');
    await expect(store.sync('machine-a')).resolves.toBeUndefined();
    await writeFile(join(root, 'data', 'machine-a', '2026-12.json.age'), 'synthetic ledger');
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
    const local = join(root, 'data', 'machine-a');
    await writeFile(join(local, '2026-11.json.age'), 'synthetic ledger');
    await writeFile(join(local, '2026-12.json'), 'synthetic ledger');
    await store.publish('machine-a', 'synthetic', ['2026-11.json.age', '2026-12.json']);
    expect(run.mock.calls).toEqual([
      [
        'rclone',
        [
          'copy',
          '--update',
          '--include',
          String.raw`/{{\d{4}-(?:0[1-9]|1[0-2])\.json(?:\.age)?}}`,
          '--',
          'synthetic:data/machine-a',
          join(root, 'data', 'machine-a'),
        ],
        { env: {} },
      ],
      [
        'rclone',
        [
          'copy',
          '--include',
          '/2026-11.json.age',
          '--include',
          '/2026-12.json',
          '--',
          local,
          'synthetic:data/machine-a',
        ],
        { env: {} },
      ],
      ['rclone', ['lsjson', '--files-only', '--', 'synthetic:data/machine-a'], { env: {} }],
      ['rclone', ['deletefile', '--', 'synthetic:data/machine-a/2026-11.json'], { env: {} }],
    ]);
  });

  it.each(['object not found', 'file not found'])('ignores deletefile %s after a successful upload', async (stderr) => {
    await createLocalMonth(root);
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
    await createLocalMonth(root);
    const run = vi.fn<StoreDeps['run']>().mockRejectedValue({ stderr: 'directory not found' });
    const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run });
    await expect(store.publish('machine-a', 'synthetic', ['2026-12.json.age'])).rejects.toMatchObject({
      code: 'STORAGE_FAILED',
    });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each(['permission denied', 'directory not found'])('reports deletefile failure: %s', async (stderr) => {
    await createLocalMonth(root);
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
            if (args.includes('/' + file)) remoteFiles.add(file);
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
      await openStore(
        { type: 'rclone', path: syncAllRoot, remote: 'synthetic:' },
        { run, stateDir: fixtureState },
      ).syncAll();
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
      const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run, stateDir: fixtureState });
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
      const store = openStore({ type: 'rclone', path: root, remote: 'synthetic:' }, { run, stateDir: fixtureState });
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
