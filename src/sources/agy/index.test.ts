import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { agyDefaults, createAgySource } from './index.ts';
import { decodeAgyUsage } from './protobuf.ts';

const roots: string[] = [];
const since = new Date('2026-01-02T00:00:00Z');
const ctx = { since, now: new Date('2026-01-03T00:00:00Z'), signal: new AbortController().signal };
// field 1 -> field 4 -> { 2: uncached input, 3: output, 5: cached input }.
const usage = new Uint8Array([10, 8, 34, 6, 16, 12, 24, 9, 40, 5]);
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

async function setup(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'tabane-agy-'));
  roots.push(root);
  await mkdir(join(root, 'conversations'));
  await mkdir(join(root, 'log'));
  return root;
}

function database(path: string): void {
  const db = new DatabaseSync(path);
  try {
    db.exec('CREATE TABLE gen_metadata(idx INTEGER, data BLOB)');
    const insert = db.prepare('INSERT INTO gen_metadata VALUES (?, ?)');
    insert.run(1, usage);
    insert.run(2, new Uint8Array([255]));
    insert.run(3, null);
  } finally {
    db.close();
  }
}

it('reads synthetic SQLite protobuf usage using the earliest history timestamp', async () => {
  const root = await setup();
  database(join(root, 'conversations/recent.db'));
  database(join(root, 'conversations/old.db'));
  await writeFile(join(root, 'conversations/broken.db'), 'invalid database');
  const history = (conversationId: string, timestamp: number) => JSON.stringify({ conversationId, timestamp });
  await writeFile(
    join(root, 'history.jsonl'),
    [
      history('recent', ctx.now.getTime()),
      '{broken',
      history('recent', since.getTime()),
      history('old', since.getTime() - 1),
      '{"conversationId":4,"timestamp":0}',
    ].join('\n'),
  );
  const source = createAgySource({ baseDir: root });
  expect(source.id).toBe('agy');
  const result = await source.read(ctx);
  expect(result.events).toEqual([
    { at: since, model: 'agy', tokens: { input: 12, cachedInput: 5, cacheWrite: 0, output: 9 }, costUsd: null },
  ]);
  expect(result.limits?.notes).toContain('Token counts are estimates read from the record structure');
});

it('falls back to database mtime when history is missing', async () => {
  const root = await setup();
  database(join(root, 'conversations/fallback.db'));
  const result = await createAgySource({ baseDir: root }).read(ctx);
  expect(result.events).toHaveLength(1);
  expect(result.events[0]?.at.getTime()).toBeGreaterThanOrEqual(since.getTime());
});

it('interprets quota timestamps in local time and distinguishes active and reset hits', async () => {
  const root = await setup();
  // The CLI log omits the year and offset; its file name supplies the year.
  const hit = new Date(2026, 0, 3, 12, 30, 0);
  await writeFile(
    join(root, 'log/cli-20260103_120000.log'),
    'E0103 12:30:00.123456 quota Individual quota reached. Resets in 1h2m3s\nE0103 11:00:00.000000 quota Individual quota reached. Resets in 1s\n',
  );
  const source = createAgySource({ baseDir: root });
  const result = await source.read({ ...ctx, now: hit });
  const reset = new Date(hit.getTime() + 3_723_000);
  expect(result.limits?.windows).toEqual([{ name: 'quota', usedPercent: 100, resetsAt: reset.toISOString() }]);
  expect(result.limits?.observedAt).toBe(hit.toISOString());
  const expired = await source.read({ ...ctx, now: reset });
  expect(expired.limits?.windows).toEqual([]);
  expect(expired.limits?.notes[0]).toContain('already reset');
});

it('rejects malformed protobuf data and unsafe token counts', () => {
  expect(decodeAgyUsage(usage)).toEqual({ input: 12, cachedInput: 5, cacheWrite: 0, output: 9 });
  for (const bytes of [[], [255], [10, 8], [10, 2, 34, 0], [10, 3, 34, 1, 7], [10, 3, 34, 1, 9]]) {
    expect(decodeAgyUsage(new Uint8Array(bytes))).toBeNull();
  }
});

it('returns empty results for missing directories and computes defaults', async () => {
  const root = await setup();
  const result = await createAgySource({ baseDir: join(root, 'missing') }).read(ctx);
  expect(result.events).toEqual([]);
  expect(result.limits?.windows).toEqual([]);
  expect(agyDefaults({ homeDir: root })).toEqual({ baseDir: join(root, '.gemini/antigravity-cli') });
  expect(agyDefaults({ homeDir: root, stateDir: join(root, 'state') })).toEqual({
    baseDir: join(root, '.gemini/antigravity-cli'),
    snapshotPaths: [join(root, 'state', 'agy-status.json')],
  });
});

it('prefers status-line quota snapshots over log-only fallback while preserving token note', async () => {
  const root = await setup();
  const snapshotPath = join(root, 'agy-status.json');
  await writeFile(
    snapshotPath,
    JSON.stringify({
      observedAt: '2026-01-03T00:00:00Z',
      quota: {
        'gemini-5h': { remaining_fraction: 0.9, reset_time: '2026-01-03T04:00:00Z' },
        'gemini-weekly': { remaining_fraction: 0.85, reset_time: '2026-01-08T00:00:00Z' },
      },
    }),
  );
  const result = await createAgySource({ baseDir: root, snapshotPaths: [snapshotPath] }).read(ctx);
  expect(result.limits?.observedAt).toBe('2026-01-03T00:00:00.000Z');
  expect(result.limits?.windows).toEqual([
    { name: '5h', usedPercent: 10, resetsAt: '2026-01-03T04:00:00.000Z' },
    { name: '7d', usedPercent: 15, resetsAt: '2026-01-08T00:00:00.000Z' },
  ]);
  expect(result.limits?.notes).toContain('Token counts are estimates read from the record structure');
});
