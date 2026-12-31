import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createGrokSource, grokDefaults } from './index.ts';

const roots: string[] = [];
const since = new Date('2026-01-02T00:00:00Z');
const ctx = { since, now: new Date('2026-01-03T00:00:00Z'), signal: new AbortController().signal };
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

it('subtracts cached input, filters old turns and counts each unreadable file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-grok-'));
  roots.push(root);
  await mkdir(join(root, 'workspace/session'), { recursive: true });
  const turn = (endedAt: string) => ({
    endedAt,
    modelUsage: {
      'synthetic-model': { inputTokens: 100, cachedReadTokens: 30, outputTokens: 5, cacheCreationTokens: 2 },
    },
  });
  await writeFile(
    join(root, 'workspace/session/usage.json'),
    JSON.stringify({ turns: [turn(since.toISOString()), turn('2026-01-01T00:00:00Z'), turn('invalid')] }),
  );
  await mkdir(join(root, 'bad'));
  await writeFile(join(root, 'bad/usage.json'), '{broken');
  await mkdir(join(root, 'invalid'));
  await writeFile(join(root, 'invalid/usage.json'), '{"turns":null}');
  const source = createGrokSource({ sessionsDir: root });
  expect(source.id).toBe('grok');
  const result = await source.read(ctx);
  expect(result.unreadableFiles).toBe(2);
  expect(result.droppedEvents).toBe(1);
  expect(result.events).toEqual([
    {
      at: since,
      model: 'synthetic-model',
      tokens: { input: 70, cachedInput: 30, cacheWrite: 2, output: 5 },
      costUsd: null,
    },
  ]);
  expect(result.limits?.notes).toEqual(['Plan usage is only shown by /usage in the Grok interactive UI']);
});

it('reports no unreadable files for empty turns or a missing directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-grok-'));
  roots.push(root);
  await writeFile(join(root, 'usage.json'), '{"turns":[]}');
  for (const sessionsDir of [root, join(root, 'missing')]) {
    const result = await createGrokSource({ sessionsDir }).read(ctx);
    expect(result.events).toEqual([]);
    expect(result).not.toHaveProperty('unreadableFiles');
  }
});

it('rejects invalid token counts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-grok-'));
  roots.push(root);
  await writeFile(
    join(root, 'usage.json'),
    JSON.stringify({ turns: [{ endedAt: since.toISOString(), modelUsage: { invalid: { inputTokens: -5 } } }] }),
  );
  expect((await createGrokSource({ sessionsDir: root }).read(ctx)).events).toEqual([]);
  expect(grokDefaults({ homeDir: root })).toEqual({ sessionsDir: join(root, '.grok/sessions') });
});

it('keeps valid turns around malformed turns in the same usage file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-grok-'));
  roots.push(root);
  const turn = (outputTokens: number) => ({
    endedAt: since.toISOString(),
    modelUsage: { 'synthetic-model': { outputTokens } },
  });
  await writeFile(
    join(root, 'usage.json'),
    JSON.stringify({ turns: [turn(1), null, { endedAt: 123 }, turn(-1), { modelUsage: [] }, turn(2)] }),
  );
  const result = await createGrokSource({ sessionsDir: root }).read(ctx);
  expect(result.events.map((event) => event.tokens.output)).toEqual([1, 2]);
});

it('keeps valid models next to malformed model entries in the same turn', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-grok-'));
  roots.push(root);
  const modelUsage = {
    'negative-count': { inputTokens: -1, outputTokens: 5 },
    'fractional-count': { outputTokens: 1.5 },
    'string-count': { outputTokens: '5' },
    'not-an-object': null,
    '': { outputTokens: 5 },
    ['x'.repeat(201)]: { outputTokens: 5 },
    constructor: { outputTokens: 5 },
    'synthetic-model': { inputTokens: 100, cachedReadTokens: 30, outputTokens: 5, cacheCreationTokens: 2 },
  };
  const read = async (endedAt: string) => {
    await writeFile(join(root, 'usage.json'), JSON.stringify({ turns: [{ endedAt, modelUsage }] }));
    return createGrokSource({ sessionsDir: root }).read(ctx);
  };

  const result = await read(since.toISOString());
  expect(result.events).toEqual([
    {
      at: since,
      model: 'synthetic-model',
      tokens: { input: 70, cachedInput: 30, cacheWrite: 2, output: 5 },
      costUsd: null,
    },
  ]);
  expect(result.droppedEvents).toBeUndefined();

  // Only the valid model counts as dropped when the turn's timestamp is invalid.
  const invalidTime = await read('invalid');
  expect(invalidTime.events).toEqual([]);
  expect(invalidTime.droppedEvents).toBe(1);

  const old = await read('2026-01-01T00:00:00Z');
  expect(old.events).toEqual([]);
  expect(old.droppedEvents).toBeUndefined();
});
