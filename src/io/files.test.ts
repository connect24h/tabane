import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPrivateFile, writePrivateFile } from './files.ts';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tabane-private-file-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('private files', () => {
  it('atomically replaces content and leaves only a private destination', async () => {
    const file = join(root, 'nested', 'state');
    await writePrivateFile(file, 'first');
    await writePrivateFile(file, 'second');
    expect(await readFile(file, 'utf8')).toBe('second');
    expect(await readdir(join(root, 'nested'))).toEqual(['state']);
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o077).toBe(0);
  });

  it('cleans its temporary file when rename fails', async () => {
    const destination = join(root, 'directory');
    await mkdir(destination);
    await expect(writePrivateFile(destination, 'synthetic')).rejects.toThrow();
    expect(await readdir(root)).toEqual(['directory']);
  });

  it.skipIf(process.platform === 'win32')('replaces a destination symlink without changing its target', async () => {
    const target = join(root, 'target');
    const link = join(root, 'link');
    await writeFile(target, 'original');
    await symlink(target, link);
    await writePrivateFile(link, 'new');
    expect(await readFile(target, 'utf8')).toBe('original');
    expect(await readFile(link, 'utf8')).toBe('new');
  });

  it('creates a private file exclusively without leaving staging files', async () => {
    const file = join(root, 'key');
    await createPrivateFile(file, 'original');
    await expect(createPrivateFile(file, 'replacement')).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('original');
    expect(await readdir(root)).toEqual(['key']);
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o077).toBe(0);
  });
});
