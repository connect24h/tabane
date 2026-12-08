import { mkdir, mkdtemp, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { lockSnapshot } from '../src/io/snapshot-lock.ts';

it('keeps the replacement lock when the stale owner releases it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-snapshot-lock-'));
  try {
    const path = join(root, 'snapshot.json');
    const lockPath = `${path}.lock`;
    const releaseFirst = await lockSnapshot(path);
    await utimes(lockPath, new Date(0), new Date(0));
    const releaseSecond = await lockSnapshot(path);

    await releaseFirst();
    expect((await stat(lockPath)).isDirectory()).toBe(true);

    await releaseSecond();
    await expect(stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('takes over an expired empty lock directory from an older version', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-snapshot-lock-'));
  try {
    const path = join(root, 'snapshot.json');
    const lockPath = `${path}.lock`;
    await mkdir(lockPath);
    await utimes(lockPath, new Date(0), new Date(0));

    const release = await lockSnapshot(path);
    await release();
    await expect(stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
