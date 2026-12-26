import { mkdtemp, mkdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import { findFiles, readJsonFile, readJsonLines, readLines } from './files.ts';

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

it('bounds declarative streams on the opened file and refuses symbolic links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-files-'));
  roots.push(root);
  const path = join(root, 'usage.jsonl');
  await writeFile(path, '12345');
  await symlink(path, join(root, 'alias'));
  await expect(readLines(path, undefined, 8, 4).next()).rejects.toThrow();
  await expect(readLines(join(root, 'alias'), undefined, 8, 8).next()).rejects.toThrow();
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

it('skips oversized lines and resumes across a chunk boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-files-'));
  roots.push(root);
  const path = join(root, 'records.jsonl');
  const first = 'éééé\r\n';
  // Put CR and LF in different default-sized chunks, after a line spanning both chunks.
  const oversized = 'x'.repeat(128 * 1024 - Buffer.byteLength(first) - 1);
  await writeFile(path, `${first}${oversized}\r\n\n界界界\rfinal`);

  const lines = [];
  for await (const line of readLines(path, undefined, 8)) lines.push(line);
  expect(lines).toEqual(['éééé', '', 'final']);
});

it('rejects a JSON snapshot above the byte limit and accepts one at the limit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-files-'));
  roots.push(root);
  const path = join(root, 'snapshot.json');
  const schema = z.string();
  await writeFile(path, '"é" ');
  expect(await readJsonFile(path, schema, undefined, 4)).toBeNull();
  await writeFile(path, '"é"');
  expect(await readJsonFile(path, schema, undefined, 4)).toBe('é');
});

it('honors an aborted collection', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(findFiles('unused', () => true, new Date(0), { signal: controller.signal })).rejects.toThrow();
  await expect(readLines('unused', controller.signal).next()).rejects.toThrow();
  await expect(readJsonFile('unused', z.unknown(), controller.signal)).rejects.toThrow();
});
