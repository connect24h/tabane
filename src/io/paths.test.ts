import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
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
    expect(await isInsideDir(join(root, 'shared', 'file'), join(root, 'SHARED'), 'linux')).toBe(false);
    const parent = join(root, 'not-created');
    expect(await isInsideDir(relative(process.cwd(), join(parent, 'file')), parent, 'linux')).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('resolves symlinked directories', async () => {
    await mkdir(join(root, 'shared'));
    await symlink(join(root, 'shared'), join(root, 'alias'));
    expect(await isInsideDir(join(root, 'alias'), join(root, 'shared'), 'linux')).toBe(true);
  });
});
