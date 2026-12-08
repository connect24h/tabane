import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { parseConfig } from '../config/load.ts';
import type { LedgerMonth } from '../core/ledger/schema.ts';
import { encrypt, formatIdentityFile, generateKeyPair } from '../crypto/age.ts';
import { createPrivateFile } from '../io/files.ts';
import { writeMonths } from '../storage/month-files.ts';
import type { AppContext } from './context.ts';
import { loadDashboardInput } from './dashboard-data.ts';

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
        usedPercent: 15,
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
