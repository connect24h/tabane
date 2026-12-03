import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readAgyLimits } from './quota.ts';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

async function setup(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'tabane-quota-'));
  roots.push(root);
  return root;
}

it('dates January hits in the following year for logs opened in December', async () => {
  const root = await setup();
  const at = new Date(2026, 0, 1, 0, 1, 0);
  await writeFile(
    join(root, 'cli-20251231_235900.log'),
    [
      'E1231 23:59:00.000000 quota Individual quota reached. Resets in 1s',
      'E0101 00:01:00.000000 quota Individual quota reached. Resets in 1h',
    ].join('\n'),
  );
  const result = await readAgyLimits(root, {
    since: new Date(2025, 11, 31),
    now: at,
    signal: new AbortController().signal,
  });
  expect(result.observedAt).toBe(at.toISOString());
  expect(result.windows).toEqual([
    { name: 'quota', usedPercent: 100, resetsAt: new Date(at.getTime() + 3600000).toISOString() },
  ]);
});

it('skips matching symlinks, directories and a symlinked log root', async () => {
  const root = await setup();
  const logs = join(root, 'logs');
  await mkdir(logs);
  const target = join(root, 'target.log');
  const line = 'E0103 12:00:00.000000 quota Individual quota reached. Resets in 1h';
  await writeFile(target, line);
  await symlink(target, join(logs, 'cli-20260103_120000.log'));
  await mkdir(join(logs, 'cli-20260103_120001.log'));
  const ctx = { since: new Date(2026, 0, 2), now: new Date(2026, 0, 3, 12), signal: new AbortController().signal };
  expect((await readAgyLimits(logs, ctx)).observedAt).toBeNull();
  await writeFile(join(logs, 'cli-20260103_120002.log'), line);
  await symlink(logs, join(root, 'linked-logs'));
  expect((await readAgyLimits(join(root, 'linked-logs'), ctx)).observedAt).toBeNull();
  expect((await readAgyLimits(logs, ctx)).observedAt).toBe(ctx.now.toISOString());
});
