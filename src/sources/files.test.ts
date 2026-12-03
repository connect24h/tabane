import { mkdtemp, mkdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import { findFiles, readJsonLines } from './files.ts';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

it('finds matching recent files within the depth limit without following symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-files-'));
  roots.push(root);
  await mkdir(join(root, 'nested', 'deep'), { recursive: true });
  await Promise.all(
    ['fresh.jsonl', 'old.jsonl', 'skip.txt', 'nested/child.jsonl', 'nested/deep/hidden.jsonl'].map(async (name) =>
      writeFile(join(root, name), ''),
    ),
  );
  await utimes(join(root, 'old.jsonl'), new Date(0), new Date(0));
  await symlink(join(root, 'nested'), join(root, 'link'));
  const found = await findFiles(root, (name) => name.endsWith('.jsonl'), new Date(1), { maxDepth: 1 });
  expect(found).toEqual([join(root, 'fresh.jsonl'), join(root, 'nested', 'child.jsonl')]);
  expect(await findFiles(join(root, 'missing'), () => true, new Date(0))).toEqual([]);
});

it('streams JSON lines and skips malformed or mismatched input', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-files-'));
  roots.push(root);
  const path = join(root, 'records.jsonl');
  await writeFile(path, '\n{broken\nnull\n{"count":"bad"}\n{"count":2,"private":"ignored"}\n');
  const records = [];
  for await (const record of readJsonLines(path, z.object({ count: z.number() }))) records.push(record);
  expect(records).toEqual([{ count: 2 }]);
  const missing = [];
  for await (const record of readJsonLines(join(root, 'missing'), z.unknown())) missing.push(record);
  expect(missing).toEqual([]);
});

it('honors an aborted collection', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(findFiles('unused', () => true, new Date(0), { signal: controller.signal })).rejects.toThrow();
});
