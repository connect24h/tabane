import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { codexDefaults, createCodexSource } from './index.ts';

const roots: string[] = [];
const since = new Date('2026-01-02T00:00:00Z');
const ctx = { since, now: new Date('2026-01-03T00:00:00Z'), signal: new AbortController().signal };
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async (root) => rm(root, { recursive: true, force: true })));
});

function count(input: number, cached: number | undefined, output: number, timestamp = since.toISOString()) {
  return JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } },
    },
  });
}

it('converts cumulative totals to deltas, subtracts cached input and handles resets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  await writeFile(
    join(root, 'rollout-test.jsonl'),
    [
      JSON.stringify({ type: 'turn_context', payload: { model: 'synthetic-model' } }),
      count(100, 40, 10, '2026-01-01T23:00:00Z'),
      '{broken',
      'null',
      count(150, 60, 20),
      count(150, 60, 20),
      count(20, 5, 3),
      count(30, 7, 5),
    ].join('\n'),
  );
  const source = createCodexSource({ sessionsDir: root });
  expect(source.id).toBe('codex');
  const result = await source.read(ctx);
  expect(result.events.map((event) => event.tokens)).toEqual([
    { input: 30, cachedInput: 20, cacheWrite: 0, output: 10 },
    { input: 15, cachedInput: 5, cacheWrite: 0, output: 3 },
    { input: 8, cachedInput: 2, cacheWrite: 0, output: 2 },
  ]);
  expect(result.events.every((event) => event.model === 'synthetic-model' && event.costUsd === null)).toBe(true);
});

it('keeps the previous cached input total when a cumulative record omits it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  await writeFile(
    join(root, 'rollout-missing-cache.jsonl'),
    [count(100, 20, 10), count(120, undefined, 12), count(140, 30, 14)].join('\n'),
  );

  const { events } = await createCodexSource({ sessionsDir: root }).read(ctx);
  expect(events.map(({ tokens }) => tokens)).toEqual([
    { input: 80, cachedInput: 20, cacheWrite: 0, output: 10 },
    { input: 20, cachedInput: 0, cacheWrite: 0, output: 2 },
    { input: 10, cachedInput: 10, cacheWrite: 0, output: 2 },
  ]);
});

it('clears omitted counters when reported totals reset', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  await writeFile(
    join(root, 'rollout-reset.jsonl'),
    [count(100, 20, 10), count(10, undefined, 1), count(20, 5, 2)].join('\n'),
  );

  const { events } = await createCodexSource({ sessionsDir: root }).read(ctx);
  expect(events.map(({ tokens }) => tokens)).toEqual([
    { input: 80, cachedInput: 20, cacheWrite: 0, output: 10 },
    { input: 10, cachedInput: 0, cacheWrite: 0, output: 1 },
    { input: 5, cachedInput: 5, cacheWrite: 0, output: 1 },
  ]);
});

it('discards Codex usage at invalid timestamps while advancing the cumulative baseline', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  const count = (timestamp: string, input_tokens: number, cached_input_tokens: number, output_tokens: number) =>
    JSON.stringify({
      timestamp,
      payload: {
        type: 'token_count',
        info: { total_token_usage: { input_tokens, cached_input_tokens, output_tokens } },
      },
    });
  const valid = since.toISOString();
  await writeFile(
    join(root, 'rollout-dropped.jsonl'),
    [
      count('2026-01-01T23:00:00Z', 80, 30, 6),
      count(valid, 100, 40, 10),
      count('invalid', 130, 50, 15),
      count('invalid', 130, 50, 15),
      count(valid, 150, 55, 17),
      count('2026-01-06T00:00:00Z', 20, 4, 2),
      count(valid, 30, 7, 5),
    ].join('\n'),
  );

  const result = await createCodexSource({ sessionsDir: root }).read(ctx);
  expect(result.events.map(({ tokens }) => tokens)).toEqual([
    { input: 10, cachedInput: 10, cacheWrite: 0, output: 4 },
    { input: 15, cachedInput: 5, cacheWrite: 0, output: 2 },
    { input: 7, cachedInput: 3, cacheWrite: 0, output: 3 },
  ]);
  expect(result.droppedEvents).toBe(2);
});

it('selects the latest rate limits including secondary-only records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  const record = (timestamp: string, rate_limits: unknown) =>
    JSON.stringify({ timestamp, payload: { type: 'token_count', rate_limits } });
  await writeFile(
    join(root, 'rollout-limits.jsonl'),
    [
      record(ctx.now.toISOString(), {
        primary: { used_percent: 30, window_minutes: 300, resets_at: 0 },
        secondary: { used_percent: 70, window_minutes: 10080 },
        rate_limit_reached_type: 'weekly',
      }),
      record(since.toISOString(), { secondary: { used_percent: 10, window_minutes: 60 } }),
      record('invalid', {}),
    ].join('\n'),
  );
  const result = await createCodexSource({ sessionsDir: root }).read(ctx);
  expect(result.limits).toEqual({
    observedAt: ctx.now.toISOString(),
    windows: [
      { name: '5h', usedPercent: 30, resetsAt: '1970-01-01T00:00:00.000Z', observedAt: ctx.now.toISOString() },
      { name: '7d', usedPercent: 70, resetsAt: null, observedAt: ctx.now.toISOString() },
      { name: '1h', usedPercent: 10, resetsAt: null, observedAt: since.toISOString() },
    ],
    notes: ['Limit reached (weekly)'],
  });
  await writeFile(
    join(root, 'rollout-limits.jsonl'),
    record(ctx.now.toISOString(), { secondary: { used_percent: 11, window_minutes: 60 } }),
  );
  expect((await createCodexSource({ sessionsDir: root }).read(ctx)).limits?.windows).toEqual([
    { name: '1h', usedPercent: 11, resetsAt: null, observedAt: ctx.now.toISOString() },
  ]);
});

it('keeps untimed 15, 30 and 60 minute limits distinct', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  const record = (timestamp: string, window_minutes: number, used_percent: number) =>
    JSON.stringify({
      timestamp,
      payload: { type: 'token_count', rate_limits: { primary: { window_minutes, used_percent } } },
    });
  await writeFile(
    join(root, 'rollout-limits.jsonl'),
    [
      record('2026-01-02T23:59:58Z', 15, 92),
      record('2026-01-02T23:59:59Z', 30, 40),
      record(ctx.now.toISOString(), 60, 10),
    ].join('\n'),
  );
  const { limits } = await createCodexSource({ sessionsDir: root }).read(ctx);
  expect(limits?.windows).toMatchObject([
    { name: '1h', usedPercent: 10, resetsAt: null },
    { name: '30m', usedPercent: 40, resetsAt: null },
    { name: '15m', usedPercent: 92, resetsAt: null },
  ]);
});

it.each(['primary', 'secondary'] as const)(
  'preserves token deltas across midnight and keeps the other window when %s is invalid',
  async (invalidWindow) => {
    const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
    roots.push(root);
    const validWindow = invalidWindow === 'primary' ? 'secondary' : 'primary';
    const beforeMidnight = '2026-01-02T23:59:00.000Z';
    const count = (timestamp: string, input_tokens: number, rate_limits?: unknown) =>
      JSON.stringify({
        timestamp,
        payload: { type: 'token_count', info: { total_token_usage: { input_tokens } }, rate_limits },
      });
    await writeFile(
      join(root, 'rollout-invalid-window.jsonl'),
      [
        count(since.toISOString(), 10),
        count(beforeMidnight, 20, {
          [invalidWindow]: { used_percent: 'invalid', window_minutes: 10080 },
          [validWindow]: { used_percent: 30, window_minutes: 300 },
        }),
        count(ctx.now.toISOString(), 25),
      ].join('\n'),
    );

    const result = await createCodexSource({ sessionsDir: root }).read(ctx);
    expect(result.events.map(({ at, tokens }) => [at.toISOString(), tokens.input])).toEqual([
      [since.toISOString(), 10],
      [beforeMidnight, 10],
      [ctx.now.toISOString(), 5],
    ]);
    expect(result.limits?.windows).toEqual([
      { name: '5h', usedPercent: 30, resetsAt: null, observedAt: beforeMidnight },
    ]);
  },
);

it('keeps the last known model, daily deltas and rate limits when the model field is invalid', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  const beforeMidnight = '2026-01-02T23:59:00.000Z';
  await writeFile(
    join(root, 'rollout-invalid-model.jsonl'),
    [
      JSON.stringify({ type: 'turn_context', payload: { model: 'synthetic-model' } }),
      JSON.stringify({
        timestamp: beforeMidnight,
        payload: {
          type: 'token_count',
          model: 123,
          info: { total_token_usage: { input_tokens: 30 } },
          rate_limits: { primary: { used_percent: 40, window_minutes: 300 } },
        },
      }),
      JSON.stringify({
        timestamp: ctx.now.toISOString(),
        payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 50 } } },
      }),
    ].join('\n'),
  );

  const result = await createCodexSource({ sessionsDir: root }).read(ctx);
  expect(result.events.map(({ at, model, tokens }) => [at.toISOString(), model, tokens.input])).toEqual([
    [beforeMidnight, 'synthetic-model', 30],
    [ctx.now.toISOString(), 'synthetic-model', 20],
  ]);
  expect(result.limits?.windows).toEqual([{ name: '5h', usedPercent: 40, resetsAt: null, observedAt: beforeMidnight }]);
});

it('keeps valid rate limits when cumulative token usage is invalid', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  await writeFile(
    join(root, 'rollout-invalid-totals.jsonl'),
    JSON.stringify({
      timestamp: since.toISOString(),
      payload: {
        type: 'token_count',
        info: { total_token_usage: { input_tokens: 'invalid', output_tokens: 10 } },
        rate_limits: { primary: { used_percent: 30, window_minutes: 300 } },
      },
    }),
  );

  const result = await createCodexSource({ sessionsDir: root }).read(ctx);
  expect(result.events).toEqual([]);
  expect(result.limits?.windows).toEqual([
    { name: '5h', usedPercent: 30, resetsAt: null, observedAt: since.toISOString() },
  ]);
});

it.each([
  [-1, null],
  [253402300800, null],
  [253402300799.999, '9999-12-31T23:59:59.999Z'],
])('handles reset epoch %s without dropping the token count record', async (resets_at, resetsAt) => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  await writeFile(
    join(root, 'rollout-limits.jsonl'),
    JSON.stringify({
      timestamp: ctx.now.toISOString(),
      payload: {
        type: 'token_count',
        info: { total_token_usage: { input_tokens: 10 } },
        rate_limits: { primary: { used_percent: 30, resets_at } },
      },
    }),
  );
  const result = await createCodexSource({ sessionsDir: root }).read(ctx);
  expect(result.events[0]?.tokens.input).toBe(10);
  expect(result.limits?.windows).toEqual([
    { name: 'window', usedPercent: 30, resetsAt, observedAt: ctx.now.toISOString() },
  ]);
});

it('returns empty results for missing directories and derives defaults without globals', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  const result = await createCodexSource({ sessionsDir: join(root, 'missing') }).read(ctx);
  expect(result.events).toEqual([]);
  expect(result.limits?.windows).toEqual([]);
  expect(codexDefaults({ homeDir: root, env: {} })).toEqual({ sessionsDir: join(root, '.codex/sessions') });
  expect(codexDefaults({ homeDir: root, env: { CODEX_HOME: join(root, 'custom') } })).toEqual({
    sessionsDir: join(root, 'custom/sessions'),
  });
});

it('deltas raw counters before splitting cached input and detects raw resets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  const count = (input_tokens: number, cached_input_tokens: number, output_tokens: number) =>
    JSON.stringify({
      timestamp: since.toISOString(),
      payload: {
        type: 'token_count',
        info: { total_token_usage: { input_tokens, cached_input_tokens, output_tokens } },
      },
    });
  await writeFile(
    join(root, 'rollout-raw.jsonl'),
    [count(100, 20, 10), count(110, 40, 15), count(110, 40, 15), count(100, 20, 20)].join('\n'),
  );
  const result = await createCodexSource({ sessionsDir: root }).read(ctx);
  expect(result.events.map((event) => event.tokens)).toEqual([
    { input: 80, cachedInput: 20, cacheWrite: 0, output: 10 },
    { input: 0, cachedInput: 20, cacheWrite: 0, output: 5 },
    { input: 80, cachedInput: 20, cacheWrite: 0, output: 20 },
  ]);
});

it('accepts null optional fields and clamps percentages without losing token records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  await writeFile(
    join(root, 'rollout-null.jsonl'),
    JSON.stringify({
      timestamp: since.toISOString(),
      type: null,
      payload: {
        type: 'token_count',
        model: null,
        info: {
          total_token_usage: {
            input_tokens: 10,
            cached_input_tokens: null,
            cache_write_input_tokens: null,
            output_tokens: null,
          },
        },
        rate_limits: {
          primary: { used_percent: 120, window_minutes: null, resets_at: null },
          secondary: { used_percent: -5, window_minutes: 60, resets_at: null },
          rate_limit_reached_type: null,
        },
      },
    }),
  );
  const result = await createCodexSource({ sessionsDir: root }).read(ctx);
  expect(result.events[0]?.tokens).toEqual({ input: 10, cachedInput: 0, cacheWrite: 0, output: 0 });
  expect(result.limits?.windows).toEqual([
    { name: 'window', usedPercent: 100, resetsAt: null, observedAt: since.toISOString() },
    { name: '1h', usedPercent: 0, resetsAt: null, observedAt: since.toISOString() },
  ]);
  await writeFile(
    join(root, 'rollout-null.jsonl'),
    JSON.stringify({
      timestamp: since.toISOString(),
      payload: {
        type: 'token_count',
        info: { total_token_usage: null },
        rate_limits: { primary: { used_percent: null, window_minutes: null, resets_at: null }, secondary: null },
      },
    }),
  );
  expect((await createCodexSource({ sessionsDir: root }).read(ctx)).limits?.windows).toEqual([
    { name: 'window', usedPercent: null, resetsAt: null, observedAt: since.toISOString() },
  ]);
});

it.each(['\u001b[31mweekly', 'x'.repeat(41), 'private\ntext', '', 123, 'weekly!'])(
  'omits an invalid limit label without dropping the record (%s)',
  async (rate_limit_reached_type) => {
    const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
    roots.push(root);
    await writeFile(
      join(root, 'rollout-label.jsonl'),
      JSON.stringify({
        timestamp: since.toISOString(),
        payload: {
          type: 'token_count',
          info: { total_token_usage: { input_tokens: 10 } },
          rate_limits: { primary: { used_percent: 50 }, rate_limit_reached_type },
        },
      }),
    );
    const result = await createCodexSource({ sessionsDir: root }).read(ctx);
    expect(result.events).toHaveLength(1);
    expect(result.limits?.windows[0]?.usedPercent).toBe(50);
    expect(result.limits?.notes).toEqual([]);
  },
);

function rateLine(timestamp: string, used_percent: number, window_minutes: number, reset: string) {
  return JSON.stringify({
    timestamp,
    payload: {
      type: 'token_count',
      rate_limits: { primary: { used_percent, window_minutes, resets_at: Date.parse(reset) / 1000 } },
    },
  });
}

it('keeps active reset cycles per window, splits cross-file drops and falls back to the newest expired cycle', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  const a = '2026-01-04T00:00:00Z';
  const jitter = '2026-01-04T00:05:00Z';
  const b = '2026-01-04T00:11:00Z';
  const expired = '2026-01-02T21:00:00Z';
  const t = (hour: number) => `2026-01-02T${String(hour).padStart(2, '0')}:00:00.000Z`;
  await Promise.all([
    writeFile(
      join(root, 'rollout-a.jsonl'),
      [
        rateLine(t(3), 64, 10080, a),
        rateLine(t(4), 57, 10080, a),
        rateLine(t(7), 61, 10080, jitter),
        rateLine(t(8), 94, 300, expired),
      ].join('\n'),
    ),
    writeFile(
      join(root, 'rollout-b.jsonl'),
      [
        rateLine(t(5), 10, 10080, jitter),
        rateLine(t(6), 12, 10080, jitter),
        rateLine(t(9), 83, 300, expired),
        rateLine(t(10), 90, 10080, expired),
        rateLine(t(11), 28, 10080, b),
      ].join('\n'),
    ),
  ]);
  const result = await createCodexSource({ sessionsDir: root }).read(ctx);
  expect(result.limits?.observedAt).toBe(t(11));
  expect(result.limits?.windows).toHaveLength(4);
  expect(result.limits?.windows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: '7d', usedPercent: 61, observedAt: t(7) }),
      expect.objectContaining({ name: '7d', usedPercent: 12, observedAt: t(6) }),
      expect.objectContaining({ name: '7d', usedPercent: 28, observedAt: t(11) }),
      expect.objectContaining({ name: '5h', usedPercent: 83, observedAt: t(9) }),
    ]),
  );
});

it('tags configured profiles and counts the same rollout file only once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  await writeFile(
    join(root, 'rollout-a.jsonl'),
    JSON.stringify({
      timestamp: since.toISOString(),
      payload: {
        type: 'token_count',
        info: { total_token_usage: { input_tokens: 10 } },
        rate_limits: { secondary: { used_percent: 20, window_minutes: 10080 } },
      },
    }),
  );
  const result = await createCodexSource({
    profiles: [
      { name: 'alpha', sessionsDir: root },
      { name: 'beta', sessionsDir: root },
    ],
  }).read(ctx);
  expect(result.events.map(({ tokens }) => tokens.input)).toEqual([10]);
  expect(result.limits?.windows.map(({ account }) => account)).toEqual(['alpha', 'beta']);
  const single = await createCodexSource({ sessionsDir: root, account: 'primary-profile' }).read(ctx);
  expect(single.limits?.windows[0]?.account).toBe('primary-profile');
});

it('reads sessions moved to the archive folder next to the sessions folder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  const sessions = join(root, 'sessions');
  const archive = join(root, 'archived_sessions');
  await Promise.all([sessions, archive].map((dir) => mkdir(dir)));
  const record = (input_tokens: number, used_percent: number) =>
    JSON.stringify({
      timestamp: '2026-01-02T12:00:00Z',
      payload: {
        type: 'token_count',
        info: { total_token_usage: { input_tokens } },
        rate_limits: { primary: { used_percent, window_minutes: 10_080 } },
      },
    });
  await writeFile(join(sessions, 'rollout-active.jsonl'), record(3, 10));
  await writeFile(join(archive, 'rollout-archived.jsonl'), record(8, 20));
  // A session archived between the two folder listings is found in both, but counts once.
  await writeFile(join(sessions, 'rollout-moving.jsonl'), record(5, 15));
  await writeFile(join(archive, 'rollout-moving.jsonl'), record(5, 15));

  const { events, limits } = await createCodexSource({ sessionsDir: sessions, account: 'alpha' }).read(ctx);
  expect(events.map(({ tokens }) => tokens.input).sort()).toEqual([3, 5, 8]);
  expect(limits?.windows.every(({ account }) => account === 'alpha')).toBe(true);
});

it('ignores an archive folder next to a sessions folder with a custom name', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tabane-codex-'));
  roots.push(root);
  await mkdir(join(root, 'copied-logs'));
  await mkdir(join(root, 'archived_sessions'));
  await writeFile(
    join(root, 'archived_sessions', 'rollout-other.jsonl'),
    JSON.stringify({
      timestamp: '2026-01-02T12:00:00Z',
      payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 8 } } },
    }),
  );
  expect((await createCodexSource({ sessionsDir: join(root, 'copied-logs') }).read(ctx)).events).toEqual([]);
});
