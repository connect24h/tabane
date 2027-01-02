import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appConfigPath, loadAppConfig } from '../app/config.ts';
import type { AppContext } from '../app/context.ts';
import { loadDashboardInput } from '../app/dashboard-data.ts';
import { loadConfig } from '../config/load.ts';
import { configDir, stateDir } from '../config/paths.ts';
import { TabaneError } from '../core/errors.ts';
import { encrypt } from '../crypto/age.ts';
import * as fileIO from '../io/files.ts';
import type { CliIO } from './io.ts';
import { main } from './main.ts';

vi.mock('node:timers/promises', { spy: true });

let home: string;
let ctx: AppContext;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'tabane-cli-'));
  ctx = {
    environment: { platform: process.platform, homeDir: home, variables: {} },
    localTimeZone: 'UTC',
    now: () => new Date('2026-12-03T12:00:00Z'),
    fetch: () => Promise.reject(new Error('Unexpected network request')),
    run: () => Promise.reject(new Error('Unexpected command')),
  };
});

afterEach(async () => {
  vi.mocked(sleep).mockReset();
  await rm(home, { recursive: true, force: true });
});

async function invoke(args: readonly string[], stdin = '', signal?: AbortSignal, prompt?: CliIO['prompt']) {
  let stdout = '';
  let stderr = '';
  let exitCode = -1;
  const code = await main(args, {
    context: ctx,
    stdout: {
      write: (text: string) => {
        stdout += text;
      },
    },
    stderr: {
      write: (text: string) => {
        stderr += text;
      },
    },
    stdin: Readable.from([stdin]),
    exitCode: (value: number) => {
      exitCode = value;
    },
    ...(signal === undefined ? {} : { signal }),
    ...(prompt === undefined ? {} : { prompt }),
  });
  expect(exitCode).toBe(code);
  return { code, stdout, stderr };
}

async function init() {
  return invoke(['init', '--env', 'laptop', '--storage', 'folder', '--path', join(home, 'ledger')]);
}

async function setupLedgerWatch() {
  const setup = await init();
  const recipient = /Dashboard public key: (age1\w+)/.exec(setup.stdout)?.[1];
  if (recipient === undefined) throw new Error('Missing synthetic dashboard recipient');
  const file = appConfigPath(ctx);
  const raw = await readFile(file, 'utf-8');
  await writeFile(
    file,
    raw
      .replace('"type": "folder",', '"type": "rclone", "remote": "synthetic:ledger",')
      .replace('"timeZone": "UTC",', '"timeZone": "UTC", "notify": {"herdr": true},'),
  );
  const command = vi.fn<AppContext['run']>().mockResolvedValue({ stdout: '' });
  ctx = { ...ctx, run: command };
  const observations = [
    { env: 'lab', observedAt: '2026-12-03T11:50:00Z', resetsAt: '2026-12-07T12:01:00Z', usedPercent: 68 },
    { env: 'desk', observedAt: '2026-12-03T11:59:00Z', resetsAt: '2026-12-07T12:00:00Z', usedPercent: 72 },
    { env: 'travel', observedAt: '2026-12-03T11:58:00Z', resetsAt: '2026-12-07T12:06:00Z', usedPercent: 95 },
  ];
  for (const { env, ...observation } of observations) {
    const dir = join(home, 'ledger', 'data', env);
    await mkdir(dir, { recursive: true });
    const month = {
      version: 1,
      env,
      month: '2026-12',
      updatedAt: observation.observedAt,
      days: {},
      limits: { '2026-12-03': { codex: [{ name: '7d', ...observation }] } },
    };
    await writeFile(join(dir, '2026-12.json.age'), await encrypt(JSON.stringify(month), [recipient]));
  }
  return command;
}

/** A local critical window whose first watch state save fails with the given error. */
async function setupFailingWatchState(error: Error) {
  await init();
  await invoke(['hook', 'claude-statusline'], '{"rate_limits":{"five_hour":{"used_percentage":93}}}');
  const configFile = appConfigPath(ctx);
  const raw = await readFile(configFile, 'utf-8');
  await writeFile(configFile, raw.replace('"timeZone": "UTC",', '"timeZone": "UTC", "notify": {"herdr": true},'));
  ctx = { ...ctx, run: () => Promise.resolve({ stdout: '' }) };
  const statePath = join(stateDir(ctx.environment), 'watch-state.json');
  const original = fileIO.writePrivateFile;
  let failed = false;
  return vi.spyOn(fileIO, 'writePrivateFile').mockImplementation(async (path, content) => {
    if (path === statePath && !failed) {
      failed = true;
      throw error;
    }
    await original(path, content);
  });
}

async function abortDuringWatchDelay(controller: AbortController, calls: number) {
  try {
    await vi.waitFor(() => {
      expect(sleep).toHaveBeenCalledTimes(calls);
    });
  } finally {
    controller.abort();
  }
}

describe('CLI', () => {
  it.each(
    [
      [],
      ['--help'],
      ...['init', 'collect', 'preview', 'status', 'watch', 'serve', 'build', 'source', 'hook', 'doctor'].map(
        (command) => [command, '--help'],
      ),
    ].map((args) => ({ args })),
  )('shows help without loading config: $args', async ({ args }) => {
    const result = await invoke(args);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Usage: tabane');
    expect(result.stderr).toBe('');
  });

  it('shows the development version', async () => {
    expect(await invoke(['--version'])).toMatchObject({ code: 0, stdout: 'dev\n', stderr: '' });
  });

  it.each(
    [['unknown'], ['status', '--unknown'], ['status', 'extra'], ['--version', 'extra']].map((args) => ({ args })),
  )('rejects unknown arguments: $args', async ({ args }) => {
    const result = await invoke(args);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^tabane: /);
  });

  it('prints public setup information and defaults to the context time zone', async () => {
    const result = await init();
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(appConfigPath(ctx));
    expect(result.stdout).toContain('Machine public key: age1');
    expect(result.stdout).toContain('Dashboard public key: age1');
    expect(result.stdout).toContain('--dashboard-key');
    expect(result.stdout).not.toContain('AGE-SECRET-KEY');
    expect(await readFile(appConfigPath(ctx), 'utf-8')).toContain('"timeZone": "UTC"');
  });

  it('carries setup account names through status, the first encrypted collection and the dashboard', async () => {
    const ledgerPath = join(home, 'ledger');
    expect(
      (
        await invoke([
          'init',
          '--env',
          'laptop',
          '--storage',
          'folder',
          '--path',
          ledgerPath,
          '--account',
          'claude=primary',
          '--account',
          'agy=gemini-primary',
        ])
      ).code,
    ).toBe(0);
    await invoke(
      ['hook', 'claude-statusline'],
      JSON.stringify({ rate_limits: { five_hour: { used_percentage: 42, resets_at: 1796306400 } } }),
    );
    await invoke(
      ['hook', 'agy-statusline'],
      JSON.stringify({
        quota: {
          'gemini-5h': { remaining_fraction: 0.9, reset_time: '2026-12-03T15:00:00Z' },
          '3p-5h': { remaining_fraction: 0.02, reset_time: '2026-12-03T15:00:00Z' },
        },
      }),
    );
    const status = await invoke(['status']);
    expect(status.stdout).toContain('claude 5h [primary]');
    expect(status.stdout).toContain('agy 5h [gemini-primary]');
    expect(status.stdout).toContain('agy 3p-5h [gemini-primary]  98%');
    expect((await invoke(['collect', '--no-publish'])).code).toBe(0);
    expect(await stat(join(ledgerPath, 'data', 'laptop', '2026-12.json.age'))).toBeDefined();
    const input = await loadDashboardInput(await loadAppConfig(ctx), ctx);
    expect(input.months[0]?.limits['2026-12-03']).toMatchObject({
      claude: [{ account: 'primary' }],
    });
    expect(input.months[0]?.limits['2026-12-03']?.agy).toContainEqual(
      expect.objectContaining({ name: '3p-5h', usedPercent: 98, account: 'gemini-primary' }),
    );
    const report = join(home, 'report.html');
    expect((await invoke(['build', '-o', report])).code).toBe(0);
    const html = await readFile(report, 'utf-8');
    expect(html).toContain('<span class="limit-account">primary</span>');
    expect(html).toContain('<span class="limit-account">gemini-primary</span>');
    expect(html).toContain('3p-5h');
  });

  it.each([['sk', 'a'.repeat(16)].join('-'), 'synthetictoken'])(
    'keeps unregistered Antigravity labels out of status, ledger and HTML',
    async (account) => {
      const snapshot = join(home, 'quota.json');
      const manifest = join(home, 'sources.json');
      await writeFile(manifest, JSON.stringify({ agy: { snapshot } }));
      await writeFile(
        snapshot,
        JSON.stringify({
          account,
          observedAt: '2026-12-03T12:00:00Z',
          quota: { 'gemini-5h': { remaining_fraction: 0.9, reset_time: '2026-12-03T15:00:00Z' } },
        }),
      );
      expect(
        (
          await invoke([
            'init',
            '--env',
            'laptop',
            '--storage',
            'folder',
            '--path',
            join(home, 'ledger'),
            '--source-config',
            manifest,
          ])
        ).code,
      ).toBe(0);

      const status = await invoke(['status']);
      expect(status.stdout).toContain('agy 5h');
      expect(status.stdout).not.toContain(account);
      expect((await invoke(['collect', '--no-publish'])).code).toBe(0);
      const { months } = await loadDashboardInput(await loadAppConfig(ctx), ctx);
      const window = months[0]?.limits['2026-12-03']?.agy?.[0];
      expect(window?.usedPercent).toBe(10);
      expect(window?.account).toBeUndefined();

      const report = join(home, 'report.html');
      expect((await invoke(['build', '-o', report])).code).toBe(0);
      expect(await readFile(report, 'utf-8')).not.toContain(account);
    },
  );

  it('reports an unlabelled quota at collection when setup skipped the account name', async () => {
    await init();
    await invoke(
      ['hook', 'claude-statusline'],
      JSON.stringify({ rate_limits: { five_hour: { used_percentage: 42, resets_at: 1796306400 } } }),
    );
    const result = await invoke(['collect', '--no-publish']);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('claude: quota account label is missing');
  });

  it('keeps recorded day and month boundaries when the collection time zone changes', async () => {
    expect((await init()).code).toBe(0);
    const path = join(home, '.claude', 'projects', 'synthetic');
    await mkdir(path, { recursive: true });
    const entries = [
      ['2026-11-30T16:00:00Z', 1000],
      ['2026-12-01T16:00:00Z', 100],
      ['2026-12-03T10:00:00Z', 25],
    ];
    const log = (count: number) =>
      writeFile(
        join(path, 'session.jsonl'),
        entries
          .slice(0, count)
          .map(([timestamp, input_tokens], i) =>
            JSON.stringify({
              type: 'assistant',
              timestamp,
              message: { id: `m${i}`, role: 'assistant', model: 'synthetic', usage: { input_tokens } },
            }),
          )
          .join('\n'),
      );
    await log(2);
    expect((await invoke(['collect', '--no-publish'])).code).toBe(0);
    const configPath = appConfigPath(ctx);
    await writeFile(
      configPath,
      (await readFile(configPath, 'utf8')).replace('"timeZone": "UTC"', '"timeZone": "Asia/Tokyo"'),
    );

    const human = await invoke(['collect', '--no-publish', '--backfill']);
    expect(human.code).toBe(0);
    const input = await loadDashboardInput(await loadAppConfig(ctx), ctx);
    const totals = (months: typeof input.months) =>
      Object.fromEntries(
        months.flatMap((month) =>
          Object.entries(month.days).map(([day, sources]) => [day, sources.claude?.synthetic?.input]),
        ),
      );
    expect(totals(input.months)).toEqual({ '2026-11-30': 1000, '2026-12-01': 100 });
    expect(human.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^Warning: .*timeZone.*UTC.*Asia\/Tokyo/)]);

    await log(3);
    const json = await invoke(['collect', '--no-publish', '--json']);
    expect(json).toMatchObject({ code: 0, stderr: '' });
    expect(JSON.parse(json.stdout)).toMatchObject({ problems: [expect.stringMatching(/timeZone.*UTC.*Asia\/Tokyo/)] });
    expect(totals((await loadDashboardInput(await loadAppConfig(ctx), ctx)).months)).toEqual({
      '2026-11-30': 1000,
      '2026-12-01': 100,
      '2026-12-03': 25,
    });
  });

  it.each(['human', 'JSON'])('warns in %s output only when opted-in plaintext months are read', async (format) => {
    expect((await init()).code).toBe(0);
    const dir = join(home, 'ledger', 'data', 'laptop');
    await mkdir(dir, { recursive: true });
    const days = {
      '2026-12-01': {
        claude: { synthetic: { input: 9876, cachedInput: 0, cacheWrite: 0, output: 0, events: 1, costUsd: null } },
      },
    };
    await writeFile(
      join(dir, '2026-12.json'),
      JSON.stringify({
        version: 1,
        env: 'laptop',
        month: '2026-12',
        updatedAt: '2026-12-01T10:00:00Z',
        days,
        limits: {},
      }),
    );
    const dashboard = async () => loadDashboardInput(await loadAppConfig(ctx), ctx);
    expect(await dashboard()).toMatchObject({
      months: [],
      problems: [expect.stringContaining('laptop/2026-12.json')],
    });
    const skipped = await invoke(['collect', '--no-publish', '--json']);
    expect(skipped.code).toBe(0);
    expect(JSON.parse(skipped.stdout)).toMatchObject({
      changed: [],
      problems: [expect.stringContaining('laptop/2026-12.json')],
    });
    await writeFile(
      join(dir, '2026-11.json'),
      JSON.stringify({
        version: 1,
        env: 'laptop',
        month: '2026-11',
        updatedAt: '2026-11-29T10:00:00Z',
        days: {},
        limits: {},
      }),
    );
    const configPath = appConfigPath(ctx);
    await writeFile(
      configPath,
      (await readFile(configPath, 'utf8')).replace(
        '"encryption": {',
        '"encryption": { "allowPlaintextMigration": true,',
      ),
    );
    expect((await dashboard()).months).toContainEqual(expect.objectContaining({ month: '2026-12', days }));
    const warning = /Read plaintext month files.*Set encryption\.allowPlaintextMigration to false/;
    const report = join(home, 'report.html');
    const flags = format === 'JSON' ? ['--json'] : [];
    const buildReport = () => invoke(['build', '-o', report, ...flags]);
    const collectMonths = () => invoke(['collect', '--no-publish', ...flags]);
    const built = await buildReport();
    const collected = await collectMonths();
    for (const result of [built, collected]) {
      expect(result.code).toBe(0);
      if (format === 'human') {
        expect(result.stderr.trim().split('\n')).toEqual([expect.stringMatching(/^Warning: /)]);
        expect(result.stderr).toMatch(warning);
      } else {
        expect(result.stderr).toBe('');
        expect(JSON.parse(result.stdout)).toMatchObject({ problems: [expect.stringMatching(warning)] });
      }
    }
    if (format === 'JSON') expect(JSON.parse(built.stdout)).toMatchObject({ output: report });
    expect((await readFile(report, 'utf8')).match(/<li>Read plaintext month files/g)).toHaveLength(1);
    await expect(stat(join(dir, '2026-12.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    const encrypted = await dashboard();
    expect(encrypted.months).toContainEqual(expect.objectContaining({ month: '2026-12', days }));
    expect(encrypted.problems).toEqual([]);
    for (const result of [await buildReport(), await collectMonths()]) {
      expect(result).toMatchObject({ code: 0, stderr: '' });
      if (format === 'JSON') expect(JSON.parse(result.stdout)).toMatchObject({ problems: [] });
    }
  });

  it('asks for account names when setting up in a terminal and keeps the selected labels', async () => {
    const prompt = vi.fn((question: string) => Promise.resolve(question.includes('Claude') ? 'team' : ''));
    const result = await invoke(
      ['init', '--env', 'laptop', '--storage', 'folder', '--path', join(home, 'ledger')],
      '',
      undefined,
      prompt,
    );
    expect(result.code).toBe(0);
    expect(prompt).toHaveBeenCalled();
    expect(JSON.parse(await readFile(appConfigPath(ctx), 'utf-8'))).toMatchObject({
      accountAliases: { laptop: { claude: 'team' } },
    });
  });

  it('generates a persistent random environment ID and accepts a trimmed display name', async () => {
    const result = await invoke([
      'init',
      '--storage',
      'folder',
      '--path',
      join(home, 'ledger'),
      '--display-name',
      '  Work Laptop  ',
    ]);
    expect(result.code).toBe(0);
    const config = JSON.parse(await readFile(appConfigPath(ctx), 'utf-8')) as { env: string; displayName: string };
    expect(config.env).toMatch(/^env-[a-f0-9]{16}$/);
    expect(config.displayName).toBe('Work Laptop');
    expect((await loadAppConfig(ctx)).env).toBe(config.env);
    await rename(appConfigPath(ctx), join(configDir(ctx.environment), 'renamed.json'));
    expect(
      await loadConfig(join(configDir(ctx.environment), 'renamed.json'), {
        ...ctx.environment,
        localTimeZone: ctx.localTimeZone,
      }),
    ).toMatchObject({
      env: config.env,
      displayName: 'Work Laptop',
    });
  });

  it('keeps an explicit environment ID and rejects invalid display names before creating keys', async () => {
    const args = ['init', '--env', 'laptop', '--storage', 'folder', '--path', join(home, 'ledger')];
    for (const displayName of [' ', 'x'.repeat(49), 'bad\u001fname']) {
      expect((await invoke([...args, '--display-name', displayName])).code).toBe(1);
      await expect(stat(appConfigPath(ctx))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect((await invoke([...args, '--display-name', ' Laptop '])).code).toBe(0);
    expect(JSON.parse(await readFile(appConfigPath(ctx), 'utf-8'))).toMatchObject({
      env: 'laptop',
      displayName: 'Laptop',
    });
  });

  it('accepts separately named source profiles at setup and rejects duplicate default names for one source', async () => {
    const manifest = join(home, 'sources.json');
    const accounts = [{ name: 'team' }, { name: 'personal', dir: join(home, 'profiles', 'personal') }];
    const agyAccounts = [{ name: 'gemini-team' }, { name: 'gemini-personal' }];
    await writeFile(manifest, JSON.stringify({ claude: { accounts }, agy: { accounts: agyAccounts } }));
    const args = ['init', '--env', 'laptop', '--storage', 'folder', '--path', join(home, 'ledger')];
    expect((await invoke([...args, '--account', 'claude=team', '--account', 'claude=personal'])).code).toBe(1);
    await expect(stat(appConfigPath(ctx))).rejects.toThrow();
    expect((await invoke([...args, '--source-config', manifest])).code).toBe(0);
    expect(JSON.parse(await readFile(appConfigPath(ctx), 'utf-8'))).toMatchObject({
      sources: { claude: { accounts }, agy: { accounts: agyAccounts } },
    });
    for (const { name } of agyAccounts) {
      await invoke(
        ['hook', 'agy-statusline', '--account', name],
        JSON.stringify({ quota: { 'gemini-weekly': { remaining_fraction: 0.9, reset_time: '2026-12-08T12:00:00Z' } } }),
      );
    }
    expect((await invoke(['collect', '--no-publish'])).code).toBe(0);
    const input = await loadDashboardInput(await loadAppConfig(ctx), ctx);
    expect(
      input.windows
        .filter(({ source }) => source === 'agy')
        .map(({ accountLabel }) => accountLabel)
        .sort(),
    ).toEqual(['gemini-personal', 'gemini-team']);
  });

  it.each([
    ['unknown key', 'synthetic-value'],
    ['secret format value', ['sk', 'b'.repeat(16)].join('-')],
  ])('redacts keys and values in --source-config errors for %s', async (_case, value) => {
    const key = ['sk', 'a'.repeat(16)].join('-');
    const manifest = join(home, 'sources.json');
    await writeFile(manifest, JSON.stringify({ agy: { [key]: value } }));
    const result = await invoke([
      'init',
      '--env',
      'laptop',
      '--storage',
      'folder',
      '--path',
      join(home, 'ledger'),
      '--source-config',
      manifest,
    ]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('--source-config');
    expect(result.stderr).not.toContain(key);
    expect(result.stderr).not.toContain(value);
    await expect(stat(join(configDir(ctx.environment), 'machine.key'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rolls back a newly created machine key and can retry after a dashboard key conflict', async () => {
    const dir = configDir(ctx.environment);
    const dashboard = join(dir, 'dashboard.key');
    await mkdir(dir, { recursive: true });
    await writeFile(dashboard, 'synthetic existing dashboard key', { mode: 0o600 });

    expect((await init()).code).toBe(1);
    expect(await readdir(dir)).toEqual(['dashboard.key']);
    expect(await readFile(dashboard, 'utf-8')).toBe('synthetic existing dashboard key');

    await rm(dashboard);
    expect((await init()).code).toBe(0);
    expect((await readdir(dir)).sort()).toEqual(['config.json', 'dashboard.key', 'machine.key']);
  });

  it('rolls back both new keys when a concurrent config appears during init', async () => {
    const path = appConfigPath(ctx);
    const original = fileIO.createPrivateFile;
    const create = vi.spyOn(fileIO, 'createPrivateFile').mockImplementation(async (destination, content) => {
      if (destination === path) await original(path, 'synthetic existing config');
      await original(destination, content);
    });
    try {
      expect((await init()).code).toBe(1);
    } finally {
      create.mockRestore();
    }

    expect(await readdir(configDir(ctx.environment))).toEqual(['config.json']);
    expect(await readFile(path, 'utf-8')).toBe('synthetic existing config');
  });

  it.each(
    [
      ['--time-zone', 'invalid-zone'],
      ['--remote', 'bad'],
      ['--branch', '-bad'],
    ].map((extra) => ({ extra })),
  )('validates init before creating keys: $extra', async ({ extra }) => {
    const result = await invoke([
      'init',
      '--env',
      'laptop',
      '--storage',
      'folder',
      '--path',
      join(home, 'ledger'),
      ...extra,
    ]);
    expect(result.code).toBe(1);
    await expect(stat(appConfigPath(ctx))).rejects.toThrow();
  });

  it.each([42, 90, 93])('returns the threshold exit code for %i percent and prints only status lines', async (used) => {
    await init();
    await invoke(
      ['hook', 'claude-statusline'],
      JSON.stringify({ rate_limits: { five_hour: { used_percentage: used, resets_at: 1796306400 } } }),
    );
    const result = await invoke(['status']);
    expect(result.code).toBe(used >= 90 ? 2 : 0);
    expect(result.stdout).toBe(`claude 5h  ${used}%  ${used >= 90 ? 'warning' : 'ok'}  resets 14:00\n`);
    expect(result.stderr).toBe('');
    expect((await invoke(['status', '--json'])).stdout).toContain('"windows"');
  });

  it('merges status with the two latest on-disk months and keeps local windows when ledger reads fail', async () => {
    const ledger = join(home, 'ledger');
    const run = vi.fn(ctx.run);
    const fetch = vi.fn(ctx.fetch);
    ctx = {
      ...ctx,
      run,
      fetch,
      now: () => new Date('2026-12-01T12:00:00Z'),
      environment: { ...ctx.environment, variables: { TABANE_STATE_DIR: join(home, 'state') } },
    };
    const config = appConfigPath(ctx);
    await mkdir(configDir(ctx.environment), { recursive: true });
    await writeFile(
      config,
      JSON.stringify({
        env: 'env-a',
        storage: { type: 'git', path: ledger },
        encryption: { enabled: false },
        sources: { claude: { account: 'account-a' }, openrouter: { enabled: true } },
      }),
      { mode: 0o600 },
    );
    const resetsAt = '2026-12-07T00:00:00Z';
    await invoke(
      ['hook', 'claude-statusline', '--account', 'account-a'],
      JSON.stringify({
        rate_limits: { seven_day: { used_percentage: 20, resets_at: Date.parse(resetsAt) / 1000 } },
      }),
    );
    const dir = join(ledger, 'data', 'env-b');
    await mkdir(dir, { recursive: true });
    const observedAt = '2026-11-30T20:00:00Z';
    const remote = { name: '7d', usedPercent: 95, resetsAt, observedAt, account: 'account-a' };
    const previous = join(dir, '2026-11.json');
    const content = JSON.stringify({
      version: 1,
      env: 'env-b',
      month: '2026-11',
      updatedAt: observedAt,
      days: {},
      limits: {
        '2026-11-30': {
          claude: [
            remote,
            { ...remote, name: '5h', resetsAt: '2026-12-01T00:00:00Z' },
            { ...remote, name: '30d', observedAt: '2026-11-30T11:00:00Z' },
          ],
          openrouter: [remote],
        },
      },
    });
    await writeFile(previous, content);
    await writeFile(join(dir, '2026-10.json'), 'invalid old month');

    const local = await invoke(['status', '--json']);
    expect(local).toMatchObject({ code: 0, stderr: '' });
    expect(JSON.parse(local.stdout)).toMatchObject({ windows: [{ usedPercent: 20 }], failures: [], warning: false });
    const merged = await invoke(['status', '--ledger', '--json']);
    expect(merged).toMatchObject({ code: 2, stderr: '' });
    expect(JSON.parse(merged.stdout)).toMatchObject({
      ledgerState: 'ok',
      windows: [
        {
          source: 'claude',
          usedPercent: 95,
          accountLabel: 'account-a',
          observingEnv: 'env-a',
          envs: ['env-a', 'env-b'],
        },
      ],
      failures: [],
      warning: true,
    });
    expect(await readFile(previous, 'utf-8')).toBe(content);
    expect(await readdir(join(ledger, 'data'))).toEqual(['env-b']);

    await writeFile(previous, 'invalid recent month');
    const degraded = await invoke(['status', '--ledger', '--json']);
    expect(degraded).toMatchObject({ code: 1, stderr: '' });
    expect(JSON.parse(degraded.stdout)).toMatchObject({
      ledgerState: 'partial',
      windows: [{ usedPercent: 20 }],
      failures: ['env-b: 2026-11: Cannot read ledger month'],
      warning: false,
    });
    await rename(ledger, join(home, 'offline'));
    const unavailable = await invoke(['status', '--ledger', '--json']);
    expect(unavailable).toMatchObject({ code: 1, stderr: '' });
    expect(JSON.parse(unavailable.stdout)).toMatchObject({
      ledgerState: 'unavailable',
      windows: [{ usedPercent: 20 }],
      failures: ['Cannot open local ledger folder'],
    });
    expect(run).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { age: '25 hours', observedAt: '2026-12-02T11:00:00Z', used: 20, code: 0, envs: ['env-a'] },
    { age: 'just over 24 hours', observedAt: '2026-12-02T11:59:59Z', used: 20, code: 0, envs: ['env-a'] },
    { age: 'exactly 24 hours', observedAt: '2026-12-02T12:00:00Z', used: 95, code: 2, envs: ['env-a', 'env-b'] },
  ])(
    'status --ledger reports $used% when another machine read 95% $age ago',
    async ({ observedAt, used, code, envs }) => {
      const ledger = join(home, 'ledger');
      await mkdir(configDir(ctx.environment), { recursive: true });
      await writeFile(
        appConfigPath(ctx),
        JSON.stringify({
          env: 'env-a',
          storage: { type: 'folder', path: ledger },
          encryption: { enabled: false },
          goals: { warnPercent: 80 },
          sources: { claude: { account: 'account-a' } },
        }),
        { mode: 0o600 },
      );
      const resetsAt = '2026-12-07T00:00:00Z';
      await invoke(
        ['hook', 'claude-statusline', '--account', 'account-a'],
        JSON.stringify({
          rate_limits: { seven_day: { used_percentage: 20, resets_at: Date.parse(resetsAt) / 1000 } },
        }),
      );
      const dir = join(ledger, 'data', 'env-b');
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, '2026-12.json'),
        JSON.stringify({
          version: 1,
          env: 'env-b',
          month: '2026-12',
          updatedAt: observedAt,
          days: {},
          limits: {
            '2026-12-02': { claude: [{ name: '7d', usedPercent: 95, resetsAt, observedAt, account: 'account-a' }] },
          },
        }),
      );

      const result = await invoke(['status', '--ledger', '--json']);
      expect(result).toMatchObject({ code, stderr: '' });
      const status = JSON.parse(result.stdout) as { windows: unknown[] };
      expect(status.windows).toHaveLength(1);
      expect(status).toMatchObject({
        ledgerState: 'ok',
        windows: [{ usedPercent: used, observingEnv: 'env-a', envs }],
        failures: [],
        warning: code === 2,
      });
    },
  );

  it('numbers distinct local accounts for the same source and normalized window', async () => {
    await init();
    const plugin = join(home, 'limits.mjs');
    await writeFile(
      plugin,
      `export default {
        id: 'synthetic-source',
        read() {
          return { events: [], limits: {
            observedAt: '2026-12-03T12:00:00Z',
            windows: [
              { name: '7d', usedPercent: 72, resetsAt: '2026-12-07T12:00:00Z' },
              { name: '週', usedPercent: 93, resetsAt: '2026-12-08T12:00:00Z' },
            ],
          } };
        },
      };`,
      { mode: 0o600 },
    );
    const file = appConfigPath(ctx);
    const raw = await readFile(file, 'utf-8');
    await writeFile(
      file,
      raw.replace('"timeZone": "UTC",', `"timeZone": "UTC", "plugins": [${JSON.stringify(plugin)}],`),
    );

    const result = await invoke(['status']);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe('');
    expect(result.stdout).toMatch(/synthetic-source 7d account 1\/2\s+72%/);
    expect(result.stdout).toMatch(/synthetic-source 7d account 2\/2\s+93%/);
    expect((await invoke(['status', '--help'])).stdout).toContain('account');
  });

  it('reports a missing config with an actionable hint', async () => {
    const result = await invoke(['status']);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('tabane init');
  });

  it.each(['not JSON', '{}', '{"rate_limits":{"five_hour":{"used_percentage":42}}}'])(
    'keeps the hook quiet: %s',
    async (input) => {
      expect(await invoke(['hook', 'claude-statusline'], input)).toEqual({ code: 0, stdout: '', stderr: '' });
    },
  );

  it('prints hook percentages only when requested', async () => {
    const result = await invoke(
      ['hook', 'claude-statusline', '--print'],
      JSON.stringify({ rate_limits: { five_hour: { used_percentage: 42 }, seven_day: { used_percentage: 63 } } }),
    );
    expect(result).toEqual({ code: 0, stdout: '5h 42% · 7d 63%\n', stderr: '' });
  });

  it('saves Antigravity statusline quota and reports it in tabane status without storing private fields', async () => {
    await init();
    const hookResult = await invoke(
      ['hook', 'agy-statusline', '--print'],
      JSON.stringify({
        cwd: '/secret/workspace',
        conversation_title: 'private-conversation-title',
        quota: {
          'gemini-5h': { remaining_fraction: 0.9, reset_time: '2026-12-03T15:00:00Z' },
          'gemini-weekly': { remaining_fraction: 0.84, reset_time: '2026-12-08T12:00:00Z' },
        },
      }),
    );
    expect(hookResult).toEqual({ code: 0, stdout: '5h 10% · 7d 16%\n', stderr: '' });
    const saved = await readFile(join(stateDir(ctx.environment), 'agy-status.json'), 'utf-8');
    expect(saved).not.toContain('/secret/workspace');
    expect(saved).not.toContain('private-conversation-title');
    const status = await invoke(['status']);
    expect(status.code).toBe(0);
    expect(status.stdout).toContain('agy 5h  10%  ok  resets 15:00');
    expect(status.stdout).toContain('agy 7d  16%  ok  resets 8 Dec, 12:00');
  });

  it('silently tolerates hook write errors', async () => {
    const blocker = join(home, 'blocker');
    await writeFile(blocker, 'synthetic');
    ctx = { ...ctx, environment: { ...ctx.environment, variables: { TABANE_STATE_DIR: blocker } } };
    expect(await invoke(['hook', 'claude-statusline'], '{"rate_limits":{"five_hour":{"used_percentage":42}}}')).toEqual(
      { code: 0, stdout: '', stderr: '' },
    );
  });

  it('writes a private HTML report, including when replacing a public file', async () => {
    await init();
    const output = join(home, 'report.html');
    await writeFile(output, 'old');
    if (process.platform !== 'win32') await chmod(output, 0o644);
    expect((await invoke(['build', '-o', output])).code).toBe(0);
    expect(await readFile(output, 'utf-8')).toContain('<!doctype html>');
    if (process.platform !== 'win32') expect((await stat(output)).mode & 0o777).toBe(0o600);
  });

  it('previews canonical months without writing storage and collects on demand', async () => {
    await init();
    await invoke(['hook', 'claude-statusline'], '{"rate_limits":{"five_hour":{"used_percentage":42}}}');
    const preview = await invoke(['preview']);
    expect(preview.code).toBe(0);
    expect(preview.stdout).toMatch(/^\{\n {2}"days":/);
    expect(preview.stdout).toContain('"month": "2026-12"');
    expect(await readdir(join(home, 'ledger'))).toEqual([]);
    const collected = await invoke(['collect', '--backfill', '--no-publish']);
    expect(collected.code).toBe(0);
    expect(collected.stdout).toContain('Written: 1');
    expect((await invoke(['collect'])).code).toBe(0);
  });

  it('says so on stderr when preview and status have nothing to show, keeping stdout empty', async () => {
    await init();
    const preview = await invoke(['preview']);
    expect(preview).toMatchObject({ code: 0, stdout: '' });
    expect(preview.stderr).toContain('Nothing new to store');
    const status = await invoke(['status']);
    expect(status).toMatchObject({ code: 0, stdout: '' });
    expect(status.stderr).toContain('No rate-limit windows');
    expect((await invoke(['status', '--json'])).stderr).toBe('');
  });

  it('prints doctor checks for storage and key permissions', async () => {
    expect((await init()).stdout).toContain(`Storage directory: ${join(home, 'ledger')} (created)`);
    const healthy = await invoke(['doctor']);
    expect(healthy.code).toBe(0);
    expect(healthy.stdout).toContain('ok  storage');
    expect(healthy.stdout).toContain('ok  key');
    // chmod cannot make a key POSIX group- or world-readable on Windows.
    if (process.platform === 'win32') return;
    await chmod(join(configDir(ctx.environment), 'machine.key'), 0o644);
    const unhealthy = await invoke(['doctor']);
    expect(unhealthy.code).toBe(1);
    expect(unhealthy.stdout).toContain('fail  key');
  });

  it('warns in doctor when a notification secret file is missing or readable by others', async () => {
    await init();
    const webhook = join(home, 'webhook');
    const configFile = appConfigPath(ctx);
    const raw = await readFile(configFile, 'utf-8');
    await writeFile(
      configFile,
      raw.replace('"timeZone": "UTC",', `"timeZone": "UTC", "notify": {"webhookUrlFile": ${JSON.stringify(webhook)}},`),
    );
    const missing = await invoke(['doctor']);
    expect(missing.code).toBe(0);
    expect(missing.stdout).toContain(`warn  webhook ${webhook}: missing or unreadable`);
    await writeFile(webhook, 'https://hooks.example.invalid/synthetic\n', { mode: 0o600 });
    expect((await invoke(['doctor'])).stdout).toContain(`ok  webhook ${webhook}`);
    if (process.platform === 'win32') return;
    await chmod(webhook, 0o644);
    const readable = await invoke(['doctor']);
    expect(readable.code).toBe(0);
    expect(readable.stdout).toContain(`warn  webhook ${webhook}: expected a regular file that only you can access`);
  });

  describe('doctor with OpenRouter configured', () => {
    // Synthetic credentials used only to check that doctor never prints them.
    const envKey = 'synthetic-env-credential'; // gitleaks:allow
    const fileKey = 'synthetic-file-credential'; // gitleaks:allow
    const usable = 'ok  openrouter key: found with a valid format (API not called)\n';
    let keyFile: string;

    beforeEach(() => {
      keyFile = join(home, 'openrouter.key');
    });

    /** Runs doctor and checks what holds for every credential: exit code 0, no request, no state change, no key. */
    async function doctor(openrouter: object, variables: Record<string, string> = {}) {
      await init();
      const configFile = appConfigPath(ctx);
      const raw = await readFile(configFile, 'utf-8');
      await writeFile(
        configFile,
        raw.replace('"timeZone": "UTC",', `"timeZone": "UTC", "sources": ${JSON.stringify({ openrouter })},`),
      );
      expect((await loadAppConfig(ctx)).sources.openrouter).toMatchObject(openrouter);
      const creditsState = join(stateDir(ctx.environment), 'openrouter-credits.json');
      await mkdir(stateDir(ctx.environment), { recursive: true });
      await writeFile(creditsState, 'synthetic credits state');
      const fetch = vi.fn<AppContext['fetch']>().mockRejectedValue(new Error('Unexpected network request'));
      ctx = { ...ctx, fetch, environment: { ...ctx.environment, variables } };

      const result = await invoke(['doctor']);
      expect(result.code).toBe(0);
      expect(fetch).not.toHaveBeenCalled();
      expect(await readFile(creditsState, 'utf-8')).toBe('synthetic credits state');
      for (const key of [envKey, fileKey]) expect(result.stdout + result.stderr).not.toContain(key);
      return result.stdout;
    }

    it.each([
      { openrouter: { enabled: true }, name: 'OPENROUTER_API_KEY' },
      { openrouter: { enabled: true, mode: 'activity' }, name: 'OPENROUTER_MANAGEMENT_KEY' },
      { openrouter: { enabled: true, keyEnv: 'OR_KEY' }, name: 'OR_KEY' },
    ])('accepts a valid key in $name', async ({ openrouter, name }) => {
      const stdout = await doctor(openrouter, { [name]: envKey });
      expect(stdout).toContain(usable);
      expect(stdout).toContain('ok  sources: all enabled sources except openrouter read without error');
      expect(stdout).not.toContain('warn  source');
    });

    it('accepts a valid private key file', async () => {
      await writeFile(keyFile, `${fileKey}\n`, { mode: 0o600 });
      expect(await doctor({ enabled: true, keyFile })).toContain(usable);
    });

    it('checks the environment variable before the key file', async () => {
      await writeFile(keyFile, fileKey, { mode: 0o600 });
      const stdout = await doctor({ enabled: true, keyFile }, { OPENROUTER_API_KEY: `${envKey} malformed` });
      expect(stdout).toContain('warn  source openrouter: The OpenRouter key in $OPENROUTER_API_KEY has an unexpected');
      expect(stdout).not.toContain(usable);
    });

    it('warns about a missing key, ignoring the default variable of the other mode', async () => {
      const stdout = await doctor({ enabled: true, mode: 'activity' }, { OPENROUTER_API_KEY: envKey });
      expect(stdout).toContain('warn  source openrouter: Set OPENROUTER_MANAGEMENT_KEY or sources.openrouter.keyFile');
      expect(stdout).not.toContain(usable);
    });

    it('warns about a missing key file', async () => {
      expect(await doctor({ enabled: true, keyFile })).toContain(`warn  source openrouter: Cannot read ${keyFile}`);
    });

    it('warns about a malformed key file', async () => {
      await writeFile(keyFile, `${fileKey} malformed`, { mode: 0o600 });
      expect(await doctor({ enabled: true, keyFile })).toContain(
        `warn  source openrouter: The OpenRouter key in ${keyFile} has an unexpected format`,
      );
    });

    // chmod cannot make a key POSIX group- or world-readable on Windows.
    it.skipIf(process.platform === 'win32')('warns about a key file others can read', async () => {
      await writeFile(keyFile, fileKey);
      await chmod(keyFile, 0o644);
      expect(await doctor({ enabled: true, keyFile })).toContain(
        `warn  source openrouter: ${keyFile} is accessible by other users`,
      );
    });

    it('prints nothing about a disabled source', async () => {
      const stdout = await doctor({ enabled: false, keyFile });
      expect(stdout).not.toMatch(/openrouter/i);
      expect(stdout).toContain('ok  sources: all enabled sources read without error');
    });
  });

  it.each(
    [
      ['watch', '--once'],
      ['watch', '--interval', '0'],
      ['serve', '--port', '65536'],
    ].map((args) => ({ args })),
  )('handles watch once and invalid numeric options: $args', async ({ args }) => {
    await init();
    expect((await invoke(args)).code).toBe(args.includes('--once') ? 0 : 1);
  });

  it('notes on stderr when watch has no notification channel to deliver to', async () => {
    await init();
    const result = await invoke(['watch', '--once']);
    expect(result).toMatchObject({ code: 0, stdout: '' });
    expect(result.stderr).toBe('No notification channels configured (notify.*); watch will not send alerts.\n');
  });

  it('stops watch cleanly on an aborted signal', async () => {
    await init();
    expect((await invoke(['watch'], '', AbortSignal.abort())).code).toBe(0);
  });

  it('stops watch during the interval without starting another check', async () => {
    await init();
    const controller = new AbortController();
    const pending = invoke(['watch'], '', controller.signal);
    // A turn of the event loop lets the first check finish before aborting its delay.
    await new Promise((resolve) => setTimeout(resolve, 100));
    controller.abort();
    expect((await pending).code).toBe(0);
  });

  it('prints successful watch notifications and reports notification errors', async () => {
    await init();
    await invoke(['hook', 'claude-statusline'], '{"rate_limits":{"five_hour":{"used_percentage":93}}}');
    const configFile = appConfigPath(ctx);
    const raw = await readFile(configFile, 'utf-8');
    await writeFile(configFile, raw.replace('"timeZone": "UTC",', '"timeZone": "UTC", "notify": {"herdr": true},'));
    const failed = await invoke(['watch', '--once']);
    expect(failed).toMatchObject({ code: 1, stdout: '' });
    expect(failed.stderr).toBe('Warning: herdr: command failed\n');
    ctx = { ...ctx, run: () => Promise.resolve({ stdout: '' }) };
    const successful = await invoke(['watch', '--once']);
    expect(successful.code).toBe(0);
    expect(successful.stdout).toContain('claude 5h window 93% (critical)');
    expect(successful.stderr).toBe('');
  });

  it('exits with an error on watch --once when only some notifications were delivered, then retries the rest', async () => {
    const command = await setupLedgerWatch();
    command.mockImplementationOnce(() => Promise.resolve({ stdout: '' })); // rclone sync
    command.mockRejectedValueOnce(new Error('Synthetic delivery failure'));
    const partial = await invoke(['watch', '--once', '--ledger']);
    expect(partial).toMatchObject({ code: 1, stderr: 'Warning: herdr: command failed\n' });
    expect(partial.stdout.trim().split('\n')).toEqual([expect.stringContaining('account 2/2 95% (critical')]);

    const retry = await invoke(['watch', '--once', '--ledger']);
    expect(retry).toMatchObject({ code: 0, stderr: '' });
    expect(retry.stdout.trim().split('\n')).toEqual([expect.stringContaining('account 1/2 72% (caution')]);
    expect(await invoke(['watch', '--once', '--ledger'])).toEqual({ code: 0, stdout: '', stderr: '' });
  });

  it('keeps exit code 0 on watch --once when the only warnings are about reading the ledger', async () => {
    await setupLedgerWatch();
    await writeFile(join(home, 'ledger', 'data', 'lab', '2026-12.json.age'), 'synthetic damage');
    const result = await invoke(['watch', '--once', '--ledger']);
    expect(result.code).toBe(0);
    expect(result.stderr).toMatch(/^Warning: .+\n$/);
    expect(result.stdout).toContain('(critical');
  });

  it('keeps the resident watch running after a failed delivery and retries at the next interval', async () => {
    const command = await setupLedgerWatch();
    command.mockImplementationOnce(() => Promise.resolve({ stdout: '' })); // rclone sync
    command.mockRejectedValueOnce(new Error('Synthetic delivery failure'));
    const controller = new AbortController();
    vi.mocked(sleep).mockImplementationOnce(() => Promise.resolve());
    const pending = invoke(['watch', '--ledger'], '', controller.signal);
    await abortDuringWatchDelay(controller, 2);
    const result = await pending;
    expect(result).toMatchObject({ code: 0, stderr: 'Warning: herdr: command failed\n' });
    expect(command.mock.calls.map(([cmd]) => cmd)).toEqual(['rclone', 'herdr', 'herdr', 'rclone', 'herdr']);
  });

  it('warns on a failed ledger sync and sends notifications after the next interval', async () => {
    const command = await setupLedgerWatch();
    command.mockRejectedValueOnce(new Error('Temporary failure'));
    const controller = new AbortController();
    vi.mocked(sleep).mockImplementationOnce(() => {
      expect(command).toHaveBeenCalledOnce();
      return Promise.resolve();
    });
    const pending = invoke(['watch', '--ledger', '--interval', '2'], '', controller.signal);
    await abortDuringWatchDelay(controller, 2);
    const result = await pending;
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('tabane: Cannot sync rclone storage');
    expect(result.stderr).toContain('Hint: Check the storage path, remote settings and access permissions.\n');
    expect(result.stderr).toContain('Warning: check failed; retrying at the next interval.\n');
    expect(result.stdout).toContain('codex weekly window account 2/2 95% (critical');
    expect(command.mock.calls.map(([cmd]) => cmd)).toEqual(['rclone', 'rclone', 'herdr', 'herdr']);
    expect(sleep).toHaveBeenNthCalledWith(1, 120_000, undefined, { signal: controller.signal });
  });

  it('stops watch --ledger during the retry delay without syncing again', async () => {
    const command = await setupLedgerWatch();
    command.mockRejectedValueOnce(new Error('Temporary failure'));
    const controller = new AbortController();
    const pending = invoke(['watch', '--ledger'], '', controller.signal);
    await abortDuringWatchDelay(controller, 1);
    const result = await pending;
    expect(result).toMatchObject({ code: 0, stdout: '' });
    expect(result.stderr).toContain('tabane: Cannot sync rclone storage');
    expect(result.stderr).toContain('Warning: check failed; retrying at the next interval.\n');
    expect(command).toHaveBeenCalledOnce();
  });

  it('exits with an error on a failed watch --ledger --once sync', async () => {
    const command = await setupLedgerWatch();
    command.mockRejectedValueOnce(new Error('Temporary failure'));
    const result = await invoke(['watch', '--ledger', '--once']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('tabane: Cannot sync rclone storage');
    expect(command).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });

  it('warns on a failed local watch check and sends notifications after the next interval', async () => {
    const failure = new TabaneError('STORAGE_FAILED', 'Cannot save \u001b[31mwatch state');
    const write = await setupFailingWatchState(failure);
    const controller = new AbortController();
    vi.mocked(sleep).mockImplementationOnce(() => Promise.resolve());
    try {
      const pending = invoke(['watch', '--interval', '2'], '', controller.signal);
      await abortDuringWatchDelay(controller, 2);
      const result = await pending;
      expect(result.code).toBe(0);
      expect(result.stderr).toBe(
        'tabane: Cannot save [31mwatch state\n' +
          'Hint: Check the storage path, remote settings and access permissions.\n' +
          'Warning: check failed; retrying at the next interval.\n',
      );
      expect(result.stdout).toContain('claude 5h window 93% (critical)');
      expect(sleep).toHaveBeenNthCalledWith(1, 120_000, undefined, { signal: controller.signal });
    } finally {
      controller.abort();
      write.mockRestore();
    }
  });

  it.each([
    {
      args: ['watch', '--once'],
      error: new TabaneError('STORAGE_FAILED', 'Cannot save watch state'),
      expected: 'tabane: Cannot save watch state',
    },
    {
      args: ['watch'],
      error: new Error('Synthetic failure'),
      expected: 'tabane: unexpected error: Synthetic failure',
    },
  ])('exits with an error on a failed watch check: $expected', async ({ args, error, expected }) => {
    const write = await setupFailingWatchState(error);
    try {
      const result = await invoke(args);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(expected);
      expect(sleep).not.toHaveBeenCalled();
    } finally {
      write.mockRestore();
    }
  });

  it('ends watch on a config loading error', async () => {
    const result = await invoke(['watch']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Hint: Run tabane init');
    expect(sleep).not.toHaveBeenCalled();
  });

  it('watch --ledger syncs and decrypts multiple environments, sending once per distinct account', async () => {
    const command = await setupLedgerWatch();
    expect((await invoke(['watch', '--help'])).stdout).toContain('--ledger');
    expect(await invoke(['watch', '--once'])).toEqual({ code: 0, stdout: '', stderr: '' });
    const result = await invoke(['watch', '--once', '--ledger']);
    expect(result).toMatchObject({ code: 0, stderr: '' });
    expect(result.stdout.trim().split('\n')).toEqual([
      'tabane: codex weekly window account 1/2 72% (caution, resets 2026-12-07 12:00, in 4 d)',
      'tabane: codex weekly window account 2/2 95% (critical, resets 2026-12-07 12:06, in 4 d)',
    ]);
    expect(command.mock.calls.map(([cmd]) => cmd)).toEqual(['rclone', 'herdr', 'herdr']);
    expect((await invoke(['watch', '--ledger', '--once'])).stdout).toBe('');
  });

  it('serves a report until aborted and releases its listener', async () => {
    await init();
    const controller = new AbortController();
    let ready: ((url: string) => void) | undefined;
    const address = new Promise<string>((resolve) => {
      ready = resolve;
    });
    let url = '';
    let stderr = '';
    const pending = main(['serve', '--port', '0'], {
      context: ctx,
      stdin: Readable.from([]),
      stdout: {
        write: (text) => {
          url = text.trim();
          ready?.(url);
        },
      },
      stderr: {
        write: (text) => {
          stderr += text;
        },
      },
      signal: controller.signal,
    });
    try {
      await Promise.race([
        address,
        pending.then(() => {
          throw new Error('Server stopped before binding');
        }),
      ]);
      expect((await fetch(url)).status).toBe(200);
    } finally {
      controller.abort();
      expect(await pending).toBe(0);
    }
    expect(stderr).toBe('');
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]{32}$/);
    await expect(fetch(url)).rejects.toThrow();
  });

  it('does not bind a server after a preexisting stop request', async () => {
    expect((await invoke(['serve'], '', AbortSignal.abort())).code).toBe(0);
  });

  it('runs source test without requiring machine configuration', async () => {
    const definition = join(home, 'definition.json');
    const log = join(home, 'usage.jsonl');
    await writeFile(
      log,
      [
        { type: 'session_start' },
        { time: '2026-12-03T10:00:00Z', model: 'synthetic-model', input: 12, output: 7, cost: 0.25 },
        { time: '2026-12-05T12:00:00Z', model: 'within-time-tolerance', input: 2 },
        { time: '2026-12-05T12:00:01Z', model: 'outside-time-tolerance', input: 1 },
      ]
        .map((record) => JSON.stringify(record))
        .join('\n'),
    );
    await writeFile(
      definition,
      JSON.stringify({
        id: 'sample-tool',
        path: log,
        format: 'jsonl',
        fields: { time: 'time', model: 'model', input: 'input', output: 'output', cost: 'cost' },
      }),
    );
    const result = await invoke(['source', 'test', definition, '--days', '30']);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('Source: sample-tool');
    expect(result.stdout).toContain('filesMatched');
    expect(result.stdout).toContain('synthetic-model');
    expect(result.stdout).toContain('0.25');
    expect(result.stdout).toContain('within-time-tolerance');
    expect(result.stdout).not.toContain('outside-time-tolerance');
    expect(result.stdout).toMatch(/^skipped\.no-time\s+1$/m);
    expect(result.stdout).toMatch(/^skipped\.no-usage\s+1$/m);
  });

  it.each(
    [['source'], ['source', 'test'], ['source', 'test', 'one', 'two'], ['hook', 'other']].map((args) => ({ args })),
  )('rejects invalid subcommands: $args', async ({ args }) => {
    expect((await invoke(args)).code).toBe(1);
  });

  it('reports config and missing storage failures in the doctor checklist', async () => {
    expect((await invoke(['doctor'])).stdout).toContain('fail  config');
    await init();
    await rm(join(home, 'ledger'), { recursive: true });
    expect((await invoke(['doctor'])).stdout).toContain('fail  storage');
    await rm(join(configDir(ctx.environment), 'machine.key'));
    expect((await invoke(['doctor'])).stdout).toContain('missing or unreadable');
  });

  it('tells the user to create a synced folder whose parent is not present yet', async () => {
    const path = join(home, 'Drive', 'tabane');
    const result = await invoke(['init', '--env', 'laptop', '--storage', 'folder', '--path', path]);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain(`Storage directory ${path} was not created`);
    expect((await invoke(['doctor'])).stdout).toContain('fail  storage');
  });

  it('reports source problems as warnings and keeps collection successful', async () => {
    await init();
    const file = appConfigPath(ctx);
    const raw = await readFile(file, 'utf-8');
    await writeFile(
      file,
      raw.replace(
        '"timeZone": "UTC",',
        `"timeZone": "UTC", "customSources": [${JSON.stringify(join(home, 'missing-source.json'))}],`,
      ),
    );
    const result = await invoke(['collect']);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('Warning:');
    expect((await invoke(['doctor'])).stdout).toContain('warn  source');
  });

  it.each([false, true])('drops bad timestamps while collecting two sources (json: %s)', async (json) => {
    expect((await init()).code).toBe(0);
    const claude = join(home, '.claude', 'projects', 'synthetic');
    const codex = join(home, '.codex', 'sessions');
    await Promise.all([mkdir(claude, { recursive: true }), mkdir(codex, { recursive: true })]);
    const valid = '2026-12-03T10:00:00Z';
    await writeFile(
      join(claude, 'synthetic.jsonl'),
      [
        valid,
        '+010000-01-01T00:00:00Z',
        'broken',
        '2026-11-31T00:00:00Z',
        '1999-12-31T23:59:59Z',
        '2026-12-05T12:00:00.001Z',
      ]
        .map((timestamp, index) =>
          JSON.stringify({
            timestamp,
            message: { id: String(index), role: 'assistant', model: 'synthetic-claude', usage: { input_tokens: 17 } },
          }),
        )
        .join('\n'),
    );
    await writeFile(
      join(codex, 'rollout-synthetic.jsonl'),
      JSON.stringify({
        timestamp: valid,
        payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 23 } } },
      }),
    );

    const result = await invoke(['collect', '--no-publish', ...(json ? ['--json'] : [])]);
    expect(result.code, result.stderr).toBe(0);
    if (json) expect(JSON.parse(result.stdout)).toMatchObject({ droppedEvents: { claude: 5 } });
    else expect(result.stderr).toContain('Warning: claude: dropped 5 invalid usage records');
    const { months } = await loadDashboardInput(await loadAppConfig(ctx), ctx);
    expect(months.flatMap((month) => Object.keys(month.days))).toEqual(['2026-12-03']);
    expect(months[0]?.days['2026-12-03']).toMatchObject({
      claude: { 'synthetic-claude': { input: 17, events: 1 } },
      codex: { codex: { input: 23, events: 1 } },
    });
  });

  it('reports dropped usage by source in doctor and status JSON without affecting quota checks', async () => {
    await init();
    const projects = join(home, '.claude', 'projects', 'synthetic');
    await mkdir(projects, { recursive: true });
    const log = join(projects, 'private-log.jsonl');
    const record = (timestamp: string, id: string) =>
      JSON.stringify({
        timestamp,
        message: { id, role: 'assistant', model: 'private-model', usage: { input_tokens: 17 } },
      });
    const valid = record('2026-12-03T10:00:00Z', 'valid');
    await writeFile(log, valid);
    expect((await invoke(['doctor'])).stdout).toContain('ok  sources: all enabled sources read without error');
    expect(JSON.parse((await invoke(['status', '--json'])).stdout)).toMatchObject({ droppedEvents: {} });
    const plain = await invoke(['status']);

    const rows = [valid];
    for (const count of [1, 2]) {
      const noun = count === 1 ? 'record' : 'records';
      rows.push(record('invalid-time', String(count)));
      await writeFile(log, rows.join('\n'));
      const doctor = await invoke(['doctor']);
      expect(doctor.code).toBe(0);
      expect(doctor.stdout).toContain(`warn  source claude: dropped ${count} invalid usage ${noun}\n`);
      expect(doctor.stdout).not.toContain('ok  sources');
      const json = await invoke(['status', '--json']);
      expect(json.code).toBe(0);
      expect(json.stderr).toBe('');
      expect(JSON.parse(json.stdout)).toMatchObject({ failures: [], warning: false, droppedEvents: { claude: count } });
      expect(doctor.stdout + doctor.stderr + json.stdout).not.toMatch(/private-log|private-model|invalid-time/);
      expect(await invoke(['status'])).toEqual(plain);
    }
  });

  it('reports only the source and count for unreadable Grok files', async () => {
    await init();
    const session = join(home, '.grok', 'sessions', 'workspace', 'private-session');
    await mkdir(session, { recursive: true });
    const file = join(session, 'usage.json');
    await writeFile(file, '{"sensitive-content":');
    await utimes(file, ctx.now(), ctx.now());

    const collected = await invoke(['collect', '--no-publish']);
    const json = await invoke(['collect', '--no-publish', '--json']);
    for (const result of [collected, json]) {
      expect(result.code).toBe(0);
      expect(result.stdout + result.stderr).not.toMatch(/private-session|usage\.json|sensitive-content/);
    }
    expect(collected.stderr).toContain('Warning: grok: 1 file could not be read; some usage may be missing\n');
    expect(json.stderr).toBe('');
    expect(JSON.parse(json.stdout)).toMatchObject({ failures: [], unreadableFiles: { grok: 1 } });
  });

  it('reads source test times without an offset in the configured zone, or the local zone without a config', async () => {
    const definition = join(home, 'definition.json');
    const fields = { time: 'time', input: 'input' };
    const path = join(home, 'usage.jsonl');
    await writeFile(definition, JSON.stringify({ id: 'sample-tool', path, format: 'jsonl', fields }));
    await writeFile(path, JSON.stringify({ time: '2026-12-02T10:00:00', input: 1 }));
    ctx = { ...ctx, localTimeZone: 'Asia/Tokyo' };
    expect((await invoke(['source', 'test', definition])).stdout).toContain('2026-12-02T01:00:00.000Z');
    ctx = { ...ctx, localTimeZone: 'Not/AZone' };
    expect((await invoke(['source', 'test', definition])).stdout).toContain('2026-12-02T10:00:00.000Z');

    ctx = { ...ctx, localTimeZone: 'UTC' };
    await init();
    const file = appConfigPath(ctx);
    const config = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    await writeFile(file, JSON.stringify({ ...config, timeZone: 'America/New_York' }));
    expect((await invoke(['source', 'test', definition])).stdout).toContain('2026-12-02T15:00:00.000Z');
  });

  it('reports only the source and count for unreadable declarative files', async () => {
    await init();
    const definition = join(home, 'definition.json');
    await writeFile(
      definition,
      JSON.stringify({
        id: 'sample-tool',
        path: join(home, 'private-*.json'),
        format: 'json',
        fields: { time: 'time', input: 'input' },
      }),
    );
    const file = appConfigPath(ctx);
    const raw = await readFile(file, 'utf8');
    await writeFile(
      file,
      raw.replace('"timeZone": "UTC",', `"timeZone": "UTC", "customSources": [${JSON.stringify(definition)}],`),
    );
    await writeFile(join(home, 'private-log.json'), 'sensitive-content');
    const warning = 'sample-tool: 1 file could not be read; some usage may be missing\n';
    const preview = await invoke(['preview']);
    const collected = await invoke(['collect', '--no-publish']);
    const doctor = await invoke(['doctor']);
    const json = await invoke(['collect', '--no-publish', '--json']);
    const status = await invoke(['status', '--json']);
    for (const result of [preview, collected, doctor, json, status]) {
      expect(result.code).toBe(0);
      expect(result.stdout + result.stderr).not.toMatch(/private-log|sensitive-content/);
    }
    expect(preview.stderr).toContain(`Warning: ${warning}`);
    expect(collected.stderr).toContain(`Warning: ${warning}`);
    expect(doctor.stdout).toContain(`warn  source ${warning}`);
    expect(doctor.stdout).not.toContain('ok  sources');
    for (const result of [json, status]) {
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toMatchObject({ failures: [], unreadableFiles: { 'sample-tool': 1 } });
    }
  });

  it('warns about unreadable agy databases in collect and doctor without identifying them', async () => {
    await init();
    expect((await invoke(['doctor'])).stdout).toContain('ok  sources: all enabled sources read without error');
    const conversations = join(home, '.gemini', 'antigravity-cli', 'conversations');
    await mkdir(conversations, { recursive: true });
    for (const name of ['synthetic-one.db', 'synthetic-two.db']) {
      await writeFile(join(conversations, name), 'invalid database');
      await utimes(join(conversations, name), ctx.now(), ctx.now());
    }
    const warning = 'agy: 2 databases could not be read; some usage may be missing\n';

    const collected = await invoke(['collect', '--no-publish']);
    expect(collected.code, collected.stderr).toBe(0);
    expect(collected.stderr).toContain(`Warning: ${warning}`);
    const json = await invoke(['collect', '--no-publish', '--json']);
    expect(JSON.parse(json.stdout)).toMatchObject({ failures: [], droppedEvents: {}, unreadableDatabases: { agy: 2 } });
    const doctor = await invoke(['doctor']);
    expect(doctor.code).toBe(0);
    expect(doctor.stdout).toContain(`warn  source ${warning}`);
    expect(doctor.stdout).not.toContain('ok  sources');
    for (const { stdout, stderr } of [collected, json, doctor]) {
      expect(stdout + stderr).not.toMatch(/synthetic-|conversations|not a database/);
    }
    // Quota windows do not come from these databases, so status keeps its exit code.
    expect((await invoke(['status'])).code).toBe(0);
  });

  it('prints source read failures as warnings while collection succeeds', async () => {
    await init();
    const plugin = join(home, 'failing.mjs');
    await writeFile(
      plugin,
      'export default { id: "synthetic-source", read() { throw new Error("synthetic failure"); } };',
      { mode: 0o600 },
    );
    const file = appConfigPath(ctx);
    const raw = await readFile(file, 'utf-8');
    await writeFile(
      file,
      raw.replace('"timeZone": "UTC",', `"timeZone": "UTC", "plugins": [${JSON.stringify(plugin)}],`),
    );
    const collected = await invoke(['collect']);
    expect(collected.code).toBe(0);
    expect(collected.stderr).toContain('Warning: synthetic-source:');
    const status = await invoke(['status']);
    expect(status.code).toBe(1);
    expect(status.stderr).toContain('Warning: synthetic-source:');
  });

  it.each(['git', 'rclone'])('reuses a dashboard public key for %s storage', async (storage) => {
    const first = await init();
    const key = /Dashboard public key: (age1\w+)/.exec(first.stdout)?.[1];
    expect(key).toBeDefined();
    ctx = {
      ...ctx,
      environment: { ...ctx.environment, variables: { TABANE_CONFIG_DIR: join(home, 'second-config') } },
    };
    const result = await invoke([
      'init',
      '--env',
      'desktop',
      '--storage',
      storage,
      '--path',
      '~/ledger',
      '--dashboard-key',
      key ?? '',
      ...(storage === 'git' ? ['--branch', 'usage'] : ['--remote', 'nas:tabane']),
    ]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Machine public key: age1');
    expect(result.stdout).not.toContain('Dashboard public key:');
    const config = await readFile(appConfigPath(ctx), 'utf-8');
    expect(config).toContain(JSON.stringify(join(home, 'ledger')));
    expect(config).toContain(storage === 'git' ? '"branch": "usage"' : '"remote": "nas:tabane"');
  });

  it('reports unexpected errors without a stack unless debug is enabled', async () => {
    await init();
    const output = join(home, 'report-directory');
    await mkdir(output);
    const result = await invoke(['build', '-o', output]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('tabane: unexpected error:');
    expect(result.stderr).not.toContain('    at ');
    ctx = { ...ctx, environment: { ...ctx.environment, variables: { TABANE_DEBUG: '1' } } };
    expect((await invoke(['build', '-o', output])).stderr).toContain('Error:');
  });
});
