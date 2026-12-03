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

it('subtracts cached input, filters old turns and skips malformed files', async () => {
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
  const source = createGrokSource({ sessionsDir: root });
  expect(source.id).toBe('grok');
  const result = await source.read(ctx);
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

it('rejects invalid token counts and returns empty results for missing directories', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-grok-'));
  roots.push(root);
  await writeFile(
    join(root, 'usage.json'),
    JSON.stringify({ turns: [{ endedAt: since.toISOString(), modelUsage: { invalid: { inputTokens: -5 } } }] }),
  );
  expect((await createGrokSource({ sessionsDir: root }).read(ctx)).events).toEqual([]);
  expect((await createGrokSource({ sessionsDir: join(root, 'missing') }).read(ctx)).events).toEqual([]);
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
