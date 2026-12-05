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
      variables: { XDG_CONFIG_HOME: join(home, 'cfg'), XDG_STATE_HOME: join(home, 'state') },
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

function claudeLine(id: string, at: string, input: number): string {
  return JSON.stringify({
    type: 'assistant',
    timestamp: at,
    message: {
      id,
      role: 'assistant',
      model: 'claude-opus-5-5',
      usage: { input_tokens: input, output_tokens: 10, cache_read_input_tokens: 100 },
    },
  });
}

async function writeClaudeLog(lines: readonly string[]): Promise<void> {
  const dir = join(home, '.claude', 'projects', 'synthetic-project');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'session.jsonl'), `${lines.join('\n')}\n`);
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
    await writeClaudeLog([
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
    expect((await stat(join(home, 'ledger', 'data', 'laptop', '2026-12.json.age'))).mode & 0o077).toBe(0);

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
    await writeClaudeLog([claudeLine('m1', '2026-12-02T10:00:00Z', 5)]);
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

  it('refuses a webhook file that other users can read and never prints the URL', async () => {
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
    expect(result.sent).toEqual([]);
    expect(calls.fetches).toEqual([]);
    expect(result.errors.join('\n')).not.toContain('secret-path');
    if (process.platform !== 'win32') expect(result.errors.join('\n')).toContain('chmod 600');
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

  it('migrates every unchanged plaintext month when encryption is enabled', async () => {
    const ctx = context(newCalls());
    const config = await setUp(ctx);
    await writeClaudeLog([
      claudeLine('old', '2026-11-01T10:00:00Z', 5),
      claudeLine('recent', '2026-12-02T10:00:00Z', 7),
    ]);
    const plain: Config = { ...config, encryption: { enabled: false } };
    await collect(plain, ctx);
    expect((await collect(plain, ctx)).changed).toEqual([]);
    const result = await collect(config, ctx);
    expect(result.changed).toEqual(['2026-11', '2026-12']);
    expect(await readdir(join(home, 'ledger', 'data', 'laptop'))).toEqual(['2026-11.json.age', '2026-12.json.age']);
    const dashboard = await loadDashboardInput({ ...config, encryption: { enabled: false } }, ctx);
    expect(dashboard.problems).toEqual([]);
    expect(dashboard.months).toHaveLength(2);
  });

  it('reencrypts unchanged months for new recipients while retaining the machine key', async () => {
    const ctx = context(newCalls());
    const config = await setUp(ctx);
    await writeClaudeLog([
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
        openrouter: { enabled: true, mode: 'credits', keyEnv: 'SYNTHETIC_OPENROUTER_KEY' },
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

  it('dashboard synchronization pulls all environments while unpublished collection skips sync', async () => {
    const calls = newCalls();
    const ctx = context(calls);
    const config = await setUp(ctx);
    const remote: Config = {
      ...config,
      storage: { type: 'rclone', path: config.storage.path, remote: 'synthetic:ledger' },
    };
    await loadDashboardInput(remote, ctx, { sync: true });
    expect(calls.commands).toEqual([
      {
        cmd: 'rclone',
        args: [
          'copy',
          '--update',
          '--exclude',
          '.tabane-*.tmp',
          '--',
          'synthetic:ledger/data',
          join(home, 'ledger', 'data'),
        ],
      },
    ]);
    calls.commands.length = 0;
    await collect(remote, ctx, { publish: false });
    expect(calls.commands).toEqual([]);
  });

  it.each(['desktop', 'webhook'])(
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
      const desktopContext: AppContext = {
        ...ctx,
        environment: { ...ctx.environment, platform: 'linux' },
        run: (cmd, args, options) => {
          calls.commands.push({ cmd, args });
          return failing && failingChannel === 'desktop'
            ? Promise.reject(new Error('synthetic desktop error'))
            : Promise.resolve({ stdout: String(Object.keys(options).length) });
        },
        fetch: (url, init) => {
          calls.fetches.push({ url, body: typeof init.body === 'string' ? init.body : '' });
          return Promise.resolve(
            new Response('synthetic', { status: failing && failingChannel === 'webhook' ? 503 : 200 }),
          );
        },
      };
      const notified: Config = { ...config, notify: { desktop: true, webhookUrlFile: webhookFile } };
      expect((await watchOnce(notified, desktopContext)).errors).toHaveLength(1);
      expect((await watchOnce(notified, desktopContext)).errors).toHaveLength(1);
      failing = false;
      expect((await watchOnce(notified, desktopContext)).errors).toEqual([]);
      expect(calls.commands).toHaveLength(failingChannel === 'desktop' ? 3 : 1);
      expect(calls.fetches).toHaveLength(failingChannel === 'webhook' ? 3 : 1);
      expect(calls.commands[0]?.args[0]).toBe('--');
      await watchOnce(notified, desktopContext);
      expect(calls.commands).toHaveLength(failingChannel === 'desktop' ? 3 : 1);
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
