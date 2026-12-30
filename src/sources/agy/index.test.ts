import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { aggregateDays } from '../../core/ledger/aggregate.ts';
import { mergeLedger } from '../../core/ledger/merge.ts';
import { totalTokens } from '../../core/usage.ts';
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

function insertStep(db: DatabaseSync, idx: number, at: Date): void {
  const seconds = [];
  let value = BigInt(at.getTime() / 1000);
  while (value >= 128n) {
    seconds.push(Number(value & 127n) | 128);
    value >>= 7n;
  }
  seconds.push(Number(value));
  const metadata = new Uint8Array([10, seconds.length + 1, 8, ...seconds]);
  db.prepare('INSERT INTO steps VALUES (?, ?)').run(idx, metadata);
  db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(idx, usage);
}

function database(path: string, at: Date | null = ctx.now): void {
  const db = new DatabaseSync(path);
  try {
    db.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB)');
    const insert = db.prepare('INSERT INTO gen_metadata VALUES (?, ?)');
    if (at === null) insert.run(1, usage);
    else {
      db.exec('CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB)');
      insertStep(db, 1, at);
    }
    insert.run(2, new Uint8Array([255]));
    insert.run(3, null);
  } finally {
    db.close();
  }
}

function execute(path: string, sql: string): void {
  const db = new DatabaseSync(path);
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

it('uses the matching SQLite step timestamp instead of conversation history', async () => {
  const root = await setup();
  database(join(root, 'conversations/recent.db'), since);
  database(join(root, 'conversations/old.db'), new Date(since.getTime() - 1000));
  await writeFile(join(root, 'conversations/broken.db'), 'invalid database');
  const history = (conversationId: string, timestamp: number) => JSON.stringify({ conversationId, timestamp });
  await writeFile(
    join(root, 'history.jsonl'),
    [
      history('recent', ctx.now.getTime()),
      '{broken',
      history('recent', since.getTime() - 1000),
      history('old', ctx.now.getTime()),
      '{"conversationId":4,"timestamp":0}',
    ].join('\n'),
  );
  const source = createAgySource({ baseDir: root });
  expect(source.id).toBe('agy');
  const result = await source.read(ctx);
  expect(result.events).toEqual([
    { at: since, model: 'agy', tokens: { input: 12, cachedInput: 5, cacheWrite: 0, output: 9 }, costUsd: null },
  ]);
  expect(result.unreadableDatabases).toBe(1);
  expect(result.limits?.notes).toContain('Token counts are estimates read from the record structure');
});

const validEvent = {
  at: ctx.now,
  model: 'agy',
  tokens: { input: 12, cachedInput: 5, cacheWrite: 0, output: 9 },
  costUsd: null,
};

it.each([
  { name: 'a missing table', sql: 'ALTER TABLE gen_metadata RENAME TO generations' },
  { name: 'a renamed column', sql: 'ALTER TABLE gen_metadata RENAME COLUMN data TO payload' },
  { name: 'usage no longer stored as a blob', sql: "UPDATE gen_metadata SET data = '{}'" },
])('counts a database with $name as unreadable and keeps reading the others', async ({ sql }) => {
  const root = await setup();
  const path = join(root, 'conversations/changed.db');
  database(path);
  execute(path, sql);
  database(join(root, 'conversations/valid.db'));
  const result = await createAgySource({ baseDir: root }).read(ctx);
  expect(result.events).toEqual([validEvent]);
  expect(result.unreadableDatabases).toBe(1);
  expect(result.droppedEvents).toBeUndefined();
});

it('counts an exclusively locked database as unreadable until the lock is released', async () => {
  const root = await setup();
  const path = join(root, 'conversations/locked.db');
  database(path);
  database(join(root, 'conversations/valid.db'));
  const source = createAgySource({ baseDir: root });
  const writer = new DatabaseSync(path);
  try {
    writer.exec('BEGIN EXCLUSIVE');
    const locked = await source.read(ctx);
    expect(locked.events).toEqual([validEvent]);
    expect(locked.unreadableDatabases).toBe(1);
    writer.exec('ROLLBACK');
  } finally {
    writer.close();
  }
  const released = await source.read(ctx);
  expect(released.events).toEqual([validEvent, validEvent]);
  expect(released.unreadableDatabases).toBeUndefined();
});

it('rejects with the abort reason instead of counting an unreadable database', async () => {
  const root = await setup();
  await writeFile(join(root, 'conversations/broken.db'), 'invalid database');
  const controller = new AbortController();
  const reading = createAgySource({ baseDir: root }).read({ ...ctx, signal: controller.signal });
  controller.abort(new Error('synthetic abort'));
  await expect(reading).rejects.toThrow('synthetic abort');
});

it('skips usage without a step timestamp rather than moving it with the database mtime', async () => {
  const root = await setup();
  const path = join(root, 'conversations/fallback.db');
  database(path, null);
  await utimes(path, ctx.now, ctx.now);
  const result = await createAgySource({ baseDir: root }).read(ctx);
  expect(result.events).toEqual([]);
  expect(result.droppedEvents).toBe(1);
});

it('recounts a conversation across midnight without counting its earlier steps again', async () => {
  const root = await setup();
  const path = join(root, 'conversations/crossing.db');
  database(path, since);
  const source = createAgySource({ baseDir: root });
  const collect = async (run: typeof ctx, existing: Parameters<typeof mergeLedger>[0]['existing']) =>
    mergeLedger({
      existing,
      env: 'lab',
      counted: aggregateDays(new Map([['agy', (await source.read(run)).events]]), 'UTC'),
      limits: new Map(),
      now: run.now,
      timeZone: 'UTC',
    }).months;
  await utimes(path, since, since);
  const first = await collect({ ...ctx, now: since }, {});
  const db = new DatabaseSync(path);
  try {
    insertStep(db, 4, ctx.now);
  } finally {
    db.close();
  }
  await utimes(path, ctx.now, ctx.now);
  const second = await collect(ctx, first);
  expect(
    Object.fromEntries(
      Object.entries(second['2026-01']?.days ?? {}).map(([day, sources]) => [
        day,
        sources.agy?.agy === undefined ? undefined : totalTokens(sources.agy.agy),
      ]),
    ),
  ).toEqual({ '2026-01-02': 26, '2026-01-03': 26 });
  expect(await collect({ ...ctx, since: ctx.now }, second)).toEqual(second);
});

it('reads new steps from the WAL of a conversation older than the recount window', async () => {
  const root = await setup();
  const path = join(root, 'conversations/old.db');
  const old = new Date('2025-12-01T00:00:00Z');
  database(path, old);
  await writeFile(join(root, 'history.jsonl'), JSON.stringify({ conversationId: 'old', timestamp: old.getTime() }));
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0');
    insertStep(db, 4, ctx.now);
    await utimes(path, old, old);
    await utimes(path + '-wal', ctx.now, ctx.now);
    const result = await createAgySource({ baseDir: root }).read(ctx);
    expect(result.events.map((event) => event.at)).toEqual([ctx.now]);
  } finally {
    db.close();
  }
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

it('leaves never-used third-party buckets out of the collected limits', async () => {
  const root = await setup();
  const snapshotPath = join(root, 'agy-status.json');
  const quota = (thirdPartyWeek: object) => ({
    observedAt: '2026-01-03T00:00:00Z',
    quota: {
      'gemini-weekly': { remaining_fraction: 0.85, reset_time: '2026-01-08T00:00:00Z' },
      '3p-5h': { remaining_fraction: 1, reset_time: null },
      '3p-weekly': thirdPartyWeek,
    },
  });
  const names = async (thirdPartyWeek: object) => {
    await writeFile(snapshotPath, JSON.stringify(quota(thirdPartyWeek)));
    const result = await createAgySource({ baseDir: root, snapshotPaths: [snapshotPath] }).read(ctx);
    return result.limits?.windows.map(({ name }) => name);
  };
  expect(await names({ remaining_fraction: 1, reset_time: null })).toEqual(['7d']);
  expect(await names({ remaining_fraction: 0.5, reset_time: '2026-01-08T00:00:00Z' })).toEqual(['7d', '3p-7d']);
});

it('labels single-account snapshots and combines multiple named Antigravity profiles', async () => {
  const rootA = await setup();
  const rootB = await setup();
  database(join(rootA, 'conversations/a.db'));
  await utimes(join(rootA, 'conversations/a.db'), ctx.now, ctx.now);
  database(join(rootB, 'conversations/b.db'));
  await utimes(join(rootB, 'conversations/b.db'), ctx.now, ctx.now);
  const legacyPath = join(rootA, 'legacy.json');
  await writeFile(
    legacyPath,
    JSON.stringify({
      observedAt: '2026-01-03T00:00:00Z',
      quota: { 'gemini-weekly': { remaining_fraction: 0.75, reset_time: '2026-01-08T00:00:00Z' } },
    }),
  );
  const labelled = await createAgySource({ baseDir: rootA, snapshotPaths: [legacyPath], account: 'alpha' }).read(ctx);
  expect(labelled.limits?.windows).toEqual([
    { name: '7d', usedPercent: 25, resetsAt: '2026-01-08T00:00:00.000Z', account: 'alpha' },
  ]);

  const sharedPath = join(rootA, 'shared.json');
  await writeFile(
    sharedPath,
    JSON.stringify({
      observedAt: '2026-01-03T00:10:00Z',
      account: 'beta',
      quota: { 'gemini-weekly': { remaining_fraction: 0.9, reset_time: '2026-01-09T00:00:00Z' } },
      accounts: {
        'acct:alpha': {
          observedAt: '2026-01-03T00:05:00Z',
          account: 'alpha',
          quota: { 'gemini-weekly': { remaining_fraction: 0.6, reset_time: '2026-01-08T00:00:00Z' } },
        },
        'acct:beta': {
          observedAt: '2026-01-03T00:10:00Z',
          account: 'beta',
          quota: { 'gemini-weekly': { remaining_fraction: 0.9, reset_time: '2026-01-09T00:00:00Z' } },
        },
      },
    }),
  );
  const multi = await createAgySource({
    snapshotPaths: [sharedPath],
    profiles: [
      { name: 'alpha', baseDir: rootA, snapshotPaths: [] },
      { name: 'beta', baseDir: rootB, snapshotPaths: [] },
    ],
  }).read(ctx);
  expect(multi.events).toHaveLength(2);
  expect(multi.limits?.observedAt).toBe('2026-01-03T00:10:00.000Z');
  expect(multi.limits?.windows).toEqual([
    {
      name: '7d',
      usedPercent: 10,
      resetsAt: '2026-01-09T00:00:00.000Z',
      account: 'beta',
      observedAt: '2026-01-03T00:10:00.000Z',
    },
    {
      name: '7d',
      usedPercent: 40,
      resetsAt: '2026-01-08T00:00:00.000Z',
      account: 'alpha',
      observedAt: '2026-01-03T00:05:00.000Z',
    },
  ]);
});

it.each(['beta', 'invalid alias'])('does not relabel a dedicated snapshot explicitly named %s', async (account) => {
  const root = await setup();
  const snapshot = join(root, 'dedicated.json');
  await writeFile(
    snapshot,
    JSON.stringify({
      account,
      observedAt: '2026-01-03T00:00:00Z',
      quota: { 'gemini-weekly': { remaining_fraction: 0.75 } },
    }),
  );
  const source = createAgySource({
    profiles: [
      { name: 'alpha', baseDir: root, snapshotPaths: [snapshot] },
      { name: 'beta', baseDir: join(root, 'other'), snapshotPaths: [] },
    ],
  });
  expect((await source.read(ctx)).limits?.windows).toEqual([]);
  const withAlias = createAgySource({ baseDir: root, snapshotPaths: [snapshot], accountAlias: 'alpha' });
  expect((await withAlias.read(ctx)).limits?.windows).toEqual([]);
});

it('does not give multiple profiles the same unlabelled Antigravity log or snapshot', async () => {
  const root = await setup();
  const snapshot = join(root, 'shared.json');
  const hit = new Date(2026, 0, 3, 12, 30, 0);
  await writeFile(
    snapshot,
    JSON.stringify({
      observedAt: new Date(hit.getTime() - 3600000).toISOString(),
      quota: { 'gemini-weekly': { remaining_fraction: 0.75, reset_time: '2026-01-08T00:00:00Z' } },
    }),
  );
  await writeFile(
    join(root, 'log/cli-20260103_120000.log'),
    'E0103 12:30:00.123456 quota Individual quota reached. Resets in 1h2m3s\n',
  );
  for (const snapshotPaths of [[], [snapshot]]) {
    const source = createAgySource({
      profiles: ['alpha', 'beta'].map((name) => ({ name, baseDir: root, snapshotPaths })),
    });
    expect((await source.read({ ...ctx, now: hit })).limits?.windows).toEqual([]);
  }
});
