import type { Fetch } from '../../core/http.ts';
import { dayIn, startOfDay } from '../../core/time.ts';
import type { UsageEvent } from '../../core/usage.ts';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readActivity } from './activity.ts';
import { activityResponseSchema, activityRowSchema, getJson, keyResponseSchema, OPENROUTER_API } from './api.ts';
import { readCredential, redact } from './credential.ts';
import { creditEvents, keyLimit, readCreditsState, recordCredits, writeCreditsState } from './credits.ts';
import { createOpenRouterSource, type OpenRouterOptions } from './source.ts';

// Synthetic credential: deliberately unlike any real key format.
const KEY = 'synthetic-test-credential-0123456789';
const signal = new AbortController().signal;

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function fakeFetch(respond: (url: string) => Response): { fetch: Fetch; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: (url, init) => {
      calls.push({ url, init });
      return Promise.resolve(respond(url));
    },
  };
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

const row = (patch: Record<string, unknown>) =>
  activityRowSchema.parse({
    date: '2026-12-02',
    model: 'vendor/model-a',
    prompt_tokens: 1000,
    completion_tokens: 200,
    reasoning_tokens: 50,
    cached_tokens: 300,
    requests: 4,
    usage: 0.5,
    ...patch,
  });

describe('readActivity', () => {
  it('sums endpoint rows by date and model and places days at 12:00 UTC', () => {
    const { events } = readActivity(
      [
        row({}),
        row({ prompt_tokens: 100, cached_tokens: 0, usage: 0.25 }),
        row({ date: '2026-12-01', model: 'vendor/model-b' }),
      ],
      { since: new Date('2026-11-01T00:00:00Z'), now: new Date('2026-12-03T00:00:00Z') },
    );
    expect(events).toEqual([
      {
        at: new Date('2026-12-01T12:00:00Z'),
        model: 'vendor/model-b',
        tokens: { input: 700, cachedInput: 300, cacheWrite: 0, output: 200 },
        costUsd: 0.5,
        count: 4,
      },
      {
        at: new Date('2026-12-02T12:00:00Z'),
        model: 'vendor/model-a',
        tokens: { input: 800, cachedInput: 300, cacheWrite: 0, output: 400 },
        costUsd: 0.75,
        count: 8,
      },
    ]);
  });

  it('never makes input negative and drops days before since', () => {
    const { events } = readActivity([row({ prompt_tokens: 10, cached_tokens: 50 }), row({ date: '2026-11-01' })], {
      since: new Date('2026-12-01T00:00:00Z'),
      now: new Date('2026-12-03T00:00:00Z'),
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.tokens.input).toBe(0);
  });

  it('drops malformed dates without rejecting usable activity rows', () => {
    const reading = readActivity([row({ date: '2026-11-31' }), row({ date: 'broken' }), row({})], {
      since: new Date('2026-11-01T00:00:00Z'),
      now: new Date('2026-12-03T00:00:00Z'),
    });
    expect(reading.droppedEvents).toBe(2);
    expect(reading.events).toHaveLength(1);
  });

  describe('ledger day of a reported day', () => {
    const AUCKLAND = 'Pacific/Auckland'; // UTC+13 in December
    const reported = (timeZone: string) => ({ activityDay: 'reported' as const, timeZone });
    const days = (events: readonly UsageEvent[], timeZone: string) =>
      events.map((event) => [dayIn(event.at, timeZone), event.costUsd]);
    const yearEnd = [row({ date: '2026-12-31', usage: 3 }), row({ date: '2027-01-01', usage: 1 })];
    const yearEndWindow = { since: new Date('2026-12-01T00:00:00Z'), now: new Date('2027-01-02T00:00:00Z') };

    it('by default files 31 December under 1 January in Auckland', () => {
      const { events } = readActivity(yearEnd, yearEndWindow);
      expect(events.map((event) => event.at.toISOString())).toEqual([
        '2026-12-31T12:00:00.000Z',
        '2027-01-01T12:00:00.000Z',
      ]);
      expect(days(events, AUCKLAND)).toEqual([
        ['2027-01-01', 3],
        ['2027-01-02', 1],
      ]);
      const explicit = readActivity(yearEnd, yearEndWindow, { activityDay: 'utc-noon', timeZone: AUCKLAND });
      expect(explicit.events).toEqual(events);
    });

    it('"reported" keeps 31 December in the old year in Auckland', () => {
      const { events } = readActivity(yearEnd, yearEndWindow, reported(AUCKLAND));
      expect(events.map((event) => event.at.toISOString())).toEqual([
        '2026-12-30T23:00:00.000Z', // 12:00 on 31 December in Auckland
        '2026-12-31T23:00:00.000Z',
      ]);
      expect(days(events, AUCKLAND)).toEqual([
        ['2026-12-31', 3],
        ['2027-01-01', 1],
      ]);
    });

    it('"reported" equals the default placement in UTC', () => {
      const inUtc = readActivity(yearEnd, yearEndWindow, reported('UTC'));
      expect(inUtc).toEqual(readActivity(yearEnd, yearEndWindow));
      expect(days(inUtc.events, 'UTC')).toEqual([
        ['2026-12-31', 3],
        ['2027-01-01', 1],
      ]);
    });

    it('"reported" keeps the reported date west of UTC, even when it is tomorrow in the ledger', () => {
      const zone = 'America/Los_Angeles';
      // 18:00 on 30 December in Los Angeles; OpenRouter is already reporting 31 December.
      const window = { since: new Date('2026-12-01T00:00:00Z'), now: new Date('2026-12-31T02:00:00Z') };
      const { events, droppedEvents } = readActivity(
        [row({ date: '2026-12-30', usage: 2 }), row({ date: '2026-12-31', usage: 1 })],
        window,
        reported(zone),
      );
      expect(droppedEvents).toBeUndefined();
      expect(days(events, zone)).toEqual([
        ['2026-12-30', 2],
        ['2026-12-31', 1],
      ]);
    });

    describe('first day of the recount window', () => {
      const since = startOfDay('2026-12-30', AUCKLAND); // 2026-12-29T11:00Z
      const window = { since, now: new Date('2026-12-31T20:00:00Z') };
      const rows = [
        row({ date: '2026-12-28', usage: 8 }),
        row({ date: '2026-12-29', usage: 4 }),
        row({ date: '2026-12-30', usage: 2 }),
      ];

      it('by default reads the reported day whose 12:00 UTC is inside the window', () => {
        expect(days(readActivity(rows, window).events, AUCKLAND)).toEqual([
          ['2026-12-30', 4],
          ['2026-12-31', 2],
        ]);
      });

      it('"reported" reads the first day whole and nothing before it', () => {
        expect(days(readActivity(rows, window, reported(AUCKLAND)).events, AUCKLAND)).toEqual([['2026-12-30', 2]]);
      });

      it('"reported" compares days, so a window that starts during a day still reads that day', () => {
        const afternoon = new Date('2026-12-30T03:00:00Z'); // 16:00 on 30 December in Auckland
        const { events } = readActivity(rows, { ...window, since: afternoon }, reported(AUCKLAND));
        expect(events.map((event) => [event.at, event.costUsd])).toEqual([[afternoon, 2]]);
      });
    });

    it('"reported" still drops malformed dates', () => {
      const reading = readActivity(
        [row({ date: '2026-11-31' }), row({ date: 'broken' }), row({})],
        { since: new Date('2026-11-01T00:00:00Z'), now: new Date('2026-12-03T00:00:00Z') },
        reported(AUCKLAND),
      );
      expect(reading.droppedEvents).toBe(2);
      expect(reading.events).toHaveLength(1);
    });
  });

  it('tolerates null counts and extra fields', () => {
    expect(row({ reasoning_tokens: null, provider_name: 'x' }).reasoning_tokens).toBe(0);
  });
});

describe('credits', () => {
  const key = (usage: number, usageDaily = 0, limit: number | null = null, remaining: number | null = null) =>
    keyResponseSchema.parse({ data: { usage, usage_daily: usageDaily, limit, limit_remaining: remaining } }).data;

  it('uses usage_daily on the first run and differences afterwards', () => {
    const first = recordCredits(null, key(10, 1.5), '2026-12-02');
    expect(first).toEqual({ version: 1, lastTotalUsd: 10, days: { '2026-12-02': 1.5 } });
    const second = recordCredits(first, key(10.75), '2026-12-02');
    expect(second.days).toEqual({ '2026-12-02': 2.25 });
    const third = recordCredits(second, key(11.25), '2026-12-03');
    expect(third).toEqual({ version: 1, lastTotalUsd: 11.25, days: { '2026-12-02': 2.25, '2026-12-03': 0.5 } });
  });

  it('treats a lower total as a new baseline and prunes old days', () => {
    const state = recordCredits({ version: 1, lastTotalUsd: 50, days: { '2026-01-01': 3 } }, key(2), '2026-12-03');
    expect(state).toEqual({ version: 1, lastTotalUsd: 2, days: {} });
  });

  it('emits one spend event per day inside [since, now]', () => {
    const state = {
      version: 1 as const,
      lastTotalUsd: 5,
      days: { '2026-11-20': 1, '2026-12-02': 2, '2026-12-03': 0.5 },
    };
    const since = new Date('2026-12-02T00:00:00Z');
    const now = new Date('2026-12-03T08:00:00Z');
    const events = creditEvents(state, since, now, 'UTC');
    expect(events.map((event) => [event.at.toISOString(), event.model, event.costUsd])).toEqual([
      ['2026-12-02T12:00:00.000Z', 'spend', 2],
      ['2026-12-03T08:00:00.000Z', 'spend', 0.5],
    ]);
    expect(events[0]?.tokens).toEqual({ input: 0, cachedInput: 0, cacheWrite: 0, output: 0 });
  });

  it('leaves days after today out until their day comes, in the ledger zone', () => {
    const state = { version: 1 as const, lastTotalUsd: 9, days: { '2026-12-03': 2, '2026-12-04': 7 } };
    const timeZone = 'Asia/Tokyo';
    const since = new Date('2026-12-02T15:00:00Z'); // 2026-12-03 00:00 in Tokyo
    const today = creditEvents(state, since, new Date('2026-12-03T08:00:00Z'), timeZone);
    expect(today.map((event) => [dayIn(event.at, timeZone), event.costUsd])).toEqual([['2026-12-03', 2]]);
    const midnightInTokyo = new Date('2026-12-03T15:00:00Z');
    const nextDay = creditEvents(state, since, midnightInTokyo, timeZone);
    expect(nextDay.map((event) => [dayIn(event.at, timeZone), event.costUsd])).toEqual([
      ['2026-12-03', 2],
      ['2026-12-04', 7],
    ]);
  });

  it('reports the key limit as a window', () => {
    const now = new Date('2026-12-03T00:00:00Z');
    expect(keyLimit(key(5), now)).toBeUndefined();
    expect(keyLimit(key(5, 0, 20), now)?.windows).toEqual([{ name: 'key limit', usedPercent: 25, resetsAt: null }]);
    expect(keyLimit(key(5, 0, 20, 15), now)?.windows[0]?.usedPercent).toBe(25);
    expect(keyLimit(key(50, 0, 20, null), now)?.windows[0]?.usedPercent).toBe(100);
  });
});

describe('files', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tabane-openrouter-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes the state file with mode 600 and reads it back', async () => {
    const file = join(dir, 'state', 'openrouter.json');
    expect(await readCreditsState(file)).toBeNull();
    await writeCreditsState(file, { version: 1, lastTotalUsd: 1, days: { '2026-12-02': 1 } });
    expect(await readCreditsState(file)).toEqual({ version: 1, lastTotalUsd: 1, days: { '2026-12-02': 1 } });
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it('refuses a corrupt state file', async () => {
    const file = join(dir, 'openrouter.json');
    await writeFile(file, '{"version": 2}');
    await expect(readCreditsState(file)).rejects.toMatchObject({ code: 'SOURCE_INVALID' });
  });

  it('reads the key from the environment first, then from a private file', async () => {
    const file = join(dir, 'key');
    await writeFile(file, `${KEY}\n`, { mode: 0o600 });
    const deps = { variables: {}, platform: process.platform };
    const variables = {
      // Synthetic credential used only to distinguish the environment from the file.
      OR_KEY: 'from-env-12345', // gitleaks:allow
    };
    expect(await readCredential({ envName: 'OR_KEY', file }, { ...deps, variables })).toBe(variables.OR_KEY);
    expect(await readCredential({ envName: 'OR_KEY', file }, deps)).toBe(KEY);
  });

  it('falls back to the private file when the environment credential is blank', async () => {
    const file = join(dir, 'key');
    await writeFile(file, `${KEY}\n`, { mode: 0o600 });
    await expect(
      readCredential({ envName: 'OR_KEY', file }, { variables: { OR_KEY: '  ' }, platform: process.platform }),
    ).resolves.toBe(KEY);
  });

  it('reads a key on Windows regardless of the POSIX mode bits', async () => {
    const file = join(dir, 'key');
    await writeFile(file, KEY, { mode: 0o644 });
    await expect(readCredential({ envName: 'OR_KEY', file }, { variables: {}, platform: 'win32' })).resolves.toBe(KEY);
  });

  it('refuses a key file others can read, without revealing the key', async () => {
    if (process.platform === 'win32') return;
    const file = join(dir, 'key');
    await writeFile(file, KEY);
    await chmod(file, 0o644);
    const error: unknown = await readCredential(
      { envName: 'OR_KEY', file },
      { variables: {}, platform: 'linux' },
    ).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'KEY_INSECURE' });
    expect(String(error)).toContain('chmod 600');
    expect(String(error)).not.toContain(KEY);
  });

  it('reports a missing key and a malformed key by location only', async () => {
    const deps = { variables: { OR_KEY: 'has a space in it' }, platform: 'linux' };
    await expect(readCredential({ envName: 'NONE' }, deps)).rejects.toMatchObject({ code: 'KEY_MISSING' });
    const error: unknown = await readCredential({ envName: 'OR_KEY' }, deps).catch((e: unknown) => e);
    expect(String(error)).toContain('$OR_KEY');
    expect(String(error)).not.toContain('has a space');
  });

  it('redacts every occurrence', () => {
    expect(redact(`a ${KEY} b ${KEY}`, KEY)).toBe('a [redacted] b [redacted]');
  });
});

describe('getJson', () => {
  it('sends the key as a bearer token, refuses redirects and passes a signal', async () => {
    const { fetch, calls } = fakeFetch(() => json({ data: { usage: 1 } }));
    await getJson('/key', KEY, keyResponseSchema, { fetch }, signal);
    expect(calls[0]?.url).toBe(`${OPENROUTER_API}/key`);
    expect(calls[0]?.init.headers).toMatchObject({ Authorization: `Bearer ${KEY}` });
    expect(calls[0]?.init.redirect).toBe('error');
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('times out', async () => {
    const fetch: Fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    await expect(getJson('/key', KEY, keyResponseSchema, { fetch, timeoutMs: 20 }, signal)).rejects.toThrow(
      'did not answer within 0.02 s',
    );
  });

  it('rethrows the caller abort', async () => {
    const controller = new AbortController();
    const fetch: Fetch = () => {
      controller.abort(new Error('stop'));
      return Promise.reject(new Error('aborted'));
    };
    await expect(getJson('/key', KEY, keyResponseSchema, { fetch }, controller.signal)).rejects.toThrow('stop');
  });

  it.each([
    ['an HTTP error', () => json({ error: { message: `bad key ${KEY}` } }, 401), 'HTTP 401; check the key'],
    ['invalid JSON', () => new Response(`not json ${KEY}`), 'invalid JSON'],
    ['an unexpected shape', () => json({ data: { usage: 'lots' } }), 'unexpected shape at data.usage'],
  ])('reports %s without the body or key', async (_name, respond, expected) => {
    const { fetch } = fakeFetch(respond);
    const error: unknown = await getJson('/key', KEY, keyResponseSchema, { fetch }, signal).catch((e: unknown) => e);
    expect(String(error)).toContain(expected);
    expect(String(error)).not.toContain(KEY);
  });

  it('reports a network failure by error name only', async () => {
    const fetch: Fetch = () => Promise.reject(new TypeError(`connect failed with ${KEY}`));
    const error: unknown = await getJson('/key', KEY, keyResponseSchema, { fetch }, signal).catch((e: unknown) => e);
    expect(String(error)).toContain('request failed (TypeError)');
    expect(String(error)).not.toContain(KEY);
    expect(error instanceof Error ? error.cause : 'x').toBeUndefined();
  });
});

describe('createOpenRouterSource', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'tabane-openrouter-source-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const options = (patch: Partial<OpenRouterOptions> = {}): OpenRouterOptions => ({
    mode: 'credits',
    stateFile: join(dir, 'state.json'),
    timeZone: 'UTC',
    ...patch,
  });
  const ctx = { since: new Date('2026-12-01T00:00:00Z'), now: new Date('2026-12-03T10:00:00Z'), signal };

  it('activity mode reads the management key variable by default', async () => {
    const { fetch, calls } = fakeFetch(() =>
      json({ data: [{ date: '2026-12-02', model: 'vendor/m', prompt_tokens: 5, usage: 0.1 }] }),
    );
    const source = createOpenRouterSource(options({ mode: 'activity' }), {
      fetch,
      variables: { OPENROUTER_MANAGEMENT_KEY: KEY },
      platform: 'linux',
    });
    const reading = await source.read(ctx);
    expect(source.id).toBe('openrouter');
    expect(calls[0]?.url).toBe(`${OPENROUTER_API}/activity`);
    expect(reading.events).toHaveLength(1);
    expect(JSON.stringify(reading)).not.toContain(KEY);
  });

  function readActivityResponse(data: unknown) {
    const { fetch } = fakeFetch(() => json({ data }));
    const source = createOpenRouterSource(options({ mode: 'activity' }), {
      fetch,
      variables: { OPENROUTER_MANAGEMENT_KEY: KEY },
      platform: 'linux',
    });
    return source.read(ctx);
  }

  it('sums valid activity rows and counts each malformed row once', async () => {
    const valid = { date: '2026-12-02', model: 'vendor/m', prompt_tokens: 5, usage: 0.25 };
    const data = [
      valid,
      { ...valid, model: '' },
      { ...valid, model: 'x'.repeat(201) },
      { ...valid, usage: -1 },
      null,
      { ...valid, prompt_tokens: 7 },
    ];
    await expect(readActivityResponse(data)).resolves.toMatchObject({
      events: [{ model: 'vendor/m', tokens: { input: 12 }, costUsd: 0.5 }],
      droppedEvents: 4,
    });
  });

  it('rejects non-array activity data', async () => {
    await expect(readActivityResponse({})).rejects.toThrow('unexpected shape at data');
  });

  it('counts malformed rows toward the activity response limit', async () => {
    expect(activityResponseSchema.safeParse({ data: Array<null>(100_000).fill(null) }).success).toBe(true);
    await expect(readActivityResponse(Array<null>(100_001).fill(null))).rejects.toThrow('unexpected shape at data');
  });

  it('activity mode files days by the configured placement in the ledger zone', async () => {
    const { fetch } = fakeFetch(() =>
      json({ data: [{ date: '2026-12-31', model: 'vendor/m', prompt_tokens: 5, usage: 0.1 }] }),
    );
    const deps = { fetch, variables: { OPENROUTER_MANAGEMENT_KEY: KEY }, platform: 'linux' as const };
    const timeZone = 'Pacific/Auckland';
    const yearEnd = { since: new Date('2026-12-20T00:00:00Z'), now: new Date('2027-01-01T10:00:00Z'), signal };
    const ledgerDays = async (patch: Partial<OpenRouterOptions>) => {
      const source = createOpenRouterSource(options({ mode: 'activity', timeZone, ...patch }), deps);
      const reading = await source.read(yearEnd);
      return reading.events.map((event) => dayIn(event.at, timeZone));
    };
    expect(await ledgerDays({})).toEqual(['2027-01-01']);
    expect(await ledgerDays({ activityDay: 'utc-noon' })).toEqual(['2027-01-01']);
    expect(await ledgerDays({ activityDay: 'reported' })).toEqual(['2026-12-31']);
  });

  it('credits mode keeps state between runs and reports the limit', async () => {
    let usage = 10;
    const { fetch } = fakeFetch(() =>
      json({ data: { usage, usage_daily: 1, limit: 100, limit_remaining: 100 - usage } }),
    );
    const source = createOpenRouterSource(options(), {
      fetch,
      variables: { OPENROUTER_API_KEY: KEY },
      platform: 'linux',
    });

    const first = await source.read(ctx);
    expect(first.events.map((event) => event.costUsd)).toEqual([1]);
    expect(first.limits?.windows).toEqual([{ name: 'key limit', usedPercent: 10, resetsAt: null }]);

    usage = 12.5;
    const second = await source.read({ ...ctx, now: new Date('2026-12-04T10:00:00Z') });
    expect(second.events.map((event) => [event.at.toISOString().slice(0, 10), event.costUsd])).toEqual([
      ['2026-12-03', 1],
      ['2026-12-04', 2.5],
    ]);
    const stateText = await readFile(join(dir, 'state.json'), 'utf-8');
    expect(stateText).not.toContain(KEY);
  });

  it('a configured variable name overrides the default', async () => {
    const { fetch } = fakeFetch(() => json({ data: { usage: 0 } }));
    const source = createOpenRouterSource(options({ keyEnv: 'MY_KEY' }), {
      fetch,
      variables: { MY_KEY: KEY, OPENROUTER_API_KEY: '' },
      platform: 'linux',
    });
    await expect(source.read(ctx)).resolves.toMatchObject({ events: [] });
  });

  it('scrubs the key from any error that reaches the caller', async () => {
    const fetch: Fetch = () => Promise.resolve(json({ data: { usage: 1 } }));
    // A state path containing the key is contrived, but it proves the last-line redaction works.
    const source = createOpenRouterSource(options({ stateFile: join(dir, KEY, 'x') }), {
      fetch,
      variables: { OPENROUTER_API_KEY: KEY },
      platform: 'linux',
    });
    await writeFile(join(dir, KEY), 'a file where a directory is expected');
    const error: unknown = await source.read(ctx).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain(KEY);
  });
});
