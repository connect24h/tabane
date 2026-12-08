import { describe, expect, it } from 'vitest';
import { ZERO_TOKENS } from '../core/usage.ts';
import type { Source } from '../sources/source.ts';
import { readSources } from './read-sources.ts';

const dates = { since: new Date('2026-12-02T00:00:00Z'), now: new Date('2026-12-03T00:00:00Z') };

describe('readSources', () => {
  it('isolates failures and times out readers that ignore abort', async () => {
    const sources: readonly Source[] = [
      { id: 'ok', read: () => Promise.resolve({ events: [] }) },
      { id: 'failed', read: () => Promise.reject(new Error('synthetic failure')) },
      {
        id: 'stuck',
        read: () =>
          new Promise(() => {
            /* Intentionally ignores abort to exercise the deadline. */
          }),
      },
    ];
    expect(await readSources(sources, { ...dates, timeoutMs: 5 })).toEqual([
      { id: 'ok', ok: true, reading: { events: [] } },
      { id: 'failed', ok: false, error: 'synthetic failure' },
      { id: 'stuck', ok: false, error: 'timed out' },
    ]);
  });

  it('counts out-of-range events and accepts both timestamp boundaries', async () => {
    const start = new Date('2000-01-01T00:00:00Z');
    const end = new Date('2026-12-05T00:00:00Z');
    const events = [new Date(start.getTime() - 1), start, end, new Date(end.getTime() + 1), new Date(NaN)].map(
      (at) => ({ at, model: 'synthetic-model', tokens: ZERO_TOKENS, costUsd: null }),
    );
    const outcomes = await readSources(
      [{ id: 'fixture', read: () => Promise.resolve({ events, droppedEvents: 1 }) }],
      dates,
    );
    expect(outcomes).toMatchObject([
      { id: 'fixture', ok: true, reading: { events: [{ at: start }, { at: end }], droppedEvents: 4 } },
    ]);
  });

  it('does not abort already-completed source contexts when their deadline passes', async () => {
    let signal: AbortSignal | undefined;
    await readSources(
      [
        {
          id: 'ok',
          read: (ctx) => {
            signal = ctx.signal;
            return Promise.resolve({ events: [] });
          },
        },
      ],
      { ...dates, timeoutMs: 5 },
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(signal?.aborted).toBe(false);
  });
});

it('retains per-window timestamps and labels alongside another source outcome', async () => {
  const limits = {
    observedAt: dates.now.toISOString(),
    notes: [],
    windows: [
      { name: '7d', account: 'alpha', observedAt: dates.since.toISOString(), resetsAt: null, usedPercent: 10 },
      { name: '7d', account: 'beta', observedAt: dates.now.toISOString(), resetsAt: null, usedPercent: 58 },
    ],
  };
  const sources: readonly Source[] = [
    { id: 'claude', read: () => Promise.resolve({ events: [], limits }) },
    { id: 'codex', read: () => Promise.resolve({ events: [] }) },
  ];
  expect(await readSources(sources, dates)).toEqual([
    { id: 'claude', ok: true, reading: { events: [], limits } },
    { id: 'codex', ok: true, reading: { events: [] } },
  ]);
});
