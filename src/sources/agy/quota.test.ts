import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { agyStatusEntries, parseAgyStatusInput, readAgyLimitSnapshot, readAgyLimits } from './quota.ts';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

async function setup(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'tabane-quota-'));
  roots.push(root);
  return root;
}

it('rejects credential-shaped Antigravity labels while retaining the reported quota', () => {
  const [entry] = agyStatusEntries({
    account: ['sk', 'a'.repeat(16)].join('-'),
    quota: { 'gemini-5h': { remaining_fraction: 0.9 } },
  }).values();
  expect(entry?.account).toBeUndefined();
  expect(entry?.windows).toEqual([{ name: '5h', usedPercent: 10, resetsAt: null }]);
});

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

it('parses Antigravity status-line quota payloads into 5h and 7d windows', () => {
  const result = parseAgyStatusInput({
    observedAt: '2026-12-05T02:00:00Z',
    quota: {
      'gemini-5h': { remaining_fraction: 0.899585, reset_time: '2026-12-05T05:35:15Z' },
      'gemini-weekly': { remaining_fraction: 0.843762, reset_time: '2026-12-08T05:58:47Z' },
    },
  });
  expect(result.observedAt).toBe('2026-12-05T02:00:00.000Z');
  expect(result.windows).toEqual([
    { name: '5h', usedPercent: 10, resetsAt: '2026-12-05T05:35:15.000Z' },
    { name: '7d', usedPercent: 15.6, resetsAt: '2026-12-08T05:58:47.000Z' },
  ]);
  expect(result.notes).toEqual([]);
});

it('parses agy usage --json payloads and treats epoch-zero resets as null', () => {
  const result = parseAgyStatusInput({
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', remaining_fraction: 0.843762, reset_time: '2026-12-08T05:58:47Z' },
              { id: 'gemini-5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [{ id: '3p-weekly', remaining_fraction: 0.5, reset_time: '2026-12-09T00:00:00Z' }],
          },
        ],
      },
    },
  });
  expect(result.windows).toEqual([
    { name: '5h', usedPercent: 0, resetsAt: null },
    { name: '7d', usedPercent: 15.6, resetsAt: '2026-12-08T05:58:47.000Z' },
    { name: '3p-7d', usedPercent: 50, resetsAt: '2026-12-09T00:00:00.000Z' },
  ]);
});

it('retains 3p bucket names when gemini buckets are absent and ignores invalid inputs', () => {
  const fallback = parseAgyStatusInput({
    quota: {
      '3p-5h': { remaining_fraction: 0.25, reset_time: '2026-12-05T05:00:00Z' },
    },
  });
  expect(fallback.windows).toEqual([{ name: '3p-5h', usedPercent: 75, resetsAt: '2026-12-05T05:00:00.000Z' }]);
  expect(parseAgyStatusInput(null).windows).toEqual([]);
  expect(parseAgyStatusInput({}).windows).toEqual([]);
});

it('reads the newest valid agy snapshot across paths', async () => {
  const root = await setup();
  const older = join(root, 'older.json');
  const newer = join(root, 'newer.json');
  await writeFile(
    older,
    JSON.stringify({
      observedAt: '2026-12-05T01:00:00Z',
      quota: { 'gemini-7d': { remaining_fraction: 0.5 }, 'gemini-weekly': { remaining_fraction: 0.5 } },
    }),
  );
  await writeFile(
    newer,
    JSON.stringify({
      observedAt: '2026-12-05T02:00:00Z',
      quota: { 'gemini-weekly': { remaining_fraction: 0.8, reset_time: '2026-12-08T00:00:00Z' } },
    }),
  );
  const snapshot = await readAgyLimitSnapshot([older, newer, join(root, 'missing.json')], new AbortController().signal);
  expect(snapshot?.observedAt).toBe('2026-12-05T02:00:00.000Z');
  expect(snapshot?.windows).toEqual([{ name: '7d', usedPercent: 20, resetsAt: '2026-12-08T00:00:00.000Z' }]);
});
