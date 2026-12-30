import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../config/load.ts';
import type { LedgerMonth } from '../core/ledger/schema.ts';
import { encrypt, formatIdentityFile, generateKeyPair } from '../crypto/age.ts';
import { createPrivateFile } from '../io/files.ts';
import { writeMonths } from '../storage/month-files.ts';
import type { AppContext } from './context.ts';
import { loadDashboardInput } from './dashboard-data.ts';
import { MAX_DASHBOARD_READ_BYTES } from './ledger-data.ts';
import { watchOnce } from './watch.ts';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tabane-dashboard-duplicates-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it('passes the configured language, caution threshold and shared-account observations to the dashboard', async () => {
  const now = new Date('2026-12-04T12:00:00Z');
  for (const [env, observedAt, resetsAt, usedPercent] of [
    ['laptop', '2026-12-04T11:00:00Z', '2026-12-07T00:00:00Z', 30],
    ['desktop', '2026-12-04T11:30:00Z', '2026-12-07T00:00:01Z', 40],
  ] as const) {
    const month: LedgerMonth = {
      version: 1,
      env,
      month: '2026-12',
      updatedAt: env === 'laptop' ? '2026-12-04T09:00:00Z' : now.toISOString(),
      days: {},
      limits: { '2026-12-04': { claude: [{ name: '週', usedPercent, resetsAt, observedAt }] } },
    };
    await writeMonths(root, env, { months: { '2026-12': month }, changed: ['2026-12'], recipients: null });
  }
  const config = parseConfig(
    {
      env: 'laptop',
      storage: { type: 'folder', path: root },
      encryption: { enabled: false },
      dashboard: {
        lang: 'ja',
        staleCollectHours: 2,
        defaultTheme: 'dark',
        links: [{ label: 'Overview', href: '/overview' }],
      },
      goals: { cautionPercent: 55 },
    },
    { platform: process.platform, homeDir: root, localTimeZone: 'UTC' },
  );
  const ctx: AppContext = {
    environment: { platform: process.platform, homeDir: root, variables: {} },
    localTimeZone: 'UTC',
    now: () => now,
    fetch: () => Promise.reject(new Error('Unexpected network access')),
    run: () => Promise.reject(new Error('Unexpected command execution')),
  };
  const input = await loadDashboardInput(config, ctx);
  expect(input).toMatchObject({ lang: 'ja', defaultTheme: 'dark', links: [{ label: 'Overview', href: '/overview' }] });
  expect(input.cautionPercent).toBe(55);
  expect(input.collection).toEqual([
    { env: 'desktop', lastCollectedAt: now.toISOString(), stale: false, source: 'updatedAt' },
    { env: 'laptop', lastCollectedAt: '2026-12-04T09:00:00Z', stale: true, source: 'updatedAt' },
  ]);
  expect(input.windows).toHaveLength(1);
  expect(input.windows[0]).toMatchObject({
    window: '7d',
    usedPercent: 40,
    observingEnv: 'desktop',
    envs: ['desktop', 'laptop'],
    account: 1,
    accounts: 1,
  });
});

it('unifies a confirmed account across environments without rewriting old ledger entries', async () => {
  const now = new Date('2026-12-04T12:00:00Z');
  const week = { name: '7d', usedPercent: 15, resetsAt: '2026-12-07T00:00:00Z', observedAt: now.toISOString() };
  const short = { name: '5h', usedPercent: 25, resetsAt: '2026-12-04T14:00:00Z', observedAt: now.toISOString() };
  for (const [env, claude] of [
    ['server', [{ ...week, account: 'primary' }]],
    ['laptop', [{ ...week, usedPercent: 64, observedAt: '2026-12-04T10:00:00Z' }, short]],
    ['desktop', [week, { ...week, account: 'secondary' }]],
  ] as const) {
    const month: LedgerMonth = {
      version: 1,
      env,
      month: '2026-12',
      updatedAt: now.toISOString(),
      days: {},
      limits: { '2026-12-04': { claude } },
    };
    await writeMonths(root, env, { months: { [month.month]: month }, changed: [month.month], recipients: null });
  }
  const config = parseConfig(
    {
      env: 'server',
      storage: { type: 'folder', path: root },
      encryption: { enabled: false },
      accountAliases: { laptop: { claude: 'primary' }, desktop: { claude: 'primary' } },
    },
    { platform: process.platform, homeDir: root, localTimeZone: 'UTC' },
  );
  const ctx: AppContext = {
    environment: { platform: process.platform, homeDir: root, variables: {} },
    localTimeZone: 'UTC',
    now: () => now,
    fetch: () => Promise.reject(new Error('Unexpected network access')),
    run: () => Promise.reject(new Error('Unexpected command execution')),
  };

  const input = await loadDashboardInput(config, ctx);
  expect(input.windows).toHaveLength(3);
  expect(input.windows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        window: '7d',
        accountLabel: 'primary',
        envs: ['desktop', 'server', 'laptop'],
        usedPercent: 64,
      }),
      expect.objectContaining({ window: '5h', accountLabel: 'primary' }),
      expect.objectContaining({ window: '7d', accountLabel: 'secondary' }),
    ]),
  );
  expect(input.months.find(({ env }) => env === 'laptop')?.limits['2026-12-04']?.claude).toEqual([
    { ...week, usedPercent: 64, observedAt: '2026-12-04T10:00:00Z' },
    short,
  ]);
});

it('reports a quota profile as missing until its first observation time', async () => {
  const env = 'env-a';
  const now = new Date('2026-12-04T12:00:00Z');
  const week = { name: '7d', usedPercent: 20, resetsAt: '2026-12-07T00:00:00Z' };
  const month: LedgerMonth = {
    version: 1,
    env,
    month: '2026-12',
    updatedAt: now.toISOString(),
    days: {},
    limits: {
      '2026-12-04': {
        agy: [
          { ...week, account: 'past', observedAt: '2026-12-04T11:59:59Z' },
          { ...week, account: 'current', observedAt: now.toISOString() },
          { ...week, account: 'future', observedAt: '2026-12-04T12:00:01Z' },
        ],
      },
    },
  };
  await writeMonths(root, env, { months: { [month.month]: month }, changed: [month.month], recipients: null });
  const environment = { platform: process.platform, homeDir: root, variables: {} };
  const config = parseConfig(
    {
      env,
      storage: { type: 'folder', path: root },
      encryption: { enabled: false },
      sources: { agy: { accounts: [{ name: 'past' }, { name: 'current' }, { name: 'future' }] } },
    },
    { ...environment, localTimeZone: 'UTC' },
  );
  const ctx: AppContext = {
    environment,
    localTimeZone: 'UTC',
    now: () => now,
    fetch: () => Promise.reject(new Error('Unexpected network access')),
    run: () => Promise.reject(new Error('Unexpected command execution')),
  };
  const input = await loadDashboardInput(config, ctx);
  expect(input.missingProfiles).toEqual([{ source: 'agy', account: 'future' }]);
});

it('reports missing quota profiles separately and keeps ledger watch state compaction active', async () => {
  const now = new Date('2026-12-04T12:00:00Z');
  const env = 'env-a';
  const month: LedgerMonth = {
    version: 1,
    env,
    month: '2026-11',
    updatedAt: '2026-11-30T00:00:00Z',
    days: {},
    limits: {
      '2026-11-30': {
        agy: [
          {
            name: '7d',
            account: 'account-a',
            usedPercent: 20,
            observedAt: '2026-11-29T12:00:00Z',
            resetsAt: '2026-11-30T00:00:00Z',
          },
        ],
      },
    },
  };
  await writeMonths(root, env, { months: { [month.month]: month }, changed: [month.month], recipients: null });
  const environment = { platform: process.platform, homeDir: root, variables: { TABANE_STATE_DIR: root } };
  const config = parseConfig(
    {
      env,
      storage: { type: 'folder', path: root },
      encryption: { enabled: false },
      sources: { agy: { accounts: [{ name: 'account-a' }, { name: 'account-b' }] } },
    },
    { ...environment, localTimeZone: 'UTC' },
  );
  const ctx: AppContext = {
    environment,
    localTimeZone: 'UTC',
    now: () => now,
    fetch: () => Promise.reject(new Error('Unexpected network access')),
    run: () => Promise.reject(new Error('Unexpected command execution')),
  };
  const input = await loadDashboardInput(config, ctx);
  expect(input.problems).toEqual([]);
  expect(input.missingProfiles).toEqual([{ source: 'agy', account: 'account-b' }]);

  const state = join(root, 'watch-state.json');
  const target = 'agy|7d|account-b|2026-12-09T00:00:00.000Z';
  await createPrivateFile(
    state,
    JSON.stringify({
      notified: [`desktop|caution|${target}`],
      resetTimes: { [target]: Date.parse('2026-12-09T00:00:00Z') },
    }),
  );
  const watch = await watchOnce(config, ctx, { ledger: true });
  expect(watch.errors).toEqual([]);
  expect(JSON.parse(await readFile(state, 'utf-8'))).toEqual({ notified: [], resetTimes: {} });
});

it('reports ignored duplicate plaintext without reading or revealing its contents', async () => {
  const pair = await generateKeyPair();
  const identityFile = join(root, 'dashboard.key');
  await createPrivateFile(identityFile, formatIdentityFile(pair, 'synthetic'));
  const month: LedgerMonth = {
    version: 1,
    env: 'machine-a',
    month: '2026-12',
    updatedAt: '2026-12-03T00:00:00Z',
    days: {},
    limits: {},
  };
  await writeMonths(root, month.env, {
    months: { '2026-12': month },
    changed: ['2026-12'],
    recipients: [pair.recipient],
    encrypt,
  });
  await writeFile(join(root, 'data', month.env, '2026-12.json'), 'synthetic private duplicate');
  const config = parseConfig(
    {
      env: month.env,
      storage: { type: 'folder', path: root },
      encryption: { enabled: false },
      dashboard: { identityFile },
    },
    { platform: process.platform, homeDir: root, localTimeZone: 'UTC' },
  );
  const ctx: AppContext = {
    environment: { platform: process.platform, homeDir: root, variables: {} },
    localTimeZone: 'UTC',
    now: () => new Date('2026-12-03T12:00:00Z'),
    fetch: () => Promise.reject(new Error('Unexpected network access')),
    run: () => Promise.reject(new Error('Unexpected command execution')),
  };
  const result = await loadDashboardInput(config, ctx);
  expect(result.months).toEqual([month]);
  expect(result.problems).toEqual(['machine-a: 2026-12: ignored 1 duplicate plaintext month file(s)']);
  expect(result.problems.join(' ')).not.toContain('synthetic private duplicate');
});

describe('total read limit', () => {
  const envs = ['env-a', 'env-b', 'env-c'] as const;
  const monthKeys = ['2026-10', '2026-11', '2026-12'] as const;
  const now = new Date('2026-12-04T12:00:00Z');
  const ctx = (): AppContext => ({
    environment: { platform: process.platform, homeDir: root, variables: {} },
    localTimeZone: 'UTC',
    now: () => now,
    fetch: () => Promise.reject(new Error('Unexpected network access')),
    run: () => Promise.reject(new Error('Unexpected command execution')),
  });
  const config = () =>
    parseConfig(
      { env: 'env-a', storage: { type: 'folder', path: root }, encryption: { enabled: false } },
      { platform: process.platform, homeDir: root, localTimeZone: 'UTC' },
    );
  const sizeOf = async (env: string, month: string) => (await stat(join(root, 'data', env, `${month}.json`))).size;

  beforeEach(async () => {
    for (const env of envs) {
      const months = Object.fromEntries(
        monthKeys.map((key): [string, LedgerMonth] => [
          key,
          { version: 1, env, month: key, updatedAt: '2026-12-03T00:00:00Z', days: {}, limits: {} },
        ]),
      );
      await writeMonths(root, env, { months, changed: [...monthKeys], recipients: null });
    }
  });

  it('defaults to 64 MiB, far above a heavy real month of a few hundred KiB', () => {
    expect(MAX_DASHBOARD_READ_BYTES).toBe(64 * 1024 * 1024);
  });

  it('reads the newest month of every machine first and skips the rest once the limit is reached', async () => {
    // Reading order: every machine's newest month, then the month before, machines alphabetically.
    const kept = [
      ['env-a', '2026-12'],
      ['env-b', '2026-12'],
      ['env-c', '2026-12'],
      ['env-a', '2026-11'],
    ] as const;
    let limit = 0;
    for (const [env, key] of kept) limit += await sizeOf(env, key);
    // One byte short of the next file, so the limit is reached exactly at env-b/2026-11.
    limit += (await sizeOf('env-b', '2026-11')) - 1;

    const input = await loadDashboardInput(config(), ctx(), { maxReadBytes: limit });
    expect(input.months.map(({ env, month }) => `${env}/${month}`)).toEqual([
      'env-a/2026-12',
      'env-a/2026-11',
      'env-b/2026-12',
      'env-c/2026-12',
    ]);
    expect(input.problems).toEqual([
      `5 month files over the total read limit of ${limit} bytes were skipped, starting with env-b: 2026-11`,
    ]);
    const again = await loadDashboardInput(config(), ctx(), { maxReadBytes: limit });
    expect(again.months).toEqual(input.months);
    expect(again.problems).toEqual(input.problems);
  });

  it('counts unreadable files against the limit, so invalid content cannot bypass it', async () => {
    const size = await sizeOf('env-a', '2026-12');
    await writeFile(join(root, 'data', 'env-a', '2026-12.json'), 'x'.repeat(size));
    const input = await loadDashboardInput(config(), ctx(), { maxReadBytes: size * 2 });
    expect(input.months.map(({ env, month }) => `${env}/${month}`)).toEqual(['env-b/2026-12']);
    expect(input.problems).toEqual([
      'env-a: 2026-12: Cannot read ledger month',
      `7 month files over the total read limit of ${size * 2} bytes were skipped, starting with env-c: 2026-12`,
    ]);
  });

  it('reads everything when the files fit under the limit', async () => {
    const input = await loadDashboardInput(config(), ctx());
    expect(input.months).toHaveLength(9);
    expect(input.problems).toEqual([]);
  });
});
