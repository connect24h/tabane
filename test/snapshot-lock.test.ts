import { mkdir, mkdtemp, readdir, rm, utimes } from 'node:fs/promises';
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
    const originalOwner = await readdir(lockPath);
    const past = new Date(Date.now() - 61_000);
    await utimes(lockPath, past, past);
    const releaseSecond = await lockSnapshot(path);
    const replacementOwner = await readdir(lockPath);
    expect(replacementOwner).toEqual([expect.stringMatching(/^[0-9a-f]{32}$/)]);
    expect(replacementOwner).not.toEqual(originalOwner);

    await releaseFirst();
    expect(await readdir(lockPath)).toEqual(replacementOwner);

    await releaseSecond();
    expect(await readdir(root)).toEqual([]);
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
    const past = new Date(Date.now() - 61_000);
    await utimes(lockPath, past, past);

    const release = await lockSnapshot(path);
    expect(await readdir(lockPath)).toEqual([expect.stringMatching(/^[0-9a-f]{32}$/)]);
    await release();
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
