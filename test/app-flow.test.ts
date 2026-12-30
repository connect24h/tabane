import type { Fetch } from '../src/core/http.ts';
// End-to-end flow through the app layer with a synthetic home directory: init, collect twice,
// read everything back with the dashboard key, and alert once at the warning threshold.

import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { collect } from '../src/app/collect.ts';
import type { AppContext } from '../src/app/context.ts';
import { loadDashboardInput } from '../src/app/dashboard-data.ts';
import { saveClaudeStatus } from '../src/app/hook.ts';
import { initMachine } from '../src/app/init.ts';
import { localStatus } from '../src/app/status.ts';
import { watchOnce } from '../src/app/watch.ts';
import { configPath } from '../src/config/paths.ts';
import { loadConfig } from '../src/config/load.ts';
import type { Config } from '../src/config/schema.ts';
import { decrypt, generateKeyPair } from '../src/crypto/age.ts';
import { claudeLine, writeClaudeLog } from './flow-test-fixtures.ts';

const NOW = new Date('2026-12-03T12:00:00Z');
let home: string;

interface FakeCalls {
  readonly fetches: { url: string; body: string }[];
  readonly commands: { cmd: string; args: readonly string[] }[];
}

function context(calls: FakeCalls, now = NOW): AppContext {
  const fetch: Fetch = (url, init) => {
    calls.fetches.push({ url, body: typeof init.body === 'string' ? init.body : '' });
    return Promise.resolve(new Response('ok', { status: 200 }));
  };
  return {
    environment: {
      platform: process.platform,
      homeDir: home,
      variables: { TABANE_CONFIG_DIR: join(home, 'cfg', 'tabane'), TABANE_STATE_DIR: join(home, 'state', 'tabane') },
    },
    localTimeZone: 'Asia/Tokyo',
    now: () => now,
    fetch,
    run: (cmd, args) => {
      calls.commands.push({ cmd, args });
      return Promise.resolve({ stdout: '' });
    },
  };
}

const newCalls = (): FakeCalls => ({ fetches: [], commands: [] });

async function saveLimit(usedPercent: number, reset: string | null, ctx: AppContext): Promise<void> {
  const snapshot = {
    rate_limits: {
      seven_day: {
        used_percentage: usedPercent,
        ...(reset === null ? {} : { resets_at: Date.parse(reset) / 1000 }),
      },
    },
  };
  expect(await saveClaudeStatus(JSON.stringify(snapshot), ctx)).toBe(true);
}

async function setUp(ctx: AppContext): Promise<Config> {
  await initMachine(
    { env: 'laptop', storage: { type: 'folder', path: join(home, 'ledger') }, timeZone: 'Asia/Tokyo' },
    ctx,
  );
  const config = await loadConfig(configPath(ctx.environment), {
    platform: process.platform,
    homeDir: home,
    localTimeZone: 'Asia/Tokyo',
  });
  // Only the Claude source has synthetic logs; the other built-in readers find nothing.
  return config;
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'tabane-flow-'));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('app flow', () => {
  it('collects, encrypts, recounts without changes, and reads back with the dashboard key', async () => {
    const ctx = context(newCalls());
    const config = await setUp(ctx);
    await writeClaudeLog(home, [
      claudeLine('m1', '2026-12-02T10:00:00Z', 5),
      claudeLine('m1', '2026-12-02T10:00:01Z', 7), // same message: last line wins
      claudeLine('m2', '2026-12-03T01:00:00Z', 3),
    ]);

    const first = await collect(config, ctx);
    expect(first.failures).toEqual([]);
    expect(first.changed).toEqual(['2026-12']);
    const files = await readdir(join(home, 'ledger', 'data', 'laptop'));
    expect(files).toEqual(['2026-12.json.age']);
    const raw = await readFile(join(home, 'ledger', 'data', 'laptop', '2026-12.json.age'));
    expect(raw.includes('claude-opus-5-5')).toBe(false); // encrypted on disk
    if (process.platform !== 'win32') {
      expect((await stat(join(home, 'ledger', 'data', 'laptop', '2026-12.json.age'))).mode & 0o077).toBe(0);
    }

    const second = await collect(config, context(newCalls(), new Date('2026-12-03T13:00:00Z')));
    expect(second.changed).toEqual([]);

    const dashboard = await loadDashboardInput({ ...config, encryption: { enabled: false } }, ctx);
    expect(dashboard.problems).toEqual([]);
    const month = dashboard.months.find((m) => m.env === 'laptop');
    expect(month?.lastCollectedAt).toBe(NOW.toISOString());
    expect(month?.days['2026-12-02']?.claude?.['claude-opus-5-5']).toMatchObject({ input: 7, events: 1 });
    expect(month?.days['2026-12-03']?.claude?.['claude-opus-5-5']).toMatchObject({ input: 3, events: 1 });
  });

  it('preview computes without writing anything', async () => {
    const ctx = context(newCalls());
    const config = await setUp(ctx);
    await writeClaudeLog(home, [claudeLine('m1', '2026-12-02T10:00:00Z', 5)]);
    const result = await collect(config, ctx, { write: false });
    expect(result.changed).toEqual(['2026-12']);
    await expect(readdir(join(home, 'ledger', 'data', 'laptop'))).rejects.toThrow();
  });

  it('keeps only rate-limit numbers from the status line and warns once per window cycle', async () => {
    const calls = newCalls();
    const ctx = context(calls);
    const config = await setUp(ctx);
    const webhookFile = join(home, 'cfg', 'tabane', 'webhook');
    await writeFile(webhookFile, 'https://hooks.example.invalid/synthetic\n', { mode: 0o600 });
    const withNotify: Config = { ...config, notify: { desktop: false, webhookUrlFile: webhookFile } };

    const stdin = JSON.stringify({
      session_id: 'synthetic-session',
      workspace: { current_dir: '/synthetic/project' },
      rate_limits: { five_hour: { used_percentage: 93, resets_at: Math.floor(NOW.getTime() / 1000) + 3600 } },
    });
    expect(await saveClaudeStatus(stdin, ctx)).toBe(true);
    const snapshot = await readFile(join(home, 'state', 'tabane', 'claude-status.json'), 'utf-8');
    expect(snapshot).not.toContain('synthetic-session');
    expect(snapshot).not.toContain('/synthetic/project');

    const status = await localStatus(withNotify, ctx);
    expect(status.warning).toBe(true);
    expect(status.windows).toContainEqual(
      expect.objectContaining({ source: 'claude', window: '5h', level: 'warning' }),
    );

    const first = await watchOnce(withNotify, ctx);
    expect(first.sent).toHaveLength(1);
    expect(calls.fetches).toHaveLength(1);
    expect(calls.fetches[0]?.body).toContain('93%');

    const again = await watchOnce(withNotify, ctx);
    expect(again.sent).toEqual([]);
    expect(calls.fetches).toHaveLength(1);

    await saveClaudeStatus(
      JSON.stringify({
        rate_limits: { five_hour: { used_percentage: 94, resets_at: Math.floor(NOW.getTime() / 1000) + 7200 } },
      }),
      ctx,
    );
    expect((await watchOnce(withNotify, ctx)).sent).toHaveLength(1);
    expect(calls.fetches).toHaveLength(2);
    expect((await watchOnce(withNotify, ctx)).sent).toEqual([]);
  });

  it('checks webhook file permissions only on POSIX and never prints the URL', async () => {
    const calls = newCalls();
    const ctx = context(calls);
    const config = await setUp(ctx);
    const webhookFile = join(home, 'cfg', 'tabane', 'webhook');
    await writeFile(webhookFile, 'https://hooks.example.invalid/secret-path\n', { mode: 0o644 });
    await saveClaudeStatus(
      JSON.stringify({
        rate_limits: { five_hour: { used_percentage: 95, resets_at: Math.floor(NOW.getTime() / 1000) + 600 } },
      }),
      ctx,
    );
    const result = await watchOnce({ ...config, notify: { desktop: false, webhookUrlFile: webhookFile } }, ctx);
    expect(result.errors.join('\n')).not.toContain('secret-path');
    if (process.platform === 'win32') {
      expect(result.errors).toEqual([]);
      expect(result.sent).toHaveLength(1);
      expect(calls.fetches).toHaveLength(1);
    } else {
      expect(result.sent).toEqual([]);
      expect(calls.fetches).toEqual([]);
      expect(result.errors.join('\n')).toContain('chmod 600');
    }
  });

  it('delivers caution and critical once each, then alerts again after a reset', async () => {
    const calls = newCalls();
    const ctx = context(calls);
    const config = await setUp(ctx);
    const webhookUrlFile = join(home, 'webhook');
    await writeFile(webhookUrlFile, 'https://hooks.example.invalid/synthetic', { mode: 0o600 });
    const notified = { ...config, notify: { desktop: false, webhookUrlFile } };
    const reset = '2026-12-06T16:02:00Z';

    await saveLimit(70, reset, ctx);
    expect((await watchOnce(notified, ctx)).sent).toEqual([
      'tabane: claude weekly window 70% (caution, resets 2026-12-07 01:02, in 3 d 4 h)',
    ]);
    expect((await watchOnce(notified, ctx)).sent).toEqual([]);
    await saveLimit(71, '2026-12-06T16:03:00Z', ctx);
    expect((await watchOnce(notified, ctx)).sent).toEqual([]);
    await saveLimit(90, '2026-12-06T16:03:00Z', ctx);
    expect((await watchOnce(notified, ctx)).sent[0]).toContain('90% (critical,');
    expect((await watchOnce(notified, ctx)).sent).toEqual([]);
    const next = context(calls, new Date('2026-12-06T16:03:00Z'));
    expect((await watchOnce(notified, next)).sent).toEqual([]);
    await saveLimit(70, '2026-12-13T16:00:00Z', next);
    expect((await watchOnce(notified, next)).sent[0]).toContain('70% (caution,');
    expect(calls.fetches).toHaveLength(3);
  });

  it('only alerts at the critical threshold when caution is disabled', async () => {
    const ctx = context(newCalls());
    const config = await setUp(ctx);
    const webhookUrlFile = join(home, 'webhook');
    await writeFile(webhookUrlFile, 'https://hooks.example.invalid/synthetic', { mode: 0o600 });
    const notified = {
      ...config,
      goals: { ...config.goals, cautionPercent: null, warnPercent: 60 },
      notify: { desktop: false, webhookUrlFile },
    };
    const reset = '2026-12-06T16:02:00Z';

    await saveLimit(59, reset, ctx);
    expect((await watchOnce(notified, ctx)).warnings).toEqual([]);
    await saveLimit(60, reset, ctx);
    expect((await watchOnce(notified, ctx)).sent[0]).toContain('60% (critical,');
  });

  it('migrates a live legacy reset as both notification levels in Japanese', async () => {
    const calls = newCalls();
    const ctx = context(calls);
    const config = await setUp(ctx);
    const webhookUrlFile = join(home, 'webhook');
    await writeFile(webhookUrlFile, 'https://hooks.example.invalid/synthetic', { mode: 0o600 });
    const notified: Config = {
      ...config,
      dashboard: { ...config.dashboard, lang: 'ja' },
      notify: { desktop: false, webhookUrlFile },
    };
    const reset = '2026-12-06T16:00:00.000Z';
    await saveLimit(95, reset, ctx);
    const statePath = join(home, 'state', 'tabane', 'watch-state.json');
    await writeFile(statePath, JSON.stringify({ notified: [`webhook|claude|7d|${reset}`] }), { mode: 0o600 });
    expect((await watchOnce(notified, ctx)).sent).toEqual([]);
    await saveLimit(72, reset, ctx);
    expect((await watchOnce(notified, ctx)).sent).toEqual([]);
    expect(calls.fetches).toHaveLength(0);
    await saveLimit(72, '2026-12-13T16:00:00Z', ctx);
    expect((await watchOnce(notified, ctx)).sent[0]).toContain('72%（注意、');
    await saveLimit(95, '2026-12-13T16:00:00Z', ctx);
    expect((await watchOnce(notified, ctx)).sent[0]).toContain('95%（警告、');
  });

  it.each([
    ['en', 'tabane: machine-b has not collected for 31 h (last 12/4 09:00)'],
    ['ja', 'tabane: machine-b が31時間 collect していません（最終 12/4 09:00）'],
  ] as const)('notifies once per stopped-machine episode in %s in ledger mode', async (lang, message) => {
    const calls = newCalls();
    const ctx = context(calls, new Date('2026-12-05T07:00:00Z'));
    const config = await setUp(ctx);
    const webhookUrlFile = join(home, 'webhook');
    await writeFile(webhookUrlFile, 'https://hooks.example.invalid/synthetic', { mode: 0o600 });
    const notified: Config = {
      ...config,
      encryption: { enabled: false },
      dashboard: { ...config.dashboard, lang },
      notify: { desktop: false, webhookUrlFile },
    };
    const dir = join(config.storage.path, 'data', 'machine-b');
    await mkdir(dir, { recursive: true });
    const collectAt = (lastCollectedAt: string) =>
      writeFile(
        join(dir, '2026-12.json'),
        JSON.stringify({
          version: 1,
          env: 'machine-b',
          month: '2026-12',
          lastCollectedAt,
          updatedAt: '2026-12-04T00:00:00Z',
          days: {},
          limits: {},
        }),
      );
    await collectAt('2026-12-04T00:00:00Z');
    expect((await watchOnce(notified, ctx)).sent).toEqual([]);
    expect((await watchOnce(notified, ctx, { ledger: true })).sent).toEqual([message]);
    expect((await watchOnce(notified, ctx, { ledger: true })).sent).toEqual([]);
    expect(calls.fetches[0]?.body).toBe(
      JSON.stringify({ text: message, content: message, allowed_mentions: { parse: [] } }),
    );
    expect(await readFile(join(home, 'state', 'tabane', 'watch-state.json'), 'utf8')).toContain(
      'webhook|stopped|machine-b|2026-12-04T00:00:00Z',
    );

    await collectAt('2026-12-05T06:00:00Z');
    expect((await watchOnce(notified, ctx, { ledger: true })).sent).toEqual([]);
    const later = context(calls, new Date('2026-12-08T07:00:00Z'));
    expect((await watchOnce(notified, later, { ledger: true })).sent).toHaveLength(1);
    expect((await watchOnce(notified, later, { ledger: true })).sent).toEqual([]);
    expect(calls.fetches).toHaveLength(2);
    const state = await readFile(join(home, 'state', 'tabane', 'watch-state.json'), 'utf8');
    expect(state).toContain('webhook|stopped|machine-b|2026-12-05T06:00:00Z');
  });

  it('keeps a stopped notification when an older healthy observation finishes after it', async () => {
    const calls = newCalls();
    const newer = context(calls, new Date('2026-12-05T07:00:00Z'));
    const config = await setUp(newer);
    const webhookUrlFile = join(home, 'webhook');
    await writeFile(webhookUrlFile, 'https://hooks.example.invalid/synthetic', { mode: 0o600 });
    const notified: Config = { ...config, encryption: { enabled: false }, notify: { desktop: false, webhookUrlFile } };
    const dir = join(config.storage.path, 'data', 'machine-b');
    await mkdir(dir, { recursive: true });
    const collectAt = (lastCollectedAt: string) =>
      writeFile(
        join(dir, '2026-12.json'),
        JSON.stringify({
          version: 1,
          env: 'machine-b',
          month: '2026-12',
          lastCollectedAt,
          updatedAt: '2026-12-04T00:00:00Z',
          days: {},
          limits: {},
        }),
      );
    const statePath = join(home, 'state', 'tabane', 'watch-state.json');
    const key = 'webhook|stopped|machine-b|2026-12-04T00:00:00Z';
    await collectAt('2026-12-04T00:00:00Z');
    expect((await watchOnce(notified, newer, { ledger: true })).sent).toHaveLength(1);

    // An observation that started before the machine went stale completes late: it saw a healthy machine.
    const older = context(calls, new Date('2026-12-04T01:00:00Z'));
    expect((await watchOnce(notified, older, { ledger: true })).sent).toEqual([]);
    expect(await readFile(statePath, 'utf8')).toContain(key);
    expect(
      (await watchOnce(notified, context(calls, new Date('2026-12-05T07:15:00Z')), { ledger: true })).sent,
    ).toEqual([]);
    expect(calls.fetches).toHaveLength(1);

    // A newer healthy observation clears the episode, so the next stop is announced again.
    await collectAt('2026-12-05T08:00:00Z');
    expect(
      (await watchOnce(notified, context(calls, new Date('2026-12-05T08:30:00Z')), { ledger: true })).sent,
    ).toEqual([]);
    expect(await readFile(statePath, 'utf8')).not.toContain(key);
    expect(
      (await watchOnce(notified, context(calls, new Date('2026-12-08T09:00:00Z')), { ledger: true })).sent,
    ).toHaveLength(1);
    expect(calls.fetches).toHaveLength(2);
  });

  it.each([
    {
      kind: 'timed',
      // The earlier cycle resets at 06:55Z, between the two checks.
      before: { resetsAt: '2026-12-05T06:55:00Z', observedAt: '2026-12-05T06:40:00Z' },
      after: { resetsAt: '2026-12-05T12:00:00Z', observedAt: '2026-12-05T06:58:00Z' },
      key: 'webhook|critical|claude|5h|2026-12-05T12:00:00.000Z',
    },
    {
      kind: 'untimed',
      // Midnight in Asia/Tokyo is 15:00Z, between the two checks.
      before: { resetsAt: null, observedAt: '2026-12-05T14:40:00Z' },
      after: { resetsAt: null, observedAt: '2026-12-05T15:02:00Z' },
      key: 'webhook|critical|claude|5h|2026-12-06@machine-b',
    },
  ])('keeps a $kind window notification when an older ledger check finishes after it', async (cycle) => {
    const { before, after, key } = cycle;
    const at = (observedAt: string, minutes: number) => new Date(Date.parse(observedAt) + minutes * 60_000);
    const calls = newCalls();
    const newer = context(calls, at(after.observedAt, 3));
    const config = await setUp(newer);
    const webhookUrlFile = join(home, 'webhook');
    await writeFile(webhookUrlFile, 'https://hooks.example.invalid/synthetic', { mode: 0o600 });
    const notified: Config = { ...config, encryption: { enabled: false }, notify: { desktop: false, webhookUrlFile } };
    const dir = join(config.storage.path, 'data', 'machine-b');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, '2026-12.json'),
      JSON.stringify({
        version: 1,
        env: 'machine-b',
        month: '2026-12',
        lastCollectedAt: after.observedAt,
        updatedAt: after.observedAt,
        days: {},
        limits: {
          '2026-12-05': { claude: [{ name: '5h', usedPercent: 10, ...before }] },
          '2026-12-06': { claude: [{ name: '5h', usedPercent: 93, ...after }] },
        },
      }),
    );
    const statePath = join(home, 'state', 'tabane', 'watch-state.json');
    expect((await watchOnce(notified, newer, { ledger: true })).sent).toHaveLength(1);
    expect(await readFile(statePath, 'utf8')).toContain(key);

    // A check that started before the alerting reading existed completes late: it saw only the quiet window.
    const older = context(calls, at(before.observedAt, 5));
    expect((await watchOnce(notified, older, { ledger: true })).sent).toEqual([]);
    expect(await readFile(statePath, 'utf8')).toContain(key);
    expect((await watchOnce(notified, context(calls, at(after.observedAt, 18)), { ledger: true })).sent).toEqual([]);
    expect(calls.fetches).toHaveLength(1);
  });

  it.each(['file', 'env'])('sends a Slack bot notification using a token from %s', async (credential) => {
    const token = 'synthetic-token';
    const fetch: Fetch = (url, init) => {
      expect(url).toBe('https://slack.com/api/chat.postMessage');
      expect(init.method).toBe('POST');
      expect(init.redirect).toBe('error');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(init.headers).get('authorization') === `Bearer ${token}`).toBe(true);
      expect(init.body).toBe(
        JSON.stringify({ channel: '#alerts', text: 'tabane: claude weekly window 72% (caution)' }),
      );
      return Promise.resolve(Response.json({ ok: true, channel: 'C0123ABCD' }));
    };
    const base = context(newCalls());
    const ctx = {
      ...base,
      fetch,
      environment: { ...base.environment, variables: { ...base.environment.variables, BOT_TOKEN: token } },
    };
    const config = await setUp(ctx);
    await saveLimit(72, null, ctx);
    const botTokenFile = join(home, 'slack-token');
    await writeFile(botTokenFile, `${token}\n`, { mode: 0o600 });
    const slack = { channel: '#alerts', ...(credential === 'file' ? { botTokenFile } : { botTokenEnv: 'BOT_TOKEN' }) };
    const notified = { ...config, notify: { desktop: false, slack } };
    expect(await watchOnce(notified, ctx)).toMatchObject({
      sent: ['tabane: claude weekly window 72% (caution)'],
      errors: [],
    });
    expect((await watchOnce(notified, ctx)).sent).toEqual([]);
  });

  it.each([
    [200, 'channel_not_found', 'slack: channel_not_found'],
    [200, 'synthetic_token', 'slack: invalid_response'],
    [500, null, 'slack: HTTP 500'],
  ])('reports Slack status %i and error %s safely', async (status, error, expected) => {
    const token = 'synthetic_token';
    const ctx: AppContext = {
      ...context(newCalls()),
      fetch: () =>
        Promise.resolve(
          error === null
            ? new Response(token, { status })
            : Response.json({ ok: false, error, detail: token }, { status }),
        ),
    };
    const config = await setUp(ctx);
    await saveLimit(95, null, ctx);
    const botTokenFile = join(home, 'slack-token');
    await writeFile(botTokenFile, token, { mode: 0o600 });
    const result = await watchOnce(
      { ...config, notify: { desktop: false, slack: { botTokenFile, channel: '#alerts' } } },
      ctx,
    );
    expect(result.sent).toEqual([]);
    expect(result.errors).toEqual([expected]);
    expect(result.errors.join(' ').includes(token)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('refuses a Slack token file readable by other users', async () => {
    const calls = newCalls();
    const ctx = context(calls);
    const config = await setUp(ctx);
    await saveLimit(95, null, ctx);
    const botTokenFile = join(home, 'slack-token');
    await writeFile(botTokenFile, 'synthetic-token', { mode: 0o644 });
    const result = await watchOnce(
      { ...config, notify: { desktop: false, slack: { botTokenFile, channel: '#alerts' } } },
      ctx,
    );
    expect(result.sent).toEqual([]);
    expect(result.errors).toEqual(['slack: token file must have mode 600']);
    expect(calls.fetches).toEqual([]);
  });

  it('never overwrites an existing key or config', async () => {
    const ctx = context(newCalls());
    await setUp(ctx);
    await expect(
      initMachine(
        { env: 'laptop', storage: { type: 'folder', path: join(home, 'ledger') }, timeZone: 'Asia/Tokyo' },
        ctx,
      ),
    ).rejects.toThrow(/already exists/);
  });

  it('refuses an existing config before creating either key', async () => {
    const ctx = context(newCalls());
    const path = configPath(ctx.environment);
    await mkdir(join(home, 'cfg', 'tabane'), { recursive: true });
    await writeFile(path, '{}');
    await expect(
      initMachine(
        { env: 'laptop', storage: { type: 'folder', path: join(home, 'ledger') }, timeZone: 'Asia/Tokyo' },
        ctx,
      ),
    ).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    expect(await readdir(join(home, 'cfg', 'tabane'))).toEqual(['config.json']);
    expect(await readFile(path, 'utf8')).toBe('{}');
  });

  it('creates a missing folder storage directory with mode 700 when its parent exists', async () => {
    const ctx = context(newCalls());
    const result = await initMachine(
      { env: 'laptop', storage: { type: 'folder', path: join(home, 'ledger') }, timeZone: 'Asia/Tokyo' },
      ctx,
    );
    expect(result.storageDirectory).toBe('created');
    const info = await stat(join(home, 'ledger'));
    expect(info.isDirectory()).toBe(true);
    if (process.platform !== 'win32') expect(info.mode & 0o777).toBe(0o700);
  });

  it('leaves an existing storage directory and its mode unchanged', async () => {
    const ctx = context(newCalls());
    await mkdir(join(home, 'ledger'), { mode: 0o755 });
    const before = (await stat(join(home, 'ledger'))).mode;
    const result = await initMachine(
      { env: 'laptop', storage: { type: 'folder', path: join(home, 'ledger') }, timeZone: 'Asia/Tokyo' },
      ctx,
    );
    expect(result.storageDirectory).toBeUndefined();
    expect((await stat(join(home, 'ledger'))).mode).toBe(before);
  });

  it('does not create the parent of a synced folder that is not present yet', async () => {
    const ctx = context(newCalls());
    const result = await initMachine(
      { env: 'laptop', storage: { type: 'folder', path: join(home, 'Drive', 'tabane') }, timeZone: 'Asia/Tokyo' },
      ctx,
    );
    expect(result.storageDirectory).toBe('missing');
    await expect(stat(join(home, 'Drive'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(configPath(ctx.environment))).resolves.toBeDefined();
  });

  it('creates the local rclone staging directory with its parents', async () => {
    const ctx = context(newCalls());
    const staging = join(home, 'state', 'tabane', 'staging');
    const result = await initMachine(
      { env: 'laptop', storage: { type: 'rclone', path: staging, remote: 'dash:tabane' }, timeZone: 'Asia/Tokyo' },
      ctx,
    );
    expect(result.storageDirectory).toBe('created');
    const info = await stat(staging);
    expect(info.isDirectory()).toBe(true);
    if (process.platform !== 'win32') expect(info.mode & 0o777).toBe(0o700);
  });

  it('leaves git storage to the clone step', async () => {
    const ctx = context(newCalls());
    const result = await initMachine(
      { env: 'laptop', storage: { type: 'git', path: join(home, 'ledger') }, timeZone: 'Asia/Tokyo' },
      ctx,
    );
    expect(result.storageDirectory).toBeUndefined();
    await expect(stat(join(home, 'ledger'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects an invalid time zone without creating keys or config', async () => {
    const ctx = context(newCalls());
    await expect(
      initMachine(
        { env: 'laptop', storage: { type: 'folder', path: join(home, 'ledger') }, timeZone: 'Invalid/Zone' },
        ctx,
      ),
    ).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
    await expect(readdir(join(home, 'cfg', 'tabane'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('migrates every unchanged plaintext month when explicitly enabled', async () => {
    const ctx = context(newCalls());
    const config = await setUp(ctx);
    await writeClaudeLog(home, [
      claudeLine('old', '2026-11-01T10:00:00Z', 5),
      claudeLine('recent', '2026-12-02T10:00:00Z', 7),
    ]);
    const plain: Config = { ...config, encryption: { enabled: false } };
    await collect(plain, ctx);
    expect((await collect(plain, ctx)).changed).toEqual([]);
    if (!config.encryption.enabled) throw new Error('Expected encryption');
    const migration: Config = { ...config, encryption: { ...config.encryption, allowPlaintextMigration: true } };
    const result = await collect(migration, ctx);
    expect(result.changed).toEqual(['2026-11', '2026-12']);
    expect(await readdir(join(home, 'ledger', 'data', 'laptop'))).toEqual(['2026-11.json.age', '2026-12.json.age']);
    const dashboard = await loadDashboardInput({ ...config, encryption: { enabled: false } }, ctx);
    expect(dashboard.problems).toEqual([]);
    expect(dashboard.months).toHaveLength(2);
  });

  it('reencrypts unchanged months for new recipients while retaining the machine key', async () => {
    const ctx = context(newCalls());
    const config = await setUp(ctx);
    await writeClaudeLog(home, [
      claudeLine('old', '2026-11-01T10:00:00Z', 5),
      claudeLine('recent', '2026-12-02T10:00:00Z', 7),
    ]);
    await collect(config, ctx);
    if (!config.encryption.enabled) throw new Error('Expected encryption');
    const replacement = await generateKeyPair();
    const rotated: Config = { ...config, encryption: { ...config.encryption, recipients: [replacement.recipient] } };
    expect((await collect(rotated, ctx)).changed).toEqual([]);
    const preview = await collect(rotated, ctx, { reencrypt: true, write: false });
    expect(preview.changed).toEqual(['2026-11', '2026-12']);
    expect(preview.written).toEqual([]);
    const result = await collect(rotated, ctx, { reencrypt: true });
    expect(result.changed).toEqual(['2026-11', '2026-12']);
    for (const month of result.changed) {
      const bytes = await readFile(join(home, 'ledger', 'data', 'laptop', `${month}.json.age`));
      expect(await decrypt(bytes, [replacement.identity])).toContain(`"month": "${month}"`);
    }
    expect((await collect(rotated, ctx)).changed).toEqual([]);
  });

  it('reports an invalid plugin observation time and keeps valid status windows', async () => {
    const ctx = context(newCalls());
    const config = await setUp(ctx);
    const plugin = join(home, 'synthetic-plugin.mjs');
    await writeFile(
      plugin,
      `export default {
        id: 'synthetic',
        read: () => ({
          events: [],
          limits: { observedAt: 'invalid', windows: [{ name: '5h', usedPercent: 95 }] },
        }),
      };`,
      { mode: 0o600 },
    );
    await saveLimit(95, '2026-12-04T00:00:00Z', ctx);

    const status = await localStatus({ ...config, plugins: [plugin] }, ctx);

    expect(status.failures).toEqual([
      expect.stringContaining('plugin synthetic returned invalid data: limits.observedAt'),
    ]);
    expect(status.windows).toEqual([expect.objectContaining({ source: 'claude', usedPercent: 95 })]);
  });

  it('status includes a recent Codex limit but never reads OpenRouter credits', async () => {
    const calls = newCalls();
    const ctx = context(calls);
    const config = await setUp(ctx);
    const sessions = join(home, '.codex', 'sessions');
    await mkdir(sessions, { recursive: true });
    const file = join(sessions, 'rollout-synthetic.jsonl');
    await writeFile(
      file,
      JSON.stringify({
        timestamp: '2026-12-03T11:30:00Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          rate_limits: {
            primary: { used_percent: 95, window_minutes: 300, resets_at: Math.floor(NOW.getTime() / 1000) + 3600 },
          },
        },
      }),
    );
    const modified = new Date('2026-12-03T11:30:00Z');
    await utimes(file, modified, modified);
    const withNetwork: Config = {
      ...config,
      sources: {
        ...config.sources,
        openrouter: { enabled: true, mode: 'credits', activityDay: 'utc-noon', keyEnv: 'SYNTHETIC_OPENROUTER_KEY' },
      },
    };
    const networkContext: AppContext = {
      ...ctx,
      environment: {
        ...ctx.environment,
        variables: { ...ctx.environment.variables, SYNTHETIC_OPENROUTER_KEY: 'synthetic' },
      },
    };
    const status = await localStatus(withNetwork, networkContext);
    expect(status.windows).toContainEqual(
      expect.objectContaining({ source: 'codex', window: '5h', usedPercent: 95, level: 'warning' }),
    );
    expect(status.failures).toEqual([]);
    expect(calls.fetches).toEqual([]);
    await expect(stat(join(home, 'state', 'tabane', 'openrouter-credits.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('dashboard synchronization pulls months and work snapshots while unpublished collection skips sync', async () => {
    const calls = newCalls();
    const ctx = context(calls);
    const config = await setUp(ctx);
    const remote: Config = {
      ...config,
      storage: { type: 'rclone', path: config.storage.path, remote: 'synthetic:ledger' },
    };
    await loadDashboardInput(remote, ctx, { sync: true });
    expect(calls.commands.slice(0, 1)).toEqual([
      {
        cmd: 'rclone',
        args: [
          'copy',
          '--update',
          '--filter',
          '- /constructor/**',
          '--filter',
          '- /prototype/**',
          '--filter',
          String.raw`+ /{{[a-z0-9][a-z0-9-]{0,31}}}/{{\d{4}-(?:0[1-9]|1[0-2])\.json(?:\.age)?}}`,
          '--filter',
          '- **',
          '--',
          'synthetic:ledger/data',
          join(home, 'ledger', 'data'),
        ],
      },
    ]);
    expect(calls.commands.slice(1).map(({ cmd, args }) => [cmd, ...args.slice(-2)])).toEqual([
      ['rclone', 'synthetic:ledger/work', join(home, 'ledger', 'work')],
    ]);
    calls.commands.length = 0;
    await collect(remote, ctx, { publish: false });
    expect(calls.commands).toEqual([]);
  });

  // Windows has no desktop notifier. Keep exercising command and webhook retries there with herdr.
  const commandChannel = process.platform === 'linux' || process.platform === 'darwin' ? 'desktop' : 'herdr';
  it.each([commandChannel, 'webhook'])(
    'retries a failing %s channel without resending the successful channel',
    async (failingChannel) => {
      const calls = newCalls();
      const ctx = context(calls);
      const config = await setUp(ctx);
      const webhookFile = join(home, 'cfg', 'tabane', 'webhook');
      await writeFile(webhookFile, 'https://hooks.example.invalid/synthetic', { mode: 0o600 });
      await saveClaudeStatus(
        JSON.stringify({
          rate_limits: { five_hour: { used_percentage: 95, resets_at: Math.floor(NOW.getTime() / 1000) + 3600 } },
        }),
        ctx,
      );
      let failing = true;
      const notificationContext: AppContext = {
        ...ctx,
        run: (cmd, args, options) => {
          calls.commands.push({ cmd, args });
          return failing && failingChannel === commandChannel
            ? Promise.reject(new Error('synthetic command error'))
            : Promise.resolve({ stdout: String(Object.keys(options).length) });
        },
        fetch: (url, init) => {
          calls.fetches.push({ url, body: typeof init.body === 'string' ? init.body : '' });
          return Promise.resolve(
            new Response('synthetic', { status: failing && failingChannel === 'webhook' ? 503 : 200 }),
          );
        },
      };
      const notify = { desktop: commandChannel === 'desktop', webhookUrlFile: webhookFile };
      const notified: Config = { ...config, notify: commandChannel === 'herdr' ? { ...notify, herdr: true } : notify };
      expect((await watchOnce(notified, notificationContext)).errors).toHaveLength(1);
      expect((await watchOnce(notified, notificationContext)).errors).toHaveLength(1);
      failing = false;
      expect((await watchOnce(notified, notificationContext)).errors).toEqual([]);
      expect(calls.commands).toHaveLength(failingChannel === commandChannel ? 3 : 1);
      expect(calls.fetches).toHaveLength(failingChannel === 'webhook' ? 3 : 1);
      expect(calls.commands[0]?.args[0]).toBe(
        commandChannel === 'herdr' ? 'notification' : process.platform === 'darwin' ? '-e' : '--',
      );
      await watchOnce(notified, notificationContext);
      expect(calls.commands).toHaveLength(failingChannel === commandChannel ? 3 : 1);
      expect(calls.fetches).toHaveLength(failingChannel === 'webhook' ? 3 : 1);
    },
  );

  it('invalid webhook URLs produce safe errors and do not suppress a later valid delivery', async () => {
    const calls = newCalls();
    const ctx = context(calls);
    const config = await setUp(ctx);
    const webhookFile = join(home, 'cfg', 'tabane', 'webhook');
    await writeFile(webhookFile, 'https://:invalid-synthetic-secret', { mode: 0o600 });
    await saveClaudeStatus(JSON.stringify({ rate_limits: { five_hour: { used_percentage: 95 } } }), ctx);
    const notified: Config = { ...config, notify: { desktop: false, webhookUrlFile: webhookFile } };
    const result = await watchOnce(notified, ctx);
    expect(result.sent).toEqual([]);
    expect(result.errors.join(' ')).toContain('Invalid webhook URL');
    expect(result.errors.join(' ')).not.toContain('invalid-synthetic-secret');
    expect(calls.fetches).toEqual([]);
    await writeFile(webhookFile, 'https://hooks.example.invalid/synthetic', { mode: 0o600 });
    expect((await watchOnce(notified, ctx)).sent).toHaveLength(1);
  });

  it('alerts once per observation day when a window has no reset time', async () => {
    const calls = newCalls();
    const ctx = context(calls);
    const config = await setUp(ctx);
    const webhookFile = join(home, 'cfg', 'tabane', 'webhook');
    await writeFile(webhookFile, 'https://hooks.example.invalid/synthetic', { mode: 0o600 });
    const notified: Config = { ...config, notify: { desktop: false, webhookUrlFile: webhookFile } };
    const snapshot = JSON.stringify({ rate_limits: { five_hour: { used_percentage: 95 } } });
    await saveClaudeStatus(snapshot, ctx);
    expect((await watchOnce(notified, ctx)).sent).toHaveLength(1);
    expect((await watchOnce(notified, ctx)).sent).toEqual([]);
    const tomorrow = context(calls, new Date('2026-12-04T12:00:00Z'));
    await saveClaudeStatus(snapshot, tomorrow);
    expect((await watchOnce(notified, tomorrow)).sent).toHaveLength(1);
    expect((await watchOnce(notified, tomorrow)).sent).toEqual([]);
    expect(calls.fetches).toHaveLength(2);
  });
});
