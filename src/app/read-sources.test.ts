import { describe, expect, it } from 'vitest';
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
