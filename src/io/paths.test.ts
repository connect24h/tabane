import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isInsideDir } from './paths.ts';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tabane-source-guard-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('source directory guard', () => {
  it.each(['darwin', 'win32'])('folds case for %s even when realpath fails', async (platform) => {
    expect(await isInsideDir(join(root, 'shared', 'definition.json'), join(root, 'SHARED'), platform)).toBe(true);
    expect(await isInsideDir(join(root, 'shared-other', 'definition.json'), join(root, 'SHARED'), platform)).toBe(
      false,
    );
  });

  it('keeps Linux paths case-sensitive and resolves nonexistent relative paths', async () => {
    // The host's path.relative is already case-insensitive on Windows.
    if (process.platform !== 'win32') {
      expect(await isInsideDir(join(root, 'shared', 'file'), join(root, 'SHARED'), 'linux')).toBe(false);
    }
    // The working directory and Windows' temporary directory can be on different drives.
    const parent = join(basename(root), 'not-created');
    expect(await isInsideDir(join(parent, 'file'), resolve(parent), process.platform)).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('resolves symlinked directories', async () => {
    await mkdir(join(root, 'shared'));
    await symlink(join(root, 'shared'), join(root, 'alias'));
    expect(await isInsideDir(join(root, 'alias'), join(root, 'shared'), 'linux')).toBe(true);
  });
});
